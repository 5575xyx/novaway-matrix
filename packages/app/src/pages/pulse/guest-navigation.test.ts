import { expect, test } from "bun:test"
import { createGuestNavigation } from "./guest-navigation"
import { createWebviewDispatch, findWebview, registerWebview, type WebviewHandle } from "./platform-webview-registry"

function handle(accountId: string): WebviewHandle {
  return {
    accountId,
    platform: "demo",
    nickname: accountId,
    ready: () => true,
    getURL: () => "about:blank",
    getTitle: () => "fixture",
    execute: async () => undefined,
    navigate: async (url) => ({ url, title: "fixture" }),
    clickAt: async () => {},
    capture: async () => undefined,
  }
}

test("a missing or ambiguous account never falls back to another visible guest", () => {
  const first = handle("first")
  const second = handle("second")
  const release = registerWebview(first)
  const close = registerWebview(second)
  try {
    expect(findWebview("first")).toBe(first)
    expect(findWebview("demo")).toBeUndefined()
    expect(findWebview()).toBeUndefined()
    close()
    expect(findWebview("second")).toBeUndefined()
    expect(findWebview(" ")).toBeUndefined()
    expect(findWebview("demo")).toBe(first)
    expect(findWebview()).toBe(first)
  } finally {
    close()
    release()
  }
})

test("startup replay does not repeat a live request or dispatch after unmount", async () => {
  const gate = Promise.withResolvers<void>()
  const calls: string[] = []
  const queue = createWebviewDispatch(async (request) => {
    calls.push(request.id)
    await gate.promise
  })
  const live = queue.submit({ id: "A" })
  await queue.submit({ id: "A" })
  const snapshot = queue.submit({ id: "A" }, true)
  gate.resolve()
  await Promise.all([live, snapshot])
  await queue.submit({ id: "A" })
  await queue.submit({ id: "B" })
  queue.dispose()
  await queue.submit({ id: "C" })
  expect(calls).toEqual(["A", "B"])
})

test("recovery retries an interrupted preflight once, even when it overlaps the live request", async () => {
  const failedPreflight = Promise.withResolvers<false>()
  const successfulExecution = Promise.withResolvers<void>()
  let attempts = 0
  const queue = createWebviewDispatch(async () => {
    attempts++
    return attempts === 1 ? failedPreflight.promise : successfulExecution.promise
  })
  const request = { id: "interrupted" }
  const live = queue.submit(request)
  const reconnect = queue.submit(request, true)
  const duplicateSnapshot = queue.submit(request, true)
  failedPreflight.resolve(false)
  await live
  successfulExecution.resolve()
  await Promise.all([reconnect, duplicateSnapshot])
  await queue.submit(request, true)
  expect(attempts).toBe(2)
})

test("a queued recovery does not survive workspace disposal", async () => {
  const running = Promise.withResolvers<void | false>()
  let attempts = 0
  const queue = createWebviewDispatch(async () => {
    attempts++
    return running.promise
  })
  const request = { id: "in-flight" }
  const live = queue.submit(request)
  const reconnect = queue.submit(request, true)
  await Promise.resolve()
  queue.dispose()
  running.resolve(false)
  await Promise.all([live, reconnect])
  await queue.submit(request, true)
  expect(attempts).toBe(1)
})

function guest(loadURL: (url: string) => Promise<void>) {
  let stopped = 0
  const nav = createGuestNavigation({
    loadURL,
    getURL: () => "fixture",
    getTitle: () => "ready",
    stop: () => {
      stopped++
    },
  })
  return { ...nav, stopped: () => stopped }
}

test("guest navigation rejects errors, releases the active slot and can retry", async () => {
  const nav = guest((url) => {
    if (url === "destroyed") throw new Error("destroyed")
    if (url === "offline") return Promise.reject(new Error("offline"))
    return Promise.resolve()
  })
  await expect(nav.navigate("destroyed", 5000)).rejects.toThrow("destroyed")
  await expect(nav.navigate("offline", 5000)).rejects.toThrow("offline")
  await expect(nav.navigate("ok", 5000)).resolves.toEqual({ url: "fixture", title: "ready" })
  expect(nav.stopped()).toBe(0)
})

test("refresh and disposal cancel navigation without waiting for a destroyed guest", async () => {
  const gate = Promise.withResolvers<void>()
  const nav = guest(() => gate.promise)
  const active = nav.navigate("a", 30000)
  await expect(nav.navigate("b", 30000)).rejects.toThrow("正在导航")
  nav.cancel()
  await expect(active).rejects.toThrow("刷新")
  const next = nav.navigate("c", 30000)
  nav.dispose()
  await expect(next).rejects.toThrow("已关闭")
  await expect(nav.navigate("d", 30000)).rejects.toThrow("已关闭")
  gate.resolve()
  expect(nav.stopped()).toBe(0)
})

test("timeout stops the pending guest instead of reporting a successful navigation", async () => {
  const gate = Promise.withResolvers<void>()
  const nav = guest(() => gate.promise)
  await expect(nav.navigate("slow", 1)).rejects.toThrow("超时")
  expect(nav.stopped()).toBe(1)
  gate.resolve()
})
