import { Context, Effect, Layer } from "effect"
import { and, desc, eq, sql } from "drizzle-orm"
import { Database } from "@/storage/db"
import { SessionWorkflowEventTable, SessionWorkflowPolicyTable } from "./policy.sql"
import type { SessionID } from "@/session/schema"

export type Route = "l0" | "l1" | "l2" | "l3" | "l4" | "non-coding"
export type Phase =
  | "intake"
  | "grill-me"
  | "design"
  | "plan"
  | "implementation"
  | "review"
  | "verification"
  | "delivery"
  | "completed"
  | "blocked"
export type VerificationStatus = "not_required" | "pending" | "passed" | "failed" | "unverified"
type VerificationUpdate = {
  sessionID: SessionID
  turnID: string
  status: VerificationStatus
  reason?: "missing" | "running" | "failed" | "unverified" | "partial" | "passed" | "skipped" | "not_required"
  fileCount?: number
}
export type DeliveryStatus = "not_started" | "in_progress" | "completed" | "blocked"

export type State = {
  sessionID: SessionID
  turnID: string
  route: Route
  phase: Phase
  routeLocked: boolean
  escalationReason?: string
  questionCalls: number
  questionBudget: number
  verificationStatus: VerificationStatus
  deliveryStatus: DeliveryStatus
  updatedAt: Date
  revision?: number
}

export type EventType =
  | "turn.started"
  | "route.escalated"
  | "question.consumed"
  | "skill.loaded"
  | "phase.changed"
  | "verification.changed"
  | "delivery.changed"
  | "tool.blocked"
  | "integration.commit"
  | "integration.pull_request"
  | "integration.check"
  | "memory.evidence"

const generateID = (prefix: string) => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`

/** Deterministic first-pass classifier. It biases upward for architecture and safety work. */
export function classify(input: string): { route: Route; questionBudget: number } {
  const text = input.trim().toLowerCase()
  if (!text) return { route: "l1", questionBudget: 1 }
  // A short mechanical qualifier must never lower the risk of the requested operation.
  if (
    /(critical infrastructure|security audit|compliance|\b(?:auth|authentication|authorization|oauth2?)\b|权限模型|安全审计|核心架构|灾备|data migration|数据迁移|生产(?:数据库|数据)?迁移|production incident|生产事故)/i.test(
      text,
    )
  )
    return { route: "l4", questionBudget: 8 }
  if (
    /(architecture|architectural|major refactor|重构架构|架构|跨服务|分布式|migration|迁移|deploy|部署|infrastructure|基础设施|schema change|数据库结构)/i.test(
      text,
    )
  )
    return { route: "l3", questionBudget: 8 }
  // Short mechanical edits must win over the broad documentation/non-coding rule
  // (for example, "把按钮文案 typo 改掉" is a codebase change, not a writing request).
  if (
    /(typo|copy|text|config|rename|format|文案|拼写|配置|改名|格式|颜色|spacing|样式)/i.test(text) &&
    text.length < 240
  )
    return { route: "l0", questionBudget: 1 }
  const nonCoding =
    /(readme|documentation|docs|prd|product requirement|运营|方案|调研|总结|翻译|文案|数据分析|report|analysis)/i.test(
      text,
    )
  if (nonCoding && !/(code|coding|bug|fix|implement|实现|修复|代码|功能|开发|test|测试|改掉|修改)/i.test(text))
    return { route: "non-coding", questionBudget: 8 }
  if (
    /(module|multi-module|cross-module|api|endpoint|integration|plugin|workflow|模块|跨模块|接口|集成|插件|工作流|数据库|中型功能)/i.test(
      text,
    )
  )
    return { route: "l2", questionBudget: 6 }
  return { route: "l1", questionBudget: 1 }
}

// Match user directives, not isolated write-related words in discussion or quoted text.
export function requestsDirectImplementation(text: string) {
  const line = text.trim().replace(/[。.!！]+$/u, "")
  if (
    !line ||
    /[?？「」『』“”"`\r\n]|不要|不用|别急|先别|暂不|暂缓|仅讨论|只讨论|先讨论|只读|只看|只分析|不实施|不执行|不(?:要|用|能|应|必)改|如果|假如|是否|等到|之后再|之前|怎么|如何|吗$|\b(?:not|never|if|whether|how|should|could|would|later)\b|don['’]t/iu.test(
      line,
    )
  )
    return false
  const command = line
    .replace(/^(?:(?:好(?:的)?|行|可以|同意|确认|没问题|需求(?:已经)?(?:确认了?|聊完了?))[，,。；;\s]+)+/u, "")
    .replace(/^(?:那就|就)?(?:按(?:照)?(?:刚才说的|刚才的方案|这个方案|上述方案|已确认的需求))[，,\s]*/u, "")
    .replace(/^(?:那就|请|直接|现在|可以|帮我)+\s*/u, "")
  return /^(?:(?:开始)?(?:写代码|改代码|编码|实现|实施|开发)(?:吧|了吧)?|(?:改|做)(?:吧|了吧)|把[^，,。；;]{1,100}(?:改掉|改了|改好|做了|做好|实现|修好)(?:吧)?|(?:修复|修改|实现|优化|调整|添加|新增|重构)[\s\S]{1,100}|(?:please\s+)?(?:start coding|start implementation|go ahead and implement|(?:fix|implement|update|rename|add)\s+[^.!;]{1,100}))$/iu.test(
    command,
  )
}

