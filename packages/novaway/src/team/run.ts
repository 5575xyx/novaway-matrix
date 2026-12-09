import { Context, Effect, Layer } from "effect"
import { Bus } from "@/bus"
import { InstanceRef } from "@/effect/instance-ref"
import { and, desc, eq, gte, inArray } from "drizzle-orm"
import { Database } from "@/storage/db"
import type { SessionID } from "@/session/schema"
import { TeamRunEventTable, TeamRunTable, TeamRunTeamTable } from "./run.sql"
import { StateChanged } from "./events"

/**
 * 一次团队编排的持久化与状态机。
 *
 * 两条纪律：
 * 1. **状态与阶段分开**：`state` 是生命周期（能否继续推进、是否为终态），
 *    `phase` 只是给界面看的聚合阶段，不能拿 phase 做判断。
 * 2. **事件日志只追加**：运行过程的可审计性来自这里，任何改状态都要留下事件。
 */

export type RunState =
  | "planning"
  | "awaiting_approval"
  | "running"
  | "blocked"
  | "paused"
  | "done"
  | "partial"
  | "failed"
  | "exceeded"
  | "cancelled"
  | "needs_review"

export const RUN_ATTENTION_STATES: readonly RunState[] = [
  "awaiting_approval",
  "blocked",
  "paused",
  "done",
  "partial",
  "failed",
  "exceeded",
  "cancelled",
  "needs_review",
]

export const TERMINAL_STATES: readonly RunState[] = ["done", "partial", "failed", "exceeded", "cancelled"]

export const isTerminal = (state: RunState) => TERMINAL_STATES.includes(state)

/**
 * 是否允许对这次运行启动执行。
 *
 * `running` 同时表示「已批准、等执行」与「正在执行」。靠 `phase` 区分：
 * 编排执行期间一定会写 phase，结束时清空。不区分的话，重复点击会把同一次运行
 * 派发两遍 —— 事件、账本、团队状态都会翻倍，而且两轮互相覆盖。
 */
export function canStart(state: RunState, phase: RunPhase | undefined): boolean {
  if (isTerminal(state)) return false
  if (state === "awaiting_approval") return false
  if (state === "running" && phase) return false
  return true
}

export type RunPhase = "executing" | "reviewing" | "reworking" | "merging" | "verify-merged"

export type Attempts = { business: number; formatRetry: number }

export type Budget = { tokens?: number; cost?: number; wallMs?: number }

export type Plan = {
  teams: ReadonlyArray<{
    profileID?: string
    profileVersion?: number
    name: string
    scope?: readonly string[]
    acceptance?: readonly string[]
    dependsOn?: readonly number[]
  }>
  notes?: string
  /**
   * 运行策略（§11.1）。缺省只读：审查运行不能改工作区，放宽要在计划里显式写出来。
   * 放在计划里而不是单独的字段，是为了让「改策略」等同于「改计划」—— 必须重新批准。
   */
  policy?: { readOnly?: boolean }
}

export type Approval = {
  planVersion: number
  approvedAt: number
  approvedBudget: Budget
  approvedBy: "user" | "main"
}

/**
 * 交付、合并两次动作分开（§3.2）：`done` 是「验证通过」，这里记录「合进用户分支」。
 * `merge_failed` 保留失败结论以便看板回答「上次为什么没合」；再次点击可以重试。
 */
export type MergeState = "unmerged" | "merged" | "merge_failed"

export type TeamRun = {
  id: string
  sessionID: SessionID
  directory: string
  /** 属于哪个持久目标（§3.2）；临时任务为空。 */
  missionID?: string
  mode: "team" | "auto"
  goal: string
  brief?: Record<string, unknown>
  acceptance?: unknown[]
  plan?: Plan
  planVersion: number
  approval?: Approval
  state: RunState
  phase?: RunPhase
  roundMain: number
  attempts: Attempts
  budget?: Budget
  usage?: Record<string, unknown>
  mergedVerification?: Record<string, unknown>
  /**
   * 合并状态（§3.2 / §5.3）。`done` 只说明「本次运行产出了通过验收的交付」，
   * 合进用户当前分支是另一个动作，必须能单独回答。
   */
  mergeState: MergeState
  mergedAt?: number
  startedAt?: number
  endedAt?: number
  error?: string
  terminalReason?: string
  createdAt: number
  updatedAt: number
}

export type RunEvent = {
  id: string
  runID: string
  seq: number
  at: number
  kind: string
  payload?: Record<string, unknown>
  leaseEpoch?: number
}

