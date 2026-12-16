import { Effect } from "effect"
import { Service as SuperAgentStore, defaultLayer as SuperAgentStoreLayer } from "../../src/super-agent/store"
import { SuperAgentRecoveryCoordinator } from "../../src/super-agent/recovery"
import type { Goal } from "../../src/super-agent/types"

const effect = <A>(value: Effect.Effect<A, unknown, SuperAgentStore>) =>
  Effect.runPromise(value.pipe(Effect.provide(SuperAgentStoreLayer)))

const phase = process.argv[2]
const runID = process.argv[3]
const operationID = `${runID}:operation`

if (phase === "write") {
  const url = process.argv[4]
  const goal: Goal = {
    text: "recover uncertain remote side effect",
    constraints: [],
    source: "user",
    requestedBy: "T20",
    acceptanceCriteria: [{ id: "remote", text: "remote operation outcome is reconciled", required: true }],
  }
  const store = await effect(SuperAgentStore.use((service) => Effect.succeed(service)))
  await effect(store.create({ id: runID, directory: process.cwd(), goal, budget: { toolCalls: 3 } }))
  await effect(store.transition(runID, "planning"))
  await effect(store.transition(runID, "ready"))
  await effect(store.transition(runID, "running"))
  await effect(
    store.beginOperation({ id: operationID, runID, instructionID: "remote-send", idempotencyKey: "once", leaseMs: 1000 }),
  )
  await effect(store.reserveBudget(runID, `${operationID}:budget`, { toolCalls: 1 }))
  const response = await fetch(url, { method: "POST", body: JSON.stringify({ runID, operationID }) })
  if (!response.ok) throw new Error(`remote fixture rejected request: ${response.status}`)
  await new Promise(() => {})
}

if (phase === "recover") {
  const reportPath = process.argv[4]
  const store = await effect(SuperAgentStore.use((service) => Effect.succeed(service)))
  const recovery = await effect(new SuperAgentRecoveryCoordinator(store).recover(runID, Date.now() + 10_000))
  const operations = await effect(store.operations(runID))
  const reservations = await effect(store.reservations(runID))
  await Bun.write(
    reportPath,
    JSON.stringify({
      status: recovery.run?.status,
      reviewRequired: recovery.reviewRequired,
      operation: operations.find((operation) => operation.id === operationID)?.status,
      reservation: reservations.find((reservation) => reservation.id === `${operationID}:budget`)?.status,
    }),
  )
  process.exit(0)
}

if (phase === "lease-a") {
  const url = process.argv[4]
  const signalPath = process.argv[5]
  const reportPath = process.argv[6]
  const goal: Goal = {
    text: "fence a late result from a replaced worker",
    constraints: [],
    source: "user",
    requestedBy: "T21",
    acceptanceCriteria: [{ id: "remote", text: "only the active worker can settle the operation", required: true }],
  }
  const store = await effect(SuperAgentStore.use((service) => Effect.succeed(service)))
  await effect(store.create({ id: runID, directory: process.cwd(), goal, budget: { toolCalls: 3 } }))
  await effect(store.transition(runID, "planning"))
  await effect(store.transition(runID, "ready"))
  await effect(store.transition(runID, "running"))
  await effect(store.claimRunLease({ runID, owner: "worker-a", leaseMs: 1_000 }))
  await effect(
    store.beginOperation({ id: operationID, runID, instructionID: "remote-send", idempotencyKey: "once", leaseMs: 60_000 }),
  )
  await effect(store.reserveBudget(runID, `${operationID}:budget`, { toolCalls: 1 }))
  const response = await fetch(url, { method: "POST", body: JSON.stringify({ runID, operationID }) })
  if (!response.ok) throw new Error(`remote fixture rejected request: ${response.status}`)
  while (!(await Bun.file(signalPath).exists())) await Bun.sleep(20)
  const committed = await effect(
    store.completeOperation({
      operationID,
      reservationID: `${operationID}:budget`,
      result: { type: "tool_completed" },
      settled: { toolCalls: 1 },
      owner: "worker-a",
    }),
  )
  const run = await effect(store.get(runID))
  await Bun.write(reportPath, JSON.stringify({ committed: Boolean(committed), status: run?.status, usage: run?.usage.toolCalls }))
  process.exit(0)
}

if (phase === "lease-b") {
  const reportPath = process.argv[4]
  const store = await effect(SuperAgentStore.use((service) => Effect.succeed(service)))
  const acquired = await effect(store.claimRunLease({ runID, owner: "worker-b", leaseMs: 60_000 }))
  if (acquired) {
    await effect(store.transition(runID, "cancelling"))
    await effect(store.transition(runID, "cancelled"))
  }
  const run = await effect(store.get(runID))
  await Bun.write(reportPath, JSON.stringify({ acquired, status: run?.status }))
  process.exit(0)
}

throw new Error(`unknown T20 child phase: ${phase}`)
