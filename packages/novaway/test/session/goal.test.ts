import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { and, eq } from "drizzle-orm"
import * as Runs from "../../src/super-agent/store"
import { Goal } from "../../src/session/goal"
import { allowGoalContinuation } from "../../src/session/goal-budget"
import { GoalBudgetTable, GoalTable } from "../../src/session/goal.sql"
import { ProjectID } from "../../src/project/schema"
import { ProjectTable } from "../../src/project/project.sql"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { MessageTable, PartTable, SessionTable, TodoTable } from "../../src/session/session.sql"
import { reviewVersion } from "../../src/session/goal-review"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { SessionUsage } from "../../src/session/usage"
import { Database } from "../../src/storage/db"

const runGoal = <A>(effect: Effect.Effect<A, unknown, Goal.Service>) =>
  Effect.runPromise(effect.pipe(Effect.provide(Goal.layer)))

function seedSession(id: string) {
  const sessionId = SessionID.make(id)
  Database.use((db) => {
    db.insert(ProjectTable).values({ id: ProjectID.global, worktree: "", sandboxes: [] }).onConflictDoNothing().run()
    db.insert(SessionTable)
      .values({ id: sessionId, project_id: ProjectID.global, slug: id, directory: "", title: id, version: "test" })
      .onConflictDoNothing()
      .run()
  })
  return sessionId
}

function seedGoal(sessionId: SessionID, id: string, status: "in_progress" | "paused" | "cancelled") {
  const now = new Date()
  Database.use((db) =>
    db
      .insert(GoalTable)
      .values({
        id,
        session_id: sessionId,
        title: id,
        status,
        priority: "medium",
        progress: 0,
        tags: [],
        created_at: now,
        updated_at: now,
      })
      .run(),
  )
}