export type RunTeam = {
  id: string
  runID: string
  profileID?: string
  profileVersion?: number
  phase: string
  roundCaptain: number
  report?: Record<string, unknown>
  verdict?: Record<string, unknown>
  worktree?: string
  /**
   * 这次团队声明的任务范围（§11.1）：相对运行目录的路径前缀，只能收紧写操作。
   * 空表示没声明（不额外限制）。
   */
  scope?: string[]
  rosterSnapshot?: Record<string, unknown>
  /** 最近一次派发投喂给队长的上下文清单（§6.4）；逐轮历史在事件里。 */
  contextManifest?: Record<string, unknown>
  dependsOn: number[]
  artifactsOut: unknown[]
  usage?: Record<string, unknown>
  createdAt: number
  updatedAt: number
}

/** 允许的状态迁移；终态不可再离开，`needs_review` 复核后可以回到 running。 */
const TRANSITIONS: Record<RunState, readonly RunState[]> = {
  planning: ["awaiting_approval", "running", "cancelled", "failed"],
  awaiting_approval: ["running", "cancelled", "failed", "paused"],
  // `awaiting_approval`：已批准但还没开工的运行可以撤回批准 —— 改了计划里的授权
  // 就等于换了一份计划，旧的批准不能再顶用（§11.1）。已经开始的运行不进这条路径。
  running: [
    "awaiting_approval",
    "blocked",
    "paused",
    "done",
    "partial",
    "failed",
    "exceeded",
    "cancelled",
    "needs_review",
  ],
  blocked: ["running", "paused", "failed", "exceeded", "cancelled", "needs_review"],
  paused: ["running", "cancelled", "failed"],
  done: [],
  partial: [],
  failed: [],
  exceeded: [],
  cancelled: [],
  needs_review: ["running", "paused", "partial", "failed", "cancelled"],
}

export class InvalidTransition extends Error {
  constructor(
    readonly from: RunState,
    readonly to: RunState,
  ) {
    super(`invalid run transition: ${from} -> ${to}`)
  }
}

export class ApprovalConflict extends Error {
  constructor(
    readonly state: RunState,
    readonly phase?: RunPhase,
  ) {
    super(`cannot approve an executing run: ${state}${phase ? ` (${phase})` : ""}`)
  }
}

export function canTransition(from: RunState, to: RunState): boolean {
  return TRANSITIONS[from].includes(to)
}

export interface Interface {
  readonly create: (input: {
    sessionID: SessionID
    directory: string
    missionID?: string
    mode: "team" | "auto"
    goal: string
    brief?: Record<string, unknown>
    acceptance?: unknown[]
    budget?: Budget
  }) => Effect.Effect<TeamRun>
  readonly get: (runID: string) => Effect.Effect<TeamRun | undefined>
  readonly list: (input?: { sessionID?: SessionID; missionID?: string }) => Effect.Effect<TeamRun[]>
  readonly listChanged: (input: {
    sessionID: SessionID
    updatedSince: number
    states: readonly RunState[]
    limit: number
  }) => Effect.Effect<TeamRun[]>
  readonly update: (input: {
    runID: string
    state?: RunState
    phase?: RunPhase | null
    plan?: Plan
    planVersion?: number
    approval?: Approval
    budget?: Budget
    usage?: Record<string, unknown>
    mergedVerification?: Record<string, unknown>
    mergeState?: MergeState
    mergedAt?: number | null
    roundMain?: number
    attempts?: Attempts
    error?: string | null
    terminalReason?: string | null
    startedAt?: number
    endedAt?: number
    /** 与这次写入同一个事务追加的事件（§21.2）：状态与它的事由不能只写一半。 */
    event?: EventPayload
  }) => Effect.Effect<TeamRun | undefined>
  readonly approve: (input: {
    runID: string
    planVersion: number
    budget: Budget
    by: Approval["approvedBy"]
  }) => Effect.Effect<TeamRun | "stale-plan" | undefined>
  readonly appendEvent: (input: {
    runID: string
    kind: string
    payload?: Record<string, unknown>
    leaseEpoch?: number
  }) => Effect.Effect<RunEvent>
  readonly events: (input: { runID: string; afterSeq?: number }) => Effect.Effect<RunEvent[]>
  readonly addTeam: (input: {
    runID: string
    profileID?: string
    profileVersion?: number
    rosterSnapshot?: Record<string, unknown>
    contextManifest?: Record<string, unknown>
    dependsOn?: number[]
    worktree?: string
    scope?: string[]
  }) => Effect.Effect<RunTeam>
  readonly teams: (runID: string) => Effect.Effect<RunTeam[]>
  readonly updateTeam: (input: {
    id: string
    phase?: string
    roundCaptain?: number
    contextManifest?: Record<string, unknown>
    report?: Record<string, unknown>
    verdict?: Record<string, unknown>
    artifactsOut?: unknown[]
    usage?: Record<string, unknown>
    /** 与这次阶段写入同一个事务追加的事件：团队阶段与它的日志不能只写一半。 */
    event?: EventPayload
  }) => Effect.Effect<RunTeam | undefined>
}

