import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { AgentTaskTable } from "@/team/team.sql"
import { Database } from "@/storage/db"
import { eq } from "drizzle-orm"
import {
  SuperAgentStore,
  SuperAgentStoreLayer,
  SuperAgentRecoveryCoordinator,
  SuperAgentRepairCoordinator,
  RepairStrategyRegistry,
  builtinRepairStrategy,
  SuperAgentOutboxWorker,
} from "../../src/super-agent"
import type { Goal } from "../../src/super-agent"
import { SuperAgentVerificationCoordinator } from "../../src/super-agent/verification-coordinator"
import { VerifierRegistry } from "../../src/super-agent/verification"
import { currentVerificationEnvironment } from "../../src/super-agent/validity"
import { SuperAgentRunTable } from "../../src/super-agent/super-agent.sql"

const goal: Goal = {
  text: "persist a super-agent run",
  constraints: [],
  source: "user",
  requestedBy: "test-user",
  acceptanceCriteria: [{ id: "persisted", text: "the run is readable after a store reload", required: true }],
}

const run = <A>(effect: Effect.Effect<A, unknown, SuperAgentStore>) =>
  Effect.runPromise(effect.pipe(Effect.provide(SuperAgentStoreLayer)))

describe("SuperAgentStore", () => {
  test("only the current worker can consume a pending replan and record its fallback once", async () => {
    await run(SuperAgentStore.use((store) => Effect.gen(function* () {
      const runID = "replan-" + Date.now()
      const initial = yield* store.create({ id: runID, directory: "/tmp/super-agent", goal })
      for (const status of ["planning", "ready", "running"] as const) yield* store.transition(runID, status)
      const saved = yield* store.updateGraph(runID, {
        ...initial.graph,
        pendingReplan: { taskID: initial.graph.rootTaskID, code: "tool_failed", fallback: "needs_review" },
      }, initial.graph.version)
      const version = saved!.graph.version
      const fallback = (owner: string, expected = version) => store.transitionWithEvent(runID, "needs_review", {
        type: "run_status_changed", at: Date.now(), payload: { source: "dynamic-replan" },
      }, { status: "running", version: expected, owner })
      yield* store.claimRunLease({ runID, owner: "old", leaseMs: 1000, now: Date.now() - 5000 })
      expect(yield* fallback("old")).toBeUndefined()
      yield* store.claimRunLease({ runID, owner: "new", leaseMs: 60000 })
      expect(yield* fallback("old")).toBeUndefined()
      expect(yield* fallback("new", version - 1)).toBeUndefined()
      yield* store.checkpoint(runID, "user pause")
      yield* store.transition(runID, "paused")
      expect(yield* fallback("new")).toBeUndefined()
      expect((yield* store.get(runID))?.graph.pendingReplan).toBeDefined()
      yield* store.transition(runID, "running")
      const resolved = yield* fallback("new")
      expect(resolved?.run.graph.version).toBe(version + 1)
      expect(resolved?.run.graph.pendingReplan).toBeUndefined()
      expect(yield* fallback("new")).toBeUndefined()
      yield* store.transition(runID, "running")
      expect((yield* store.get(runID))?.graph.pendingReplan).toBeUndefined()
      expect((yield* store.events(runID)).filter((event) => event.payload.source === "dynamic-replan")).toHaveLength(1)
    })))
  })

  test("an edit during targeted verification requires a fresh test before completion", async () => {
    await run(SuperAgentStore.use((store) => Effect.gen(function* () {
      const runID = "late-write-" + Date.now()
      const initial = yield* store.create({ id: runID, directory: "/tmp/super-agent", goal })
      for (const status of ["planning", "ready", "running", "needs_review"] as const) yield* store.transition(runID, status)
      const base = { runID, taskID: initial.graph.rootTaskID, acceptanceIDs: ["persisted"] }
      const at = Date.now() - 100
      const sample = { ...base, id: runID + "-test", kind: "test" as const, source: "tool:bash", measured: "pass", capturedAt: at }
      yield* store.evidence(sample)
      const registry = new VerifierRegistry()
      registry.register({
        id: "late-write", version: "1",
        async verify(input) {
          if (input.evidence.length === 1) await Effect.runPromise(store.evidence({
            ...base, id: runID + "-edit", source: "tool:write", kind: "file", acceptanceIDs: ["other"], capturedAt: at + 1,
          }))
          return { outcome: "pass", evidenceIDs: [input.evidence.at(-1)!.id], reason: "reported success" }
        },
      })
      const coordinator = new SuperAgentVerificationCoordinator(store, registry)
      const verify = () => coordinator.verifyAndFinish({ runID, verifierID: "late-write", acceptanceID: "persisted", summary: "checked" })
      const rejected = yield* verify()
      expect(rejected.completed).toBe(false)
      expect(rejected.run.status).toBe("needs_review")
      expect(rejected.verifications[0].outcome).toBe("stale")
      expect(rejected.run.graph.nodes[0].status).not.toBe("succeeded")
      yield* store.evidence({ ...sample, id: runID + "-retest", capturedAt: at + 2 })
      expect((yield* verify()).completed).toBe(true)
    })))
  })

  test("a failed criterion verifier leaves a reviewable run without storing provider error content", async () => {
    const registry = new VerifierRegistry()
    registry.register({
      id: "offline",
      version: "1",
      async verify() {
        throw new Error("private connection details")
      },
    })
    const result = await run(
      SuperAgentStore.use((store) =>
        Effect.gen(function* () {
          const current = yield* store.create({ id: `sa_offline_${Date.now()}`, directory: "/tmp/super-agent", goal })
          for (const status of ["planning", "ready", "running", "verifying", "needs_review"] as const)
            yield* store.transition(current.id, status)
          return yield* new SuperAgentVerificationCoordinator(store, registry).verifyAndFinish({
            runID: current.id,
            acceptanceID: "persisted",
            verifierID: "offline",
            summary: "retry",
          })
        }),
      ),
    )
    expect(result.run.status).toBe("needs_review")
    expect(result.completed).toBe(false)
    expect(result.verifications[0]?.outcome).toBe("unverified")
    expect(JSON.stringify(result)).not.toContain("private connection details")
  })
  test("persists runs, ordered events, and verification records", async () => {
    const created = await run(
      SuperAgentStore.use((store) =>
        Effect.gen(function* () {
          const created = yield* store.create({ id: `sa_store_${Date.now()}`, directory: "/tmp/super-agent", goal })
          yield* store.appendEvent({
            runID: created.id,
            type: "run_created",
            at: 1,
            payload: { status: created.status },
          })
          yield* store.appendEvent({
            runID: created.id,
            type: "plan_created",
            at: 2,
            payload: { graphID: created.graph.id },
          })
          yield* store.evidence({
            id: `${created.id}:evidence-1`,
            runID: created.id,
            taskID: created.graph.rootTaskID,
            kind: "test",
            source: "store test",
            measured: "pass",
            acceptanceIDs: ["persisted"],
            capturedAt: 2,
          })
          yield* store.verification({
            id: `${created.id}:verification`,
            runID: created.id,
            acceptanceID: "persisted",
            verifierID: "test",
            verifierVersion: "1",
            environmentID: currentVerificationEnvironment(),
            outcome: "pass",
            evidenceIDs: [`${created.id}:evidence-1`],
            reason: "store test",
            createdAt: 3,
          })
          yield* store.appendEvent({
            runID: created.id,
            type: "verification_recorded",
            at: 3,
            payload: {
              verificationID: `${created.id}:verification`,
              acceptanceID: "persisted",
              outcome: "pass",
              environmentID: currentVerificationEnvironment(),
            },
          })
          return created
        }),
      ),
    )

    const loaded = await run(SuperAgentStore.use((store) => store.get(created.id)))
    expect(loaded?.id).toBe(created.id)
    expect(loaded?.goal.acceptanceCriteria[0]?.id).toBe("persisted")

    const events = await run(SuperAgentStore.use((store) => store.events(created.id)))
    expect(events.map((event) => event.sequence)).toEqual([1, 2, 3])
    expect(events.map((event) => event.type)).toEqual(["run_created", "plan_created", "verification_recorded"])

    const pendingOutbox = await run(SuperAgentStore.use((store) => store.outbox(created.id)))
    expect(pendingOutbox).toHaveLength(3)
    expect(pendingOutbox.every((event) => event.status === "pending")).toBe(true)
    const acknowledged = await run(SuperAgentStore.use((store) => store.ackOutbox(pendingOutbox[0]!.eventID)))
    expect(acknowledged?.status).toBe("acked")
    expect(acknowledged?.attempts).toBe(1)
    const duplicateAck = await run(SuperAgentStore.use((store) => store.ackOutbox(pendingOutbox[0]!.eventID)))
    expect(duplicateAck?.attempts).toBe(1)
    expect((await run(SuperAgentStore.use((store) => store.outbox(created.id)))).map((event) => event.eventID)).toEqual(
      [pendingOutbox[1]!.eventID, pendingOutbox[2]!.eventID],
    )

    const verifications = await run(SuperAgentStore.use((store) => store.verifications(created.id)))
    expect(verifications).toHaveLength(1)
    expect(verifications[0]?.outcome).toBe("pass")
    expect(verifications[0]?.environmentID).toBe(currentVerificationEnvironment())
  })

  test("projects the durable TaskNode graph into the task board", async () => {
    const created = await run(
      SuperAgentStore.use((store) =>
        store.create({ id: `sa_projection_${Date.now()}`, directory: "/tmp/super-agent", goal }),
      ),
    )
    const projected = Database.use((db) =>
      db
        .select()
        .from(AgentTaskTable)
        .where(eq(AgentTaskTable.team_id, `super-agent:${created.id}`))
        .all(),
    )
    expect(projected).toHaveLength(created.graph.nodes.length)
    expect(projected[0]?.metadata).toMatchObject({
      projection: "super-agent-task-node",
      sourceRunID: created.id,
      graphVersion: created.graph.version,
    })

    const node = created.graph.nodes[0]!
    const nextGraph = {
      ...created.graph,
      version: created.graph.version + 1,
      nodes: created.graph.nodes.map((candidate) =>
        candidate.id === node.id ? { ...candidate, status: "running" as const, updatedAt: Date.now() } : candidate,
      ),
    }
    await run(SuperAgentStore.use((store) => store.updateGraph(created.id, nextGraph, created.graph.version)))
    const updated = Database.use((db) =>
      db
        .select()
        .from(AgentTaskTable)
        .where(eq(AgentTaskTable.id, `sa:${created.id}:${node.id}`))
        .get(),
    )
    expect(updated?.status).toBe("in_progress")
    expect((updated?.metadata as Record<string, unknown>).sourceStatus).toBe("running")

    Database.use((db) =>
      db
        .delete(AgentTaskTable)
        .where(eq(AgentTaskTable.team_id, `super-agent:${created.id}`))
        .run(),
    )
    expect(
      await run(SuperAgentStore.use((store) => store.rebuildTaskProjections("/tmp/super-agent"))),
    ).toBeGreaterThanOrEqual(1)
    const repaired = Database.use((db) =>
      db
        .select()
        .from(AgentTaskTable)
        .where(eq(AgentTaskTable.id, `sa:${created.id}:${node.id}`))
        .get(),
    )
    expect(repaired?.status).toBe("in_progress")
  })
  test("deduplicates idempotent events and persists resumable checkpoints", async () => {
    const created = await run(
      SuperAgentStore.use((store) =>
        store.create({ id: `sa_checkpoint_${Date.now()}`, directory: "/tmp/super-agent", goal }),
      ),
    )
    const input = {
      runID: created.id,
      type: "operation_started",
      at: 4,
      idempotencyKey: `${created.id}:operation:1`,
      payload: { operationID: "operation-1" },
    } as const
    const first = await run(SuperAgentStore.use((store) => store.appendEvent(input)))
    const duplicate = await run(SuperAgentStore.use((store) => store.appendEvent(input)))
    expect(duplicate).toMatchObject({ eventID: first.eventID, sequence: first.sequence })

    const checkpoint = await run(SuperAgentStore.use((store) => store.checkpoint(created.id, "manual pause")))
    expect(checkpoint?.runID).toBe(created.id)
    const loaded = await run(SuperAgentStore.use((store) => store.get(created.id)))
    expect(loaded?.checkpointID).toBe(checkpoint?.id)

    const paused = await run(SuperAgentStore.use((store) => store.transition(created.id, "planning")))
    expect(paused?.status).toBe("planning")
    const ready = await run(SuperAgentStore.use((store) => store.transition(created.id, "ready")))
    expect(ready?.status).toBe("ready")
    const running = await run(SuperAgentStore.use((store) => store.transition(created.id, "running")))
    expect(running?.status).toBe("running")
    const suspended = await run(SuperAgentStore.use((store) => store.transition(created.id, "paused")))
    expect(suspended?.status).toBe("paused")
  })

  test("does not rerun an operation after its lease becomes unknown", async () => {
    const created = await run(
      SuperAgentStore.use((store) =>
        store.create({ id: `sa_operation_${Date.now()}`, directory: "/tmp/super-agent", goal }),
      ),
    )
    const input = {
      id: `${created.id}:operation:1`,
      runID: created.id,
      instructionID: `${created.id}:instruction:1`,
      idempotencyKey: `${created.id}:idempotency:1`,
      leaseMs: 1,
    }
    const first = await run(SuperAgentStore.use((store) => store.beginOperation(input)))
    const duplicate = await run(SuperAgentStore.use((store) => store.beginOperation(input)))
    expect(duplicate).toMatchObject({ id: first.id, status: "started" })
    const reservationID = `${first.id}:budget`
    await run(SuperAgentStore.use((store) => store.reserveBudget(created.id, reservationID, { toolCalls: 1 })))

    const heartbeat = await run(SuperAgentStore.use((store) => store.heartbeatOperation(first.id, 100)))
    expect(heartbeat?.status).toBe("started")
    expect(heartbeat?.leaseUntil).toBeGreaterThan(first.leaseUntil)

    const recovered = await run(
      SuperAgentStore.use((store) => store.recoverExpiredOperations(created.id, heartbeat!.leaseUntil + 1)),
    )
    expect(recovered).toHaveLength(1)
    expect(recovered[0]?.status).toBe("unknown")
    const stillUnknown = await run(SuperAgentStore.use((store) => store.beginOperation(input)))
    expect(stillUnknown.status).toBe("unknown")
    const reservations = await run(SuperAgentStore.use((store) => store.reservations(created.id)))
    expect(reservations.find((item) => item.id === reservationID)?.status).toBe("overrun")
  })
  test("gates a run for review after crash recovery finds an expired operation", async () => {
    const created = await run(
      SuperAgentStore.use((store) =>
        store.create({ id: `sa_recovery_${Date.now()}`, directory: "/tmp/super-agent", goal }),
      ),
    )
    await run(
      SuperAgentStore.use((store) =>
        Effect.gen(function* () {
          yield* store.transition(created.id, "planning")
          yield* store.transition(created.id, "ready")
          yield* store.transition(created.id, "running")
          yield* store.beginOperation({
            id: `${created.id}:operation:recovery`,
            runID: created.id,
            instructionID: `${created.id}:instruction:recovery`,
            idempotencyKey: `${created.id}:idempotency:recovery`,
            leaseMs: 1,
          })
        }),
      ),
    )
    const recovered = await run(
      SuperAgentStore.use((store) => new SuperAgentRecoveryCoordinator(store).recover(created.id, Date.now() + 100)),
    )
    expect(recovered.reviewRequired).toBe(true)
    expect(recovered.operations[0]?.status).toBe("unknown")
    expect(recovered.run?.status).toBe("needs_review")
  })
  test("atomically claims, renews, and transfers an expired worker lease", async () => {
    const created = await run(
      SuperAgentStore.use((store) =>
        store.create({ id: `sa_lease_${Date.now()}`, directory: "/tmp/super-agent", goal }),
      ),
    )
    expect(
      await run(
        SuperAgentStore.use((store) =>
          store.claimRunLease({ runID: created.id, owner: "worker-a", leaseMs: 1_000, now: 10_000 }),
        ),
      ),
    ).toBe(true)
    expect(
      await run(
        SuperAgentStore.use((store) =>
          store.claimRunLease({ runID: created.id, owner: "worker-b", leaseMs: 1_000, now: 10_500 }),
        ),
      ),
    ).toBe(false)
    expect(
      await run(
        SuperAgentStore.use((store) =>
          store.renewRunLease({ runID: created.id, owner: "worker-b", leaseMs: 1_000, now: 10_600 }),
        ),
      ),
    ).toBe(false)
    expect(
      await run(
        SuperAgentStore.use((store) =>
          store.renewRunLease({ runID: created.id, owner: "worker-a", leaseMs: 1_000, now: 11_000 }),
        ),
      ),
    ).toBe(false)
    expect(
      await run(
        SuperAgentStore.use((store) =>
          store.claimRunLease({ runID: created.id, owner: "worker-b", leaseMs: 1_000, now: 11_000 }),
        ),
      ),
    ).toBe(true)
    expect(
      await run(SuperAgentStore.use((store) => store.releaseRunLease({ runID: created.id, owner: "worker-a" }))),
    ).toBe(false)
    expect(
      await run(SuperAgentStore.use((store) => store.releaseRunLease({ runID: created.id, owner: "worker-b" }))),
    ).toBe(true)
  })
  test("enforces verification before a persisted run can complete", async () => {
    const created = await run(
      SuperAgentStore.use((store) =>
        store.create({ id: `sa_complete_${Date.now()}`, directory: "/tmp/super-agent", goal }),
      ),
    )
    for (const status of ["planning", "ready", "running", "verifying"] as const)
      await run(SuperAgentStore.use((store) => store.transition(created.id, status)))
    await expect(run(SuperAgentStore.use((store) => store.transition(created.id, "completed")))).rejects.toThrow(
      "cannot complete Super-Agent run",
    )
    const settledGraph = {
      ...created.graph,
      nodes: created.graph.nodes.map((node) =>
        node.id === created.graph.rootTaskID ? { ...node, status: "succeeded" as const, attempts: 1 } : node,
      ),
    }
    await run(SuperAgentStore.use((store) => store.updateGraph(created.id, settledGraph, created.graph.version)))
    await run(
      SuperAgentStore.use((store) =>
        store.evidence({
          id: `${created.id}:evidence:1`,
          runID: created.id,
          taskID: created.graph.rootTaskID,
          kind: "test",
          source: "bun test",
          measured: "pass",
          acceptanceIDs: ["persisted"],
          capturedAt: Date.now(),
        }),
      ),
    )
    await run(
      SuperAgentStore.use((store) =>
        store.verification({
          id: `${created.id}:verification:1`,
          runID: created.id,
          acceptanceID: "persisted",
          verifierID: "test",
          verifierVersion: "1",
          environmentID: currentVerificationEnvironment(),
          outcome: "pass",
          evidenceIDs: [`${created.id}:evidence:1`],
          reason: "test passed",
          createdAt: Date.now(),
        }),
      ),
    )
    await run(
      SuperAgentStore.use((store) =>
        store.appendEvent({
          runID: created.id,
          type: "verification_recorded",
          at: Date.now(),
          payload: {
            verificationID: `${created.id}:verification:1`,
            acceptanceID: "persisted",
            outcome: "pass",
            environmentID: currentVerificationEnvironment(),
          },
        }),
      ),
    )
    const completed = await run(SuperAgentStore.use((store) => store.transition(created.id, "completed")))
    expect(completed?.status).toBe("completed")
  })
  test("reloading a revised plan never restores a removed task from the mutation log", async () => {
    const id = `sa_plan_revision_${Date.now()}`
    await run(SuperAgentStore.use((store) => Effect.gen(function* () {
      const created = yield* store.create({ id, directory: "/tmp/super-agent", goal })
      const graph = created.graph
      const child = { ...graph.nodes[0], id: id + ":discarded", title: "Obsolete work" }
      yield* store.updateGraph(id, { ...graph, nodes: [...graph.nodes, child] }, 1)
      // Simulate a legacy snapshot behind the persisted graph revision.
      Database.use((db) => db.update(SuperAgentRunTable).set({ graph_json: graph })
        .where(eq(SuperAgentRunTable.id, id)).run())
      expect((yield* store.get(id))?.graph.nodes).toContainEqual(child)
      yield* store.updateGraph(id, graph, 2)
      expect(yield* store.taskMutations(id)).toHaveLength(1)
      expect((yield* store.get(id))?.graph.nodes).toEqual(graph.nodes)
      expect((yield* store.transition(id, "planning"))?.graph.nodes).toEqual(graph.nodes)
      expect((yield* store.list("/tmp/super-agent")).find((row) => row.id === id)?.graph.version).toBe(3)
    })))
  })
  test("versions task graph updates and rejects stale writers", async () => {
    const created = await run(
      SuperAgentStore.use((store) =>
        store.create({ id: `sa_graph_${Date.now()}`, directory: "/tmp/super-agent", goal }),
      ),
    )
    const replacement = {
      ...created.graph,
      nodes: created.graph.nodes.map((node) => ({ ...node, title: "Updated root" })),
    }
    const updated = await run(SuperAgentStore.use((store) => store.updateGraph(created.id, replacement, 1)))
    expect(updated?.graph.version).toBe(2)
    const mutations = await run(SuperAgentStore.use((store) => store.taskMutations(created.id)))
    expect(mutations).toHaveLength(1)
    expect(mutations[0]).toMatchObject({
      graphVersion: 2,
      taskID: created.graph.rootTaskID,
      fromStatus: "pending",
      toStatus: "pending",
    })
    const reloaded = await run(SuperAgentStore.use((store) => store.get(created.id)))
    expect(reloaded?.graph.version).toBe(2)
    expect(reloaded?.graph.nodes[0]?.title).toBe("Updated root")
    await expect(run(SuperAgentStore.use((store) => store.updateGraph(created.id, replacement, 1)))).rejects.toThrow(
      "version conflict",
    )
  })
  test("creates a durable repair task from a failed verification", async () => {
    const created = await run(
      SuperAgentStore.use((store) =>
        store.create({
          id: `sa_repair_${Date.now()}`,
          directory: "/tmp/super-agent",
          goal: { ...goal, acceptanceCriteria: [{ id: "checks", text: "checks pass", required: true }] },
        }),
      ),
    )
    const taskID = created.graph.rootTaskID
    await run(
      SuperAgentStore.use((store) =>
        Effect.gen(function* () {
          for (const status of ["planning", "ready", "running", "verifying"] as const)
            yield* store.transition(created.id, status)
          yield* store.evidence({
            id: `${created.id}:evidence:failed`,
            runID: created.id,
            taskID,
            kind: "test",
            source: "fixture",
            measured: "fail",
            capturedAt: Date.now(),
          })
          yield* store.verification({
            id: `${created.id}:verification:failed`,
            runID: created.id,
            taskID,
            acceptanceID: "checks",
            verifierID: "builtin.test",
            verifierVersion: "1",
            outcome: "fail",
            evidenceIDs: [`${created.id}:evidence:failed`],
            reason: "fixture failed",
            createdAt: Date.now(),
          })
          yield* store.transition(created.id, "needs_review")
        }),
      ),
    )
    const strategies = new RepairStrategyRegistry()
    strategies.register(builtinRepairStrategy)
    const requestRepair = (sourceTaskID: string, failedVerificationIDs: string[]) =>
      run(
        SuperAgentStore.use((store) =>
          new SuperAgentRepairCoordinator(store, strategies).create({
            runID: created.id,
            sourceTaskID,
            failedVerificationIDs,
            strategyID: "builtin.repair",
          }),
        ),
      )
    const failure = `${created.id}:verification:failed`
    await expect(requestRepair("unknown", [failure])).rejects.toThrow("repair source task not found")
    await expect(requestRepair(taskID, [failure, "missing"])).rejects.toThrow("invalid repair verification IDs")
    await expect(requestRepair(taskID, [failure, failure])).rejects.toThrow("invalid repair verification IDs")
    const result = await requestRepair(taskID, [failure])
    const duplicate = await requestRepair(taskID, [failure])
    expect(result.task.kind).toBe("repair")
    expect(duplicate.duplicate).toBe(true)
    expect(duplicate.task.id).toBe(result.task.id)
    expect(duplicate.run.graph.nodes).toHaveLength(2)
    const reloaded = await run(SuperAgentStore.use((store) => store.get(created.id)))
    expect(reloaded?.graph.nodes.filter((task) => task.kind === "repair")).toHaveLength(1)
    await expect(requestRepair(taskID, [`${created.id}:verification:failed:other`])).rejects.toThrow(
      "run is not awaiting repair",
    )
    expect(result.run.graph.version).toBe(2)
    expect(result.run.graph.nodes).toHaveLength(2)
  })
  test("reserves, settles, and enforces budget before execution", async () => {
    const created = await run(
      SuperAgentStore.use((store) =>
        store.create({
          id: `sa_budget_${Date.now()}`,
          directory: "/tmp/super-agent",
          goal,
          budget: { tokens: 10 },
        }),
      ),
    )
    const reservation = await run(
      SuperAgentStore.use((store) => store.reserveBudget(created.id, `${created.id}:r1`, { tokens: 6 })),
    )
    expect(reservation.status).toBe("reserved")
    await expect(
      run(SuperAgentStore.use((store) => store.reserveBudget(created.id, `${created.id}:r2`, { tokens: 5 }))),
    ).rejects.toThrow("budget exceeded")
    const settled = await run(SuperAgentStore.use((store) => store.settleBudget(reservation.id, { tokens: 4 })))
    expect(settled?.status).toBe("settled")
    expect((await run(SuperAgentStore.use((store) => store.get(created.id))))?.usage.tokens).toBe(4)
    await run(SuperAgentStore.use((store) => store.settleBudget(reservation.id, { tokens: 4 })))
    expect((await run(SuperAgentStore.use((store) => store.get(created.id))))?.usage.tokens).toBe(4)
    const released = await run(SuperAgentStore.use((store) => store.releaseBudget(reservation.id)))
    expect(released?.status).toBe("settled")
  })
  test("commits tool success and its budget once in the same operation", async () => {
    const created = await run(
      SuperAgentStore.use((store) =>
        store.create({ id: `sa_complete_${Date.now()}`, directory: "/tmp/super-agent", goal }),
      ),
    )
    const operationID = `${created.id}:operation`
    const reservationID = `${operationID}:budget`
    for (const status of ["planning", "ready", "running"] as const)
      await run(SuperAgentStore.use((store) => store.transition(created.id, status)))
    await run(SuperAgentStore.use((store) => store.reserveBudget(created.id, reservationID, { toolCalls: 1 })))
    await run(
      SuperAgentStore.use((store) =>
        store.beginOperation({
          id: operationID,
          runID: created.id,
          instructionID: "instruction",
          idempotencyKey: "same-result",
          leaseMs: 1000,
        }),
      ),
    )
    const finish = () =>
      SuperAgentStore.use((store) =>
        store.completeOperation({
          operationID,
          reservationID,
          result: { type: "tool_completed", output: "done" },
          settled: { toolCalls: 1 },
        }),
      )
    expect((await run(finish()))?.status).toBe("succeeded")
    expect((await run(finish()))?.status).toBe("succeeded")
    expect((await run(SuperAgentStore.use((store) => store.get(created.id))))?.usage.toolCalls).toBe(1)
    expect(
      (await run(SuperAgentStore.use((store) => store.reservations(created.id))).then((items) => items[0]))?.status,
    ).toBe("settled")
  })
  test("rolls back budget usage and operation status when the final write fails", async () => {
    const created = await run(SuperAgentStore.use((store) =>
      store.create({ id: `sa_complete_rollback_${Date.now()}`, directory: "/tmp/super-agent", goal })))
    const operationID = `${created.id}:operation`
    const reservationID = `${operationID}:budget`
    for (const status of ["planning", "ready", "running"] as const)
      await run(SuperAgentStore.use((store) => store.transition(created.id, status)))
    await run(SuperAgentStore.use((store) => store.reserveBudget(created.id, reservationID, { toolCalls: 1 })))
    await run(SuperAgentStore.use((store) => store.beginOperation({
      id: operationID, runID: created.id, instructionID: "instruction", idempotencyKey: "rollback", leaseMs: 1000,
    })))
    Database.use((db) => {
      db.run("CREATE TEMP TRIGGER fail_operation_commit BEFORE UPDATE ON super_agent_operation BEGIN SELECT RAISE(ABORT, 'injected commit failure'); END")
    })
    try {
      await expect(run(SuperAgentStore.use((store) => store.completeOperation({
        operationID, reservationID, result: { type: "tool_completed" }, settled: { toolCalls: 1 },
      })))).rejects.toThrow("injected commit failure")
    } finally {
      Database.use((db) => db.run("DROP TRIGGER IF EXISTS fail_operation_commit"))
    }
    const operation = await run(SuperAgentStore.use((store) => store.operations(created.id)))
    const reservations = await run(SuperAgentStore.use((store) => store.reservations(created.id)))
    const reloaded = await run(SuperAgentStore.use((store) => store.get(created.id)))
    expect(operation[0]?.status).toBe("started")
    expect(reservations[0]?.status).toBe("reserved")
    expect(reloaded?.usage.toolCalls).toBe(0)
  })
  test("serializes concurrent budget reservations at the limit", async () => {
    const created = await run(
      SuperAgentStore.use((store) =>
        store.create({
          id: `sa_budget_race_${Date.now()}`,
          directory: "/tmp/super-agent",
          goal,
          budget: { toolCalls: 1 },
        }),
      ),
    )
    const reserve = (id: string) =>
      run(SuperAgentStore.use((store) => store.reserveBudget(created.id, id, { toolCalls: 1 })))
    const results = await Promise.allSettled([reserve(`${created.id}:a`), reserve(`${created.id}:b`)])
    expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1)
    expect(results.filter((item) => item.status === "rejected")).toHaveLength(1)
    expect(await run(SuperAgentStore.use((store) => store.reservations(created.id)))).toHaveLength(1)
  })
  test("does not commit a late tool result after the run was cancelled", async () => {
    const created = await run(
      SuperAgentStore.use((store) =>
        store.create({ id: `sa_cancel_fence_${Date.now()}`, directory: "/tmp/super-agent", goal }),
      ),
    )
    const operationID = `${created.id}:operation`
    const reservationID = `${operationID}:budget`
    await run(
      SuperAgentStore.use((store) =>
        Effect.gen(function* () {
          yield* store.transition(created.id, "planning")
          yield* store.transition(created.id, "ready")
          yield* store.transition(created.id, "running")
          yield* store.beginOperation({
            id: operationID,
            runID: created.id,
            instructionID: "write-file",
            idempotencyKey: "cancel-race",
            leaseMs: 60_000,
          })
          yield* store.reserveBudget(created.id, reservationID, { toolCalls: 1 })
          yield* store.transition(created.id, "cancelling")
          yield* store.transition(created.id, "cancelled")
        }),
      ),
    )

    const committed = await run(
      SuperAgentStore.use((store) =>
        store.completeOperation({ operationID, reservationID, result: { type: "tool_completed" }, settled: { toolCalls: 1 } }),
      ),
    )
    const current = await run(
      SuperAgentStore.use((store) =>
        Effect.gen(function* () {
          const run = yield* store.get(created.id)
          const operations = yield* store.operations(created.id)
          const reservations = yield* store.reservations(created.id)
          return { run, operation: operations[0], reservation: reservations[0] }
        }),
      ),
    )
    expect(committed).toBeUndefined()
    expect(current.run?.status).toBe("cancelled")
    expect(current.run?.usage.toolCalls).toBe(0)
    expect(current.operation?.status).toBe("started")
    expect(current.reservation?.status).toBe("reserved")
  })
  test("fences a late operation result after another worker takes the run lease", async () => {
    const created = await run(
      SuperAgentStore.use((store) =>
        store.create({ id: `sa_owner_fence_${Date.now()}`, directory: "/tmp/super-agent", goal }),
      ),
    )
    const operationID = `${created.id}:operation`
    const reservationID = `${operationID}:budget`
    await run(
      SuperAgentStore.use((store) =>
        Effect.gen(function* () {
          yield* store.transition(created.id, "planning")
          yield* store.transition(created.id, "ready")
          yield* store.transition(created.id, "running")
          yield* store.claimRunLease({ runID: created.id, owner: "worker-a", leaseMs: 1_000, now: 10_000 })
          yield* store.beginOperation({
            id: operationID,
            runID: created.id,
            instructionID: "write-file",
            idempotencyKey: "owner-race",
            leaseMs: 60_000,
          })
          yield* store.reserveBudget(created.id, reservationID, { toolCalls: 1 })
          yield* store.claimRunLease({ runID: created.id, owner: "worker-b", leaseMs: 60_000, now: 11_001 })
        }),
      ),
    )

    const staleGraph = {
      ...created.graph,
      nodes: created.graph.nodes.map((task) => ({ ...task, title: "stale worker overwrite" })),
    }
    await expect(
      run(SuperAgentStore.use((store) => store.updateGraph(created.id, staleGraph, created.graph.version, "worker-a"))),
    ).rejects.toThrow("task graph version conflict")

    const committed = await run(
      SuperAgentStore.use((store) =>
        store.completeOperation({
          operationID,
          reservationID,
          result: { type: "tool_completed" },
          settled: { toolCalls: 1 },
          owner: "worker-a",
        }),
      ),
    )
    const current = await run(
      SuperAgentStore.use((store) =>
        Effect.gen(function* () {
          const run = yield* store.get(created.id)
          const operations = yield* store.operations(created.id)
          const reservations = yield* store.reservations(created.id)
          return { run, operation: operations[0], reservation: reservations[0] }
        }),
      ),
    )
    expect(committed).toBeUndefined()
    expect(current.run?.status).toBe("running")
    expect(current.run?.usage.toolCalls).toBe(0)
    expect(current.operation?.status).toBe("started")
    expect(current.reservation?.status).toBe("reserved")
    expect(current.run?.graph.nodes.some((task) => task.title === "stale worker overwrite")).toBe(false)
  })
  test("uses the kernel state transition rules before persisting", async () => {
    const created = await run(
      SuperAgentStore.use((store) =>
        store.create({ id: `sa_transition_${Date.now()}`, directory: "/tmp/super-agent", goal }),
      ),
    )
    const planning = await run(SuperAgentStore.use((store) => store.transition(created.id, "planning")))
    expect(planning?.status).toBe("planning")
    await expect(run(SuperAgentStore.use((store) => store.transition(created.id, "completed")))).rejects.toThrow(
      "invalid Super-Agent run transition",
    )
  })
})