describe("GoalService", () => {
  test("checklist revisions invalidate both completion and repair only for the reviewed goal", async () => {
    const sessionId = seedSession("ses_checklist_revision")
    const key = { sessionId, goalId: "goal-checklist-revision" }
    const worker = { ...key, owner: "reviewer" }
    seedGoal(sessionId, key.goalId, "in_progress")
    const since = Date.now()
    const item = { content: '检查 "A"\n结果', status: "completed", priority: "medium" }
    Database.use((db) => db.insert(TodoTable).values({
      ...item, session_id: sessionId, goal_id: key.goalId, position: 0, time_updated: since,
    }).run())
    await runGoal(Effect.gen(function* () {
      const goal = yield* Goal.Service
      expect(yield* goal.claimRun(worker)).toBe(true)
      const reviewed = yield* goal.get(key)
      if (!reviewed) throw new Error("Missing goal")
      const review = { reviewed, evidence: { since, version: reviewVersion(sessionId, since)! }, checklist: [item] }
      Database.use((db) => db.insert(TodoTable).values({
        ...item, session_id: sessionId, goal_id: "unrelated", position: 1, status: "pending",
      }).run())
      expect(yield* goal.renewRun({ ...worker, review })).toBe(true)
      const content = item.content.replace("A", "B")
      Database.use((db) => db.update(TodoTable).set({ content, time_updated: since })
        .where(eq(TodoTable.goal_id, key.goalId)).run())
      expect(yield* goal.renewRun({ ...worker, review })).toBe(false)
      const finish = (checklist: typeof item[]) => goal.update({
        ...key, status: "completed", runGuard: { owner: worker.owner, ...review, checklist },
      })
      expect((yield* finish(review.checklist)).status).toBe("in_progress")
      expect((yield* finish([{ ...item, content }])).status).toBe("completed")
      yield* goal.releaseRun(worker)
    }))
  })
  test("repair authorization rejects changed goals, late evidence, paused runs and lost ownership", async () => {
    const sessionId = seedSession("ses_repair_authorization")
    const key = { sessionId, goalId: "goal-repair-authorization" }
    seedGoal(sessionId, key.goalId, "in_progress")
    const since = Date.now()
    await runGoal(Effect.gen(function* () {
      const goal = yield* Goal.Service
      const worker = { ...key, owner: "original" }
      expect(yield* goal.claimRun({ ...worker, now: since })).toBe(true)
      const reviewed = yield* goal.get(key)
      if (!reviewed) throw new Error("Missing goal")
      const evidence = { since, version: reviewVersion(sessionId, since)! }
      const prior = { ...worker, review: { reviewed, evidence, checklist: [] } }
      expect(yield* goal.renewRun(prior)).toBe(true)
      const revised = yield* goal.update({ ...key, successCriteria: ["Preserve the original document"] })
      expect(yield* goal.renewRun(prior)).toBe(false)
      Database.use((db) => db.insert(MessageTable).values({
        id: MessageID.ascending(), session_id: sessionId, time_created: since + 1,
        data: { role: "user", time: { created: since + 1 }, agent: "build",
          model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") } },
      }).run())
      expect(yield* goal.renewRun({ ...worker, review: { reviewed: revised, evidence, checklist: [] } })).toBe(false)
      const review = { reviewed: revised, evidence: { since, version: reviewVersion(sessionId, since)! }, checklist: [] }
      expect(yield* goal.renewRun({ ...worker, review })).toBe(true)
      yield* goal.update({ ...key, status: "paused" })
      expect(yield* goal.renewRun(worker)).toBe(true)
      expect(yield* goal.renewRun({ ...worker, review })).toBe(false)
      yield* goal.update({ ...key, status: "in_progress" })
      expect(yield* goal.claimRun({ ...key, owner: "recovery", now: since + 120_000 })).toBe(true)
      expect(yield* goal.renewRun({ ...worker, review })).toBe(false)
      yield* goal.releaseRun({ ...key, owner: "recovery" })
    }))
  })

  test("completion rejects replaced or removed evidence in the same database write", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5V32")
    const key = { sessionId, goalId: "goal-review-version" }
    seedGoal(sessionId, key.goalId, "in_progress")
    const since = Date.now()
    const message = MessageID.ascending()
    const part = PartID.ascending()
    const textPart = (text: string) => ({ type: "text" as const, text })
    Database.use((db) => {
      db.insert(MessageTable).values({
        id: message, session_id: sessionId, time_created: since,
        data: { role: "user", time: { created: since }, agent: "build",
          model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") } },
      }).run()
      db.insert(PartTable).values({
        id: part, session_id: sessionId, message_id: message, time_updated: since,
        data: textPart("private material"),
      }).run()
    })
    await runGoal(Effect.gen(function* () {
      const goal = yield* Goal.Service
      const owner = "evidence-review"
      expect(yield* goal.claimRun({ ...key, owner })).toBe(true)
      const finish = (version: string) => goal.update({
        ...key, status: "completed", runGuard: { owner, evidence: { since, version } },
      })
      const before = reviewVersion(sessionId, since)!
      expect(before).not.toContain("private material")
      Database.use((db) => db.update(PartTable).set({
        time_updated: since + 1, data: textPart("changed"),
      }).where(eq(PartTable.id, part)).run())
      expect((yield* finish(before)).status).toBe("in_progress")
      const changed = reviewVersion(sessionId, since)!
      Database.use((db) => db.delete(PartTable).where(eq(PartTable.id, part)).run())
      expect((yield* finish(changed)).status).toBe("in_progress")
      expect((yield* finish(reviewVersion(sessionId, since)!)).status).toBe("completed")
      yield* goal.releaseRun({ ...key, owner })
    }))
  })
  test("a changed goal definition invalidates completion during review without losing its lease", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5X5T")
    const key = { sessionId, goalId: "goal-review-definition" }
    seedGoal(sessionId, key.goalId, "in_progress")
    await runGoal(Effect.gen(function* () {
      const goal = yield* Goal.Service
      const owner = "criterion-review"
      expect(yield* goal.claimRun({ ...key, owner })).toBe(true)
      for (const change of [
        { successCriteria: ["Compile", "Run tests"] },
        { successCriteria: ["Compile", "Check the actual UI"] },
        { title: "Updated task" },
        { description: "Also test offline" },
      ]) {
        const reviewed = yield* goal.get(key)
        if (!reviewed) throw new Error("goal disappeared")
        yield* goal.update({ ...key, ...change })
        expect((yield* goal.update({ ...key, status: "completed", runGuard: { owner, reviewed } })).status)
          .toBe("in_progress")
      }
      const reviewed = yield* goal.get(key)
      if (!reviewed) throw new Error("goal disappeared")
      expect((yield* goal.update({ ...key, status: "completed", runGuard: { owner, reviewed } })).status)
        .toBe("completed")
      yield* goal.releaseRun({ ...key, owner })
    }))
  })
  test("automatic completion rechecks open goal items and excludes cancelled work from progress", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5X4F")
    const goalId = "goal-checklist-race"
    seedGoal(sessionId, goalId, "in_progress")
    const key = { sessionId, goalId }
    await runGoal(Effect.gen(function* () {
      const goal = yield* Goal.Service
      const finish = { ...key, status: "completed" as const, runGuard: { owner: "reviewer" } }
      expect(yield* goal.claimRun({ ...key, owner: "reviewer" })).toBe(true)
      Database.use((db) => db.insert(TodoTable).values(
        ["completed", "pending", "in_progress", "cancelled", "pending"].map((status, position) => ({
          session_id: sessionId,
          goal_id: position === 4 ? "goal-unrelated" : goalId,
          content: "step " + position,
          position,
          status,
          priority: "medium",
        })),
      ).run())
      expect((yield* goal.update(finish)).status).toBe("in_progress")
      expect(yield* goal.getProgress(key)).toMatchObject({ total: 3, completed: 1 })
      const item = (position: number) => and(
        eq(TodoTable.session_id, sessionId),
        eq(TodoTable.goal_id, goalId),
        eq(TodoTable.position, position),
      )
      Database.use((db) => db.update(TodoTable).set({ status: "completed" }).where(item(2)).run())
      expect((yield* goal.update(finish)).status).toBe("in_progress")
      Database.use((db) => db.update(TodoTable).set({ status: "cancelled" }).where(item(1)).run())
      expect(yield* goal.getProgress(key)).toEqual({ total: 2, completed: 2, percentage: 100 })
      expect((yield* goal.list(sessionId))[0].progress).toBe(100)
      expect((yield* goal.update(finish)).status).toBe("completed")
      yield* goal.releaseRun({ ...key, owner: "reviewer" })
    }))
  })
  test("durable retries and recovery reject superseded runs and conflicting goal identities", async () => {
    const sessionId = seedSession("ses_durable_binding")
    const key = { sessionId, goalId: "goal-durable-binding" }
    const input = {
      ...key, title: "Binding", directory: "/tmp/binding", executionConfig: { maxIterations: 5 },
      goal: { text: "Binding", constraints: [], source: "user" as const, requestedBy: "tester",
        acceptanceCriteria: [{ id: "check", text: "passed", required: true }] },
    }
    await Effect.runPromise(Effect.gen(function* () {
      const runs = yield* Runs.Service
      const goals = yield* Goal.Service
      const original = "sa_binding_original"
      const replacement = "sa_binding_replacement"
      yield* runs.createGoalLinked({ ...input, id: original })
      yield* runs.create({ id: replacement, directory: input.directory, goal: input.goal })
      yield* runs.transition(original, "planning")
      yield* runs.transition(original, "ready")
      yield* runs.transition(original, "running")
      const lease = { runID: original, owner: "original-worker", leaseMs: 60_000 }
      expect(yield* runs.claimRunLease(lease)).toBe(true)
      const operation = { ...lease, id: "op-original", instructionID: "check", idempotencyKey: "original" }
      expect((yield* runs.beginOperation(operation)).acquired).toBe(true)
      const reservationID = "reservation-original"
      yield* runs.reserveBudget(original, reservationID, { toolCalls: 1 })
      const bind = (superAgentRunId: string) => goals.update({
        ...key, executionConfig: { maxIterations: 5, mode: "durable", superAgentRunId },
      })
      yield* bind(replacement)
      expect(yield* runs.renewRunLease(lease)).toBe(false)
      expect(yield* runs.claimRunLease(lease)).toBe(false)
      expect((yield* runs.beginOperation({ ...operation, id: "op-new", idempotencyKey: "new" })).acquired).toBe(false)
      expect(yield* runs.operations(original)).toHaveLength(1)
      expect(yield* runs.completeOperation({
        operationID: operation.id, owner: lease.owner, reservationID, settled: { toolCalls: 1 }, result: "late",
      })).toBeUndefined()
      expect((yield* runs.get(original))?.usage.toolCalls).toBe(0)
      yield* runs.transition(original, "cancelling")
      yield* runs.transition(original, "cancelled")
      expect((yield* goals.get(key))?.status).toBe("in_progress")
      yield* runs.reconcileGoal({ ...key, runID: original })
      expect((yield* goals.get(key))?.status).toBe("in_progress")
      const foreign = "sa_binding_foreign"
      yield* runs.create({
        id: foreign, directory: input.directory,
        goal: { ...input.goal, goalId: key.goalId, sessionId: "ses_foreign" },
      })
      yield* bind(foreign)
      expect(yield* runs.createLinked({ ...input, id: "sa_foreign_retry" })).toBeUndefined()
      yield* runs.transition(foreign, "cancelled")
      yield* runs.reconcileGoal({ ...key, runID: foreign })
      expect((yield* goals.get(key))?.status).toBe("in_progress")
      const other = { ...input, goalId: "goal-binding-other", id: "sa_binding_other" }
      yield* runs.createGoalLinked(other)
      yield* bind(other.id)
      expect(yield* runs.createLinked({ ...input, id: "sa_retry" })).toBeUndefined()
      expect(yield* runs.createGoalLinked({ ...input, id: "sa_retry" })).toBeUndefined()
      yield* runs.transition(other.id, "cancelled")
      yield* runs.reconcileGoal({ ...key, runID: other.id })
      expect((yield* goals.get(key))?.status).toBe("in_progress")
      yield* goals.update({
        ...key, executionConfig: { maxIterations: 5, mode: "interactive", superAgentRunId: replacement },
      })
      yield* runs.transition(replacement, "cancelled")
      yield* runs.reconcileGoal({ ...key, runID: replacement })
      expect((yield* goals.get(key))?.status).toBe("in_progress")
      yield* bind(replacement)
      yield* runs.reconcileGoal({ ...key, runID: replacement })
      expect((yield* goals.get(key))?.status).toBe("cancelled")
    }).pipe(Effect.provide(Runs.defaultLayer), Effect.provide(Goal.layer)))
  })

  test("durable goals exclude time spent paused and waiting for approval after reload", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5V2Z")
    const key = { sessionId, goalId: "goal-durable-clock" }
    const id = "sa_durable_clock"
    await Effect.runPromise(
      Effect.gen(function* () {
        const runs = yield* Runs.Service
        yield* runs.createGoalLinked({
          ...key,
          id,
          title: "Clock",
          directory: "/tmp/clock",
          executionConfig: { maxIterations: 5 },
          goal: {
            text: "Clock",
            constraints: [],
            source: "user",
            requestedBy: "tester",
            acceptanceCriteria: [{ id: "check", text: "passed", required: true }],
          },
        })
        yield* runs.transition(id, "planning")
        yield* runs.transition(id, "ready")
        yield* runs.transition(id, "running")
        yield* runs.checkpoint(id, "manual pause")
        for (const status of ["paused", "waiting_approval"] as const) {
          yield* runs.transition(id, status)
          const row = Database.use((db) => db.select().from(GoalTable).where(eq(GoalTable.id, key.goalId)).get())
          expect(row?.paused_at).toBeInstanceOf(Date)
          const now = Date.now()
          Database.use((db) => db.update(GoalTable).set({
            created_at: new Date(now - 65_000),
            paused_at: new Date(now - 60_000),
            paused_duration_ms: 2_000,
          }).where(eq(GoalTable.id, key.goalId)).run())
          const paused = yield* Goal.Service.use((goals) => goals.get(key))
          expect(paused).toMatchObject({ status: "paused", activeMs: 3000 })
          expect(yield* runs.goalActiveMs(key.goalId, sessionId)).toBe(3000)
          yield* runs.transition(id, "running")
          const resumed = yield* Goal.Service.use((goals) => goals.get(key))
          expect(resumed?.status).toBe("in_progress")
          expect(resumed?.activeMs).toBeGreaterThanOrEqual(3000)
          expect(resumed?.activeMs).toBeLessThan(10_000)
          expect(yield* runs.goalActiveMs(key.goalId, sessionId)).toBeLessThan(10_000)
        }
      }).pipe(Effect.provide(Runs.defaultLayer), Effect.provide(Goal.layer)),
    )
  })

  test("does not replace cancellation with a late completion", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5V2P")
    seedGoal(sessionId, "goal-cancel-race", "cancelled")

    const updated = await runGoal(
      Goal.Service.use((goal) => goal.update({ goalId: "goal-cancel-race", sessionId, status: "completed" })),
    )

    expect(updated.status).toBe("cancelled")
  })

  test("does not complete a paused goal", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5V2R")
    seedGoal(sessionId, "goal-paused-race", "paused")

    const updated = await runGoal(
      Goal.Service.use((goal) => goal.update({ goalId: "goal-paused-race", sessionId, status: "completed" })),
    )

    expect(updated.status).toBe("paused")
  })

  test("claims a Goal lease atomically and allows takeover after release", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5V2U")
    seedGoal(sessionId, "goal-lease", "in_progress")

    const first = await runGoal(
      Goal.Service.use((goal) => goal.claimRun({ goalId: "goal-lease", sessionId, owner: "worker-a" })),
    )
    const second = await runGoal(
      Goal.Service.use((goal) => goal.claimRun({ goalId: "goal-lease", sessionId, owner: "worker-b" })),
    )
    expect(first).toBe(true)
    expect(second).toBe(false)

    await runGoal(Goal.Service.use((goal) => goal.releaseRun({ goalId: "goal-lease", sessionId, owner: "worker-a" })))
    const afterRelease = await runGoal(
      Goal.Service.use((goal) => goal.claimRun({ goalId: "goal-lease", sessionId, owner: "worker-b" })),
    )
    expect(afterRelease).toBe(true)
  })

  test("renews before expiry and allows recovery immediately after the renewed lease expires", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5V2X")
    const goalId = "goal-lease-renewal-window"
    seedGoal(sessionId, goalId, "in_progress")

    await runGoal(
      Effect.gen(function* () {
        const goal = yield* Goal.Service
        const now = Date.now()
        const worker = { goalId, sessionId, owner: "worker-a" }
        expect(yield* goal.claimRun({ ...worker, now, leaseMs: 60_000 })).toBe(true)
        expect(yield* goal.claimRun({ ...worker, owner: "worker-b", now: now + 59_000 })).toBe(false)
        expect(yield* goal.renewRun({ ...worker, now: now + 20_000, leaseMs: 60_000 })).toBe(true)
        expect((yield* goal.list(sessionId)).find((item) => item.id === goalId)?.runLeaseUntil?.getTime()).toBe(
          now + 80_000,
        )
        expect(yield* goal.claimRun({ ...worker, owner: "worker-b", now: now + 79_000 })).toBe(false)
        expect(yield* goal.claimRun({ ...worker, owner: "worker-b", now: now + 80_001 })).toBe(true)
      }),
    )
  })
  test("recovers an expired in-progress lease through paused state and excludes outage time from active budget", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJJ6P4C3P5V2Y")
    const goalId = "goal-expired-lease-resume"
    seedGoal(sessionId, goalId, "in_progress")
    const startedAt = Date.now() - 120_000

    await runGoal(
      Effect.gen(function* () {
        const goal = yield* Goal.Service
        expect(
          yield* goal.claimRun({ goalId, sessionId, owner: "crashed-worker", now: startedAt, leaseMs: 60_000 }),
        ).toBe(true)
        expect(
          yield* goal.claimRun({
            goalId,
            sessionId,
            owner: "recovery-worker",
            now: startedAt + 90_000,
            allowPaused: true,
          }),
        ).toBe(true)
        const recovered = yield* goal.get({ goalId, sessionId })
        expect(recovered?.status).toBe("paused")
        expect(recovered?.runLeaseUntil?.getTime()).toBe(startedAt + 150_000)
        expect(
          Database.use((db) => db.select().from(GoalTable).where(eq(GoalTable.id, goalId)).get())?.paused_at,
        ).toEqual(new Date(startedAt + 60_000))
        const resumed = yield* goal.update({
          goalId,
          sessionId,
          status: "in_progress",
          runGuard: { owner: "recovery-worker" },
        })
        expect(resumed.status).toBe("in_progress")
        expect(
          Database.use((db) => db.select().from(GoalTable).where(eq(GoalTable.id, goalId)).get())?.paused_duration_ms,
        ).toBeGreaterThanOrEqual(30_000)
        expect(yield* goal.renewRun({ goalId, sessionId, owner: "crashed-worker", now: startedAt + 90_000 })).toBe(
          false,
        )
      }),
    )
  })

  test("rejects worker transitions after expiry, takeover, or cancellation", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5V2W")
    const goalId = "goal-lease-fencing"
    seedGoal(sessionId, goalId, "in_progress")

    await runGoal(
      Effect.gen(function* () {
        const goal = yield* Goal.Service
        const worker = { goalId, sessionId, owner: "worker-a" }
        const next = { ...worker, owner: "worker-b" }
        const now = Date.now()
        expect(yield* goal.claimRun({ ...worker, now: now - 30_000, leaseMs: 30_000 })).toBe(true)
        expect(yield* goal.renewRun({ ...worker, now })).toBe(false)
        expect((yield* goal.update({ goalId, sessionId, status: "completed", runGuard: worker })).status).toBe(
          "in_progress",
        )
        expect(yield* goal.claimRun({ ...next, now })).toBe(true)
        expect((yield* goal.update({ goalId, sessionId, status: "paused", runGuard: {} })).status).toBe("in_progress")
        expect((yield* goal.update({ goalId, sessionId, status: "paused", runGuard: worker })).status).toBe(
          "in_progress",
        )
        expect((yield* goal.update({ goalId, sessionId, status: "paused", runGuard: next })).status).toBe("paused")
        yield* goal.update({ goalId, sessionId, status: "cancelled" })
        expect((yield* goal.update({ goalId, sessionId, status: "paused" })).status).toBe("cancelled")
        expect((yield* goal.update({ goalId, sessionId, status: "in_progress" })).status).toBe("cancelled")
        expect((yield* goal.update({ goalId, sessionId, status: "paused", runGuard: next })).status).toBe("cancelled")
      }),
    )
  })

  test("renews a paused goal while its owner is waiting for resume", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJJ6P4C3P5VX")
    seedGoal(sessionId, "goal-lease-paused", "in_progress")
    const worker = { goalId: "goal-lease-paused", sessionId, owner: "worker-paused" }

    await runGoal(
      Effect.gen(function* () {
        const goal = yield* Goal.Service
        expect(yield* goal.claimRun(worker)).toBe(true)
        yield* goal.update({
          goalId: worker.goalId,
          sessionId,
          status: "paused",
          executionConfig: { maxIterations: 2, pauseRequested: true },
        })
        const input = { goalId: worker.goalId, sessionId }
        yield* goal.budget({ ...input, startedAt: Date.now() })
        const usage = { ...input, sessionTokensTotal: 0, additionalTokens: 15 }
        expect((yield* goal.syncBudget({ ...usage, runGuard: worker }))?.tokens).toBe(15)
        expect(yield* goal.syncBudget({ ...usage, runGuard: { owner: "other-worker" } })).toBeNull()
        expect((yield* goal.get(input))?.status).toBe("paused")
        expect(yield* goal.renewRun(worker)).toBe(true)
        expect(yield* goal.renewRun({ ...worker, owner: "other-worker" })).toBe(false)
      }),
    )
  })

  test("ignores malformed persisted execution configuration", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5V2V")
    Database.use((db) =>
      db
        .insert(GoalTable)
        .values({
          id: "goal-invalid-config",
          session_id: sessionId,
          title: "invalid",
          status: "in_progress",
          priority: "medium",
          progress: 0,
          tags: [],
          execution_config: "{not-json}",
          created_at: new Date(),
          updated_at: new Date(),
        })
        .run(),
    )

    const goals = await runGoal(Goal.Service.use((goal) => goal.list(sessionId)))
    expect(goals.find((goal) => goal.id === "goal-invalid-config")?.executionConfig).toBeNull()
  })

  test("cancels only an in-progress goal", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5V2Q")
    seedGoal(sessionId, "goal-cancel-active", "in_progress")

    const updated = await runGoal(
      Goal.Service.use((goal) => goal.update({ goalId: "goal-cancel-active", sessionId, status: "cancelled" })),
    )

    expect(updated.status).toBe("cancelled")
  })

  test("round-trips the durable execution profile", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5W")
    await runGoal(
      Goal.Service.use((goal) =>
        goal.create({
          sessionId,
          title: "durable goal",
          status: "in_progress",
          executionConfig: {
            maxIterations: 0,
            mode: "durable",
            superAgentRunId: "sa_test_run",
          },
        }),
      ),
    )

    const goals = await runGoal(Goal.Service.use((goal) => goal.list(sessionId)))
    expect(goals.find((goal) => goal.title === "durable goal")?.executionConfig).toEqual({
      maxIterations: 0,
      mode: "durable",
      superAgentRunId: "sa_test_run",
    })
  })
})

