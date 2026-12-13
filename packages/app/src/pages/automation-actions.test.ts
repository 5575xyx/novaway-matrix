import { expect, test } from "bun:test"
import { automationRunStatus, createAutomationActions } from "./automation-actions"

test("conflicting actions share a synchronous lock until refresh completes", async () => {
  const actions = createAutomationActions()
  const refresh = Promise.withResolvers<void>()
  const calls: string[] = []
  const first = actions.run("one", async () => {
    calls.push("run")
    await refresh.promise
  })
  await actions.run("one", async () => {
    calls.push("delete")
  })
  await actions.run("two", async () => {
    calls.push("toggle")
  })
  expect(calls).toEqual(["run", "toggle"])
  expect(actions.busy("one")).toBe(true)
  refresh.resolve()
  await first
  expect(actions.busy("one")).toBe(false)
})

test("failed automation actions release locks and do not retry", async () => {
  const actions = createAutomationActions()
  let calls = 0
  await expect(
    actions.run("task", async () => {
      calls++
      throw new Error("offline")
    }),
  ).rejects.toThrow("offline")
  expect(calls).toBe(1)
  expect(actions.busy("task")).toBe(false)
})

test("HTTP success alone does not indicate that an automation ran", () => {
  expect(() => automationRunStatus(undefined, "missing")).toThrow("missing")
  expect(() => automationRunStatus({ status: "error", error: "failed" }, "missing")).toThrow("failed")
  expect(automationRunStatus({ status: "running" }, "missing")).toBe("running")
  expect(automationRunStatus({ status: "completed" }, "missing")).toBe("completed")
})
