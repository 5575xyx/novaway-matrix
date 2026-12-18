import { expect, test } from "bun:test"
import { goalDiagnostics } from "./goal-diagnostics"

const secret = "sk-private-fixture"
const platform = { platform: "desktop", version: "1.2.3-" + secret }
const run = {
  id: secret,
  modelID: secret,
  protocol: secret,
  status: "needs_review",
  failure: { code: secret, message: secret },
  createdAt: 1,
  updatedAt: 12,
  budget: { steps: 2, tokens: secret },
  usage: { usd: 1, secret },
}

test("export uses opaque identifiers and flags missing evidence and event gaps", async () => {
  const report = await goalDiagnostics(secret, platform, async (path) => {
    if (!path) return run
    if (path.startsWith("/events")) return [{ sequence: 2, runID: secret, type: secret }]
    if (path === "/evidence") return [{ id: secret, kind: secret, source: secret }]
    return [{ acceptanceID: secret, outcome: secret, evidenceIDs: [secret, "deleted"], reason: secret }]
  })
  expect(JSON.stringify(report)).not.toContain(secret)
  expect(report).toMatchObject({
    version: "1.2.3",
    elapsedMs: 11,
    historyComplete: false,
    transitions: [],
    checks: [{ criterion: 0, outcome: "unknown", evidence: [0, -1] }],
  })
})

test("exports complete history for an unchanged completed target", async () => {
  const completed = {
    ...run,
    status: "completed",
    failure: undefined,
    updatedAt: 13,
  }
  const report = await goalDiagnostics(secret, platform, async (path) => {
    if (!path) return completed
    if (path.startsWith("/events")) {
      return [
        {
          runID: secret,
          sequence: 1,
          at: 2,
          type: "run_status_changed",
          payload: { from: "running", to: "completed" },
        },
      ]
    }
    if (path === "/evidence") return [{ runID: secret, kind: "test", capturedAt: 5 }]
    return [{ runID: secret, acceptanceID: "done", createdAt: 6, outcome: "pass", evidenceIDs: [] }]
  })
  expect(report).toMatchObject({
    status: "completed",
    historyComplete: true,
    transitions: [{ sequence: 1, at: 2, from: "running", to: "completed" }],
  })
})
test("refreshes the snapshot after a status change and rejects foreign evidence", async () => {
  let reads = 0
  const report = await goalDiagnostics(secret, platform, async (path) =>
    path ? [] : ++reads === 1 ? run : { ...run, status: "failed" },
  )
  expect(report).toMatchObject({ status: "failed", historyComplete: false })
  await expect(
    goalDiagnostics(secret, platform, async (path) => (!path ? run : path === "/evidence" ? [{ runID: "other" }] : [])),
  ).rejects.toThrow("Mixed runs")
})
