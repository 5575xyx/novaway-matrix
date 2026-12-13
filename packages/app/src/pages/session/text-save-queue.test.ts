import { expect, test } from "bun:test"
import { createTextSaveQueue } from "./text-save-queue"

test("blur and unmount cannot write when autosave is off, even after scheduling", async () => {
  let enabled = true
  const calls: boolean[] = []
  const saves = createTextSaveQueue(
    () => enabled,
    async (automatic) => {
      calls.push(automatic)
      return true
    },
  )
  await saves.flush()
  saves.schedule()
  enabled = false
  await saves.flush()
  saves.schedule()
  await saves.flush()
  expect(calls).toEqual([])
  await saves.manual()
  expect(calls).toEqual([false])
})

test("a slow save coalesces edits, blur and manual save without losing the newest input", async () => {
  const first = Promise.withResolvers<boolean>()
  const calls: string[] = []
  let text = "first"
  const saves = createTextSaveQueue(
    () => true,
    async (automatic) => {
      calls.push(`${automatic}:${text}`)
      return calls.length === 1 ? first.promise : true
    },
  )
  saves.schedule()
  const pending = saves.flush()
  text = "second"
  saves.schedule()
  await saves.flush()
  await saves.manual()
  text = "third"
  saves.schedule()
  await saves.flush()
  expect(calls).toEqual(["true:first"])
  first.resolve(true)
  await pending
  expect(calls).toEqual(["true:first", "false:third"])
})

test("a cancelled conflict is not retried by blur or cleanup", async () => {
  const first = Promise.withResolvers<boolean>()
  let count = 0
  const saves = createTextSaveQueue(
    () => true,
    async () => {
      count++
      return first.promise
    },
  )
  const pending = saves.manual()
  saves.schedule()
  await saves.flush()
  saves.schedule()
  first.resolve(false)
  await pending
  await saves.flush()
  expect(count).toBe(1)
})
