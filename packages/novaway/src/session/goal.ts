import { Context, Effect, Layer, Schema } from "effect"
import { and, eq, gt, inArray, isNull, lte, ne, notExists, or, sql } from "drizzle-orm"
import { Database } from "@/storage/db"
import { GoalBudgetTable, GoalTable, type GoalProgress, type GoalStop } from "./goal.sql"
import { TodoTable as GoalTodoTable } from "./session.sql"
import { NotFoundError } from "@/storage/storage"
import { SessionID } from "./schema"
import type { Budget, Limits } from "./goal-budget"
import { activeDuration } from "./goal-budget"
import { SessionUsage } from "./usage"
import { reviewVersionSQL } from "./goal-review"
import type { Info as TodoInfo } from "./todo"

export type GoalExecutionConfig = {
  readonly maxIterations: number
  readonly judgeModel?: string
  readonly maxTokens?: number
  readonly maxActiveMs?: number
  readonly verifier?: "judge" | "agent"
  readonly evidenceMinBytes?: number
  readonly mode?: "interactive" | "durable"
  readonly superAgentRunId?: string
  /** A user-requested pause waits at the next goal-round boundary until resumed. */
  readonly pauseRequested?: boolean
}

/** The persisted configuration is untrusted database input. Keep one bounded schema for API and reloads. */
export const ExecutionConfigSchema = Schema.Struct({
  maxIterations: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
  judgeModel: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  maxTokens: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000_000 }))),
  maxActiveMs: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 7 * 24 * 60 * 60 * 1_000 }))),
  verifier: Schema.optional(Schema.Literals(["judge", "agent"])),
  evidenceMinBytes: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000_000 }))),
  mode: Schema.optional(Schema.Literals(["interactive", "durable"])),
  superAgentRunId: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  pauseRequested: Schema.optional(Schema.Boolean),
})

const decodeExecutionConfig = Schema.decodeUnknownSync(ExecutionConfigSchema)

function parseExecutionConfig(raw: unknown): GoalExecutionConfig | null {
  if (typeof raw !== "string" || raw.trim().length === 0) return null
  try {
    return decodeExecutionConfig(JSON.parse(raw))
  } catch {
    // A damaged row must not make the whole Goal list unavailable. The scheduler
    // treats null as non-resumable until a user repairs the configuration.
    return null
  }
}

type RunGuard = {
  owner?: string
  reviewed?: Pick<Goal, "title" | "description" | "successCriteria">
  evidence?: { since: number; version: string }
  checklist?: readonly TodoInfo[]
}

type ReviewGuard = Required<Pick<RunGuard, "reviewed" | "evidence" | "checklist">>

function reviewMatches(sessionId: SessionID, goalId: string, guard?: RunGuard) {
  const reviewed = guard?.reviewed
  const evidence = guard?.evidence
  return and(
    // Compare the same ordered rows seen by getByGoal, including same-millisecond edits.
    guard?.checklist ? eq(sql<string>`(
      select json_group_array(json_array(content, status, priority)) from (
        select content, status, priority from ${GoalTodoTable}
        where session_id = ${sessionId} and goal_id = ${goalId}
        order by position, scope_id
      )
    )`, JSON.stringify(guard.checklist.map((item) => [item.content, item.status, item.priority]))) : undefined,
    evidence ? eq(reviewVersionSQL(sessionId, evidence.since), evidence.version) : undefined,
    reviewed ? and(
      eq(GoalTable.title, reviewed.title),
      reviewed.description === null ? isNull(GoalTable.description) : eq(GoalTable.description, reviewed.description),
      reviewed.successCriteria === null ? isNull(GoalTable.success_criteria)
        : eq(GoalTable.success_criteria, JSON.stringify(reviewed.successCriteria)),
    ) : undefined,
  )
}

