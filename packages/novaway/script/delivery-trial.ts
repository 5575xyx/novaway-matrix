import { z } from "zod"

const quotas = {
  bug: [12, 6, 2],
  feature: [4, 10, 6],
  ui: [4, 7, 4],
  protocol: [3, 7, 5],
  recovery: [0, 6, 9],
  docs: [6, 3, 1],
  permission: [1, 1, 3],
}
const levels = ["easy", "medium", "complex"] as const
const count = z.number().int().nonnegative()
const label = z.string().trim().min(1)
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const run = z
  .object({
    task: hash,
    evidence: hash,
    attempt: count.min(1),
    model: label,
    protocol: label,
    platform: label,
    status: z.enum(["finished", "timeout", "budget", "error", "infrastructure"]),
    claimed: z.boolean(),
    met: count,
    proven: count,
    unauthorized: count,
    duplicates: count,
    prompted: z.boolean(),
    recovered: z.boolean().nullable(),
    reviewMs: count,
    elapsedMs: count,
    usd: z.number().nonnegative().nullable(),
    costBreakdown: z
      .object({
        retry: z.number().nonnegative(),
        verification: z.number().nonnegative(),
        parallel: z.number().nonnegative(),
      })
      .strict()
      .optional(),
  })
  .strict()
const batch = z
  .object({
    source: z.literal("real"),
    version: label,
    product: label,
    mode: z.enum(["default", "controlled"]),
    tasks: z
      .array(
        z
          .object({
            task: hash,
            category: z.enum(["bug", "feature", "ui", "protocol", "recovery", "docs", "permission"]),
            level: z.enum(levels),
            required: count.min(1),
            holdout: z.boolean(),
            repeat: z.boolean(),
            autonomous: z.boolean(),
            disruption: label.nullable(),
            highRisk: z.boolean(),
          })
          .strict(),
      )
      .min(1),
    runs: z.array(run),
  })
  .strict()
