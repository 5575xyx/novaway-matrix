import { describe, expect, it } from "bun:test"
import {
  report,
  type Group,
  type Observation,
  type Verdict,
} from "@/session/fast-mode-experiment"

const row = (taskID: string, group: Group, verdict: Verdict, extra: Partial<Observation> = {}): Observation => ({
  taskID,
  group,
  verdict,
  ...extra,
})

describe("fast mode experiment report", () => {
  it("classifies the five layers and never lets unknown count as either verdict", () => {
    const result = report([
      row("t1", "standard", "pass"),
      row("t1", "fast", "pass"),
      row("t2", "standard", "fail"),
      row("t2", "fast", "pass"),
      row("t3", "standard", "pass"),
      row("t3", "fast", "fail"),
      row("t4", "standard", "fail"),
      row("t4", "fast", "fail"),
      row("t5", "standard", "pass"),
      row("t5", "fast", "unknown"),
      row("t6", "standard", "pass"),
    ])

    expect(result.layers).toEqual({
      both_pass: ["t1"],
      only_fast_pass: ["t2"],
      only_standard_pass: ["t3"],
      both_fail: ["t4"],
      indeterminate: ["t5", "t6"],
    })
    expect(result.comparable).toBe(1)
  })

  it("computes median and nearest-rank P90 only from both_pass pairs and reports coverage", () => {
    const observations = [
      // 四对可比较样本，便于验证偶数中位数与 P90 最近秩。
      row("a", "standard", "pass", { wallMs: 100, tokens: 1000 }),
      row("a", "fast", "pass", { wallMs: 80, tokens: 900 }),
      row("b", "standard", "pass", { wallMs: 200, tokens: 2000 }),
      row("b", "fast", "pass", { wallMs: 150, tokens: 1500 }),
      row("c", "standard", "pass", { wallMs: 300, tokens: 3000 }),
      row("c", "fast", "pass", { wallMs: 250, tokens: 2400 }),
      row("d", "standard", "pass", { wallMs: 400 }),
      row("d", "fast", "pass", { wallMs: 300 }),
      // 结果不同：即使带耗时也不进入统计。
      row("e", "standard", "fail", { wallMs: 1, tokens: 1 }),
      row("e", "fast", "pass", { wallMs: 999, tokens: 999 }),
    ]
    const result = report(observations)

    expect(result.comparable).toBe(4)
    expect(result.coverage.wallMs).toEqual({ covered: 4, total: 4 })
    // tokens 只有 a/b/c 三对两边的回报：d 缺 fast，不补零。
    expect(result.coverage.tokens).toEqual({ covered: 3, total: 4 })
    expect(result.coverage.cost).toEqual({ covered: 0, total: 4 })
    expect(result.stats.cost).toBeUndefined()

    const wall = result.stats.wallMs!
    expect(wall.standard).toEqual({ count: 4, median: 250, p90: 400 })
    expect(wall.fast).toEqual({ count: 4, median: 200, p90: 300 })
    expect(wall.deltaMedian).toBe(-50)
    expect(wall.deltaP90).toBe(-100)

    const tokens = result.stats.tokens!
    expect(tokens.standard).toEqual({ count: 3, median: 2000, p90: 3000 })
    expect(tokens.fast).toEqual({ count: 3, median: 1500, p90: 2400 })
  })

  it("says plainly that nothing is comparable instead of printing empty statistics", () => {
    const result = report([row("x", "standard", "fail"), row("x", "fast", "pass")])
    expect(result.comparable).toBe(0)
    expect(result.note).toContain("没有 both_pass")
    expect(result.stats).toEqual({})
    expect(result.coverage.wallMs).toEqual({ covered: 0, total: 0 })
  })

  it("refuses malformed records instead of picking one and moving on", () => {
    expect(() => report([row("dup", "fast", "pass"), row("dup", "fast", "fail")])).toThrow(/重复/)
    expect(() =>
      report([
        row("bad", "standard", "pass", { wallMs: 1 }),
        row("bad", "fast", "pass", { wallMs: -1 }),
      ]),
    ).toThrow(/不合法/)
    expect(() =>
      report([
        row("nan", "standard", "pass", { tokens: 1 }),
        row("nan", "fast", "pass", { tokens: Number.NaN }),
      ]),
    ).toThrow(/不合法/)
  })
})
