import { expect, test } from "bun:test"
import { report } from "../script/delivery-trial"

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
