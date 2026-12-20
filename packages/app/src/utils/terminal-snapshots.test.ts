import { expect, test } from "bun:test"
import { createTerminalSnapshots } from "./terminal-snapshots"

const snapshot = { buffer: "history", cursor: 7, rows: 24, cols: 80, scrollY: 0 }

test("a fast remount waits only for its own snapshot and commits before resuming", async () => {
  const gate = Promise.withResolvers<typeof snapshot>()
  const commits: string[] = []
  const jobs = createTerminalSnapshots(
    () => true,
    (id) => commits.push(id),
  )
  const saving = jobs.save("a", () => gate.promise)
  const ready = jobs.pending("a")
  expect(ready).toBeDefined()
  expect(jobs.pending("b")).toBeUndefined()
  await jobs.save("b", async () => snapshot)
  expect(commits).toEqual(["b"])
  gate.resolve(snapshot)
  await ready
  expect(commits).toEqual(["b", "a"])
  expect(jobs.pending("a")).toBeUndefined()
  await saving
})

test("superseded and removed terminals cannot overwrite the latest snapshot", async () => {
  const commits: string[] = []
  let exists = true
  const jobs = createTerminalSnapshots(
    () => exists,
    (_, data) => commits.push(data.buffer),
  )
  const gate = Promise.withResolvers<typeof snapshot>()
  const first = jobs.save("a", () => gate.promise)
  await Promise.resolve()
  await jobs.save("a", async () => ({ ...snapshot, buffer: "latest" }))
  gate.resolve(snapshot)
  await first
  const removed = jobs.save("a", async () => snapshot)
  exists = false
  await removed
  expect(commits).toEqual(["latest"])
})

test("workspace cleanup aborts jobs and rejected reads leave no pending entry", async () => {
  const jobs = createTerminalSnapshots(
    () => true,
    () => {
      throw new Error("unexpected commit")
    },
  )
  const gate = Promise.withResolvers<void>()
  const saving = jobs.save("a", async (signal) => {
    await gate.promise
    expect(signal.aborted).toBe(true)
    return snapshot
  })
  await Promise.resolve()
  jobs.clear()
  gate.resolve()
  await saving
  await expect(
    jobs.save("a", async () => {
      throw new Error("read failed")
    }),
  ).rejects.toThrow("read failed")
  expect(jobs.pending("a")).toBeUndefined()
})
