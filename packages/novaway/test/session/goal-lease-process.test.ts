import { expect, test } from "bun:test"
import { tmpdir } from "../fixture/fixture"

const cwd = process.cwd()

test("Goal lease claim is exclusive across independent Bun processes", async () => {
  await using tmp = await tmpdir()
  const database = `${tmp.path}/goal-lease.sqlite`
  const sessionID = "ses_01J5Y5H0AH4Q4NXJ6P4C3P5V3A"
  const goalID = "goal-process-lease"
  const env = { ...process.env, NOVAWAY_DB: database, NOVAWAY_DISABLE_AUTOPROVISION: "1" }
  const run = async (source: string) => {
    const child = Bun.spawn([process.execPath, "-e", source], {
      cwd,
      env,
      stdout: "pipe",
      stderr: "pipe",
    })
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    if (exitCode !== 0) throw new Error(`goal lease worker exited ${exitCode}: ${stderr}`)
    return stdout.trim().split("\n").at(-1)
  }

  const seeded = await run(`
    import { Database } from "./src/storage/db.ts"
    import { ProjectTable } from "./src/project/project.sql.ts"
    import { ProjectID } from "./src/project/schema.ts"
    import { GoalTable } from "./src/session/goal.sql.ts"
    import { SessionTable } from "./src/session/session.sql.ts"
    import { Goal } from "./src/session/goal.ts"
    import { Effect } from "effect"
    Database.use((db) => {
      db.insert(ProjectTable).values({ id: ProjectID.global, worktree: "", sandboxes: [] }).onConflictDoNothing().run()
      db.insert(SessionTable).values({ id: "${sessionID}", project_id: ProjectID.global, slug: "process-lease", directory: "", title: "process lease", version: "test" }).run()
      db.insert(GoalTable).values({ id: "${goalID}", session_id: "${sessionID}", title: "process lease", status: "in_progress", priority: "medium", progress: 0, tags: [], created_at: new Date(), updated_at: new Date() }).run()
    })
    await Effect.runPromise(Goal.Service.use((goal) => goal.budget({ goalId: "${goalID}", sessionId: "${sessionID}" as never, startedAt: Date.now() })).pipe(Effect.provide(Goal.layer)))
    Database.close()
    console.log("seeded")
  `)
  expect(seeded).toBe("seeded")

  const claim = `
    import { Effect } from "effect"
    import { Goal } from "./src/session/goal.ts"
    import { Database } from "./src/storage/db.ts"
    const claimed = await Effect.runPromise(Goal.Service.use((goal) => goal.claimRun({ goalId: "${goalID}", sessionId: "${sessionID}" as never, owner: "OWNER_PLACEHOLDER" })).pipe(Effect.provide(Goal.layer)))
    Database.close()
    console.log(JSON.stringify({ owner: "OWNER_PLACEHOLDER", claimed }))
  `
  const owners = Array.from({ length: 8 }, (_, index) => `worker-${index + 1}`)
  const results = await Promise.all(owners.map((owner) => run(claim.replaceAll("OWNER_PLACEHOLDER", owner)))).then(
    (values) => values.map((value) => JSON.parse(value!)) as { owner: string; claimed: boolean }[],
  )
  expect(results).toHaveLength(owners.length)
  expect(results.filter((result) => result.claimed)).toHaveLength(1)
  const winner = results.find((result) => result.claimed)!.owner

  const takeover = await run(`
    import { Effect } from "effect"
    import { Goal } from "./src/session/goal.ts"
    import { Database } from "./src/storage/db.ts"
    const claimed = await Effect.runPromise(Goal.Service.use((goal) => goal.claimRun({ goalId: "${goalID}", sessionId: "${sessionID}" as never, owner: "recovery", now: Date.now() + 60_001 })).pipe(Effect.provide(Goal.layer)))
    Database.close()
    console.log(JSON.stringify(claimed))
  `)
  expect(takeover).toBe("true")

  const staleWrite = await run(`
    import { Effect } from "effect"
    import { Goal } from "./src/session/goal.ts"
    import { Database } from "./src/storage/db.ts"
    const result = await Effect.runPromise(Goal.Service.use((goal) => Effect.gen(function* () {
      const rejected = yield* goal.syncBudget({ goalId: "${goalID}", sessionId: "${sessionID}" as never, sessionTokensTotal: 500, additionalTokens: 500, completedTurn: true, runGuard: { owner: "${winner}" } })
      const budget = yield* goal.budget({ goalId: "${goalID}", sessionId: "${sessionID}" as never, startedAt: Date.now() })
      return { rejected: rejected === null, tokens: budget.tokens, turns: budget.turns }
    })).pipe(Effect.provide(Goal.layer)))
    Database.close()
    console.log(JSON.stringify(result))
  `)
  expect(JSON.parse(staleWrite!)).toEqual({ rejected: true, tokens: 0, turns: 0 })
}, 30_000)