describe("GoalBudget", () => {
  test("allows continuation without limits", () => {
    expect(
      allowGoalContinuation({ budget: { turns: 9, tokens: 999_999, startedAt: 0 }, limits: {}, now: 10_000 }),
    ).toEqual({ allowed: true })
  })

  test("stops at the token limit", () => {
    const permit = allowGoalContinuation({
      budget: { turns: 1, tokens: 500, startedAt: 0 },
      limits: { maxTokens: 500 },
      now: 0,
    })
    expect(permit).toEqual({ allowed: false, reason: "max_tokens", detail: "token 预算已用 500/500" })
  })

  test("stops when the active window is exhausted", () => {
    const permit = allowGoalContinuation({
      budget: { turns: 1, tokens: 0, startedAt: 1_000 },
      limits: { maxActiveMs: 2_000 },
      now: 3_500,
    })
    expect(permit).toEqual({ allowed: false, reason: "max_active_ms", detail: "已执行 3s，上限 2s" })
  })

  test("excludes explicitly paused time from the active-time limit", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5V2Y")
    seedGoal(sessionId, "goal-budget-paused-time", "in_progress")
    await runGoal(
      Goal.Service.use((goal) => goal.budget({ goalId: "goal-budget-paused-time", sessionId, startedAt: 1_000 })),
    )

    Database.use((db) =>
      db
        .update(GoalTable)
        .set({ status: "paused", paused_at: new Date(Date.now() - 5_000), paused_duration_ms: 3_000 })
        .where(eq(GoalTable.id, "goal-budget-paused-time"))
        .run(),
    )
    const pausedBudget = await runGoal(
      Goal.Service.use((goal) => goal.budget({ goalId: "goal-budget-paused-time", sessionId, startedAt: 1_000 })),
    )
    const permit = allowGoalContinuation({
      budget: pausedBudget,
      limits: { maxActiveMs: 2_000 },
      now: 10_000,
    })

    expect(permit).toEqual({ allowed: true })

    await runGoal(
      Goal.Service.use((goal) => goal.update({ goalId: "goal-budget-paused-time", sessionId, status: "in_progress" })),
    )
    const resumed = Database.use((db) =>
      db.select().from(GoalTable).where(eq(GoalTable.id, "goal-budget-paused-time")).get(),
    )
    expect(resumed?.paused_at).toBeNull()
    expect(resumed?.paused_duration_ms).toBeGreaterThanOrEqual(7_000)
  })

  test("persists the budget across reads and accumulates charges", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5V2S")
    seedGoal(sessionId, "goal-budget-persist", "in_progress")
    Database.use((db) => db.update(SessionTable).set({ tokens_input: 100 }).where(eq(SessionTable.id, sessionId)).run())

    const created = await runGoal(
      Goal.Service.use((goal) => goal.budget({ goalId: "goal-budget-persist", sessionId, startedAt: 1_000 })),
    )
    expect(created).toEqual({ turns: 0, tokens: 0, startedAt: 1_000 })

    const reread = await runGoal(
      Goal.Service.use((goal) => goal.budget({ goalId: "goal-budget-persist", sessionId, startedAt: 9_999 })),
    )
    expect(reread.startedAt).toBe(1_000)

    Database.use((db) => db.update(SessionTable).set({ tokens_input: 130 }).where(eq(SessionTable.id, sessionId)).run())
    const charged = await runGoal(
      Goal.Service.use((goal) =>
        goal.syncBudget({ goalId: "goal-budget-persist", sessionId, sessionTokensTotal: 130, completedTurn: true }),
      ),
    )
    expect(charged).toEqual({ turns: 1, tokens: 30, startedAt: 1_000 })
    const rereadSameTotal = await runGoal(
      Goal.Service.use((goal) =>
        goal.syncBudget({ goalId: "goal-budget-persist", sessionId, sessionTokensTotal: 130 }),
      ),
    )
    expect(rereadSameTotal?.tokens).toBe(30)

    Database.use((db) => db.update(SessionTable).set({ tokens_input: 155 }).where(eq(SessionTable.id, sessionId)).run())
    const recoveredAfterUncommittedTurn = await runGoal(
      Goal.Service.use((goal) =>
        goal.syncBudget({ goalId: "goal-budget-persist", sessionId, sessionTokensTotal: 155 }),
      ),
    )
    expect(recoveredAfterUncommittedTurn).toEqual({ turns: 1, tokens: 55, startedAt: 1_000 })
  })

  test("fences token accounting to the current active lease owner", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5V2Y")
    const goalId = "goal-budget-lease-fence"
    seedGoal(sessionId, goalId, "in_progress")

    await runGoal(
      Effect.gen(function* () {
        const goal = yield* Goal.Service
        expect(yield* goal.claimRun({ goalId, sessionId, owner: "worker-a" })).toBe(true)
        yield* goal.budget({ goalId, sessionId, startedAt: Date.now() })
        expect(
          yield* goal.syncBudget({
            goalId,
            sessionId,
            sessionTokensTotal: 50,
            completedTurn: true,
            runGuard: { owner: "worker-b" },
          }),
        ).toBeNull()
        expect(
          yield* goal.syncBudget({
            goalId,
            sessionId,
            sessionTokensTotal: 50,
            completedTurn: true,
            runGuard: { owner: "worker-a" },
          }),
        ).toMatchObject({ turns: 1, tokens: 50 })
      }),
    )
  })

  test("accounts for descendant subagent usage without double-charging its baseline", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5V2Z")
    const childId = SessionID.make("ses_01J5Y5H0AH4Q4NXJ6P4C3P5V30")
    const goalId = "goal-budget-session-tree"
    seedGoal(sessionId, goalId, "in_progress")
    Database.use((db) =>
      db
        .insert(SessionTable)
        .values({
          id: childId,
          project_id: ProjectID.global,
          parent_id: sessionId,
          slug: childId,
          directory: "",
          title: "subagent",
          version: "test",
          tokens_input: 30,
        })
        .run(),
    )
    Database.use((db) => db.update(SessionTable).set({ tokens_input: 100 }).where(eq(SessionTable.id, sessionId)).run())

    await runGoal(
      Effect.gen(function* () {
        const goal = yield* Goal.Service
        const baseline = yield* goal.budget({ goalId, sessionId, startedAt: 1_000 })
        expect(baseline.tokens).toBe(0)
        Database.use((db) =>
          db.update(SessionTable).set({ tokens_input: 50 }).where(eq(SessionTable.id, childId)).run(),
        )
        const tree = yield* SessionUsage.tree(sessionId)
        const charged = yield* goal.syncBudget({
          goalId,
          sessionId,
          sessionTokensTotal: tree.total.tokens.total,
        })
        expect(charged?.tokens).toBe(20)
      }),
    )
  })

  test("drops the budget row when the goal is deleted", async () => {
    const sessionId = seedSession("ses_01J5Y5H0AH4Q4NXJ6P4C3P5V2T")
    seedGoal(sessionId, "goal-budget-cascade", "in_progress")
    await runGoal(
      Goal.Service.use((goal) => goal.budget({ goalId: "goal-budget-cascade", sessionId, startedAt: 1_000 })),
    )

    await runGoal(Goal.Service.use((goal) => goal.delete({ goalId: "goal-budget-cascade", sessionId })))

    const rows = Database.use((db) => db.select().from(GoalBudgetTable).all())
    expect(rows.some((row) => row.goal_id === "goal-budget-cascade")).toBe(false)
  })
})
