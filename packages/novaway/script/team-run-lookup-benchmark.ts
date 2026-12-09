#!/usr/bin/env bun
import { Database } from "bun:sqlite"

const rows = Number(Bun.argv.find((arg) => arg.startsWith("--rows="))?.slice("--rows=".length) ?? 100_000)
if (!Number.isSafeInteger(rows) || rows < 100) throw new Error("--rows must be an integer >= 100")

type TeamRunRow = {
  id: string
  session_id: string
  state: string
  time_created: number
  time_updated: number
}

const db = new Database(":memory:")
db.exec(`
  CREATE TABLE team_run (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    state TEXT NOT NULL,
    time_created INTEGER NOT NULL,
    time_updated INTEGER NOT NULL
  );
  CREATE INDEX team_run_session_idx ON team_run(session_id);
  CREATE INDEX team_run_session_updated_idx ON team_run(session_id, time_updated);
`)

const insert = db.prepare<never, [string, string, string, number, number]>(
  "INSERT INTO team_run (id, session_id, state, time_created, time_updated) VALUES (?, ?, ?, ?, ?)",
)
const recentStart = Math.floor(rows * 0.98)
const timestampBase = 1_000_000
const seed = db.transaction(() => {
  for (let index = 0; index < rows; index++) {
    const recentlyUpdated = index >= recentStart
    const attention = recentlyUpdated && index % 40 === 1
    insert.run(
      `run_${index}`,
      index % 10 === 0 ? "other-session" : "main-session",
      attention ? "done" : "running",
      index,
      recentlyUpdated ? timestampBase + index : index,
    )
  }
})
seed()

const updatedSince = timestampBase
const attentionStates = [
  "awaiting_approval",
  "blocked",
  "paused",
  "done",
  "partial",
  "failed",
  "exceeded",
  "cancelled",
  "needs_review",
] as const
const attentionSet = new Set<string>(attentionStates)
const oldQuery = db.prepare<TeamRunRow, [string]>(
  "SELECT * FROM team_run WHERE session_id = ? ORDER BY time_created DESC",
)
const boundedQuery = db.prepare<TeamRunRow, [string, number, ...string[]]>(
  `SELECT * FROM team_run
   WHERE session_id = ? AND time_updated >= ? AND state IN (${attentionStates.map(() => "?").join(",")})
   ORDER BY time_updated DESC LIMIT 5`,
)
const oldPath = () =>
  oldQuery
    .all("main-session")
    .filter((run) => run.time_updated >= updatedSince && attentionSet.has(run.state))
    .sort((a, b) => b.time_updated - a.time_updated)
    .slice(0, 5)
const boundedPath = () => boundedQuery.all("main-session", updatedSince, ...attentionStates)

for (let index = 0; index < 5; index++) {
  oldPath()
  boundedPath()
}

const measure = (fn: () => unknown, rounds = 25) => {
  const samples: number[] = []
  for (let index = 0; index < rounds; index++) {
    const start = performance.now()
    fn()
    samples.push(performance.now() - start)
  }
  samples.sort((a, b) => a - b)
  return {
    medianMs: Number(samples[Math.floor(samples.length / 2)]!.toFixed(3)),
    p95Ms: Number(samples[Math.ceil(samples.length * 0.95) - 1]!.toFixed(3)),
  }
}

const oldResult = oldPath()
const boundedResult = boundedPath()
const equivalent = JSON.stringify(oldResult.map((run) => run.id)) === JSON.stringify(boundedResult.map((run) => run.id))
if (!equivalent) throw new Error("bounded query returned different results from the previous algorithm")

const sessionRows = oldQuery.all("main-session").length
const queryPlan = db
  .prepare<{ detail: string }, [string, number, ...string[]]>(
    `EXPLAIN QUERY PLAN SELECT * FROM team_run
     WHERE session_id = ? AND time_updated >= ? AND state IN (${attentionStates.map(() => "?").join(",")})
     ORDER BY time_updated DESC LIMIT 5`,
  )
  .all("main-session", updatedSince, ...attentionStates)
  .map((row) => row.detail)

console.log(
  JSON.stringify(
    {
      rows,
      sessionRows,
      returnedRows: boundedResult.length,
      equivalent,
      oldPath: measure(oldPath),
      indexedBoundedPath: measure(boundedPath),
      queryPlan,
      note: "Synthetic in-memory SQLite microbenchmark; not an end-to-end or production workload measurement.",
    },
    null,
    2,
  ),
)
db.close()
