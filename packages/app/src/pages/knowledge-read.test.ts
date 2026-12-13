import { expect, test } from "bun:test"
import { knowledgeRead } from "./knowledge-read"

test("switching collections A-B-A rejects a late first A response even if transport ignores abort", async () => {
  const channel = knowledgeRead()
  const first = Promise.withResolvers<string>()
  const second = Promise.withResolvers<string>()
  const received: string[] = []
  const signals: AbortSignal[] = []
  const apply = (value: string) => received.push(value)
  const a = channel.run((signal) => {
    signals.push(signal)
    return first.promise
  }, apply)
  const b = channel.run((signal) => {
    signals.push(signal)
    return second.promise
  }, apply)
  expect(signals[0].aborted).toBeTrue()
  first.resolve("old A")
  await a
  expect(channel.pending()).toBeTrue()
  await channel.run(async () => "new A", apply)
  second.reject(new Error("old B"))
  await b
  expect(received).toEqual(["new A"])
  expect(channel.failed()).toBeFalse()
  expect(channel.pending()).toBeFalse()
})

test("failed knowledge reads preserve data and can retry once without replaying a mutation", async () => {
  const channel = knowledgeRead()
  let attempts = 0
  let value = "cached"
  await channel.run(
    async () => {
      if (++attempts === 1) throw new Error("offline")
      return "fresh"
    },
    (data) => {
      value = data
    },
  )
  expect(channel.failed()).toBeTrue()
  expect(value).toBe("cached")
  await channel.retry()
  await channel.retry()
  expect(attempts).toBe(2)
  expect(value).toBe("fresh")
  expect(channel.failed()).toBeFalse()
})

test("reset clears obsolete retries and disposal prevents future and late writes", async () => {
  const channel = knowledgeRead()
  let calls = 0
  await channel.run(
    async () => {
      calls++
      throw new Error("offline")
    },
    () => calls++,
  )
  channel.reset()
  await channel.retry()
  const result = Promise.withResolvers<string>()
  const pending = channel.run(
    () => result.promise,
    () => calls++,
  )
  channel.dispose()
  result.resolve("late")
  await pending
  await channel.run(
    async () => calls++,
    () => calls++,
  )
  expect(calls).toBe(1)
  expect(channel.pending()).toBeFalse()
  expect(channel.failed()).toBeFalse()
})
