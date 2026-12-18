import { expect, test } from "bun:test"
import { goalReview, goalStepLabel, goalSteps } from "./goal-review"

test("uses only the newest result per required criterion and includes missing checks", () => {
  const review = goalReview(
    3,
    [
      { acceptanceID: "a", createdAt: 3, outcome: "pass" },
      { acceptanceID: "a", createdAt: 1, outcome: "fail" },
      { acceptanceID: "b", createdAt: 2, outcome: "fail", reason: "missing report" },
      { acceptanceID: "c", createdAt: 4, outcome: "fail" },
    ],
    [
      { id: "a", text: "Build", required: true },
      { id: "b", text: "Report", required: true },
      { id: "c", text: "Optional", required: false },
      { id: "d", text: "Test", required: true },
    ],
  )
  expect(review).toEqual({
    evidence: 3,
    total: 3,
    pending: [
      { id: "b", text: "Report", reason: "missing report", verifierID: undefined },
      { id: "d", text: "Test", reason: undefined, verifierID: undefined },
    ],
  })
})

test("handles older runs without criterion metadata and tied timestamps", () => {
  expect(
    goalReview(1, [
      { acceptanceID: "a", createdAt: 1, outcome: "fail" },
      { acceptanceID: "a", createdAt: 1, outcome: "pass" },
    ]).pending,
  ).toMatchObject([{ id: "a" }])
})

test("only lists criteria with missing, replaced or expired evidence for review", () => {
  const checks = ["a", "b", "c", "d"].map((acceptanceID) => ({
    acceptanceID,
    createdAt: 5,
    outcome: "pass",
    evidenceIDs: [acceptanceID],
    verifierID: "builtin.test",
  }))
  const evidence = [
    { id: "a", capturedAt: 4, acceptanceIDs: ["a"] },
    { id: "b", capturedAt: 4, acceptanceIDs: ["b"], expiresAt: 6 },
    { id: "c", capturedAt: 4, acceptanceIDs: ["c"] },
    { id: "new", capturedAt: 6, acceptanceIDs: ["c"] },
  ]
  const review = goalReview(evidence, checks, undefined, 6)
  expect(review.pending.map((item) => item.id)).toEqual(["b", "c", "d"])
  expect(review.pending[0]?.verifierID).toBe("builtin.test")
})

const run = {
  id: "run",
  status: "running",
  currentTaskID: "c",
  graph: {
    nodes: [
      { id: "a", title: "Build", status: "succeeded" },
      { id: "b", title: "Test", status: "running" },
      { id: "c", title: "Report", status: "retrying", output: "private" },
      { id: "d", title: "Docs", status: "completed" },
    ],
  },
}

test("counts finished steps and prioritizes the current parallel task without copying its output", () => {
  const steps = goalSteps(run)
  expect(steps?.current).toBe("Report")
  expect(steps?.completed).toBe(2)
  expect(steps?.tasks[2]).not.toHaveProperty("output")
  expect(goalSteps({ ...run, currentTaskID: "a" })?.current).toBe("Test")
})

test("hides placeholder plans and stops announcing active steps when the run is paused or waiting", () => {
  expect(goalSteps({ ...run, graph: { ...run.graph, planHash: "initial" } })).toBeUndefined()
  expect(goalSteps({ ...run, status: "planning" })).toBeUndefined()
  expect(goalSteps({ ...run, status: "paused" })?.current).toBeUndefined()
  expect(goalSteps({ ...run, status: "waiting_input" })?.current).toBeUndefined()
})

test("does not announce stale activity or expose unknown translation keys", () => {
  expect(goalStepLabel("running", "running", true)).toBe("prompt.goal.step.unknown")
  expect(goalStepLabel("completed", "running", true)).toBe("prompt.goal.step.completed")
  expect(goalStepLabel("retrying", "paused", false)).toBe("prompt.goal.status.paused")
  expect(goalStepLabel("running", "waiting_approval", false)).toBe("prompt.goal.step.waiting")
  expect(goalStepLabel("verifying", "needs_review", false)).toBe("prompt.goal.step.needs_review")
  expect(goalStepLabel("future_status", "running", false)).toBe("prompt.goal.step.unknown")
})
