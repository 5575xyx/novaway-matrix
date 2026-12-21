import { describe, expect, test } from "bun:test"
import { continuesTaskScope, isInquiry, progressInquiry, refinesTaskScope, requestsReadOnly, taskAccessDenial } from "../src/workflow/guard"

describe("explicit task scope", () => {
  test("only standalone progress questions pause execution", () => {
    for (const text of ["现在进度怎么样？", "请汇报一下当前进度", "还有哪些没完成", "What is the current status?",
      "目前进展如何？", "现在完成了多少", "做完了吗？", "还剩多少工作？"]) {
      expect(progressInquiry(text)).toBe(true)
      expect(continuesTaskScope(text)).toBe(true)
    }
    for (const text of ["当前进度如何？然后继续修复", "做完了吗？没做完继续", "实现进度条", "如何查询进度？", "修复‘进度怎么样’按钮"])
      expect(progressInquiry(text)).toBe(false)
  })
  test("new constraints preserve prior scope but require fresh verification", () => {
    for (const text of ["再把右侧面板调整一下", "继续优化，但不要改配置", "另外还要支持 Windows", "Also add tests"]) {
      expect(refinesTaskScope(text)).toBe(true)
      expect(continuesTaskScope(text)).toBe(false)
    }
    for (const text of ["全部做完再告诉我", "继续把剩下的做完", "finish the remaining work"]) {
      expect(continuesTaskScope(text)).toBe(true)
      expect(refinesTaskScope(text)).toBe(true)
    }
    for (const text of ["换个任务，再把右侧面板调整一下", "另一个任务", "New task: also add tests"]) {
      expect(refinesTaskScope(text)).toBe(false)
    }
  })
  test("distinguishes task refinements, questions and new actions", () => {
    expect(refinesTaskScope("不能写死，要适配其他协议")).toBe(true)
    expect(refinesTaskScope("继续")).toBe(true)
    expect(refinesTaskScope("另一个任务，修改主题")).toBe(false)
    expect(isInquiry("目前我们支持哪些协议？")).toBe(true)
    expect(isInquiry("如何配置 API？然后帮我修改")).toBe(false)
    expect(isInquiry("What protocols are supported?")).toBe(true)
  })
  test("follow-ups without new instructions preserve the original scope", () => {
    for (const text of [
      "那就继续优化",
      "可以，那现在就按照这样来继续优化吧",
      "按照你觉得最好的方案和建议来继续进行优化改进,直到完成为止",
      "好的，按之前的方案继续执行",
      "按照前面的改进建议继续改进吧",
      "按照你觉得最好的方案来继续进行改进优化，直到全部完成为止",
    ]) expect(continuesTaskScope(text)).toBe(true)
    for (const text of [
      "那就继续优化支付流程",
      "按照这个方案继续优化，但不要更改接口",
      "可以，那现在就按照这样来继续优化吗？",
      "按你的建议开始实现",
      "按照前面的改进建议继续改进，但不要发布",
    ]) expect(continuesTaskScope(text)).toBe(false)
    expect(continuesTaskScope("继续完善呀")).toBe(true)
    expect(continuesTaskScope("继续，优先修复上次失败的测试")).toBe(true)
    expect(continuesTaskScope("继续，先排查未通过的测试")).toBe(true)
    expect(continuesTaskScope("继续，先处理失败的测试，但不要改代码")).toBe(false)
    expect(continuesTaskScope("继续，先处理失败的测试吗？")).toBe(false)
    expect(continuesTaskScope("继续优化吧")).toBe(true)
    expect(continuesTaskScope("继续优化，但不要改配置")).toBe(false)
  })
  test.each([
    "只给方案，先不要改",
    "只列出待办清单",
    "帮我列出步骤，先不要执行",
    "Just create a checklist",
    "List the steps. Do not execute them yet.",
    "Plan only",
    "先分析，不要修改文件",
    "继续，但先不要修改文件",
    "按这6点继续，不过只分析",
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
    "列出待办清单然后执行",
    "只列出待办清单吗？",
    "修复“不要执行”提示",
    "Create a checklist and execute it",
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