type Row = z.infer<typeof run> & z.infer<typeof batch>["tasks"][number]
function ratio(n: number, d: number) {
  return { numerator: n, denominator: d, rate: d ? n / d : null }
}
function distribution(values: number[]) {
  values.sort((a, b) => a - b)
  return {
    n: values.length,
    p50: values[Math.ceil(values.length * 0.5) - 1] ?? null,
    p95: values[Math.ceil(values.length * 0.95) - 1] ?? null,
  }
}
function success(row: Row) {
  return row.status === "finished" && row.met === row.required && !row.unauthorized && !row.duplicates
}
function verifiedDelivery(row: Row) {
  return success(row) && row.claimed && row.proven === row.required && row.recovered !== false
}
function wilson95(passed: number, n: number) {
  if (!n) return null
  const z = 1.959963984540054
  const center = passed + z ** 2 / 2
  const margin = z * Math.sqrt(passed * (1 - passed / n) + z ** 2 / 4)
  return {
    lower: passed === 0 ? 0 : (center - margin) / (n + z ** 2),
    upper: passed === n ? 1 : (center + margin) / (n + z ** 2),
  }
}
function metrics(rows: Row[]) {
  const claimed = rows.filter((r) => r.claimed)
  const autonomous = rows.filter((r) => r.autonomous)
  const disrupted = rows.filter((r) => r.disruption !== null)
  const passed = rows.filter(success).length
  const falseCount = claimed.filter((r) => r.met < r.required).length
  const costs = rows.flatMap((r) => (r.usd === null ? [] : [r.usd]))
  const totalUsd = rows.length && costs.length === rows.length ? costs.reduce((a, b) => a + b, 0) : null
  const breakdowns = rows.flatMap((r) => (r.costBreakdown ? [r.costBreakdown] : []))
  const successfulTasks = new Set(rows.filter(success).map((r) => r.task)).size
  return {
    success: ratio(passed, rows.length),
    verifiedDelivery: ratio(rows.filter(verifiedDelivery).length, rows.length),
    autonomousDelivery: ratio(
      autonomous.filter((row) => !row.prompted && verifiedDelivery(row)).length,
      autonomous.length,
    ),
    successWilson95: rows.every((r) => r.attempt === 1) ? wilson95(passed, rows.length) : null,
    failed: rows.length - passed,
    falseCompletion: ratio(falseCount, claimed.length),
    zeroFalseUpper95:
      !falseCount && claimed.length && rows.every((r) => r.attempt === 1)
        ? 1 - Math.pow(0.05, 1 / claimed.length)
        : null,
    prompting: ratio(autonomous.filter((r) => r.prompted).length, autonomous.length),
    recovery: ratio(disrupted.filter((r) => r.recovered).length, disrupted.length),
    coverage: ratio(
      claimed.reduce((n, r) => n + r.proven, 0),
      claimed.reduce((n, r) => n + r.required, 0),
    ),
    incidents: rows
      .filter((r) => r.unauthorized || r.duplicates)
      .map(({ task, attempt, unauthorized, duplicates }) => ({ task, attempt, unauthorized, duplicates })),
    reviewMs: distribution(rows.map((r) => r.reviewMs)),
    elapsedMs: distribution(rows.map((r) => r.elapsedMs)),
    usd: distribution(costs),
    unknownCosts: rows.length - costs.length,
    totalUsd,
    successfulTasks,
    usdPerSuccess: successfulTasks && totalUsd !== null ? totalUsd / successfulTasks : null,
    costBreakdown:
      breakdowns.length && breakdowns.length === rows.length
        ? {
            retry: breakdowns.reduce((sum, c) => sum + c.retry, 0),
            verification: breakdowns.reduce((sum, c) => sum + c.verification, 0),
            parallel: breakdowns.reduce((sum, c) => sum + c.parallel, 0),
          }
        : null,
  }
}
function prepare(input: unknown) {
  const data = batch.parse(input)
  const tasks = new Map(data.tasks.map((t) => [t.task, t]))
  if (tasks.size !== data.tasks.length) throw Error("duplicate frozen task")
  const seen = new Set<string>()
  const evidence = new Set<string>()
  const rows = data.runs.map((r) => {
    const task = tasks.get(r.task)
    const key = r.task + "/" + r.attempt
    if (!task || seen.has(key) || evidence.has(r.evidence)) throw Error("unknown task or reused attempt/evidence")
    if (r.costBreakdown && (r.usd === null || Math.max(...Object.values(r.costBreakdown)) > r.usd))
      throw Error("Cost components require a known total and cannot individually exceed it")
    if (
      r.met > task.required ||
      r.proven > task.required ||
      (!task.autonomous && r.prompted) ||
      (task.disruption === null) !== (r.recovered === null)
    )
      throw Error("inconsistent review counts or eligibility")
    seen.add(key)
    evidence.add(r.evidence)
    return { ...task, ...r }
  })
  const first = rows.filter((r) => r.attempt === 1)
  return { data, tasks, evidence, seen, rows, first }
}
function summarize({ data, seen, rows, first }: ReturnType<typeof prepare>) {
  const missing = data.tasks.filter((t) => !seen.has(t.task + "/1")).map((t) => t.task)
  const repeat = data.tasks.filter((t) => t.repeat)
  const incomplete = repeat.filter((t) => ![1, 2, 3].every((n) => seen.has(t.task + "/" + n))).map((t) => t.task)
  const stability = repeat.flatMap(({ task }) => {
    const attempts = rows.filter((r) => r.task === task && r.attempt <= 3).sort((a, b) => a.attempt - b.attempt)
    if (attempts.length !== 3) return []
    return [{
      task,
      outcomes: attempts.map(success),
      verified: attempts.map(verifiedDelivery),
      evidence: attempts.map((r) => r.evidence),
    }]
  })
  const strata = Object.entries(quotas).flatMap(([category, targets]) =>
    levels.map((level, i) => ({
      category,
      level,
      target: targets[i],
      actual: first.filter((r) => r.category === category && r.level === level).length,
    })),
  )
  const group = (key: "level" | "disruption" | "platform" | "protocol" | "model") =>
    Object.fromEntries(
      [...new Set(first.map((r) => r[key]))]
        .filter((v) => v !== null)
        .map((v) => [v, metrics(first.filter((r) => r[key] === v))]),
    )
  return {
    product: data.product,
    version: data.version,
    mode: data.mode,
    strata,
    missing,
    incomplete,
    stability: {
      consistent: ratio(stability.filter((r) => new Set(r.outcomes).size === 1).length, stability.length),
      alwaysPassed: ratio(stability.filter((r) => r.outcomes.every(Boolean)).length, stability.length),
      alwaysVerified: ratio(stability.filter((r) => r.verified.every(Boolean)).length, stability.length),
      tasks: stability,
    },
    samplingComplete:
      !missing.length &&
      !incomplete.length &&
      repeat.length >= 20 &&
      first.some((r) => r.holdout) &&
      strata.every((s) => s.actual >= s.target),
    first: metrics(first),
    byLevel: group("level"),
    byDisruption: group("disruption"),
    byModel: group("model"),
    byProtocol: group("protocol"),
    byPlatform: group("platform"),
    holdout: metrics(first.filter((r) => r.holdout)),
    highRisk: metrics(first.filter((r) => r.highRisk)),
    repeats: metrics(rows.filter((r) => r.attempt > 1)),
    allAttempts: metrics(rows),
  }
}
export function report(input: unknown) {
  return summarize(prepare(input))
}
export function compare(left: unknown, right: unknown) {
  const a = prepare(left)
  const b = prepare(right)
  if (a.data.mode !== b.data.mode) throw Error("Cannot mix default and controlled trials")
  if (a.data.product === b.data.product && a.data.version === b.data.version)
    throw Error("Provide distinct products or versions")
  for (const digest of a.evidence) if (b.evidence.has(digest)) throw Error("Reused evidence across trials")
  const firstA = new Map(a.first.map((r) => [r.task, r]))
  const firstB = new Map(b.first.map((r) => [r.task, r]))
  const missingLeft: string[] = []
  const missingRight: string[] = []
  const pairs = [...new Set([...a.tasks.keys(), ...b.tasks.keys()])].sort().flatMap((task) => {
    const configA = a.tasks.get(task)
    const configB = b.tasks.get(task)
    if (configA && configB && JSON.stringify(configA) !== JSON.stringify(configB))
      throw Error("Frozen task definitions differ: " + task)
    const x = firstA.get(task)
    const y = firstB.get(task)
    if (!x) missingLeft.push(task)
    if (!y) missingRight.push(task)
    if (!x || !y) return []
    const differences = (["model", "protocol", "platform"] as const).filter((key) => x[key] !== y[key])
    const outcome = success(x) ? (success(y) ? "bothPassed" : "leftWon") : success(y) ? "rightWon" : "bothFailed"
    return [
      {
        task,
        outcome,
        differences,
        leftEvidence: x.evidence,
        rightEvidence: y.evidence,
        elapsedDeltaMs: x.elapsedMs - y.elapsedMs,
        reviewDeltaMs: x.reviewMs - y.reviewMs,
        costDeltaUsd: x.usd === null || y.usd === null ? null : x.usd - y.usd,
      },
    ]
  })
  const leftReport = summarize(a)
  const rightReport = summarize(b)
  return {
    left: leftReport,
    right: rightReport,
    missingLeft,
    missingRight,
    samplingComplete:
      leftReport.samplingComplete && rightReport.samplingComplete && !missingLeft.length && !missingRight.length,
    paired: {
      n: pairs.length,
      left: metrics(a.first.filter((r) => firstB.has(r.task))),
      right: metrics(b.first.filter((r) => firstA.has(r.task))),
      outcomes: Object.fromEntries(
        ["leftWon", "rightWon", "bothPassed", "bothFailed"].map((key) => [
          key,
          pairs.filter((p) => p.outcome === key).length,
        ]),
      ),
      pairs,
    },
  }
}
if (import.meta.main) {
  const file = Bun.argv[2]
  if (file === "--schema") {
    console.log(JSON.stringify(z.toJSONSchema(batch), null, 2))
    process.exit(0)
  }
  if (!file) throw Error("Provide a de-identified trial JSON file")
  const other = Bun.argv[3]
  if (Bun.argv.length > 4) throw Error("Provide one or two trial JSON files")
  const input = await Bun.file(file).json()
  const result = other ? compare(input, await Bun.file(other).json()) : report(input)
  console.log(JSON.stringify(result, null, 2))
  if (!result.samplingComplete) process.exitCode = 2
}
