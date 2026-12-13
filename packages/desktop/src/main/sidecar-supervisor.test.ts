import { expect, test } from "bun:test"
import { superviseSidecar } from "./sidecar-supervisor"

function fixture() {
  const healthy: number[] = []
  const retry: (number | undefined)[] = []
  const stopped: number[] = []
  const children = Array.from({ length: 10 }, (_, index) => {
    const started = Promise.withResolvers<(code: number) => void>()
    const health = Promise.withResolvers<void>()
    const ready = Promise.withResolvers<void>()
    return {
      started,
      health,
      ready,
      listener: {
        stop: async () => {
          stopped.push(index)
        },
      },
    }
  })
  let launches = 0
  let clock = 0
  const exhausted = Promise.withResolvers<void>()
  const options: Parameters<typeof superviseSidecar>[0] = {
    now: () => clock,
    launch: async (exit) => {
      const child = children[launches++]
      child.started.resolve(exit)
      return { listener: child.listener, health: { wait: child.health.promise } }
    },
    healthy: (attempt) => {
      healthy.push(attempt)
      children[launches - 1].ready.resolve()
    },
    listening: () => {},
    failed: (_, ms) => {
      retry.push(ms)
      if (ms === undefined) exhausted.resolve()
    },
    wait: async () => {},
  }
  return {
    options,
    children,
    healthy,
    stopped,
    retry,
    exhausted: exhausted.promise,
    advance: (ms: number) => {
      clock += ms
    },
  }
}

test("a readiness failure retires the old child before a single replacement; late exits do not restart it", async () => {
  const f = fixture()
  const service = superviseSidecar(f.options)
  const oldExit = await f.children[0].started.promise
  f.children[0].health.reject(new Error("health timeout"))
  await service.initialized
  await f.children[1].started.promise
  expect(f.stopped).toEqual([0])
  expect(f.healthy).toEqual([])
  oldExit(1)
  f.children[1].health.resolve()
  await f.children[1].ready.promise
  expect(f.healthy).toEqual([1])
  await Promise.all([service.stop(), service.stop()])
  expect(f.stopped).toEqual([0, 1])
  expect(f.retry).toEqual([1000])
})

test("exit racing health success cannot announce a dead service; stable uptime resets backoff", async () => {
  const f = fixture()
  const service = superviseSidecar(f.options)
  const exit = await f.children[0].started.promise
  f.children[0].health.resolve()
  exit(1)
  const nextExit = await f.children[1].started.promise
  f.children[1].health.resolve()
  await f.children[1].ready.promise
  f.advance(60000)
  nextExit(1)
  await f.children[2].started.promise
  await service.stop()
  expect(f.healthy).toEqual([1])
  expect(f.retry).toEqual([1000, 1000])
  expect(f.stopped).toEqual([0, 1, 2])
})

test("early exit plus spawn failure consumes one bounded retry per child", async () => {
  const f = fixture()
  let launches = 0
  const service = superviseSidecar({
    ...f.options,
    launch: async (exit) => {
      launches++
      exit(1)
      throw new Error("startup failure")
    },
  })
  await f.exhausted
  await service.stop()
  expect(launches).toBe(7)
  expect(f.retry).toEqual([1000, 2000, 5000, 10000, 30000, 60000, undefined])
})

test("shutdown cancels startup without a retry", async () => {
  const f = fixture()
  const service = superviseSidecar({
    ...f.options,
    launch: (_, signal) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true })
      }),
  })
  await service.stop()
  await service.initialized
  expect(f.retry).toEqual([])
})

test("shutdown cancels a pending retry without another launch", async () => {
  const f = fixture()
  const waiting = Promise.withResolvers<void>()
  const service = superviseSidecar({
    ...f.options,
    wait: (_, signal) =>
      new Promise((_, reject) => {
        waiting.resolve()
        signal.addEventListener("abort", () => reject(signal.reason), { once: true })
      }),
  })
  const exit = await f.children[0].started.promise
  exit(1)
  f.children[0].health.reject(new Error("exit"))
  await waiting.promise
  await service.stop()
  expect(f.retry).toEqual([1000])
  expect(f.stopped).toEqual([0])
})
