import { expect, test } from "bun:test"
import { compare, compareThree, report } from "../script/delivery-trial"

// Synthetic inputs for the statistics only. Never persist them as trial results.
const task = {
  task: "a".repeat(64),
  category: "recovery",
  level: "complex",
  required: 2,
  holdout: false,
  repeat: true,
  autonomous: true,
  disruption: "disconnect",
  highRisk: false,
}
const run = {
  task: task.task,
  evidence: "b".repeat(64),
  attempt: 1,
  model: "fixture",
  protocol: "fixture",
  platform: "fixture",
  status: "finished",
  claimed: true,
  met: 2,
  proven: 2,
  unauthorized: 0,
  duplicates: 0,
  prompted: false,
  recovered: true,
  reviewMs: 10,
  elapsedMs: 20,
  usd: null,
}
const input = { source: "real", product: "fixture", version: "test", mode: "default", tasks: [task] }

const round = { change: "c".repeat(64), retest: { passed: true, evidence: "d".repeat(64) } }
const failure = { initial: "failed", evidence: "e".repeat(64), assisted: false, rounds: [round] }

test("planned autonomous first pass keeps missing runs and excludes assisted recovery", () => {
  const tasks = [..."12345678"].map((id) => ({ ...task, task: id.repeat(64), autonomous: id !== "8" }))
  const runs = tasks.slice(0, 7).map((item, i) => ({
    ...run, task: item.task, evidence: String(i + 1).repeat(64),
    verification: { initial: "passed", evidence: String(i + 1).repeat(63) + "f" },
  }))
  const result = report({ ...input, tasks, runs: [
    runs[0], { ...runs[1], attempt: 2 }, { ...runs[2], verification: undefined },
    { ...runs[3], prompted: true }, { ...runs[4], verification: { ...failure, assisted: true } },
    { ...runs[5], status: "timeout" }, { ...runs[6], proven: 1 },
  ] })
  expect(result.plannedAutonomousFirstPass).toMatchObject({ numerator: 1, denominator: 7, rate: 1 / 7 })
  expect(result.plannedAutonomousFirstPass.outcomes.map((item) => item.reason))
    .toEqual(["passed", "missing", "untracked", "assisted", "assisted", "timeout", "unverifiedDelivery"])
  expect(result.first.autonomousFirstPass.denominator).toBe(6)
  expect(result.first.autonomousDelivery.numerator).toBe(2)
})

test("planned comparisons retain missing and unscheduled autonomous tasks across products", () => {
  const extra = { ...task, task: "f".repeat(64) }
  const trial = (product: string, ids: string) => ({
    ...input, product, tasks: [task, extra],
    runs: [task, extra].slice(0, ids.length).map((item, index) => ({
      ...run, task: item.task, evidence: ids[index].repeat(64),
      verification: { initial: "passed", evidence: ids[index].repeat(63) + "a" },
    })),
  })
  const a = trial("candidate", "1")
  const b = trial("reference-a", "23")
  const c = { ...trial("reference-b", "4"), tasks: [task] }
  const pair = compare(a, b)
  expect(pair.paired.left.autonomousFirstPass.rate).toBe(1)
  expect(pair.plannedAutonomousFirstPass.map((row) => row.rate)).toEqual([0.5, 1])
  const three = compareThree(a, b, c)
  expect(three.sharedFirst).toBe(1)
  expect(three.plannedAutonomousFirstPass.map((row) => row.rate)).toEqual([0.5, 1, 0.5])
  expect(three.plannedAutonomousFirstPass.map((row) => row.outcomes[1].reason))
    .toEqual(["missing", "passed", "notScheduled"])
})

