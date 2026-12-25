/**
 * 快速模式对照实验的分层与统计。
 *
 * 两组：standard（默认标准模式）与 fast（该会话切换为快速模式，`fastMode=true`）。
 * 沿用团队实验的三条硬规则：
 * 1. 结果不同就不比耗时与用量，只有 `both_pass` 才进入统计；
 * 2. 任一组 `unknown` 或缺组即 `indeterminate`，缺失指标不补零；
 * 3. 每个数字都带覆盖率，并在 `both_pass` 内部同时给出中位数与 P90。
 *
 * 这里只输出事实，不替人写「快速模式更快」之类的结论。
 */

export type Group = "standard" | "fast"
export type Verdict = "pass" | "fail" | "unknown"

export type Observation = {
  taskID: string
  group: Group
  verdict: Verdict
  /** 提供方权威回报的 token 总量；缺失 = 未知。 */
  tokens?: number
  /** 同上，成本。 */
  cost?: number
  /** 单调时钟的 派发→终态 区间；墙上时间戳的差不能冒充它。 */
  wallMs?: number
}

export type Layer = "both_pass" | "only_fast_pass" | "only_standard_pass" | "both_fail" | "indeterminate"

export type Metric = "wallMs" | "tokens" | "cost"

export type Coverage = { covered: number; total: number }

export type Distribution = { count: number; median: number; p90: number }

export type MetricStats = {
  standard: Distribution
  fast: Distribution
  /** fast − standard；负值表示数值更低（更少耗时/用量），不是「更好」的结论。 */
  deltaMedian: number
  deltaP90: number
}

export type Task = {
  taskID: string
  layer: Layer
}

export type Report = {
  tasks: Task[]
  layers: Record<Layer, string[]>
  /** 可比较样本数（`both_pass`）。 */
  comparable: number
  /** 每个指标在 `both_pass` 里的覆盖：两边都有回报才算覆盖。 */
  coverage: Record<Metric, Coverage>
  /** 只有出现成对回报的指标才有统计。 */
  stats: Partial<Record<Metric, MetricStats>>
  /** 没有可比较样本时必须明说：空表不能被读成「没有差异」。 */
  note?: string
}

const METRICS: Metric[] = ["wallMs", "tokens", "cost"]

/** 负的用量或耗时只可能是记录写错，静默当 0 会让报表说谎。 */
function value(taskID: string, observation: Observation, metric: Metric): number | undefined {
  const raw = observation[metric]
  if (raw === undefined) return undefined
  if (!Number.isFinite(raw) || raw < 0) throw new Error("实验记录不合法：" + taskID + " 的 " + metric + " = " + raw)
  return raw
}

function classify(taskID: string, groups: Map<Group, Observation>): Task {
  const standard = groups.get("standard")
  const fast = groups.get("fast")
  if (!standard || !fast) return { taskID, layer: "indeterminate" }
  if (standard.verdict === "unknown" || fast.verdict === "unknown") return { taskID, layer: "indeterminate" }

  const layer: Layer =
    standard.verdict === "pass" && fast.verdict === "pass"
      ? "both_pass"
      : fast.verdict === "pass"
        ? "only_fast_pass"
        : standard.verdict === "pass"
          ? "only_standard_pass"
          : "both_fail"
  return { taskID, layer }
}

function median(sorted: readonly number[]): number {
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

/** 最近秩法：P90 = 排序后第 ceil(0.9·n) 个值，不插值。 */
function p90(sorted: readonly number[]): number {
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.9) - 1)]!
}

function distribution(values: readonly number[]): Distribution {
  const sorted = [...values].sort((left, right) => left - right)
  return { count: sorted.length, median: median(sorted), p90: p90(sorted) }
}

/**
 * 汇总一批观测。
 *
 * 同一任务同一组出现两次是记录错误，直接抛错 —— 挑一个「算数」的写进报表，
 * 等于把数据问题变成结论问题。
 */
export function report(observations: readonly Observation[]): Report {
  const tasks = new Map<string, Map<Group, Observation>>()
  for (const observation of observations) {
    const groups = tasks.get(observation.taskID) ?? new Map<Group, Observation>()
    if (groups.has(observation.group))
      throw new Error("实验记录重复：" + observation.taskID + " 的 " + observation.group + " 组出现了两次")
    groups.set(observation.group, observation)
    tasks.set(observation.taskID, groups)
  }

  const rows = [...tasks.entries()].map(([taskID, groups]) => classify(taskID, groups))
  const layers: Record<Layer, string[]> = {
    both_pass: [],
    only_fast_pass: [],
    only_standard_pass: [],
    both_fail: [],
    indeterminate: [],
  }
  for (const row of rows) layers[row.layer].push(row.taskID)

  const comparable = rows.filter((row) => row.layer === "both_pass")
  const coverage: Record<Metric, Coverage> = {
    wallMs: { covered: 0, total: comparable.length },
    tokens: { covered: 0, total: comparable.length },
    cost: { covered: 0, total: comparable.length },
  }
  const stats: Partial<Record<Metric, MetricStats>> = {}
  for (const metric of METRICS) {
    const standardValues: number[] = []
    const fastValues: number[] = []
    for (const row of comparable) {
      const groups = tasks.get(row.taskID)!
      const standardObservation = groups.get("standard")!
      const fastObservation = groups.get("fast")!
      const standardValue = value(row.taskID, standardObservation, metric)
      const fastValue = value(row.taskID, fastObservation, metric)
      if (standardValue === undefined || fastValue === undefined) continue
      standardValues.push(standardValue)
      fastValues.push(fastValue)
      coverage[metric].covered += 1
    }
    if (standardValues.length === 0) continue
    const standard = distribution(standardValues)
    const fast = distribution(fastValues)
    stats[metric] = {
      standard,
      fast,
      deltaMedian: fast.median - standard.median,
      deltaP90: fast.p90 - standard.p90,
    }
  }

  return {
    tasks: rows,
    layers,
    comparable: comparable.length,
    coverage,
    stats,
    ...(comparable.length === 0 ? { note: "没有 both_pass 的样本：结果不可比，不发布耗时与用量统计。" } : {}),
  }
}