export function canStartDirectImplementation(input: { phase?: Phase; newUserTurn: boolean; text: string }) {
  if (!input.newUserTurn || !requestsDirectImplementation(input.text)) return false
  if (input.phase === "grill-me") return true
  // Preserve the initial design gate for requests routed to more complex work.
  return input.phase === undefined && ["l0", "l1"].includes(classify(input.text).route)
}

export function initialPhase(route: Route, approvedExecution = false): Phase {
  if (approvedExecution) return "implementation"
  return route === "non-coding" || route === "l0" || route === "l1" ? "grill-me" : "design"
}

export function needsApprovedExecutionHandoff(phase: Phase) {
  return phase === "intake" || phase === "grill-me" || phase === "design" || phase === "plan"
}

function fromRow(row: typeof SessionWorkflowPolicyTable.$inferSelect): State {
  const completed = row.phase === "completed" || row.delivery_status === "completed"
  const verified = row.verification_status === "passed" || row.verification_status === "not_required"
  const conflict = completed && (!verified || row.phase !== "completed" || row.delivery_status !== "completed")
  return {
    sessionID: row.session_id as SessionID,
    turnID: row.turn_id,
    route: row.route as Route,
    phase: conflict ? "blocked" : row.phase as Phase,
    routeLocked: row.route_locked === 1,
    escalationReason: row.escalation_reason ?? undefined,
    questionCalls: row.question_calls,
    questionBudget: row.question_budget,
    verificationStatus: row.verification_status as VerificationStatus,
    deliveryStatus: conflict ? "blocked" : row.delivery_status as DeliveryStatus,
    updatedAt: row.updated_at,
    revision: row.revision ?? 0,
  }
}

export interface Interface {
  readonly get: (sessionID: SessionID) => Effect.Effect<State | undefined>
  readonly beginTurn: (input: {
    sessionID: SessionID
    turnID: string
    text: string
    approvedExecution?: boolean
  }) => Effect.Effect<State>
  readonly consumeQuestion: (sessionID: SessionID) => Effect.Effect<{ allowed: boolean; state: State | undefined }>
  readonly approveClarification: (input: { sessionID: SessionID; turnID: string }) => Effect.Effect<boolean>
  readonly recordSkill: (input: { sessionID: SessionID; name: string }) => Effect.Effect<State | undefined>
  readonly setPhase: (input: { sessionID: SessionID; phase: Phase }) => Effect.Effect<State | undefined>
  readonly setVerification: (input: VerificationUpdate) => Effect.Effect<State | undefined>
  readonly finishTurn: (input: { sessionID: SessionID; turnID: string }) => Effect.Effect<State | undefined>
  readonly events: (sessionID: SessionID, limit?: number) => Effect.Effect<readonly Record<string, unknown>[]>
  readonly recordEvidence: (input: {
    sessionID: SessionID
    payload: Record<string, unknown>
  }) => Effect.Effect<State | undefined>
  readonly recordIntegration: (input: {
    sessionID: SessionID
    kind: "commit" | "pull_request" | "check"
    payload: Record<string, unknown>
  }) => Effect.Effect<State | undefined>
  readonly updateState: (input: {
    sessionID: SessionID
    expectedRevision: number
    patch: Partial<Pick<State, "phase" | "route" | "verificationStatus" | "deliveryStatus">>
  }) => Effect.Effect<State, Error>
}