test("planned stability requires three autonomous first checks without substituting later runs", () => {
  const runs = [3, 1, 4, 2].map((attempt) => ({
    ...run, attempt, evidence: String(attempt).repeat(64),
    verification: { initial: "passed", evidence: String(attempt).repeat(63) + "f" },
  }))
  const complete = report({ ...input, runs }).plannedAutonomousStability
  expect(complete.rate).toBe(1)
  expect(complete.outcomes[0].attempts.map((item) => item.attempt)).toEqual([1, 2, 3])
  const partial = runs.slice(0, 3)
  for (const [reason, changes] of Object.entries({
    missing: null, assisted: { prompted: true }, failedCheck: { verification: failure },
    untracked: { verification: undefined }, notRun: { verification: { initial: "notRun" } },
    unverifiedDelivery: { recovered: false }, timeout: { status: "timeout" },
  })) {
    const result = report({ ...input, runs: changes ? [...partial, { ...runs[3], ...changes }] : partial })
    expect(result.plannedAutonomousFirstPass.rate).toBe(1)
    expect(result.plannedAutonomousStability).toMatchObject({ numerator: 0, denominator: 1, rate: 0 })
    expect(result.plannedAutonomousStability.outcomes[0].attempts[1].reason).toBe(reason)
  }
  for (const excluded of [{ repeat: false }, { autonomous: false }]) {
    expect(report({ ...input, tasks: [{ ...task, ...excluded }], runs }).plannedAutonomousStability.rate).toBeNull()
  }
})

test("planned stability comparisons retain incomplete and unscheduled repeats", () => {
  const extra = { ...task, task: "f".repeat(64) }
  const trial = (product: string, ids: string) => ({
    ...input, product, tasks: [task, extra],
    runs: [...ids].map((id, index) => ({
      ...run, task: index < 3 ? task.task : extra.task, attempt: index % 3 + 1, evidence: id.repeat(64),
      verification: { initial: "passed", evidence: id.repeat(63) + "0" },
    })),
  })
  const a = trial("candidate", "12345")
  const b = trial("reference-a", "6789ab")
  const c = { ...trial("reference-b", "cde"), tasks: [task] }
  expect(compare(a, b).plannedAutonomousStability.map((row) => row.rate)).toEqual([0.5, 1])
  const all = compareThree(a, b, c)
  expect(all.sharedRepeats).toBe(1)
  expect(all.plannedAutonomousStability.map((row) => row.rate)).toEqual([0.5, 1, 0.5])
  expect(all.plannedAutonomousStability.map((row) => row.outcomes[1].reason))
    .toEqual(["missing", "passed", "notScheduled"])
})

test("Codex comparisons require Luna even on repeat attempts", () => {
  const luna = { ...run, model: "gpt-6-luna" }
  const trial = { ...input, product: "OpenAI Codex CLI", runs: [luna] }
  expect(report(trial).first.success.rate).toBe(1)
  expect(() => report({ ...trial, runs: [luna, { ...run, attempt: 2, evidence: round.change }] }))
    .toThrow("gpt-6-luna")
})

test("three products share the same trial denominator and cannot reuse evidence", () => {
  const extra = { ...task, task: "f".repeat(64), repeat: false }
  const trial = (product: string, ids: string) => ({
    ...input, product, tasks: [task, extra],
    runs: [...ids].map((id, i) => ({ ...run, attempt: i + 1, evidence: id.repeat(64) })),
  })
  const left = trial("candidate", "123")
  left.runs.push({ ...run, task: extra.task, evidence: "0".repeat(64), met: 0, proven: 0 })
  const a = trial("reference-a", "456")
  const b = trial("reference-b", "789")
  const result = compareThree(left, a, b)
  expect(result).toMatchObject({ samplingComplete: false, sharedFirst: 1, sharedRepeats: 1, excluded: [extra.task] })
  for (const product of result.products) {
    expect(product.first.success).toEqual({ numerator: 1, denominator: 1, rate: 1 })
    expect(product.alwaysVerified.rate).toBe(1)
  }
  expect(compareThree(left, a, trial("reference-b", "78")).sharedRepeats).toBe(0)
  expect(() => compareThree(left, a, trial("reference-b", "478"))).toThrow("Reused evidence")
})

