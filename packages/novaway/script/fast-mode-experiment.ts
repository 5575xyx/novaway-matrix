#!/usr/bin/env bun
/**
 * 快速模式对照实验汇总：`bun run experiment:fast <records.jsonl>`
 *
 * 输入：每行一条观测 `{ taskID, group, verdict, wallMs?, tokens?, cost? }`，
 * group 为 standard（默认标准模式）或 fast（该会话切换为快速模式，`fastMode=true`）。
 *
 * 输出：分层表 + **只在 both_pass 里**算的中位数 / P90（fast 相对 standard），
 * 以及每个指标的覆盖率。脚本不写「更快」之类的结论，解释由人负责。
 *
 * 记录错误（同一任务同一组出现两次、负的耗时、未知组别）直接以非 0 退出。
 */

import { readFileSync } from "node:fs"
import { report, type Group, type Metric, type Observation, type Verdict } from "../src/session/fast-mode-experiment"

const file = process.argv[2]
if (!file) {
  console.error("用法：bun run experiment:fast <records.jsonl>")
  process.exit(2)
}

const GROUPS: Group[] = ["standard", "fast"]
const VERDICTS: Verdict[] = ["pass", "fail", "unknown"]
const METRICS: Metric[] = ["wallMs", "tokens", "cost"]

const observations: Observation[] = readFileSync(file, "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter(Boolean)
  .map((line, index) => {
    const where = "第 " + (index + 1) + " 行"
    let value: unknown
    try {
      value = JSON.parse(line)
    } catch {
      throw new Error(where + " 不是合法 JSON")
    }
    const record = value as Partial<Observation>
    if (typeof record.taskID !== "string" || !record.taskID) throw new Error(where + " 缺少 taskID")
    if (!GROUPS.includes(record.group as Group)) throw new Error(where + " 的 group 必须是 standard / fast")
    if (!VERDICTS.includes(record.verdict as Verdict))
      throw new Error(where + " 的 verdict 必须是 pass / fail / unknown")
    return record as Observation
  })

const result = report(observations)

const number = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(3))
const signed = (value: number) => (value > 0 ? "+" : "") + number(value)

console.log("快速模式对照：" + result.tasks.length + " 个任务，可比较 " + result.comparable + " 个")
console.log("")
for (const layer of ["both_pass", "only_fast_pass", "only_standard_pass", "both_fail", "indeterminate"] as const) {
  const ids = result.layers[layer]
  console.log(layer.padEnd(20) + " " + (ids.length ? ids.join(", ") : "—"))
}
console.log("")

for (const metric of METRICS) {
  const stats = result.stats[metric]
  const coverage = result.coverage[metric]
  const label = metric + "（覆盖 " + coverage.covered + "/" + coverage.total + "）"
  if (!stats) {
    console.log(label.padEnd(28) + " 无可比较回报")
    continue
  }
  console.log(
    label.padEnd(28) +
      " standard 中位数 " +
      number(stats.standard.median) +
      " / P90 " +
      number(stats.standard.p90) +
      "  fast 中位数 " +
      number(stats.fast.median) +
      " / P90 " +
      number(stats.fast.p90) +
      "  Δ中位数 " +
      signed(stats.deltaMedian) +
      " / ΔP90 " +
      signed(stats.deltaP90),
  )
}
if (result.note) console.log(result.note)
