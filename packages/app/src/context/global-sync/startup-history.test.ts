import { expect, test } from "bun:test"
import { createNovawayClient } from "@novaway/sdk/v2/client"
import { loadWorkspaceHistory, workspaceHistoryDirectories } from "./startup-history"

const row = (id: string, directory = "/work", archived?: number) => ({ id, directory, time: { archived } })
const message = (id: string) => ({ info: { id }, parts: [] })
const mockClient = (respond: (url: URL) => Response | Promise<Response>) =>
  createNovawayClient({
    baseUrl: "http://localhost",
    throwOnError: true,
    fetch: Object.assign(
      async (request: RequestInfo | URL) =>
        respond(new URL(request instanceof Request ? request.url : String(request))),
      { preconnect: fetch.preconnect },
    ),
  }).session

function load(client: ReturnType<typeof mockClient>, directories = ["/work"]) {
  return loadWorkspaceHistory({ client, directories, signal: new AbortController().signal })
}

test("selects every opened project and its worktrees without depending on the active route", () => {
  const opened = [{ worktree: "/project-a", sandboxes: ["/branch/"] }, { worktree: "/project-b" }]
  expect(workspaceHistoryDirectories(opened)).toEqual(["/branch", "/project-a", "/project-b"])
  expect(workspaceHistoryDirectories(opened, "/branch")).toEqual(["/branch", "/project-a", "/project-b"])
  expect(workspaceHistoryDirectories(opened, "/current-extra")).toEqual([
    "/branch",
    "/current-extra",
    "/project-a",
    "/project-b",
  ])
  expect(workspaceHistoryDirectories([])).toEqual([])
})

test("waits for older pages in another opened project without requesting archived history", async () => {
  const calls: string[] = []
  let release!: () => void
  const older = new Promise<void>((resolve) => {
    release = resolve
  })
  let reachedOlder!: () => void
  const waiting = new Promise<void>((resolve) => {
    reachedOlder = resolve
  })
  const client = mockClient(async (url) => {
    calls.push(`${url.pathname}:${url.searchParams.get("directory")}:${url.searchParams.get("before") ?? ""}`)
    if (url.pathname === "/session") {
      expect(url.searchParams.has("roots")).toBe(false)
      const directory = url.searchParams.get("directory")
      if (directory === "/work") return Response.json([row("current"), row("archived", "/work", 1)])
      if (directory === "/sandbox") return Response.json([row("child", "/sandbox"), row("current")])
      if (directory === "/other") return Response.json([row("other", "/other")])
      throw new Error("Requested a directory that was not opened")
    }
    if (url.pathname === "/session/archived/message") return Response.json({ message: "unavailable" }, { status: 503 })
    if (url.pathname === "/session/other/message") {
      if (url.searchParams.get("before") === "older") {
        reachedOlder()
        await older
        return Response.json([message("oldest")])
      }
      return Response.json([message("newest")], { headers: { "X-Next-Cursor": "older" } })
    }
    return Response.json([])
  })

  let finished = false
  const directories = workspaceHistoryDirectories(
    [{ worktree: "/work", sandboxes: ["/sandbox"] }, { worktree: "/other" }],
    "/work",
  )
  const result = load(client, directories).then((data) => {
    finished = true
    return data
  })
  await waiting
  expect(finished).toBe(false)
  release()
  const { history, lists } = await result
  expect([...history.keys()].sort()).toEqual(["child", "current", "other"])
  expect(history.get("other")?.map((item) => item.info.id)).toEqual(["newest", "oldest"])
  expect(lists.get("/work")?.map((item) => item.id)).toEqual(["current"])
  expect(lists.get("/other")?.map((item) => item.id)).toEqual(["other"])
  expect(calls.filter((call) => call === "/session/current/message:/work:")).toHaveLength(1)
  expect(calls).toContain("/session/child/message:/sandbox:")
  expect(calls.some((call) => call.startsWith("/session/archived/message:"))).toBe(false)
})

test("expands a full session list instead of stopping at the sidebar limit", async () => {
  const limits: number[] = []
  const client = mockClient((url) => {
    if (url.pathname !== "/session") return Response.json([])
    const limit = Number(url.searchParams.get("limit"))
    limits.push(limit)
    return Response.json(
      Array.from({ length: Math.min(251, limit) }, (_, index) =>
        row(`task-${index}`, "/work", index < 250 ? 1 : undefined),
      ),
    )
  })
  const { history } = await load(client)
  expect(limits).toEqual([250, 500])
  expect(history.size).toBe(1)
  expect(history.has("task-250")).toBe(true)
})

test("reports workspace discovery and completed session histories as real progress", async () => {
  const progress: { phase: string; completed: number; total: number }[] = []
  const client = mockClient((url) => {
    if (url.pathname === "/session") return Response.json([row(`session-${url.searchParams.get("directory")}`)])
    return Response.json([message("one")])
  })

  await loadWorkspaceHistory({
    client,
    directories: ["/work", "/other"],
    signal: new AbortController().signal,
    onProgress: (item) => progress.push(item),
  })

  expect(progress).toEqual([
    { phase: "workspaces", completed: 0, total: 2 },
    { phase: "workspaces", completed: 1, total: 2 },
    { phase: "workspaces", completed: 2, total: 2 },
    { phase: "sessions", completed: 0, total: 2 },
    { phase: "sessions", completed: 1, total: 2 },
    { phase: "sessions", completed: 2, total: 2 },
  ])
})

test("reports a history failure instead of returning an incomplete snapshot", async () => {
  const client = mockClient((url) => {
    if (url.pathname === "/session") return Response.json([row("current"), row("other")])
    if (url.pathname === "/session/other/message") return Response.json({ message: "unavailable" }, { status: 503 })
    return Response.json([])
  })
  await expect(load(client)).rejects.toThrow()
})