export interface Goal {
  readonly id: string
  readonly sessionId: string
  readonly parentId: string | null
  readonly title: string
  readonly description: string | null
  readonly status: "pending" | "in_progress" | "paused" | "blocked" | "completed" | "cancelled"
  readonly stop?: GoalStop
  readonly activeMs?: number
  readonly usage?: { tokens: number; turns: number; activeMs: number; maxTokens?: number; maxActiveMs?: number }
  readonly priority: "high" | "medium" | "low"
  readonly successCriteria: string[] | null
  readonly deadline: Date | null
  readonly progress: number
  readonly tags: string[]
  readonly executionConfig: GoalExecutionConfig | null
  readonly createdAt: Date
  readonly updatedAt: Date
  readonly runLeaseUntil?: Date | null
}

export interface Interface {
  readonly create: (input: {
    sessionId: SessionID
    parentId?: string
    title: string
    description?: string
    status?: "pending" | "in_progress"
    priority?: Goal["priority"]
    successCriteria?: string[]
    deadline?: Date
    tags?: string[]
    executionConfig?: GoalExecutionConfig
  }) => Effect.Effect<Goal, NotFoundError>

  readonly list: (sessionId: SessionID) => Effect.Effect<readonly Goal[]>

  readonly get: (input: { goalId: string; sessionId: SessionID }) => Effect.Effect<Goal | null>

  readonly update: (input: {
    goalId: string
    sessionId: SessionID
    title?: string
    description?: string
    status?: Goal["status"]
    stop?: GoalStop
    priority?: Goal["priority"]
    successCriteria?: string[]
    deadline?: Date
    tags?: string[]
    executionConfig?: GoalExecutionConfig
    runGuard?: RunGuard
  }) => Effect.Effect<Goal, NotFoundError>

  readonly delete: (input: { goalId: string; sessionId: SessionID }) => Effect.Effect<void, NotFoundError>

  readonly getProgress: (input: { goalId: string; sessionId: SessionID }) => Effect.Effect<GoalProgress, NotFoundError>

  readonly updateProgress: (input: { goalId: string; sessionId: SessionID }) => Effect.Effect<void, NotFoundError>

  /** 读取（或首次创建）目标的持久预算，startedAt 只在创建时写入。 */
  readonly budget: (input: { goalId: string; sessionId: SessionID; startedAt: number }) => Effect.Effect<Budget>

  /** 记一轮续跑，并把本轮消耗的 token 增量累加进预算。 */
  readonly syncBudget: (input: {
    goalId: string
    sessionId: SessionID
    sessionTokensTotal: number
    limits?: Limits
    additionalTokens?: number
    completedTurn?: boolean
    runGuard?: { owner: string }
  }) => Effect.Effect<Budget | null>

  /** 原子获取跨进程执行租约；已被其他活动实例持有时返回 false。 */
  readonly claimRun: (input: {
    goalId: string
    sessionId: SessionID
    owner: string
    now?: number
    leaseMs?: number
    allowPaused?: boolean
  }) => Effect.Effect<boolean>

  /** 续租；只有当前 owner 可以延长租约。 */
  readonly renewRun: (input: {
    review?: ReviewGuard
    goalId: string
    sessionId: SessionID
    owner: string
    now?: number
    leaseMs?: number
  }) => Effect.Effect<boolean>

