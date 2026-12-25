import { expect, test } from "bun:test"
import { toolStatusGroupTone, toolStatusTone } from "./tool-status-icon"

test("maps individual tool states to the shared status tones", () => {
  expect(toolStatusTone("pending")).toBe("active")
  expect(toolStatusTone("running")).toBe("active")
  expect(toolStatusTone("completed")).toBe("done")
  expect(toolStatusTone("error")).toBe("error")
})

test("uses a neutral mixed tone when a completed group contains both success and failure", () => {
  expect(toolStatusGroupTone(["completed", "error"])).toBe("mixed")
  expect(toolStatusGroupTone(["error", "completed", "error"])).toBe("mixed")
})

test("keeps active work ahead of settled group outcomes", () => {
  expect(toolStatusGroupTone(["completed", "error", "running"])).toBe("active")
  expect(toolStatusGroupTone(["completed"], true)).toBe("active")
  expect(toolStatusGroupTone(["completed", "completed"])).toBe("done")
  expect(toolStatusGroupTone(["error", "error"])).toBe("error")
})