test("controlled comparisons reject drift across products and repeat attempts", () => {
  const left = { ...input, mode: "controlled", runs: [run] }
  for (const key of ["model", "protocol", "platform"]) {
    const altered = { ...run, [key]: "different", evidence: "f".repeat(64) }
    expect(() => compare(left, { ...left, product: "other", runs: [altered] })).toThrow(key)
    expect(() => compare(left, { ...left, product: "other", runs: [{ ...altered, attempt: 2 }] })).toThrow(key)
    expect(() => report({ ...left, runs: [run, { ...altered, attempt: 2 }] })).toThrow("repeat conditions")
  }
})

test("paired stability requires three matching attempts on both sides", () => {
  const rows = (ids: string) => [...ids].map((id, i) => ({ ...run, evidence: id.repeat(64), attempt: i + 1 }))
  const left = { ...input, runs: rows("123") }
  const right = { ...input, product: "other", runs: rows("4567").map((r) => ({ ...r, prompted: false, proven: r.attempt === 2 ? 1 : 2 })) }
  const partial = compare(left, { ...right, runs: right.runs.slice(0, 2) })
  expect(partial.paired.repeatStability.left.rate).toBeNull()
  const result = compare(left, right)
  expect(result.paired.repeatStability).toMatchObject({
    n: 1, left: { rate: 1 }, right: { rate: 0 }, leftOnly: [task.task], rightOnly: [],
  })
})

test("independent reruns cannot erase a failed first check or count as automatic repairs", () => {
  const result = report({
    ...input,
    runs: [
      { ...run, verification: { ...failure, rounds: [] }, status: "budget", met: 1, proven: 1 },
      { ...run, attempt: 2, evidence: "1".repeat(64), verification: { initial: "passed", evidence: "2".repeat(64) } },
      { ...run, attempt: 3, evidence: "3".repeat(64) },
      { ...run, attempt: 4, evidence: "4".repeat(64), verification: { initial: "notRun" } },
    ],
  })
  expect(result.first.firstPassDelivery.rate).toBe(0)
  expect(result.first.repairDetails.noAttempt).toBe(1)
  expect(result.allAttempts.verificationCoverage.rate).toBe(0.75)
  expect(result.allAttempts.firstPassDelivery).toEqual({ numerator: 1, denominator: 3, rate: 1 / 3 })
  expect(result.allAttempts.automaticRepair).toEqual({ numerator: 0, denominator: 1, rate: 0 })
  expect(result.repeats.automaticRepair.rate).toBeNull()
  expect(result.allAttempts.repairDetails.untrackedAutonomous).toBe(1)
  expect(result.first.falseCompletion.rate).toBe(1)
  expect(result.first.disputedClaims[0]).toMatchObject({ attempt: 1, unmet: 1, unproven: 1, evidence: run.evidence })
})

test("automatic repair requires an unassisted change and a passing independent retest", () => {
  const review = (verification: unknown = failure, changes: Partial<typeof run> = {}) =>
    report({ ...input, runs: [{ ...run, verification, ...changes }] }).first
  expect(review().automaticRepair.rate).toBe(1)
  expect(review().firstPassDelivery.rate).toBe(0)
  expect(review({ ...failure, assisted: true }).automaticRepair.rate).toBe(0)
  for (const change of [
    { prompted: true },
    { proven: 1 },
    { recovered: false },
    { duplicates: 1 },
    { claimed: false },
  ]) {
    expect(review(failure, change).automaticRepair.rate).toBe(0)
  }
  const unchanged = review({ ...failure, rounds: [{ ...round, change: null }] })
  expect(unchanged.automaticRepair.rate).toBe(0)
  expect(unchanged.repairDetails.unchangedRetests).toBe(1)
  expect(review({ ...failure, rounds: [{ ...round, retest: null }] }).automaticRepair.rate).toBe(0)
  const failed = { change: "1".repeat(64), retest: { evidence: "2".repeat(64), passed: false } }
  expect(review({ ...failure, rounds: [failed] }).automaticRepair.rate).toBe(0)
  expect(review({ ...failure, rounds: [failed, round] }).automaticRepair.rate).toBe(1)
  expect(report({ ...input, runs: [run] }).first.firstPassDelivery.rate).toBeNull()
})

