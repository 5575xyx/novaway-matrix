import { describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { migrate } from "drizzle-orm/bun-sqlite/migrator"
import { readFileSync, readdirSync } from "fs"
import path from "path"

const target = "20261106000000_session_scope"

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

describe("session scope migration", () => {
  test("receipt upgrade preserves legacy sessions and restores the pre-upgrade copy", () => {
    const sqlite = new Database(":memory:")
    const entries = migrations()
    const index = entries.findIndex((entry) => entry.name === "20261216090457_prompt_receipt")
    expect(index).toBeGreaterThan(0)
    const db = drizzle({ client: sqlite })
    migrate(db, entries.slice(0, index))
    sqlite.run("INSERT INTO project (id, worktree, time_created, time_updated, sandboxes) VALUES ('p','/tmp',1,1,'[]')")
    sqlite.run(
      "INSERT INTO session (id, project_id, slug, directory, title, version, time_created, time_updated) VALUES ('s','p','s','/tmp','old','1',1,1)",
    )
    const backup = sqlite.serialize()
    migrate(db, entries.slice(index, index + 1))
    const legacy = "SELECT title, scope FROM session WHERE id = 's'"
    expect(sqlite.query(legacy).get()).toEqual({ title: "old", scope: "project" })
    sqlite.run("PRAGMA foreign_keys = ON")
    const insert = "INSERT INTO prompt_receipt VALUES ('m','s','digest',1)"
    sqlite.run(insert)
    expect(() => sqlite.run(insert)).toThrow()
    sqlite.run("DELETE FROM session WHERE id = 's'")
    expect(sqlite.query("SELECT * FROM prompt_receipt").all()).toEqual([])
    const restored = Database.deserialize(backup)
    expect(restored.query(legacy).get()).toEqual({ title: "old", scope: "project" })
    expect(restored.query("SELECT name FROM sqlite_master WHERE name = 'prompt_receipt'").all()).toEqual([])
    restored.close()
    sqlite.close()
  })

  test("marks existing sessions as project scoped", () => {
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
      ["session_1", "project_1", "session", "/tmp/project", "title", "1", 1, 1],
    )

    migrate(db, entries.slice(index))

    expect(sqlite.query("SELECT scope FROM session WHERE id = ?").get("session_1")).toEqual({ scope: "project" })
  })

  test("uses the composite index for recent TeamRun lookups", () => {
    const sqlite = new Database(":memory:")
    migrate(drizzle({ client: sqlite }), migrations())
    const plan = sqlite
      .query<
        { detail: string },
        []
      >("EXPLAIN QUERY PLAN SELECT * FROM team_run WHERE session_id = 'session_1' AND time_updated >= 0 AND state IN ('done') ORDER BY time_updated DESC LIMIT 5")
      .all()

    expect(plan.some((row) => row.detail.includes("team_run_session_updated_idx"))).toBe(true)
  })
})
