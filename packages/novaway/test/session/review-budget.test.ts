import { expect, test } from "bun:test"
import type { MessageV2 } from "../../src/session/message-v2"
import { reviewBudget, reviewInstruction } from "../../src/session/review-budget"

const base = { scope: "修改按钮颜色", history: [], elapsedMs: 0, team: false, step: 1 }
function round(output: string, text = "", exit = 0) {
  const parts = [
    { type: "text", text },
    { type: "tool", tool: "bash", state: { status: "completed", output, metadata: { exit } } },
  ] as MessageV2.Part[]
  return { info: { role: "assistant" as const }, parts }
}

test("verification effort follows risk and real acceptance items, excluding team claims", () => {
  const budget = (scope: string) => reviewBudget({ ...base, scope }).seconds
  expect(["修改颜色", "fix bug", "小游戏", "a.ts b.ts c.ts", "重构", "数据迁移"].map(budget))
    .toEqual([15, 30, 90, 180, 480, 540])
  const items = ["one", "two", "three"].map((text, i) => ({ id: "C" + (i + 1) + "-0123456789ab", text }))
  expect(budget("verify\nAcceptance list for this review. data\n" + JSON.stringify(items) + "\n截图")).toBe(180)
  expect(budget("【验收】颜色\n【交付方自述】数据迁移")).toBe(15)
  expect(reviewBudget({ ...base, team: true }).limit).toBe(3)
  expect(reviewBudget({ ...base, scope: "数据迁移", team: true }).limit).toBe(20)
})

test("model can adjust both dimensions after evidence, within scope and configured caps", () => {
  const request = "REVIEW_BUDGET: 60s 9 rounds"
  const first = round("button is green", request)
  expect(reviewBudget({ ...base, history: [first], elapsedMs: 20_000 }))
    .toMatchObject({ seconds: 60, limit: 9, remaining: 40, done: false })
  const history = [first, round("checked hover", "REVIEW_BUDGET: 999s 99 rounds")]
  expect(reviewBudget({ ...base, history })).toMatchObject({ seconds: 90, limit: 13 })
  expect(reviewBudget({ ...base, history, maxSteps: 3 })).toMatchObject({ done: true, limit: 3 })
  expect(reviewBudget({ ...base, history: [first, round("done", "REVIEW_BUDGET: 10s 3 rounds")] }).done).toBe(true)
  expect(reviewBudget({ ...base, history: [round(request)] }).seconds).toBe(15)
  expect(reviewBudget({ ...base, history: [round("failed", request, 1)] }).seconds).toBe(15)
})

test("progress grants one bounded extension while repeated or failed work ends inspection", () => {
  const history = ["a", "b", "c"].map((line) => round(line))
  expect(reviewBudget({ ...base, history })).toMatchObject({ seconds: 20, limit: 6, done: false })
  expect(reviewBudget({ ...base, history: [...history, round("d"), round("e")] })).toMatchObject({ done: true, limit: 6 })
  const repeated = round("a", "REVIEW_BUDGET: 500s 30 rounds")
  const plan = reviewBudget({ ...base, scope: "migration", history: [round("a"), repeated, repeated, repeated] })
  expect(plan).toMatchObject({ stalled: 3, done: true, seconds: 540 })
  expect(reviewInstruction(plan, true)).toContain("unverified")
  expect(reviewInstruction(plan, false)).toContain("PARTIAL")
  expect(reviewBudget({ ...base, elapsedMs: 15_000 }).done).toBe(true)
})
