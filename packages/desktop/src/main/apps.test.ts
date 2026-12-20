import { expect, test } from "bun:test"
import { createWslConverter } from "./apps"

test("limits concurrent WSL processes, shares duplicate paths and releases slots after failure", async () => {
  const gate = Promise.withResolvers<void>()
  let calls = 0
  let active = 0
  let peak = 0
  const convert = createWslConverter(async (args) => {
    const first = ++calls === 1
    peak = Math.max(peak, ++active)
    await gate.promise
    active--
    if (first) throw new Error("offline")
    return args.at(-1) + "\n"
  })
  const jobs = Array.from({ length: 40 }, (_, i) => convert(String(i), "linux"))
  expect(convert("0", "linux")).toBe(jobs[0]!)
  expect(calls).toBe(4)
  gate.resolve()
  const results = await Promise.allSettled(jobs)
  expect(results[0]?.status).toBe("rejected")
  expect(results.slice(1).every((result) => result.status === "fulfilled")).toBe(true)
  expect(peak).toBe(4)
  expect(await convert("0", "linux")).toBe("0")
  expect(calls).toBe(41)
})

test("passes home suffix as a separate argument and keeps conversion directions separate", async () => {
  const convert = createWslConverter(async (args) => JSON.stringify(args.slice(-2)))
  const path = "~/a b/$example"
  expect(await Promise.all([convert(path, "windows"), convert(path, "linux")])).toEqual([
    JSON.stringify(["-w", path.slice(1)]),
    JSON.stringify(["-u", path.slice(1)]),
  ])
})