  /** 释放当前实例持有的执行租约。 */
  readonly releaseRun: (input: { goalId: string; sessionId: SessionID; owner: string }) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@novaway/GoalService") {}
export { Service as GoalService }

const generateId = () => `goal_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const toGoal = (row: any): Goal => {
      // Durable runs have no interactive budget row. Both clocks exclude paused intervals.
      const activeMs = activeDuration(row, row.budget?.started_at)
      return {
        activeMs,
        id: row.id,
        sessionId: row.session_id,
        parentId: row.parent_id,
        title: row.title,
        description: row.description,
        status: row.status as Goal["status"],
        stop: row.stop ?? undefined,
        usage: row.budget?.started_at
          ? {
              turns: row.budget.turns,
              tokens: row.budget.tokens,
              maxTokens: row.budget.max_tokens ?? undefined,
              maxActiveMs: row.budget.max_active_ms ?? undefined,
              activeMs,
            }
          : undefined,
        priority: row.priority as Goal["priority"],
        successCriteria: row.success_criteria ? JSON.parse(row.success_criteria) : null,
        deadline: row.deadline ? new Date(row.deadline) : null,
        progress: row.progress,
        tags: (row.tags as string[]) ?? [],
        executionConfig: parseExecutionConfig(row.execution_config),
        createdAt: new Date(row.created_at),
        updatedAt: new Date(row.updated_at),
        runLeaseUntil: row.run_lease_until ? new Date(row.run_lease_until) : null,
      }
    }

    const create = Effect.fn("GoalService.create")(function* (input: {
      sessionId: SessionID
      parentId?: string
      title: string
      description?: string
      status?: "pending" | "in_progress"
      priority?: Goal["priority"]
      successCriteria?: string[]
      deadline?: Date
      tags?: string[]
      executionConfig?: GoalExecutionConfig
    }) {
      if (input.parentId) {
        const parent = yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .select({ id: GoalTable.id })
              .from(GoalTable)
              .where(and(eq(GoalTable.id, input.parentId!), eq(GoalTable.session_id, input.sessionId)))
              .limit(1)
              .all(),
          ),
        )
        if (parent.length === 0)
          return yield* new NotFoundError({ message: `Parent goal not found: ${input.parentId}` })
      }

      const now = new Date()
      const executionConfig = input.executionConfig ? decodeExecutionConfig(input.executionConfig) : undefined
      const goal: Goal = {
        id: generateId(),
        sessionId: input.sessionId,
        parentId: input.parentId ?? null,
        title: input.title,
        description: input.description ?? null,
        status: input.status ?? "pending",
        priority: input.priority ?? "medium",
        successCriteria: input.successCriteria ?? null,
        deadline: input.deadline ?? null,
        progress: 0,
        tags: input.tags ?? [],
        executionConfig: executionConfig ?? null,
        createdAt: now,
        updatedAt: now,
      }

      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .insert(GoalTable)
            .values({
              id: goal.id,
              session_id: goal.sessionId,
              parent_id: goal.parentId,
              title: goal.title,
              description: goal.description,
              status: goal.status,
              priority: goal.priority,
              success_criteria: goal.successCriteria ? JSON.stringify(goal.successCriteria) : null,
              deadline: goal.deadline ?? null,
              progress: goal.progress,
              tags: goal.tags,
              execution_config: goal.executionConfig ? JSON.stringify(goal.executionConfig) : null,
              created_at: goal.createdAt,
              updated_at: goal.updatedAt,
            })
            .run(),
        ),
      )

      return goal
    })

    const list = Effect.fn("GoalService.list")(function* (sessionId: SessionID) {
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select({
              id: GoalTable.id,
              session_id: GoalTable.session_id,
              parent_id: GoalTable.parent_id,
              title: GoalTable.title,
              description: GoalTable.description,
              status: GoalTable.status,
              stop: GoalTable.stop,
              budget: GoalBudgetTable,
              paused_at: GoalTable.paused_at,
              paused_duration_ms: GoalTable.paused_duration_ms,
              priority: GoalTable.priority,
              success_criteria: GoalTable.success_criteria,
              deadline: GoalTable.deadline,
              progress: GoalTable.progress,
              tags: GoalTable.tags,
              execution_config: GoalTable.execution_config,
              run_lease_until: GoalTable.run_lease_until,
              created_at: GoalTable.created_at,
              updated_at: GoalTable.updated_at,
              todo_total: sql<number>`count(${GoalTodoTable.session_id})`,
              todo_completed: sql<number>`sum(case when ${GoalTodoTable.status} = 'completed' then 1 else 0 end)`,
            })
            .from(GoalTable)
            .leftJoin(GoalBudgetTable, eq(GoalBudgetTable.goal_id, GoalTable.id))
            .leftJoin(
              GoalTodoTable,
              and(eq(GoalTodoTable.goal_id, GoalTable.id), eq(GoalTodoTable.session_id, sessionId), ne(GoalTodoTable.status, "cancelled")),
            )
            .where(eq(GoalTable.session_id, sessionId))
            .groupBy(GoalTable.id)
            .orderBy(GoalTable.created_at)
            .all(),
        ),
      )
      return rows.map((row) =>
        toGoal({
          ...row,
          // Durable Super-Agent Goals have no Todo rows. Preserve the
          // TaskGraph-derived progress stored by the run synchronizer instead
          // of resetting the UI to 0% on every list request.
          progress: row.todo_total > 0 ? (row.todo_completed / row.todo_total) * 100 : row.progress,
        }),
      )
    })

    const get = Effect.fn("GoalService.get")(function* (input: { goalId: string; sessionId: SessionID }) {
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select({ goal: GoalTable, budget: GoalBudgetTable })
            .from(GoalTable)
            .leftJoin(GoalBudgetTable, eq(GoalBudgetTable.goal_id, GoalTable.id))
            .where(and(eq(GoalTable.id, input.goalId), eq(GoalTable.session_id, input.sessionId)))
            .limit(1)
            .all(),
        ),
      )
      return rows.length === 0 ? null : toGoal({ ...rows[0].goal, budget: rows[0].budget })
    })

    const update = Effect.fn("GoalService.update")(function* (input: {
      goalId: string
      sessionId: SessionID
      title?: string
      description?: string
      status?: Goal["status"]
      stop?: GoalStop
      priority?: Goal["priority"]
      successCriteria?: string[]
      deadline?: Date
      tags?: string[]
      executionConfig?: GoalExecutionConfig
      runGuard?: RunGuard
    }) {
      const now = new Date()
      const executionConfig = input.executionConfig ? decodeExecutionConfig(input.executionConfig) : undefined
      const rowsUpdated = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(GoalTable)
            .set({
              ...(input.title && { title: input.title }),
              ...(input.description !== undefined && { description: input.description }),
              ...(input.status && {
                status: input.status,
                stop: input.stop ?? (input.status === "paused" ? { reason: "user" as const } : null),
              }),
              ...((input.status === "paused" || input.status === "blocked") && {
                paused_at: sql`case when ${GoalTable.status} = 'in_progress' then ${now.getTime()} else ${GoalTable.paused_at} end`,
              }),
              ...(input.status === "in_progress" && {
                paused_duration_ms: sql`${GoalTable.paused_duration_ms} + case when ${GoalTable.status} in ('paused', 'blocked') and ${GoalTable.paused_at} is not null then max(0, ${now.getTime()} - ${GoalTable.paused_at}) else 0 end`,
                paused_at: null,
              }),
              ...(input.status === "completed" && {
                paused_duration_ms: sql`${GoalTable.paused_duration_ms} + case when ${GoalTable.status} in ('paused', 'blocked') and ${GoalTable.paused_at} is not null then max(0, ${now.getTime()} - ${GoalTable.paused_at}) else 0 end`,
                paused_at: null,
              }),
              ...(input.priority && { priority: input.priority }),
              ...(input.successCriteria !== undefined && {
                success_criteria: input.successCriteria ? JSON.stringify(input.successCriteria) : null,
              }),
              ...(input.deadline !== undefined && {
                deadline: input.deadline ?? null,
              }),
              ...(input.tags !== undefined && { tags: input.tags }),
              ...(input.executionConfig !== undefined && {
                execution_config: executionConfig ? JSON.stringify(executionConfig) : null,
              }),
              updated_at: now,
            })
            .where(
              and(
                eq(GoalTable.id, input.goalId),
                eq(GoalTable.session_id, input.sessionId),
                input.status && inArray(GoalTable.status, ["pending", "in_progress", "paused", "blocked"]),
                input.status === "completed" ? reviewMatches(input.sessionId, input.goalId, input.runGuard) : undefined,
                // A checklist may change while the judge is running. Guard the
                // automated completion write itself without changing manual updates.
                input.runGuard && input.status === "completed"
                  ? notExists(db.select({ position: GoalTodoTable.position }).from(GoalTodoTable).where(and(
                      eq(GoalTodoTable.session_id, input.sessionId),
                      eq(GoalTodoTable.goal_id, input.goalId),
                      inArray(GoalTodoTable.status, ["pending", "in_progress"]),
                    )))
                  : undefined,
                input.runGuard
                  ? and(
                      input.status === "in_progress"
                        ? inArray(GoalTable.status, ["in_progress", "paused", "blocked"])
                        : eq(GoalTable.status, "in_progress"),
                      input.runGuard.owner
                        ? and(eq(GoalTable.run_owner, input.runGuard.owner), gt(GoalTable.run_lease_until, now))
                        : or(isNull(GoalTable.run_lease_until), lte(GoalTable.run_lease_until, now)),
                    )
                  : undefined,
                ...(input.status === "completed" || input.status === "cancelled"
                  ? [
                      input.status === "completed"
                        ? eq(GoalTable.status, "in_progress")
                        : sql`${GoalTable.status} in ('in_progress', 'paused', 'blocked')`,
                    ]
                  : []),
              ),
            )
            .returning({ id: GoalTable.id })
            .all(),
        ),
      )

      if (rowsUpdated.length === 0) {
        const current = yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .select()
              .from(GoalTable)
              .where(and(eq(GoalTable.id, input.goalId), eq(GoalTable.session_id, input.sessionId)))
              .limit(1)
              .all(),
          ),
        )
        if (current.length === 0) return yield* new NotFoundError({ message: `Goal not found: ${input.goalId}` })
        return toGoal(current[0])
      }

      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(GoalTable)
            .where(and(eq(GoalTable.id, input.goalId), eq(GoalTable.session_id, input.sessionId)))
            .limit(1)
            .all(),
        ),
      )
      if (rows.length === 0) return yield* new NotFoundError({ message: `Goal not found: ${input.goalId}` })
      return toGoal(rows[0])
    })

    const deleteGoal = Effect.fn("GoalService.delete")(function* (input: { goalId: string; sessionId: SessionID }) {
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .delete(GoalTable)
            .where(and(eq(GoalTable.id, input.goalId), eq(GoalTable.session_id, input.sessionId)))
            .returning({ id: GoalTable.id })
            .all(),
        ),
      )
      if (rows.length === 0) return yield* new NotFoundError({ message: `Goal not found: ${input.goalId}` })
    })

    const getProgress = Effect.fn("GoalService.getProgress")(function* (input: {
      goalId: string
      sessionId: SessionID
    }) {
      if (!(yield* get(input))) return yield* new NotFoundError({ message: `Goal not found: ${input.goalId}` })
      const todos = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(GoalTodoTable)
            .where(and(eq(GoalTodoTable.goal_id, input.goalId), eq(GoalTodoTable.session_id, input.sessionId), ne(GoalTodoTable.status, "cancelled")))
            .all(),
        ),
      )

      const total = todos.length
      const completed = todos.filter((t) => t.status === "completed").length
      const percentage = total > 0 ? (completed / total) * 100 : 0

      return { total, completed, percentage }
    })

    const updateProgress = Effect.fn("GoalService.updateProgress")(function* (input: {
      goalId: string
      sessionId: SessionID
    }) {
      const progress = yield* getProgress(input)
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(GoalTable)
            .set({ progress: progress.percentage, updated_at: new Date() })
            .where(and(eq(GoalTable.id, input.goalId), eq(GoalTable.session_id, input.sessionId)))
            .run(),
        ),
      )
    })

    const readBudget = (goalId: string) =>
      Effect.sync(() =>
        Database.use((db) =>
          db.select().from(GoalBudgetTable).where(eq(GoalBudgetTable.goal_id, goalId)).limit(1).get(),
        ),
      ).pipe(
        Effect.map((row): Budget | undefined =>
          row ? { turns: row.turns, tokens: row.tokens, startedAt: Number(row.started_at) } : undefined,
        ),
      )

    const budget = Effect.fn("GoalService.budget")(function* (input: {
      goalId: string
      sessionId: SessionID
      startedAt: number
    }) {
      const existing = yield* readBudget(input.goalId)
      const activeClock = Effect.fnUntraced(function* () {
        const goal = yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .select({
                paused_at: GoalTable.paused_at,
                paused_duration_ms: GoalTable.paused_duration_ms,
              })
              .from(GoalTable)
              .where(and(eq(GoalTable.id, input.goalId), eq(GoalTable.session_id, input.sessionId)))
              .get(),
          ),
        )
        if (!goal) return input.startedAt
        const pausedMs =
          goal.paused_duration_ms + (goal.paused_at ? Math.max(0, Date.now() - Number(goal.paused_at)) : 0)
        return (existing?.startedAt ?? input.startedAt) + pausedMs
      })
      if (existing) return { ...existing, startedAt: yield* activeClock() }
      const now = new Date()
      const sessionTokensTotal = (yield* SessionUsage.tree(input.sessionId)).total.tokens.total
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .insert(GoalBudgetTable)
            .values({
              goal_id: input.goalId,
              session_id: input.sessionId,
              turns: 0,
              tokens: 0,
              session_tokens_total: sessionTokensTotal,
              started_at: new Date(input.startedAt),
              updated_at: now,
            })
            .onConflictDoNothing()
            .run(),
        ),
      )
      const result = (yield* readBudget(input.goalId)) ?? { turns: 0, tokens: 0, startedAt: input.startedAt }
      return { ...result, startedAt: yield* activeClock() }
    })

    const syncBudget = Effect.fn("GoalService.syncBudget")(function* (input: {
      goalId: string
      sessionId: SessionID
      sessionTokensTotal: number
      limits?: Limits
      completedTurn?: boolean
      additionalTokens?: number
      runGuard?: { owner: string }
    }) {
      const sessionTokensTotal = Math.max(0, Math.floor(input.sessionTokensTotal))
      const additionalTokens = Math.max(0, Math.floor(input.additionalTokens ?? 0))
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(GoalBudgetTable)
            .set({
              ...(input.limits && {
                max_tokens: input.limits.maxTokens ?? null,
                max_active_ms: input.limits.maxActiveMs ?? null,
              }),
              turns: sql`${GoalBudgetTable.turns} + ${input.completedTurn ? 1 : 0}`,
              tokens: sql`${GoalBudgetTable.tokens} + max(0, ${sessionTokensTotal} - ${GoalBudgetTable.session_tokens_total}) + ${additionalTokens}`,
              session_tokens_total: sql`max(${GoalBudgetTable.session_tokens_total}, ${sessionTokensTotal})`,
              updated_at: new Date(),
            })
            .where(
              and(
                eq(GoalBudgetTable.goal_id, input.goalId),
                eq(GoalBudgetTable.session_id, input.sessionId),
                input.runGuard
                  ? sql`exists (
                      select 1 from ${GoalTable}
                      where ${GoalTable.id} = ${input.goalId}
                        and ${GoalTable.session_id} = ${input.sessionId}
                        and ${GoalTable.status} in ('in_progress', 'paused')
                        and ${GoalTable.run_owner} = ${input.runGuard.owner}
                        and ${GoalTable.run_lease_until} > ${Date.now()}
                    )`
                  : undefined,
              ),
            )
            .returning({ goalId: GoalBudgetTable.goal_id })
            .all(),
        ),
      )
      if (!rows.length) return null
      return yield* budget({ ...input, startedAt: Date.now() })
    })

    const releaseRun = Effect.fn("GoalService.releaseRun")(function* (input: {
      goalId: string
      sessionId: SessionID
      owner: string
    }) {
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(GoalTable)
            .set({ run_owner: null, run_lease_until: null, updated_at: new Date() })
            .where(
              and(
                eq(GoalTable.id, input.goalId),
                eq(GoalTable.session_id, input.sessionId),
                eq(GoalTable.run_owner, input.owner),
              ),
            )
            .run(),
        ),
      )
    })

    const claimRun = Effect.fn("GoalService.claimRun")(function* (input: {
      goalId: string
      sessionId: SessionID
      owner: string
      now?: number
      leaseMs?: number
      allowPaused?: boolean
    }) {
      const now = input.now ?? Date.now()
      const leaseUntil = new Date(now + Math.max(30_000, Math.min(input.leaseMs ?? 60_000, 30 * 60_000)))
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(GoalTable)
            .set({
              run_owner: input.owner,
              run_lease_until: leaseUntil,
              ...(input.allowPaused && {
                status: sql`case
                  when ${GoalTable.status} = 'in_progress'
                    and ${GoalTable.run_owner} is not null
                    and ${GoalTable.run_lease_until} is not null
                    and ${GoalTable.run_lease_until} <= ${now}
                  then 'paused'
                  else ${GoalTable.status}
                end`,
                paused_at: sql`case
                  when ${GoalTable.status} = 'in_progress'
                    and ${GoalTable.run_owner} is not null
                    and ${GoalTable.run_lease_until} is not null
                    and ${GoalTable.run_lease_until} <= ${now}
                  then ${GoalTable.run_lease_until}
                  else ${GoalTable.paused_at}
                end`,
              }),
            })
            .where(
              and(
                eq(GoalTable.id, input.goalId),
                eq(GoalTable.session_id, input.sessionId),
                input.allowPaused
                  ? inArray(GoalTable.status, ["in_progress", "paused", "blocked"])
                  : eq(GoalTable.status, "in_progress"),
                or(
                  isNull(GoalTable.run_lease_until),
                  lte(GoalTable.run_lease_until, new Date(now)),
                  eq(GoalTable.run_owner, input.owner),
                ),
              ),
            )
            .returning({ id: GoalTable.id })
            .all(),
        ),
      )
      return rows.length > 0
    })

    const renewRun = Effect.fn("GoalService.renewRun")(function* (input: {
      review?: ReviewGuard
      goalId: string
      sessionId: SessionID
      owner: string
      now?: number
      leaseMs?: number
    }) {
      const now = input.now ?? Date.now()
      const leaseUntil = new Date(now + Math.max(30_000, Math.min(input.leaseMs ?? 60_000, 30 * 60_000)))
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(GoalTable)
            .set({ run_lease_until: leaseUntil })
            .where(
              and(
                eq(GoalTable.id, input.goalId),
                eq(GoalTable.session_id, input.sessionId),
                input.review ? eq(GoalTable.status, "in_progress") : inArray(GoalTable.status, ["in_progress", "paused", "blocked"]),
                reviewMatches(input.sessionId, input.goalId, input.review),
                eq(GoalTable.run_owner, input.owner),
                gt(GoalTable.run_lease_until, new Date(now)),
              ),
            )
            .returning({ id: GoalTable.id })
            .all(),
        ),
      )
      return rows.length > 0
    })

    return Service.of({
      create,
      list,
      get,
      update,
      delete: deleteGoal,
      getProgress,
      updateProgress,
      budget,
      syncBudget,
      claimRun,
      renewRun,
      releaseRun,
    })
  }),
)

export const defaultLayer = layer

export * as Goal from "./goal"
