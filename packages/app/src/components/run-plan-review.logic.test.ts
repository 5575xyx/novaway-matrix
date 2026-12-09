import { describe, expect, test } from "bun:test"
import { runBudgetIsLimited } from "./run-plan-review.logic"

describe("run plan token budget", () => {
  test("treats absent and zero token caps as unlimited", () => {
    expect(runBudgetIsLimited(undefined)).toBe(false)
    expect(runBudgetIsLimited(0)).toBe(false)
    expect(runBudgetIsLimited("0")).toBe(false)
  })

  test("shows a cap only for a positive configured token budget", () => {
    expect(runBudgetIsLimited(1)).toBe(true)
    expect(runBudgetIsLimited(200_000)).toBe(true)
    expect(runBudgetIsLimited("12000")).toBe(true)
  })
})
