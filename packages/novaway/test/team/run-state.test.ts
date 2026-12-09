import { describe, expect, it as check } from "bun:test"
import { Deferred, Effect, Layer } from "effect"
import { GlobalBus } from "@/bus/global"
import { StateChanged } from "@/team/events"
import {
  Service as RunService,
  defaultLayer as RunLayer,
  RUN_ATTENTION_STATES,
  canStart,
  canTransition,
  isTerminal,
} from "@/team/run"
import { SessionID } from "@/session/schema"
import { testEffect } from "../lib/effect"

const it = testEffect(RunLayer)

describe("team run state machine", () => {
  check("keeps terminal states terminal", () => {
    for (const state of ["done", "partial", "failed", "exceeded", "cancelled"] as const) {
      expect(isTerminal(state)).toBe(true)
      expect(canTransition(state, "running")).toBe(false)
    }
    expect(canTransition("needs_review", "running")).toBe(true)
  })

  check("an approved run may revoke its approval before it starts", () => {
    // 改计划里的授权等于换了一份计划：批准作废、回到待批准（§11.1）。
    expect(canTransition("running", "awaiting_approval")).toBe(true)
    expect(canStart("awaiting_approval", undefined)).toBe(false)
    // 终态不可再离开，撤回批准也就不成立。
    for (const state of ["done", "partial", "failed", "exceeded", "cancelled"] as const)
      expect(canTransition(state, "awaiting_approval")).toBe(false)
  })

  check("a run that is already executing cannot be started twice", () => {
    // 已批准、还没开始执行：可以起。
    expect(canStart("running", undefined)).toBe(true)
    // 正在执行：编排期间一定有 phase，重复执行会把同一次运行派发两遍。
    expect(canStart("running", "executing")).toBe(false)
    expect(canStart("running", "verify-merged")).toBe(false)
    // 未批准、终态都不行。
    expect(canStart("awaiting_approval", undefined)).toBe(false)
    expect(canStart("done", undefined)).toBe(false)
    expect(canStart("cancelled", undefined)).toBe(false)
    // 中断后恢复可以继续。
    expect(canStart("paused", undefined)).toBe(true)
    expect(canStart("needs_review", undefined)).toBe(true)
  })

  it.effect("lists only recent attention runs for one session and applies the result limit in storage", () =>
    Effect.gen(function* () {
      const runs = yield* RunService
      const sessionID = SessionID.make("ses_recent")
      const otherSessionID = SessionID.make("ses_other")
      const since = Date.now() - 1
      const done = yield* runs.create({ sessionID, directory: "/tmp/run", mode: "team", goal: "done" })
      yield* runs.update({ runID: done.id, state: "running" })
      yield* runs.update({ runID: done.id, state: "done" })
      const blocked = yield* runs.create({ sessionID, directory: "/tmp/run", mode: "team", goal: "blocked" })
      yield* runs.update({ runID: blocked.id, state: "running" })
      yield* runs.update({ runID: blocked.id, state: "blocked" })
      const active = yield* runs.create({ sessionID, directory: "/tmp/run", mode: "team", goal: "active" })
      yield* runs.update({ runID: active.id, state: "running" })
      const other = yield* runs.create({
        sessionID: otherSessionID,
        directory: "/tmp/run",
        mode: "team",
        goal: "other session",
      })
      yield* runs.update({ runID: other.id, state: "running" })
      yield* runs.update({ runID: other.id, state: "done" })

      const matching = yield* runs.listChanged({
        sessionID,
        updatedSince: since,
        states: RUN_ATTENTION_STATES,
        limit: 10,
      })
      expect(new Set(matching.map((run) => run.id))).toEqual(new Set([done.id, blocked.id]))

      const limited = yield* runs.listChanged({
        sessionID,
        updatedSince: since,
        states: RUN_ATTENTION_STATES,
        limit: 1,
      })
      expect(limited).toHaveLength(1)
      expect(
        yield* runs.listChanged({
          sessionID,
          updatedSince: Date.now() + 60_000,
          states: RUN_ATTENTION_STATES,
          limit: 10,
        }),
      ).toEqual([])
    }),
  )

  it.effect("invalidates an approval when the plan version moves on", () =>
    Effect.gen(function* () {
      const runs = yield* RunService
      const run = yield* runs.create({
        sessionID: SessionID.make("ses_state"),
        directory: "/tmp/run",
        mode: "team",
        goal: "目标",
      })
      yield* runs.update({ runID: run.id, plan: { teams: [{ name: "a" }] }, planVersion: 1 })
      yield* runs.update({ runID: run.id, plan: { teams: [{ name: "b" }] }, planVersion: 2 })

      // 用户批准的是第 1 版计划，现在已经不是当前版本了。
      const stale = yield* runs.approve({ runID: run.id, planVersion: 1, budget: { tokens: 10 }, by: "user" })
      expect(stale).toBe("stale-plan")

      const approved = yield* runs.approve({ runID: run.id, planVersion: 2, budget: { tokens: 10 }, by: "user" })
      expect(approved && approved !== "stale-plan" ? approved.state : undefined).toBe("running")
    }),
  )

  it.effect("changing the policy withdraws the approval it no longer covers", () =>
    Effect.gen(function* () {
      const runs = yield* RunService
      const run = yield* runs.create({
        sessionID: SessionID.make("ses_state_policy"),
        directory: "/tmp/run",
        mode: "team",
        goal: "目标",
      })
      yield* runs.update({
        runID: run.id,
        plan: { teams: [{ name: "a" }], policy: { readOnly: true } },
        planVersion: 1,
      })
      yield* runs.approve({ runID: run.id, planVersion: 1, budget: { tokens: 10 }, by: "user" })

      // 人把授权放宽：版本号递增、回到待批准。旧的批准绑定的是第 1 版，不能继续生效。
      const next = yield* runs.update({
        runID: run.id,
        plan: { teams: [{ name: "a" }], policy: { readOnly: false } },
        planVersion: 2,
        state: "awaiting_approval",
      })
      expect(next?.state).toBe("awaiting_approval")
      expect(next?.planVersion).toBe(2)
      expect(next?.approval?.planVersion).toBe(1)
      expect(canStart(next ? next.state : "done", next?.phase)).toBe(false)

      const approved = yield* runs.approve({ runID: run.id, planVersion: 2, budget: { tokens: 10 }, by: "user" })
      expect(approved && approved !== "stale-plan" ? approved.state : undefined).toBe("running")
    }),
  )

  it.effect("refuses to leave a finished run", () =>
    Effect.gen(function* () {
      const runs = yield* RunService
      const run = yield* runs.create({
        sessionID: SessionID.make("ses_state2"),
        directory: "/tmp/run",
        mode: "team",
        goal: "目标",
      })
      yield* runs.update({ runID: run.id, state: "cancelled", terminalReason: "user-cancelled" })
      const exit = yield* Effect.exit(runs.update({ runID: run.id, state: "running" }))
      expect(exit._tag).toBe("Failure")
    }),
  )

  it.effect("serializes concurrent state transitions against the current database state", () =>
    Effect.gen(function* () {
      const runs = yield* RunService
      const run = yield* runs.create({
        sessionID: SessionID.make("ses_state_race"),
        directory: "/tmp/run",
        mode: "team",
        goal: "目标",
      })
      const exits = yield* Effect.all(
        [
          runs.update({ runID: run.id, state: "cancelled", terminalReason: "first" }),
          runs.update({ runID: run.id, state: "failed", terminalReason: "second" }),
        ].map((operation) => Effect.exit(operation)),
        { concurrency: 2 },
      )
      expect(exits.filter((exit) => exit._tag === "Success")).toHaveLength(1)
      expect(exits.filter((exit) => exit._tag === "Failure")).toHaveLength(1)
      const after = yield* runs.get(run.id)
      expect(after?.state === "cancelled" || after?.state === "failed").toBe(true)
      const stateEvents = (yield* runs.events({ runID: run.id })).filter((event) => event.kind === "run.state")
      expect(stateEvents).toHaveLength(1)
      expect(stateEvents[0]?.payload?.from).toBe("planning")
    }),
  )
  it.effect("does not mutate an executing run through a second approval", () =>
    Effect.gen(function* () {
      const runs = yield* RunService
      const run = yield* runs.create({
        sessionID: SessionID.make("ses_state_approval_race"),
        directory: "/tmp/run",
        mode: "team",
        goal: "目标",
      })
      yield* runs.update({ runID: run.id, plan: { teams: [{ name: "a" }] }, planVersion: 1 })
      yield* runs.approve({ runID: run.id, planVersion: 1, budget: { tokens: 100 }, by: "user" })
      yield* runs.update({ runID: run.id, phase: "executing" })
      const exit = yield* Effect.exit(
        runs.approve({ runID: run.id, planVersion: 1, budget: { tokens: 1 }, by: "user" }),
      )
      expect(exit._tag).toBe("Failure")
      const after = yield* runs.get(run.id)
      expect(after?.budget?.tokens).toBe(100)
      expect(after?.phase).toBe("executing")
    }),
  )

  it.instance("publishes a run state edge after the durable transaction commits", () =>
    Effect.gen(function* () {
      const runs = yield* RunService
      const received = yield* Deferred.make<{
        runID: string
        sessionID: string
        from: string
        to: string
        goal: string
      }>()
      const listener = (event: { payload: { type: string; properties: unknown } }) => {
        if (event.payload.type !== StateChanged.type) return
        Deferred.doneUnsafe(
          received,
          Effect.succeed(
            event.payload.properties as { runID: string; sessionID: string; from: string; to: string; goal: string },
          ),
        )
      }
      yield* Effect.acquireRelease(
        Effect.sync(() => GlobalBus.on("event", listener)),
        () => Effect.sync(() => GlobalBus.off("event", listener)),
      )
      const run = yield* runs.create({
        sessionID: SessionID.make("ses_state_event"),
        directory: "/tmp/run",
        mode: "team",
        goal: "后台提醒",
      })

      yield* runs.update({ runID: run.id, state: "awaiting_approval" })
      const event = yield* Deferred.await(received).pipe(Effect.timeout("2 seconds"))
      expect(event).toEqual({
        runID: run.id,
        sessionID: run.sessionID,
        from: "planning",
        to: "awaiting_approval",
        goal: "后台提醒",
      })
    }),
  )

  it.effect("a state change and its cause are written in the same transaction", () =>
    Effect.gen(function* () {
      const runs = yield* RunService
      const run = yield* runs.create({
        sessionID: SessionID.make("ses_state_tx"),
        directory: "/tmp/run",
        mode: "team",
        goal: "目标",
      })
      yield* runs.update({
        runID: run.id,
        state: "cancelled",
        terminalReason: "user-cancelled",
        event: { kind: "cancel.settled", payload: { settled: 0 } },
      })
      const events = yield* runs.events({ runID: run.id })
      // 状态与事由一起落库，序号连续：`run.created` → `run.state` → `cancel.settled`。
      expect(events.map((event) => event.kind)).toEqual(["run.created", "run.state", "cancel.settled"])
      expect(events.map((event) => event.seq)).toEqual([1, 2, 3])
      expect(events[1]?.payload).toMatchObject({ to: "cancelled", reason: "user-cancelled" })
    }),
  )

  it.effect("a phase change and its event are written together, keyed by the run", () =>
    Effect.gen(function* () {
      const runs = yield* RunService
      const run = yield* runs.create({
        sessionID: SessionID.make("ses_team_tx"),
        directory: "/tmp/run",
        mode: "team",
        goal: "目标",
      })
      const team = yield* runs.addTeam({ runID: run.id, rosterSnapshot: { roster: [] } })
      yield* runs.updateTeam({
        id: team.id,
        phase: "running",
        event: { kind: "team.dispatched", payload: { teamID: team.id, round: 1 } },
      })
      const events = yield* runs.events({ runID: run.id })
      expect(events.at(-1)?.kind).toBe("team.dispatched")
      expect(events.at(-1)?.payload).toMatchObject({ teamID: team.id, round: 1 })
      const phase = (yield* runs.teams(run.id))[0]?.phase
      expect(phase).toBe("running")
    }),
  )

  it.effect("a failing event rolls the state change back, instead of leaving a run nobody can explain", () =>
    Effect.gen(function* () {
      const runs = yield* RunService
      const run = yield* runs.create({
        sessionID: SessionID.make("ses_state_tx_fail"),
        directory: "/tmp/run",
        mode: "team",
        goal: "目标",
      })
      // JSON 列写不进 BigInt：事件写失败时，同一个事务里的状态变更也不能留下。
      const broken = { n: 1n } as unknown as Record<string, unknown>
      const exit = yield* Effect.exit(
        runs.update({ runID: run.id, state: "cancelled", event: { kind: "cancel.settled", payload: broken } }),
      )
      expect(exit._tag).toBe("Failure")
      const after = yield* runs.get(run.id)
      expect(after?.state).toBe("planning")
      expect((yield* runs.events({ runID: run.id })).map((event) => event.kind)).toEqual(["run.created"])
    }),
  )

  it.effect("appends events with a gap-free sequence", () =>
    Effect.gen(function* () {
      const runs = yield* RunService
      const run = yield* runs.create({
        sessionID: SessionID.make("ses_state3"),
        directory: "/tmp/run",
        mode: "team",
        goal: "目标",
      })
      yield* runs.appendEvent({ runID: run.id, kind: "a" })
      yield* runs.appendEvent({ runID: run.id, kind: "b" })
      const events = yield* runs.events({ runID: run.id })
      expect(events.map((event) => event.seq)).toEqual([1, 2, 3])
      expect(events.at(-1)?.kind).toBe("b")
    }),
  )
})
