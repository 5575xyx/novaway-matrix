import { expect, test } from "bun:test"
import { captureSessionStatusSnapshot, markSessionStatusEvent } from "./session-status-snapshot"

test("both targeted and workspace snapshots preserve task events received while requests were pending", () => {
  const owner = {}
  const workspace = captureSessionStatusSnapshot(owner)
  const targeted = captureSessionStatusSnapshot(owner)
  markSessionStatusEvent(owner, "active")
  expect(targeted.changed("active")).toBe(true)
  expect(targeted.changed("unrelated")).toBe(false)
  expect(workspace.merge({ active: { type: "idle" } }, { active: { type: "busy" }, other: { type: "busy" } })).toEqual({
    active: { type: "idle" },
    other: { type: "busy" },
  })
  const next = captureSessionStatusSnapshot(owner)
  expect(next.changed("active")).toBe(false)
  expect(next.merge({ active: { type: "idle" } }, {})).toEqual({})
})

test("snapshot history belongs only to the pending request and is released independently", () => {
  const owner = {}
  const first = captureSessionStatusSnapshot(owner)
  markSessionStatusEvent(owner, "before")
  const second = captureSessionStatusSnapshot(owner)
  first.dispose()
  markSessionStatusEvent(owner, "after")
  expect(first.changed("before")).toBeFalse()
  expect(first.changed("after")).toBeFalse()
  expect(second.changed("before")).toBeFalse()
  expect(second.merge({}, { after: { type: "busy" } })).toEqual({})
  second.dispose()
  const third = captureSessionStatusSnapshot(owner)
  second.dispose()
  markSessionStatusEvent(owner, "new")
  expect(third.changed("new")).toBeTrue()
  third.dispose()
})
