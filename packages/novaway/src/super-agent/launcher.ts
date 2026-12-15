import { needsModelPlan } from "./state"
import { Cause, Effect } from "effect"
import { planGoalWithModel, materializeGoalPlan } from "./planner"
import type { StoredSuperAgentRun, Interface as SuperAgentStoreInterface } from "./store"
import type { SuperAgentRunStatus } from "./types"
import type { Interface as ProviderInterface } from "@/provider/provider"
import type { Interface as SessionInterface } from "@/session/session"
import type { Interface as ToolRegistryInterface } from "@/tool/registry"
import type { SessionID } from "@/session/schema"

export type SuperAgentStartDependencies = {
  readonly store: SuperAgentStoreInterface
  readonly sessions: SessionInterface
  readonly provider: ProviderInterface
  readonly toolRegistry: ToolRegistryInterface
}

// Desktop retries and host recovery can request the same planning attempt concurrently.
// A new checkpoint after a pause must be able to start immediately.
const starts = new Map<string, Effect.Effect<StoredSuperAgentRun | undefined>>()

/**
 * Start a persisted run, including model-backed planning.
 *
 * Keeping this transition in one service is important for Goal launch: the
 * HTTP endpoint and the legacy run endpoint must use exactly the same planner,
 * failure event, and lifecycle transitions. A run is never reported as
 * started until its persisted graph is executable.
 */
export function startSuperAgentRun(
  dependencies: SuperAgentStartDependencies,
  runID: string,
  planningFailure: "fail" | "pause" = "fail",
): Effect.Effect<StoredSuperAgentRun | undefined> {
  return Effect.gen(function* () {
    const run = yield* dependencies.store.get(runID)
    if (!run || !["draft", "planning", "ready"].includes(run.status)) return run
    const key = JSON.stringify([runID, run.graph.version, run.checkpointID])
    const start = yield* Effect.cached(startAttempt(dependencies, runID, planningFailure))
    const pending = starts.get(key)
    if (pending) return yield* pending
    starts.set(key, start)
    return yield* start.pipe(Effect.ensuring(Effect.sync(() => void starts.delete(key))))
  })
}

function startAttempt(dependencies: SuperAgentStartDependencies, runID: string, planningFailure: "fail" | "pause") {
  const { store, sessions, provider, toolRegistry } = dependencies
  const move = (run: StoredSuperAgentRun, status: SuperAgentRunStatus) =>
    Effect.gen(function* () {
      const persisted = yield* store.transitionWithEvent(run.id, status, {
        type: "run_status_changed",
        at: Date.now(),
        payload: { from: run.status, to: status },
      })
      if (!persisted) return undefined
      return persisted.run
    })

  return Effect.gen(function* () {
    let next = yield* store.get(runID)
    if (!next) return undefined
    if (next.status === "draft") {
      next = yield* move(next, "planning")
      if (!next) return undefined
    }
    if (next.status === "planning" && needsModelPlan(next)) {
      const run = next
      // Pause and resume may return to planning without changing the graph version.
      const isCurrent = (current: StoredSuperAgentRun | undefined) =>
        current?.status === "planning" &&
        current.graph.version === run.graph.version &&
        current.checkpointID === run.checkpointID
      const graph = yield* Effect.gen(function* () {
        if (!run.goal.sessionId) throw new Error("model planning requires a sessionId")
        const session = yield* sessions.get(run.goal.sessionId as SessionID).pipe(Effect.orDie)
        const selected = session.model
          ? { providerID: session.model.providerID, modelID: session.model.id }
          : yield* provider.defaultModel()
        const model = yield* provider.getModel(selected.providerID, selected.modelID).pipe(Effect.orDie)
        const language = yield* provider.getLanguage(model).pipe(Effect.orDie)
        const definitions = yield* toolRegistry.all()
        const plan = yield* Effect.promise(() =>
          planGoalWithModel({
            model: language,
            run,
            availableTools: definitions.map((definition) => definition.id),
          }),
        )
        return materializeGoalPlan(run, plan)
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            if (Cause.hasInterrupts(cause)) return yield* Effect.failCause(cause)
            const current = yield* store.get(run.id)
            if (!isCurrent(current)) return undefined
            // Background recovery must also preserve linked goals for retry.
            if (planningFailure === "pause" || (run.goal.goalId && run.goal.sessionId)) {
              yield* store.checkpoint(run.id, "planner_failed")
              yield* store.transitionWithEvent(run.id, "paused", {
                type: "run_status_changed",
                at: Date.now(),
                payload: { from: "planning", to: "paused", code: "planner_failed" },
              })
              return undefined
            }
            yield* store.transitionWithEvent(run.id, "failed", {
              type: "run_failed",
              at: Date.now(),
              payload: { code: "planner_failed", message: "Model planning failed" },
            })
            return yield* Effect.failCause(cause)
          }),
        ),
      )
      if (!graph) return yield* store.get(run.id)
      const current = yield* store.get(run.id)
      if (!isCurrent(current)) return current
      const planned = yield* store.updateGraph(run.id, graph, run.graph.version)
      if (!planned) return undefined
      yield* store.appendEvent({
        runID: planned.id,
        type: "model_plan_created",
        at: planned.updatedAt,
        payload: { graphID: planned.graph.id, version: planned.graph.version, taskCount: graph.nodes.length },
      })
      next = planned
    }
    if (next.status === "planning") {
      next = yield* move(next, "ready")
      if (!next) return undefined
    }
    if (next.status === "ready") {
      next = yield* move(next, "running")
      if (!next) return undefined
    }
    return next
  })
}
