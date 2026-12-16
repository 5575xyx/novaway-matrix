import { expect, test } from "bun:test"
import { revertPreview } from "./revert-preview"

test("a later safe entry cannot hide a conflicting path alias", () => {
  const state = revertPreview("C:/project/", [
    { file: "C:\\project\\file.txt", conflict: true },
    { file: "file.txt", conflict: false },
    { file: "other.txt", conflict: false },
  ])
  expect([...state.affected]).toEqual(["file.txt", "other.txt"])
  expect([...state.conflicts]).toEqual(["file.txt"])
  expect(state.blocked).toBe(true)
})

test("only confirmed paths or a conversation-only revert can proceed", () => {
  expect(revertPreview("/work", []).blocked).toBe(false)
  expect(revertPreview("/work", [{ file: "a" }]).blocked).toBe(true)
  expect(revertPreview("/work", [{ file: "a", conflict: "false" }]).blocked).toBe(true)
  expect(revertPreview("/work", [{ file: "a", conflict: false }]).blocked).toBe(false)
})