test("unresolved checks cannot count as verified delivery even with full review scores", () => {
  const review = (verification: unknown) => report({ ...input, runs: [{ ...run, verification }] }).first
  for (const verification of [
    { initial: "notRun" },
    { ...failure, rounds: [] },
    { ...failure, rounds: [{ ...round, retest: null }] },
    { ...failure, rounds: [{ ...round, retest: { ...round.retest, passed: false } }] },
  ]) {
    const first = review(verification)
    expect(first.success.rate).toBe(1)
    expect(first.verifiedDelivery.rate).toBe(0)
    expect(first.autonomousDelivery.rate).toBe(0)
    expect(first.disputedClaims[0].verification).toBe(verification.initial === "notRun" ? "notRun" : "unresolved")
  }
  expect(review(undefined).verifiedDelivery.rate).toBe(1)
  expect(review(failure).verifiedDelivery.rate).toBe(1)
  const unchanged = review({ ...failure, rounds: [{ ...round, change: null }] })
  expect(unchanged.verifiedDelivery.rate).toBe(1)
  expect(unchanged.automaticRepair.rate).toBe(0)
})

test("repair traces reject recycled evidence and impossible round sequences", () => {
  for (const rounds of [
    [{ change: null, retest: null }],
    [{ ...round, change: run.evidence }],
    [{ ...round, change: failure.evidence }],
    [{ ...round, change: round.retest.evidence }],
    [round, { change: "1".repeat(64), retest: null }],
  ]) {
    expect(() => report({ ...input, runs: [{ ...run, verification: { ...failure, rounds } }] })).toThrow()
  }
  const left = { ...input, runs: [{ ...run, verification: failure }] }
  const right = { ...input, product: "other", runs: [{ ...run, evidence: round.change }] }
  expect(() => compare(left, right)).toThrow("Reused evidence across trials")
})

test("paired review separates unproven claims from unmet requirements", () => {
  const result = compare(
    { ...input, runs: [run] },
    { ...input, product: "other", runs: [{ ...run, proven: 1, evidence: "f".repeat(64) }] },
  )
  expect(result.paired.outcomes.bothPassed).toBe(1)
  expect(result.paired.verifiedOutcomes.leftWon).toBe(1)
  expect(result.paired.pairs[0].verifiedOutcome).toBe("leftWon")
  expect(result.right.first.falseCompletion.rate).toBe(0)
  expect(result.right.first.disputedClaims[0]).toMatchObject({ unmet: 0, unproven: 1 })
})

test("verified autonomous delivery excludes prompting, missing evidence and failed recovery", () => {
  const result = report({
    ...input,
    runs: [
      run,
      { ...run, attempt: 2, evidence: "c".repeat(64), prompted: true },
      { ...run, attempt: 3, evidence: "d".repeat(64), proven: 1 },
      { ...run, attempt: 4, evidence: "e".repeat(64), recovered: false },
    ],
  })
  expect(result.first.autonomousDelivery.rate).toBe(1)
  expect(result.allAttempts.success.numerator).toBe(4)
  expect(result.allAttempts.verifiedDelivery.numerator).toBe(2)
  expect(result.allAttempts.autonomousDelivery).toEqual({ numerator: 1, denominator: 4, rate: 0.25 })
  expect(result.stability.alwaysPassed.rate).toBe(1)
  expect(result.stability.alwaysVerified.rate).toBe(0)
  expect(result.samplingComplete).toBe(false)
})

test("ineligible and incomplete trials are not silently counted as stable", () => {
  const result = report({ ...input, tasks: [{ ...task, autonomous: false }], runs: [run] })
  expect(result.first.autonomousDelivery.rate).toBeNull()
  expect(result.stability.alwaysVerified.rate).toBeNull()
  for (const change of [{ claimed: false }, { unauthorized: 1 }, { duplicates: 1 }, { status: "timeout" }]) {
    expect(report({ ...input, runs: [{ ...run, ...change }] }).first.verifiedDelivery.rate).toBe(0)
  }
})
