import { expect, test } from "bun:test"
import { createReviewLoader } from "./review-loader"

test("switching sessions aborts the old read and ignores a late response", async () => {
  const pending = Promise.withResolvers<string>()
  const values: string[] = []
  const signals: AbortSignal[] = []
  const handlers = { apply: (value: string) => values.push(value), fail: () => values.push("error") }
  const old = createReviewLoader({
    ...handlers,
    read: (signal) => {
      signals.push(signal)
      return pending.promise
    },
  })
  const request = old.load()
  old.stop()
  expect(signals[0].aborted).toBe(true)
  const next = createReviewLoader({ ...handlers, read: async () => "new" })
  await next.load()
  pending.resolve("old")
  await request
  await old.load(true)
  expect(signals).toHaveLength(1)
  expect(values).toEqual(["new"])
})

test("polls skip busy reads and review events coalesce into one fresh read", async () => {
  const pending = Promise.withResolvers<number>()
  const values: number[] = []
  let calls = 0
  const loader = createReviewLoader({
    read: async () => (++calls === 1 ? pending.promise : calls),
    apply: (value) => values.push(value),
    fail: () => values.push(-1),
  })
  const request = loader.load()
  await Promise.all([loader.load(), loader.load(true), loader.load(true)])
  expect(calls).toBe(1)
  pending.resolve(1)
  await request
  expect(values).toEqual([2])
  expect(calls).toBe(2)
})

test("a failed request does not block recovery", async () => {
  const values: string[] = []
  const loader = createReviewLoader({
    read: async () => {
      if (!values.length) throw new Error("offline")
      return "online"
    },
    apply: (value) => values.push(value),
    fail: () => values.push("offline"),
  })
  await loader.load()
  await loader.load()
  expect(values).toEqual(["offline", "online"])
})
