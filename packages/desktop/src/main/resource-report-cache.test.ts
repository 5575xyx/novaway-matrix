import { expect, test } from "bun:test"
import { createResourceReportCache } from "./resource-report-cache"

test("scans lazily, joins concurrent requests, and refreshes after TTL or on demand", async () => {
  let calls = 0
  let clock = 0
  const reports = createResourceReportCache(
    async () => ++calls,
    30,
    () => clock,
  )
  expect(calls).toBe(0)
  const first = reports.get()
  expect(reports.get(true)).toBe(first)
  expect(await first).toBe(1)
  expect(await reports.get()).toBe(1)
  clock = 30
  expect(await reports.get()).toBe(2)
  expect(await reports.get(true)).toBe(3)
})

test("cleanup waits for a scan and new reads wait for cleanup instead of returning stale data", async () => {
  const gate = Promise.withResolvers<void>()
  let count = 2
  const reports = createResourceReportCache(async () => {
    await gate.promise
    return count
  })
  const before = reports.get()
  expect(reports.busy()).toBe(true)
  const cleanup = reports.mutate(async () => {
    count = 1
  })
  const after = reports.get()
  expect(after).not.toBe(before)
  expect(count).toBe(2)
  gate.resolve()
  expect(await before).toBe(2)
  await cleanup
  expect(await after).toBe(1)
  expect(await reports.get()).toBe(1)
  expect(reports.busy()).toBe(false)
})

test("a failed scan does not prevent retry or cleanup", async () => {
  let fail = true
  const reports = createResourceReportCache(async () => {
    if (fail) throw new Error("could not scan")
    return 1
  })
  await expect(reports.get()).rejects.toThrow("could not scan")
  await reports.mutate(async () => {
    fail = false
  })
  expect(await reports.get()).toBe(1)
})
