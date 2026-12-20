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
// One reviewed execution, never a sequence of independent benchmark attempts.
const verification = z.discriminatedUnion("initial", [
  z.strictObject({ initial: z.literal("notRun") }),
  z.strictObject({ initial: z.literal("passed"), evidence: hash }),
  z.strictObject({
    initial: z.literal("failed"),
    evidence: hash,
    assisted: z.boolean(),
    rounds: z.array(
      z.strictObject({
        change: hash.nullable(),
        retest: z.strictObject({ passed: z.boolean(), evidence: hash }).nullable(),
      }),
    ),
  }),
])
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
    verification: verification.optional(),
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
const conditionKeys = ["model", "protocol", "platform"] as const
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
  // Older reviews have only the final evidence counts. An explicit trace,
  // when present, must also establish a passing final check.
  const trace = row.verification
  if (trace?.initial === "notRun" || (trace?.initial === "failed" && !trace.rounds.at(-1)?.retest?.passed)) return false
  return success(row) && row.claimed && row.proven === row.required && row.recovered !== false
}
function independentFirstPass(row: Row) {
  return row.autonomous && !row.prompted && row.verification?.initial === "passed" && verifiedDelivery(row)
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
  const tracked = rows.filter((r) => r.verification)
  const failures = autonomous.flatMap((row) =>
    row.verification?.initial === "failed" ? [{ row, trace: row.verification }] : [],
  )
  const repaired = failures.filter(({ row, trace }) => {
    const last = trace.rounds.at(-1)
    return last?.change && last.retest?.passed && !trace.assisted && !row.prompted && verifiedDelivery(row)
  })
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
    verificationCoverage: ratio(tracked.length, rows.length),
    firstPassDelivery: ratio(
      tracked.filter((r) => r.verification?.initial === "passed" && verifiedDelivery(r)).length,
      tracked.length,
    ),
    automaticRepair: ratio(repaired.length, failures.length),
    repairDetails: {
      untrackedAutonomous: autonomous.filter((r) => !r.verification).length,
      assisted: failures.filter(({ row, trace }) => row.prompted || trace.assisted).length,
      noAttempt: failures.filter(({ trace }) => !trace.rounds.length).length,
      unchangedRetests: failures.flatMap(({ trace }) => trace.rounds.filter((round) => !round.change && round.retest))
        .length,
    },
    autonomousDelivery: ratio(
      autonomous.filter((row) => !row.prompted && verifiedDelivery(row) &&
        !(row.verification?.initial === "failed" && row.verification.assisted)).length,
      autonomous.length,
    ),
    autonomousFirstPass: ratio(autonomous.filter(independentFirstPass).length, autonomous.length),
    successWilson95: rows.every((r) => r.attempt === 1) ? wilson95(passed, rows.length) : null,
    failed: rows.length - passed,
    falseCompletion: ratio(falseCount, claimed.length),
    disputedClaims: claimed
      .filter((r) => !verifiedDelivery(r))
      .map((r) => ({
        task: r.task,
        attempt: r.attempt,
        evidence: r.evidence,
        status: r.status,
        unmet: r.required - r.met,
        unproven: r.required - r.proven,
        failedRecovery: r.recovered === false,
        verification: r.verification?.initial === "failed"
          ? r.verification.rounds.at(-1)?.retest?.passed ? "retestedPassed" : "unresolved"
          : r.verification?.initial ?? "untracked",
        unauthorized: r.unauthorized,
        duplicates: r.duplicates,
      })),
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
  const conditions = new Map<string, z.infer<typeof run>>()
  const evidence = new Set<string>()
  const register = (digest: string) => {
    if (evidence.has(digest)) throw Error("Reused verification or run evidence")
    evidence.add(digest)
  }
  const rows = data.runs.map((r) => {
    if (/(?:^|[^a-z0-9])codex(?:$|[^a-z0-9])/i.test(data.product) && r.model !== "gpt-6-luna")
      throw Error("Codex comparisons require gpt-6-luna for every attempt")
    if (data.mode === "controlled") {
      const previous = conditions.get(r.task)
      if (previous && conditionKeys.some((key) => previous[key] !== r[key]))
        throw Error("Controlled repeat conditions differ: " + r.task)
      conditions.set(r.task, r)
    }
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
    register(r.evidence)
    const trace = r.verification
    if (trace && trace.initial !== "notRun") register(trace.evidence)
    if (trace?.initial === "failed") {
      for (const [index, round] of trace.rounds.entries()) {
        if (!round.change && !round.retest) throw Error("Empty repair round")
        if (round.change) register(round.change)
        if (round.retest) register(round.retest.evidence)
        if (round.retest?.passed && index !== trace.rounds.length - 1)
          throw Error("Repair continued after passing retest")
      }
    }
    return { ...task, ...r }
  })
  const first = rows.filter((r) => r.attempt === 1)
  return { data, tasks, evidence, seen, rows, first, conditions }
}
function summarize({ data, seen, rows, first }: ReturnType<typeof prepare>) {
  const missing = data.tasks.filter((t) => !seen.has(t.task + "/1")).map((t) => t.task)
  const planned = data.tasks.filter((task) => task.autonomous)
  const runs = new Map(rows.map((row) => [row.task + "/" + row.attempt, row]))
  const outcome = (task: string, attempt: number) => {
    const row = runs.get(task + "/" + attempt)
    if (!row) return { task, reason: "missing" }
    const trace = row.verification
    const reason = row.status !== "finished" ? row.status
      : row.prompted || (trace?.initial === "failed" && trace.assisted) ? "assisted"
      : !trace ? "untracked"
      : trace.initial === "notRun" ? "notRun"
      : trace.initial === "failed" ? "failedCheck"
      : independentFirstPass(row) ? "passed" : "unverifiedDelivery"
    return { task, reason, evidence: row.evidence }
  }
  const outcomes = planned.map(({ task }) => outcome(task, 1))
  // A fourth run cannot fill a gap or replace an assisted or repaired delivery.
  const repeated = planned.filter((item) => item.repeat).map(({ task }) => {
    const attempts = [1, 2, 3].map((attempt) => ({ attempt, ...outcome(task, attempt) }))
    const reason = attempts.find((item) => item.reason !== "passed")?.reason ?? "passed"
    return { task, reason, attempts }
  })
  const repeat = data.tasks.filter((t) => t.repeat)
  const incomplete = repeat.filter((t) => ![1, 2, 3].every((n) => seen.has(t.task + "/" + n))).map((t) => t.task)
  const stability = repeat.flatMap(({ task }) => {
    const attempts = [1, 2, 3].map((n) => runs.get(task + "/" + n)).filter((row) => row !== undefined)
    if (attempts.length !== 3) return []
    return [
      {
        task,
        outcomes: attempts.map(success),
        verified: attempts.map(verifiedDelivery),
        evidence: attempts.map((r) => r.evidence),
      },
    ]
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
    plannedAutonomousFirstPass: {
      ...ratio(outcomes.filter((item) => item.reason === "passed").length, planned.length),
      outcomes,
    },
    plannedAutonomousStability: {
      ...ratio(repeated.filter((item) => item.reason === "passed").length, repeated.length),
      outcomes: repeated,
    },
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
// Keep the common completed subset for paired analysis, but also disclose
// every planned autonomous task, including omissions from a product's manifest.
function plannedComparison(reports: ReturnType<typeof summarize>[], key: "plannedAutonomousFirstPass" | "plannedAutonomousStability") {
  const tasks = [...new Set(reports.flatMap((report) =>
    report[key].outcomes.map((row) => row.task)))].sort()
  return reports.map((report) => {
    const rows = new Map(report[key].outcomes.map((row) => [row.task, row] as const))
    const outcomes = tasks.map((task) => rows.get(task) ?? { task, reason: "notScheduled" })
    const passed = outcomes.filter((row) => row.reason === "passed").length
    return { product: report.product, version: report.version, ...ratio(passed, tasks.length), outcomes }
  })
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
    const conditionA = a.conditions.get(task)
    const conditionB = b.conditions.get(task)
    if (conditionA && conditionB) {
      const drift = conditionKeys.filter((key) => conditionA[key] !== conditionB[key])
      if (drift.length) throw Error("Controlled comparison differs in " + drift.join(", ") + ": " + task)
    }
    const x = firstA.get(task)
    const y = firstB.get(task)
    if (!x) missingLeft.push(task)
    if (!y) missingRight.push(task)
    if (!x || !y) return []
    const differences = conditionKeys.filter((key) => x[key] !== y[key])
    const outcome = (passes: (row: Row) => boolean) =>
      passes(x) ? (passes(y) ? "bothPassed" : "leftWon") : passes(y) ? "rightWon" : "bothFailed"
    return [
      {
        task,
        outcome: outcome(success),
        verifiedOutcome: outcome(verifiedDelivery),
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
  // Compare only tasks for which both products completed the three scheduled attempts.
  // Independent fourth attempts cannot replace an earlier unsuccessful result.
  const rightRepeats = new Map(rightReport.stability.tasks.map((row) => [row.task, row]))
  const repeated = leftReport.stability.tasks.flatMap((row) => {
    const other = rightRepeats.get(row.task)
    if (!other) return []
    const left = row.verified.every(Boolean)
    const right = other.verified.every(Boolean)
    return [{ task: row.task, left, right }]
  })
  const outcomes = (field: "outcome" | "verifiedOutcome") =>
    Object.fromEntries(
      ["leftWon", "rightWon", "bothPassed", "bothFailed"].map((key) => [
        key,
        pairs.filter((p) => p[field] === key).length,
      ]),
    )
  return {
    left: leftReport,
    right: rightReport,
    plannedAutonomousFirstPass: plannedComparison([leftReport, rightReport], "plannedAutonomousFirstPass"),
    plannedAutonomousStability: plannedComparison([leftReport, rightReport], "plannedAutonomousStability"),
    missingLeft,
    missingRight,
    samplingComplete:
      leftReport.samplingComplete && rightReport.samplingComplete && !missingLeft.length && !missingRight.length,
    paired: {
      n: pairs.length,
      repeatStability: {
        n: repeated.length,
        left: ratio(repeated.filter((row) => row.left).length, repeated.length),
        right: ratio(repeated.filter((row) => row.right).length, repeated.length),
        leftOnly: repeated.filter((row) => row.left && !row.right).map((row) => row.task),
        rightOnly: repeated.filter((row) => row.right && !row.left).map((row) => row.task),
      },
      left: metrics(a.first.filter((r) => firstB.has(r.task))),
      right: metrics(b.first.filter((r) => firstA.has(r.task))),
      outcomes: outcomes("outcome"),
      verifiedOutcomes: outcomes("verifiedOutcome"),
      pairs,
    },
  }
}
// Use the same denominator for all three products, even with incomplete pilots.
export function compareThree(candidate: unknown, referenceA: unknown, referenceB: unknown) {
  const inputs = [candidate, referenceA, referenceB].map(prepare)
  if (new Set(inputs.map((item) => item.data.product.toLowerCase())).size !== 3)
    throw Error("Provide three different products")
  // Validate evidence, frozen task definitions and experimental conditions
  // between the references as well, including tasks missing from the candidate.
  const comparisons = [compare(candidate, referenceA), compare(candidate, referenceB), compare(referenceA, referenceB)]
  const common = new Set(inputs[0].first.map((r) => r.task))
  const reports = inputs.map(summarize)
  const repeated = new Set(reports[0].stability.tasks.map((r) => r.task))
  for (const report of reports.slice(1)) {
    const complete = new Set(report.stability.tasks.map((row) => row.task))
    for (const task of repeated) if (!complete.has(task)) repeated.delete(task)
  }
  for (const input of inputs.slice(1)) {
    for (const task of common) if (!input.seen.has(task + "/1")) common.delete(task)
  }
  const tasks = new Set(inputs.flatMap((input) => [...input.tasks.keys()]))
  return {
    samplingComplete: comparisons.every((result) => result.samplingComplete),
    mode: inputs[0].data.mode,
    sharedFirst: common.size,
    sharedRepeats: repeated.size,
    plannedAutonomousFirstPass: plannedComparison(reports, "plannedAutonomousFirstPass"),
    plannedAutonomousStability: plannedComparison(reports, "plannedAutonomousStability"),
    excluded: [...tasks].filter((task) => !common.has(task)).sort(),
    products: inputs.map((input, i) => ({
      product: input.data.product,
      version: input.data.version,
      first: metrics(input.first.filter((row) => common.has(row.task))),
      alwaysVerified: ratio(
        reports[i].stability.tasks.filter((row) => repeated.has(row.task) && row.verified.every(Boolean)).length,
        repeated.size,
      ),
      missing: [...tasks].filter((task) => !input.seen.has(task + "/1")).sort(),
      incomplete: reports[i].incomplete,
    })),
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
  const third = Bun.argv[4]
  if (Bun.argv.length > 5) throw Error("Provide one, two or three trial JSON files")
  const input = await Bun.file(file).json()
  const result = third
    ? compareThree(input, await Bun.file(other).json(), await Bun.file(third).json())
    : other ? compare(input, await Bun.file(other).json()) : report(input)
  console.log(JSON.stringify(result, null, 2))
  if (!result.samplingComplete) process.exitCode = 2
}
