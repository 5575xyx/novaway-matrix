import { describe, expect, test } from "bun:test"
import { checkTool } from "../../src/workflow/guard"
import { canStartDirectImplementation, classify, initialPhase, needsApprovedExecutionHandoff, requestsDirectImplementation } from "../../src/workflow/policy"

describe("workflow policy classifier", () => {
  test("routes mechanical edits to L0 with one-question budget", () => {
    expect(classify("fix the typo in the README")).toEqual({ route: "l0", questionBudget: 1 })
  })

  test("routes ordinary bug fixes to L1", () => {
    expect(classify("修复登录按钮点击后没有反应的 bug")).toEqual({ route: "l1", questionBudget: 1 })
  })

  test("routes module and integration work to L2", () => {
    expect(classify("implement a new API integration module")).toEqual({ route: "l2", questionBudget: 6 })
  })

  test("routes architecture and migration work upward", () => {
    expect(classify("重构架构并执行数据库迁移")).toEqual({ route: "l3", questionBudget: 8 })
  })

  test("routes security and production incidents to L4", () => {
    expect(classify("perform a security audit for the production incident")).toEqual({ route: "l4", questionBudget: 8 })
  })

  test("keeps non-coding requests out of the coding ladder", () => {
    expect(classify("写一份产品 PRD 和运营方案")).toEqual({ route: "non-coding", questionBudget: 8 })
  })
})

describe("approved workflow execution", () => {
  test("approval allows the first write without requiring a read first", () => {
    const tool = { id: "write" }
    expect(checkTool(initialPhase("l0"), tool).allowed).toBe(false)
    expect(checkTool(initialPhase("l0", true), tool).allowed).toBe(true)
  })

  test("a replayed approval does not rewind verification or delivery", () => {
    expect(needsApprovedExecutionHandoff("grill-me")).toBe(true)
    expect(needsApprovedExecutionHandoff("verification")).toBe(false)
    expect(needsApprovedExecutionHandoff("delivery")).toBe(false)
  })
})

describe("direct implementation intent", () => {
  test.each(["开始写代码", "需求确认了，开始写代码", "直接开始实施", "Start coding!"])("accepts %s", (text) => {
    expect(requestsDirectImplementation(text)).toBe(true)
  })

  test.each(["先别开始写代码", "可以开始写代码吗？", "讨论完再开始写代码", "引用：开始写代码"])(
    "rejects %s",
    (text) => expect(requestsDirectImplementation(text)).toBe(false),
  )
})

describe("clarification handoff", () => {
  const text = "行，按刚才说的，把登录页改了吧"

  test("a natural user instruction allows the first edit after clarification", () => {
    const approved = canStartDirectImplementation({ phase: "grill-me", newUserTurn: true, text })
    expect(approved).toBe(true)
    expect(checkTool(initialPhase("l1", approved), { id: "edit" }).allowed).toBe(true)
  })

  test("does not treat a replay or formal planning as direct execution", () => {
    expect(canStartDirectImplementation({ phase: "grill-me", newUserTurn: false, text })).toBe(false)
    expect(canStartDirectImplementation({ phase: "plan", newUserTurn: true, text })).toBe(false)
    expect(canStartDirectImplementation({ phase: "verification", newUserTurn: true, text })).toBe(false)
  })

  test("ordinary edits can start without a preliminary read, but initial architecture work retains its gate", () => {
    expect(canStartDirectImplementation({ newUserTurn: true, text: "修复登录按钮点击无响应" })).toBe(true)
    expect(canStartDirectImplementation({ newUserTurn: true, text: "重构核心架构" })).toBe(false)
  })

  test.each(["行，按刚才说的，先别把登录页改了", "如果要做，把登录页改了吧", "“把登录页改了吧”", "更新之前怎么验证"])(
    "does not promote on %s",
    (text) => expect(canStartDirectImplementation({ phase: "grill-me", newUserTurn: true, text })).toBe(false),
  )
})
