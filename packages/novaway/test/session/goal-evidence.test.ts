import { expect, test } from "bun:test"
import { goalEvidence } from "../../src/session/goal-evidence"

test("large tool logs retain the user request, summary and final test outcome", () => {
  const text = goalEvidence({
    request: "Keep the original layout.\nAlso check keyboard navigation.",
    summary: "The patch was applied.",
    tools: [
      { tool: "read", status: "completed", output: "old contents" },
      { tool: "bash", status: "completed", output: "Running tests\n" + "x".repeat(90_000) + "\n1 failed" },
    ],
  })
  expect(text.length).toBeLessThanOrEqual(48_000)
  expect(text).toContain("Keep the original layout.")
  expect(text).toContain("Also check keyboard navigation.")
  expect(text).toContain("The patch was applied.")
  expect(text).toContain("较早的工具记录已省略")
  expect(text).toContain("工具 bash: 状态 completed; 输出: Running tests")
  expect(text).toContain("中间内容已截断")
  expect(text.endsWith("1 failed")).toBe(true)
})

test("oversized requests retain both the initial task and its latest revision", () => {
  const text = goalEvidence({
    request: "Original" + "x".repeat(60_000) + "Latest constraint",
    summary: "y".repeat(90_000) + "Review pending",
    tools: Array.from({ length: 2000 }, (_, i) => ({ tool: "check-" + i, status: "error" })),
  })
  expect(text.length).toBeLessThanOrEqual(48_000)
  expect(text).toContain("Original")
  expect(text).toContain("Latest constraint")
  expect(text).toContain("Review pending")
  expect(text.endsWith("工具 check-1999: 状态 error")).toBe(true)
})

test("short evidence remains intact and chronological", () => {
  expect(goalEvidence({
    request: "Fix it",
    summary: "Done",
    tools: [{ tool: "edit", status: "completed" }, { tool: "test", status: "completed", output: "passed" }],
  })).toBe("用户请求: Fix it\n助手本轮总结: Done\n工具 edit: 状态 completed\n工具 test: 状态 completed; 输出: passed")
})