export class Service extends Context.Service<Service, Interface>()("@novaway/TeamRun") {}

const generateId = (prefix: string) =>
  prefix + "_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7)

type EventInput = {
  runID: string
  kind: string
  payload?: Record<string, unknown>
  leaseEpoch?: number
}

/** 调用方要在同一次写入里追加的事件（不含 `runID`：它由写入目标决定）。 */
export type EventPayload = Omit<EventInput, "runID">

/**
 * 追加一条事件（在调用方的事务里）。
 *
 * 序号取「当前最大 + 1」，必须在写入事务里读 —— 事务外先读再写，两个并发写会拿到
 * 同一个 seq，事件就乱了。状态变更与它的事件也必须共用这一个事务（§21.2）：
 * 先改状态、再另起事务写事件，中间崩溃就会留下「状态变了、没人知道为什么」的运行。
 */
const appendEventTx = (tx: Database.TxOrDb, input: EventInput): RunEvent => {
  const last = tx
    .select()
    .from(TeamRunEventTable)
    .where(eq(TeamRunEventTable.run_id, input.runID))
    .orderBy(desc(TeamRunEventTable.seq))
    .all()[0]
  const next: RunEvent = {
    id: generateId("evt"),
    runID: input.runID,
    seq: (last?.seq ?? 0) + 1,
    at: Date.now(),
    kind: input.kind,
    payload: input.payload,
    leaseEpoch: input.leaseEpoch,
  }
  tx.insert(TeamRunEventTable)
    .values({
      id: next.id,
      run_id: next.runID,
      seq: next.seq,
      at: next.at,
      kind: next.kind,
      payload: next.payload ?? null,
      lease_epoch: next.leaseEpoch ?? null,
    })
    .run()
  return next
}

const toRun = (row: typeof TeamRunTable.$inferSelect): TeamRun => ({
  id: row.id,
  sessionID: row.session_id,
  directory: row.directory,
  missionID: row.mission_id ?? undefined,
  mode: row.mode as TeamRun["mode"],
  goal: row.goal,
  brief: row.brief ?? undefined,
  acceptance: row.acceptance ?? undefined,
  plan: (row.plan as Plan | null) ?? undefined,
  planVersion: row.plan_version,
  approval: (row.approval as Approval | null) ?? undefined,
  state: row.state as RunState,
  phase: (row.phase as RunPhase | null) ?? undefined,
  roundMain: row.round_main,
  attempts: row.attempts ?? { business: 0, formatRetry: 0 },
  budget: (row.budget as Budget | null) ?? undefined,
  usage: row.usage ?? undefined,
  mergedVerification: row.merged_verification ?? undefined,
  mergeState: (row.merge_state as MergeState | null) ?? "unmerged",
  mergedAt: row.merged_at ?? undefined,
  startedAt: row.started_at ?? undefined,
  endedAt: row.ended_at ?? undefined,
  error: row.error ?? undefined,
  terminalReason: row.terminal_reason ?? undefined,
  createdAt: row.time_created,
  updatedAt: row.time_updated,
})

const toEvent = (row: typeof TeamRunEventTable.$inferSelect): RunEvent => ({
  id: row.id,
  runID: row.run_id,
  seq: row.seq,
  at: row.at,
  kind: row.kind,
  payload: row.payload ?? undefined,
  leaseEpoch: row.lease_epoch ?? undefined,
})

