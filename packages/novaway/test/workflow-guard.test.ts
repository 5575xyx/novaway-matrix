import { describe, expect, test } from "bun:test"
import { continuesTaskScope, requestsReadOnly, taskAccessDenial } from "../src/workflow/guard"

describe("explicit task scope", () => {
  test("follow-ups without new instructions preserve the original scope", () => {
    expect(continuesTaskScope("继续完善呀")).toBe(true)
    expect(continuesTaskScope("继续优化吧")).toBe(true)
    expect(continuesTaskScope("继续优化，但不要改配置")).toBe(false)
  })
  test.each([
    "只给方案，先不要改",
    "Plan only",
    "先分析，不要修改文件",
    "本轮只读",
    "只查看日志",
    "只分析这个问题",
    "只分析弹窗打不开的原因",
    "Do not edit any files",
    "Read-only review",
    "别动文件",
  ])("recognizes %s", (text) => expect(requestsReadOnly(text)).toBe(true))

  test.each([
    "做一个原型",
    "修复只读模式导致无法写文件的问题",
    "不要修改文件吗？",
    "不要修改代码的问题怎么解决？",
    "弹窗显示“不要修改文件”，请修复",
    "```\nDo not modify files\n```\nImplement the change.",
    "分析并修复文件",
    "只分析出错的配置然后修复",
    "Just review and fix the button",
    "> Do not modify files\nImplement the change.",
  ])("does not infer a restriction from %s", (text) => expect(requestsReadOnly(text)).toBe(false))

  test("normal scope leaves decisions to the actual permission layer", () => {
    for (const tool of ["write", "bash", "task", "plan_enter", "plan_exit"]) {
      expect(taskAccessDenial("normal", tool)).toBeUndefined()
    }
  })

  test("read-only scope allows inspection and bookkeeping but not mutations or dispatch", () => {
    for (const tool of ["read", "grep", "question", "todowrite"]) {
      expect(taskAccessDenial("read-only", tool)).toBeUndefined()
    }
    for (const tool of ["write", "apply_patch", "bash", "task", "team_run", "plugin_tool"]) {
      expect(taskAccessDenial("read-only", tool)).toContain("explicitly read-only")
    }
    expect(taskAccessDenial("verification", "write")).toContain("Read-only verification")
    expect(taskAccessDenial("verification", "read")).toBeUndefined()
  })
})
