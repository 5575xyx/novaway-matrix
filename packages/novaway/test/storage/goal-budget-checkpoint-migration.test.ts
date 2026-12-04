import { describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { migrate } from "drizzle-orm/bun-sqlite/migrator"
import { readFileSync, readdirSync } from "fs"
import path from "path"

const target = "20261202130000_goal_budget_token_checkpoint"

function migrations() {
  return readdirSync(path.join(import.meta.dirname, "../../migration"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({
      name: entry.name,
      timestamp: Number(entry.name.split("_")[0]),
      sql: readFileSync(path.join(import.meta.dirname, "../../migration", entry.name, "migration.sql"), "utf-8"),
    }))
    .sort((a, b) => a.timestamp - b.timestamp)
}

describe("goal budget token checkpoint migration", () => {
  test("backfills existing session usage to avoid charging historical tokens twice", () => {
    const sqlite = new Database(":memory:")
    const db = drizzle({ client: sqlite })
    const entries = migrations()
    const index = entries.findIndex((entry) => entry.name === target)

    expect(index).toBeGreaterThan(0)

    migrate(db, entries.slice(0, index))
    sqlite.run(
      "INSERT INTO project (id, worktree, vcs, name, time_created, time_updated, sandboxes) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ["project_1", "/tmp/project", "git", "project", 1, 1, "[]"],
    )
    sqlite.run(
      "INSERT INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ["session_1", "project_1", "session", "/tmp/project", "title", "test", 1, 1],
    )
    sqlite.run(
      "UPDATE session SET tokens_input = 100, tokens_output = 25, tokens_reasoning = 5, tokens_cache_read = 10, tokens_cache_write = 2 WHERE id = ?",
      ["session_1"],
    )
    sqlite.run(
      "INSERT INTO session (id, project_id, parent_id, slug, directory, title, version, time_created, time_updated, tokens_input, tokens_output) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ["session_child", "project_1", "session_1", "child", "/tmp/project", "child", "test", 2, 2, 7, 3],
    )
    sqlite.run(
      "INSERT INTO goal (id, session_id, title, status, priority, progress, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ["goal_1", "session_1", "goal", "in_progress", "medium", 0, 1, 1],
    )
    sqlite.run(
      "INSERT INTO goal_budget (goal_id, session_id, turns, tokens, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ["goal_1", "session_1", 2, 80, 1, 1],
    )

    migrate(db, entries.slice(index))

    expect(sqlite.query("SELECT session_tokens_total FROM goal_budget WHERE goal_id = ?").get("goal_1")).toEqual({
      session_tokens_total: 152,
    })
    sqlite.close()
  })
})