const toTeam = (row: typeof TeamRunTeamTable.$inferSelect): RunTeam => ({
  id: row.id,
  runID: row.run_id,
  profileID: row.profile_id ?? undefined,
  profileVersion: row.profile_version ?? undefined,
  phase: row.phase,
  roundCaptain: row.round_captain,
  report: row.report ?? undefined,
  verdict: row.verdict ?? undefined,
  worktree: row.worktree ?? undefined,
  rosterSnapshot: row.roster_snapshot ?? undefined,
  contextManifest: row.context_manifest ?? undefined,
  scope: (row.scope as string[] | null) ?? undefined,
  dependsOn: (row.depends_on as number[] | null) ?? [],
  artifactsOut: (row.artifacts_out as unknown[] | null) ?? [],
  usage: row.usage ?? undefined,
  createdAt: row.time_created,
  updatedAt: row.time_updated,
})

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const get: Interface["get"] = Effect.fn("TeamRun.get")(function* (runID) {
      const row = yield* Effect.sync(() =>
        Database.use((db) => db.select().from(TeamRunTable).where(eq(TeamRunTable.id, runID)).all()),
      )
      return row[0] ? toRun(row[0]) : undefined
    })

    const publishStateChanged = Effect.fn("TeamRun.publishStateChanged")(function* (input: {
      run: TeamRun
      from: RunState
      to: RunState
    }) {
      const ctx = yield* InstanceRef
      if (!ctx) return
      yield* Effect.promise(() =>
        Bus.publish(ctx, StateChanged, {
          runID: input.run.id,
          sessionID: input.run.sessionID,
          from: input.from,
          to: input.to,
          goal: input.run.goal,
        }),
      ).pipe(Effect.catchCause(() => Effect.void))
    })

    const create: Interface["create"] = Effect.fn("TeamRun.create")(function* (input) {
      const now = Date.now()
      const run: TeamRun = {
        id: generateId("run"),
        sessionID: input.sessionID,
        directory: input.directory,
        missionID: input.missionID,
        mode: input.mode,
        goal: input.goal,
        brief: input.brief,
        acceptance: input.acceptance,
        planVersion: 0,
        state: "planning",
        roundMain: 0,
        attempts: { business: 0, formatRetry: 0 },
        budget: input.budget,
        mergeState: "unmerged",
        createdAt: now,
        updatedAt: now,
      }
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .insert(TeamRunTable)
            .values({
              id: run.id,
              session_id: run.sessionID,
              directory: run.directory,
              mission_id: run.missionID ?? null,
              mode: run.mode,
              goal: run.goal,
              brief: run.brief ?? null,
              acceptance: (run.acceptance as unknown[] | undefined) ?? null,
              plan_version: 0,
              state: run.state,
              round_main: 0,
              attempts: run.attempts,
              budget: run.budget ?? null,
              time_created: now,
              time_updated: now,
            })
            .run(),
        ),
      )
      yield* appendEvent({ runID: run.id, kind: "run.created", payload: { mode: run.mode, goal: run.goal } })
      return run
    })

    const list: Interface["list"] = Effect.fn("TeamRun.list")(function* (input) {
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          input?.sessionID
            ? db
                .select()
                .from(TeamRunTable)
                .where(eq(TeamRunTable.session_id, input.sessionID))
                .orderBy(desc(TeamRunTable.time_created))
                .all()
            : input?.missionID
              ? db
                  .select()
                  .from(TeamRunTable)
                  .where(eq(TeamRunTable.mission_id, input.missionID))
                  .orderBy(desc(TeamRunTable.time_created))
                  .all()
              : db.select().from(TeamRunTable).orderBy(desc(TeamRunTable.time_created)).all(),
        ),
      )
      return rows.map(toRun)
    })

    const listChanged: Interface["listChanged"] = Effect.fn("TeamRun.listChanged")(function* (input) {
      if (input.states.length === 0 || input.limit <= 0) return []
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(TeamRunTable)
            .where(
              and(
                eq(TeamRunTable.session_id, input.sessionID),
                gte(TeamRunTable.time_updated, input.updatedSince),
                inArray(TeamRunTable.state, [...input.states]),
              ),
            )
            .orderBy(desc(TeamRunTable.time_updated))
            .limit(input.limit)
            .all(),
        ),
      )
      return rows.map(toRun)
    })

    const appendEvent: Interface["appendEvent"] = Effect.fn("TeamRun.appendEvent")(function* (input) {
      return yield* Effect.sync(() => Database.transaction((tx) => appendEventTx(tx, input), { behavior: "immediate" }))
    })

    const update: Interface["update"] = Effect.fn("TeamRun.update")(function* (input) {
      /**
       * 读取当前状态必须发生在同一个 immediate transaction 里。
       *
       * 先在事务外 `get()` 再更新会产生一个很隐蔽的竞态：两个请求都读到
       * `planning`，随后一个把运行置为 `cancelled`，另一个仍按旧快照写入
       * `failed`，并且事件会记录错误的 `from`。状态机的校验和状态写入必须
       * 针对同一份数据库快照完成。
       */
      const result = yield* Effect.sync(() =>
        Database.transaction(
          (tx) => {
            const row = tx.select().from(TeamRunTable).where(eq(TeamRunTable.id, input.runID)).get()
            if (!row) return undefined
            const existing = toRun(row)
            if (input.state && input.state !== existing.state && !canTransition(existing.state, input.state)) {
              throw new InvalidTransition(existing.state, input.state)
            }
            const nextState = input.state ?? existing.state
            const now = Date.now()
            tx.update(TeamRunTable)
              .set({
                ...(input.state ? { state: input.state } : {}),
                ...(input.phase !== undefined ? { phase: input.phase } : {}),
                ...(input.plan ? { plan: input.plan } : {}),
                ...(input.planVersion !== undefined ? { plan_version: input.planVersion } : {}),
                ...(input.approval ? { approval: input.approval } : {}),
                ...(input.budget ? { budget: input.budget } : {}),
                ...(input.usage !== undefined ? { usage: input.usage } : {}),
                ...(input.mergedVerification !== undefined ? { merged_verification: input.mergedVerification } : {}),
                ...(input.mergeState !== undefined ? { merge_state: input.mergeState } : {}),
                ...(input.mergedAt !== undefined ? { merged_at: input.mergedAt } : {}),
                ...(input.roundMain !== undefined ? { round_main: input.roundMain } : {}),
                ...(input.attempts ? { attempts: input.attempts } : {}),
                ...(input.error !== undefined ? { error: input.error } : {}),
                ...(input.terminalReason !== undefined ? { terminal_reason: input.terminalReason } : {}),
                ...(input.startedAt !== undefined ? { started_at: input.startedAt } : {}),
                ...(input.endedAt !== undefined ? { ended_at: input.endedAt } : {}),
                time_updated: now,
              })
              .where(eq(TeamRunTable.id, input.runID))
              .run()
            // 状态与事件同一个事务：不能出现「状态改了、事件没写」（§21.2）。
            if (input.state && input.state !== existing.state) {
              appendEventTx(tx, {
                runID: input.runID,
                kind: "run.state",
                payload: {
                  from: existing.state,
                  to: nextState,
                  ...(input.terminalReason ? { reason: input.terminalReason } : {}),
                },
              })
            }
            // 调用方自己的事件也放进同一个事务：顺序是「状态 → 事件」，与旧行为一致。
            if (input.event) appendEventTx(tx, { runID: input.runID, ...input.event })
            const updated = tx.select().from(TeamRunTable).where(eq(TeamRunTable.id, input.runID)).get()
            return updated
              ? {
                  run: toRun(updated),
                  transition: existing.state === nextState ? undefined : { from: existing.state, to: nextState },
                }
              : undefined
          },
          { behavior: "immediate" },
        ),
      )
      if (!result) return undefined
      if (result.transition)
        yield* publishStateChanged({ run: result.run, from: result.transition.from, to: result.transition.to })
      return result.run
    })

    const approve: Interface["approve"] = Effect.fn("TeamRun.approve")(function* (input) {
      /**
       * 计划版本检查也必须和批准写入处于同一个事务。否则「检查第 N 版」与
       * 「写入批准」之间如果有人提交了第 N+1 版，旧批准仍可能被写回数据库。
       */
      const result = yield* Effect.sync(() =>
        Database.transaction(
          (tx) => {
            const row = tx.select().from(TeamRunTable).where(eq(TeamRunTable.id, input.runID)).get()
            if (!row) return undefined
            if (row.plan_version !== input.planVersion) return "stale-plan" as const
            const existing = toRun(row)
            if (existing.state === "running" && existing.phase)
              throw new ApprovalConflict(existing.state, existing.phase)
            if (!canTransition(existing.state, "running") && existing.state !== "running") {
              throw new InvalidTransition(existing.state, "running")
            }
            const now = Date.now()
            tx.update(TeamRunTable)
              .set({
                state: "running",
                approval: {
                  planVersion: input.planVersion,
                  approvedAt: now,
                  approvedBudget: input.budget,
                  approvedBy: input.by,
                },
                budget: input.budget,
                started_at: row.started_at ?? now,
                time_updated: now,
              })
              .where(eq(TeamRunTable.id, input.runID))
              .run()
            if (existing.state !== "running")
              appendEventTx(tx, {
                runID: input.runID,
                kind: "run.state",
                payload: { from: existing.state, to: "running" },
              })
            const updated = tx.select().from(TeamRunTable).where(eq(TeamRunTable.id, input.runID)).get()
            return updated
              ? {
                  run: toRun(updated),
                  transition:
                    existing.state === "running" ? undefined : { from: existing.state, to: "running" as const },
                }
              : undefined
          },
          { behavior: "immediate" },
        ),
      )
      if (!result || result === "stale-plan") return result
      if (result.transition)
        yield* publishStateChanged({ run: result.run, from: result.transition.from, to: result.transition.to })
      return result.run
    })

    const events: Interface["events"] = Effect.fn("TeamRun.events")(function* (input) {
      const rows = yield* Effect.sync(() =>
        Database.use((db) => {
          const all = db
            .select()
            .from(TeamRunEventTable)
            .where(eq(TeamRunEventTable.run_id, input.runID))
            .orderBy(TeamRunEventTable.seq)
            .all()
          return all.filter((row) => row.seq > (input.afterSeq ?? 0))
        }),
      )
      return rows.map(toEvent)
    })

    const addTeam: Interface["addTeam"] = Effect.fn("TeamRun.addTeam")(function* (input) {
      const now = Date.now()
      const team: RunTeam = {
        id: generateId("rt"),
        runID: input.runID,
        profileID: input.profileID,
        profileVersion: input.profileVersion,
        phase: "queued",
        roundCaptain: 0,
        rosterSnapshot: input.rosterSnapshot,
        contextManifest: input.contextManifest,
        ...(input.scope ? { scope: [...input.scope] } : {}),
        dependsOn: input.dependsOn ?? [],
        artifactsOut: [],
        worktree: input.worktree,
        createdAt: now,
        updatedAt: now,
      }
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .insert(TeamRunTeamTable)
            .values({
              id: team.id,
              run_id: team.runID,
              profile_id: team.profileID ?? null,
              profile_version: team.profileVersion ?? null,
              phase: team.phase,
              round_captain: 0,
              roster_snapshot: team.rosterSnapshot ?? null,
              context_manifest: team.contextManifest ?? null,
              scope: team.scope ?? null,
              depends_on: team.dependsOn,
              artifacts_out: team.artifactsOut,
              worktree: team.worktree ?? null,
              time_created: now,
              time_updated: now,
            })
            .run(),
        ),
      )
      yield* appendEvent({
        runID: input.runID,
        kind: "team.added",
        payload: { teamID: team.id, profileID: team.profileID, dependsOn: team.dependsOn },
      })
      return team
    })

    const teams: Interface["teams"] = Effect.fn("TeamRun.teams")(function* (runID) {
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(TeamRunTeamTable)
            .where(eq(TeamRunTeamTable.run_id, runID))
            .orderBy(TeamRunTeamTable.time_created)
            .all(),
        ),
      )
      return rows.map(toTeam)
    })

    const updateTeam: Interface["updateTeam"] = Effect.fn("TeamRun.updateTeam")(function* (input) {
      // 阶段写入与事件写入在同一个事务里：恢复逻辑读的是团队阶段，
      // 只写了一半会让「它到底派发过没有」变成猜的（§8.5 / §21.2）。
      return yield* Effect.sync(() =>
        Database.transaction(
          (tx) => {
            tx.update(TeamRunTeamTable)
              .set({
                ...(input.phase ? { phase: input.phase } : {}),
                ...(input.roundCaptain !== undefined ? { round_captain: input.roundCaptain } : {}),
                ...(input.contextManifest !== undefined ? { context_manifest: input.contextManifest } : {}),
                ...(input.report !== undefined ? { report: input.report } : {}),
                ...(input.verdict !== undefined ? { verdict: input.verdict } : {}),
                ...(input.artifactsOut !== undefined ? { artifacts_out: input.artifactsOut } : {}),
                ...(input.usage !== undefined ? { usage: input.usage } : {}),
                time_updated: Date.now(),
              })
              .where(eq(TeamRunTeamTable.id, input.id))
              .run()
            const row = tx.select().from(TeamRunTeamTable).where(eq(TeamRunTeamTable.id, input.id)).all()[0]
            if (input.event && row) appendEventTx(tx, { runID: row.run_id, ...input.event })
            return row ? toTeam(row) : undefined
          },
          { behavior: "immediate" },
        ),
      )
    })

    return Service.of({
      create,
      get,
      list,
      listChanged,
      update,
      approve,
      appendEvent,
      events,
      addTeam,
      teams,
      updateTeam,
    })
  }),
)

export const defaultLayer = layer