export class Service extends Context.Service<Service, Interface>()("@novaway/WorkflowPolicy") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const emit = Effect.fn("WorkflowPolicy.emit")(function* (input: {
      state: State
      type: EventType
      payload?: Record<string, unknown>
    }) {
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .insert(SessionWorkflowEventTable)
            .values({
              id: generateID("wfe"),
              session_id: input.state.sessionID,
              turn_id: input.state.turnID,
              type: input.type,
              route: input.state.route,
              phase: input.state.phase,
              payload: input.payload,
              created_at: new Date(),
            })
            .run(),
        ),
      )
    })

    const read = Effect.fn("WorkflowPolicy.get")(function* (sessionID: SessionID) {
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(SessionWorkflowPolicyTable)
            .where(eq(SessionWorkflowPolicyTable.session_id, sessionID))
            .limit(1)
            .all(),
        ),
      )
      return rows[0] ? fromRow(rows[0]) : undefined
    })

    const save = Effect.fn("WorkflowPolicy.save")(function* (state: State) {
      const result = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(SessionWorkflowPolicyTable)
            .set({
              turn_id: state.turnID,
              route: state.route,
              phase: state.phase,
              route_locked: state.routeLocked ? 1 : 0,
              escalation_reason: state.escalationReason ?? null,
              question_calls: state.questionCalls,
              question_budget: state.questionBudget,
              verification_status: state.verificationStatus,
              delivery_status: state.deliveryStatus,
              updated_at: state.updatedAt,
              revision: (state.revision ?? 0) + 1,
            })
            .where(
              and(
                eq(SessionWorkflowPolicyTable.session_id, state.sessionID),
                eq(SessionWorkflowPolicyTable.turn_id, state.turnID),
                eq(SessionWorkflowPolicyTable.revision, state.revision ?? 0),
              ),
            )
            .returning()
            .get(),
        ),
      )
      return result ? fromRow(result) : undefined
    })

    const beginTurn = Effect.fn("WorkflowPolicy.beginTurn")(function* (input: {
      sessionID: SessionID
      turnID: string
      text: string
      approvedExecution?: boolean
    }) {
      const existing = yield* read(input.sessionID)
      if (existing?.turnID === input.turnID) return existing
      const classified = classify(input.text)
      const now = new Date()
      const state: State = {
        sessionID: input.sessionID,
        turnID: input.turnID,
        route: classified.route,
        phase:
          existing?.phase === "grill-me" && !input.approvedExecution
            ? "grill-me"
            : initialPhase(classified.route, input.approvedExecution),
        routeLocked: true,
        questionCalls: 0,
        questionBudget: classified.questionBudget,
        verificationStatus: classified.route === "l0" ? "not_required" : "pending",
        deliveryStatus: "not_started",
        updatedAt: now,
      }
      const inserted = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .insert(SessionWorkflowPolicyTable)
            .values({
              session_id: state.sessionID,
              turn_id: state.turnID,
              route: state.route,
              phase: state.phase,
              route_locked: 1,
              escalation_reason: null,
              question_calls: 0,
              question_budget: state.questionBudget,
              verification_status: state.verificationStatus,
              delivery_status: state.deliveryStatus,
              created_at: now,
              updated_at: now,
              revision: 0,
            })
            .onConflictDoUpdate({
              target: SessionWorkflowPolicyTable.session_id,
              set: {
                turn_id: state.turnID,
                route: state.route,
                phase: state.phase,
                route_locked: 1,
                escalation_reason: null,
                question_calls: 0,
                question_budget: state.questionBudget,
                verification_status: state.verificationStatus,
                delivery_status: state.deliveryStatus,
                updated_at: now,
                revision: sql`${SessionWorkflowPolicyTable.revision} + 1`,
              },
            })
            .returning()
            .get(),
        ),
      )
      yield* emit({ state, type: "turn.started", payload: { textLength: input.text.length } })
      return fromRow(inserted)
    })

    const consumeQuestion = Effect.fn("WorkflowPolicy.consumeQuestion")(function* (sessionID: SessionID) {
      const result = yield* Effect.sync(() =>
        Database.transaction(
          (db) => {
            const row = db
              .select()
              .from(SessionWorkflowPolicyTable)
              .where(eq(SessionWorkflowPolicyTable.session_id, sessionID))
              .limit(1)
              .all()[0]
            if (!row) return { allowed: true, state: undefined }
            const state = fromRow(row)
            if (state.questionCalls >= state.questionBudget) return { allowed: false, state }
            const updatedAt = new Date()
            db.update(SessionWorkflowPolicyTable)
              .set({ question_calls: state.questionCalls + 1, updated_at: updatedAt, revision: row.revision + 1 })
              .where(eq(SessionWorkflowPolicyTable.session_id, sessionID))
              .run()
            return { allowed: true, state: { ...state, questionCalls: state.questionCalls + 1, updatedAt, revision: row.revision + 1 } }
          },
          { behavior: "immediate" },
        ),
      )
      if (result.allowed && result.state)
        yield* emit({ state: result.state, type: "question.consumed", payload: { call: result.state.questionCalls } })
      return result
    })

    const approveClarification = Effect.fn("WorkflowPolicy.approveClarification")(function* (input: {
      sessionID: SessionID
      turnID: string
    }) {
      // A reply to an older question must not advance a new turn or overwrite a later phase.
      const row = yield* Effect.sync(() =>
        Database.use(
          (db) =>
            db
              .update(SessionWorkflowPolicyTable)
              .set({
                phase: "implementation",
                updated_at: new Date(),
                revision: sql`${SessionWorkflowPolicyTable.revision} + 1`,
              })
              .where(
                and(
                  eq(SessionWorkflowPolicyTable.session_id, input.sessionID),
                  eq(SessionWorkflowPolicyTable.turn_id, input.turnID),
                  eq(SessionWorkflowPolicyTable.phase, "grill-me"),
                ),
              )
              .returning()
              .all()[0],
        ),
      )
      if (!row) return false
      yield* emit({
        state: fromRow(row),
        type: "phase.changed",
        payload: { phase: "implementation", source: "clarification-answer" },
      })
      return true
    })

    const recordSkill = Effect.fn("WorkflowPolicy.recordSkill")(function* (input: {
      sessionID: SessionID
      name: string
    }) {
      const state = yield* read(input.sessionID)
      if (!state) return undefined
      const heavy = /(?:brainstorming|writing-plans|openspec|red-team)/i.test(input.name)
      const light = /(?:grill-me|using-powersnexus)/i.test(input.name)
      if (heavy && (state.route === "l0" || state.route === "l1")) {
        const next: State = {
          ...state,
          route: "l2",
          phase: "design",
          escalationReason: `heavy skill requested: ${input.name}`,
          questionBudget: Math.max(state.questionBudget, 6),
          verificationStatus: "pending",
          updatedAt: new Date(),
        }
        const saved = yield* save(next)
        if (!saved) return yield* read(input.sessionID)
        yield* emit({ state: saved, type: "route.escalated", payload: { skill: input.name } })
        return saved
      }
      const next =
        light && state.phase === "intake" ? { ...state, phase: "grill-me" as Phase, updatedAt: new Date() } : state
      const saved = next === state ? state : yield* save(next)
      if (!saved) return yield* read(input.sessionID)
      yield* emit({ state: saved, type: "skill.loaded", payload: { skill: input.name } })
      return saved
    })

    const update = Effect.fn("WorkflowPolicy.update")(function* (input: {
      sessionID: SessionID
      turnID?: string
      mutate: (state: State) => State
      type: EventType
      payload?: Record<string, unknown>
    }) {
      const state = yield* read(input.sessionID)
      if (!state || (input.turnID !== undefined && input.turnID !== state.turnID)) return undefined
      const next = input.mutate(state)
      const saved = yield* save(next)
      if (!saved) return undefined
      yield* emit({ state: saved, type: input.type, payload: input.payload })
      return saved
    })
    const setPhase = (input: { sessionID: SessionID; phase: Phase }) =>
      update({
        sessionID: input.sessionID,
        mutate: (state) => ({ ...state, phase: input.phase, updatedAt: new Date() }),
        type: "phase.changed",
        payload: { phase: input.phase },
      })
    const setVerification = (input: VerificationUpdate) =>
      update({
        sessionID: input.sessionID,
        turnID: input.turnID,
        mutate: (state) => ({ ...state, verificationStatus: input.status, updatedAt: new Date() }),
        type: "verification.changed",
        payload: { status: input.status, reason: input.reason, fileCount: input.fileCount },
      })
    const finishTurn = (input: { sessionID: SessionID; turnID: string }) =>
      Effect.sync(() =>
        Database.transaction(
          (db) => {
            const table = SessionWorkflowPolicyTable
            const owner = and(eq(table.session_id, input.sessionID), eq(table.turn_id, input.turnID))
            const row = db.select().from(table).where(owner).get()
            if (!row) return
            const state = fromRow(row)
            const verified = state.verificationStatus === "passed" || state.verificationStatus === "not_required"
            const status = verified && state.phase !== "blocked" ? "completed" : "blocked"
            if (state.phase === status && state.deliveryStatus === status) return state
            const now = new Date()
            const saved = db.update(table)
              .set({ phase: status, delivery_status: status, updated_at: now, revision: row.revision + 1 })
              .where(owner)
              .returning()
              .get()
            db.insert(SessionWorkflowEventTable).values({
              id: generateID("wfe"),
              session_id: input.sessionID,
              turn_id: input.turnID,
              type: "delivery.changed",
              route: state.route,
              phase: status,
              payload: { status, verificationStatus: state.verificationStatus, revision: saved.revision },
              created_at: now,
            }).run()
            return fromRow(saved)
          },
          { behavior: "immediate" },
        ),
      )

    const recordEvidence = Effect.fn("WorkflowPolicy.recordEvidence")(function* (input: {
      sessionID: SessionID
      payload: Record<string, unknown>
    }) {
      const state = yield* read(input.sessionID)
      if (!state) return undefined
      yield* emit({ state, type: "memory.evidence", payload: input.payload })
      return state
    })
    const recordIntegration = Effect.fn("WorkflowPolicy.recordIntegration")(function* (input: {
      sessionID: SessionID
      kind: "commit" | "pull_request" | "check"
      payload: Record<string, unknown>
    }) {
      const state = yield* read(input.sessionID)
      if (!state) return undefined
      const type =
        input.kind === "commit"
          ? ("integration.commit" as const)
          : input.kind === "pull_request"
            ? ("integration.pull_request" as const)
            : ("integration.check" as const)
      yield* emit({ state, type, payload: input.payload })
      return state
    })
    const updateState = Effect.fn("WorkflowPolicy.updateState")(function* (input: {
      sessionID: SessionID
      expectedRevision: number
      patch: Partial<Pick<State, "phase" | "route" | "verificationStatus" | "deliveryStatus">>
    }) {
      const state = yield* read(input.sessionID)
      if (!state) return yield* Effect.fail(new Error("workflow state not found: " + input.sessionID))
      if ((state.revision ?? 0) !== input.expectedRevision)
        return yield* Effect.fail(new Error("workflow state conflict for " + input.sessionID))
      const next = { ...state, ...input.patch, updatedAt: new Date() }
      if (
        !["intake", "grill-me", "design", "plan", "implementation", "review", "verification", "delivery", "completed", "blocked"].includes(next.phase) ||
        !["l0", "l1", "l2", "l3", "l4", "non-coding"].includes(next.route) ||
        (state.deliveryStatus === "blocked" && next.phase !== state.phase) ||
        next.verificationStatus !== state.verificationStatus ||
        next.deliveryStatus !== state.deliveryStatus ||
        (next.phase === "completed") !== (state.phase === "completed") ||
        (state.route === "l4" && next.route !== "l4") ||
        (state.route === "l3" && !["l3", "l4"].includes(next.route))
      ) return yield* Effect.fail(new Error("workflow state conflict: delivery is controlled by verification"))
      const saved = yield* save(next)
      if (!saved) return yield* Effect.fail(new Error("workflow state conflict for " + input.sessionID))
      yield* emit({
        state: saved,
        type: "phase.changed",
        payload: { source: "shared-state-update", patch: input.patch },
      })
      return saved
    })
    const events = Effect.fn("WorkflowPolicy.events")(function* (sessionID: SessionID, limit = 100) {
      return yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(SessionWorkflowEventTable)
            .where(eq(SessionWorkflowEventTable.session_id, sessionID))
            .orderBy(desc(SessionWorkflowEventTable.created_at), sql`rowid desc`)
            .limit(limit)
            .all()
            .reverse()
            .map((item) => ({ ...item })),
        ),
      )
    })

    return {
      get: read,
      beginTurn,
      consumeQuestion,
      approveClarification,
      recordSkill,
      setPhase,
      setVerification,
      finishTurn,
      recordEvidence,
      recordIntegration,
      updateState,
      events,
    } satisfies Interface
  }),
)

export const defaultLayer = layer
