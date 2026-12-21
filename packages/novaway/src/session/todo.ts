import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import { SessionID } from "./schema"
import { Effect, Layer, Context, Schema } from "effect"
import { Database } from "@/storage/db"
import { asc, and, eq, isNotNull, like, or, sql } from "drizzle-orm"
import { TodoTable } from "./session.sql"

export const Info = Schema.Struct({
  content: Schema.String.annotate({ description: "Brief description of the task" }),
  status: Schema.String.annotate({
    description: "Current status of the task: pending, in_progress, completed, cancelled",
  }),
  priority: Schema.String.annotate({ description: "Priority level of the task: high, medium, low" }),
  goalId: Schema.optional(Schema.String.annotate({ description: "ID of the goal this todo is associated with" })),
}).annotate({ identifier: "Todo" })
export type Info = Schema.Schema.Type<typeof Info>

export const Event = {
  Updated: BusEvent.define(
    "todo.updated",
    Schema.Struct({
      sessionID: SessionID,
      turnID: Schema.String,
      reset: Schema.optional(Schema.Boolean),
      todos: Schema.Array(Info),
    }),
  ),
}

const legacyScope = "legacy"
const turnScope = (turnID: string) => "turn:" + turnID
const goalScope = (goalID: string) => "goal:" + goalID

type Snapshot = { sessionID: SessionID; turnID?: string; expected?: readonly Info[] }

export function matchesSnapshot(items: readonly Info[], expected: readonly Info[]) {
  return items.length === expected.length && items.every((item, index) => {
    const old = expected[index]
    return item.goalId === old.goalId && item.content === old.content &&
      item.status === old.status && item.priority === old.priority
  })
}

export interface Interface {
  readonly update: (input: Snapshot & { todos: Info[] }) => Effect.Effect<boolean>
  readonly get: (sessionID: SessionID, turnID?: string) => Effect.Effect<Info[]>
  readonly activate: (input: {
    sessionID: SessionID
    turnID: string
    resumeFrom?: string
    links?: ReadonlyMap<string, string>
  }) => Effect.Effect<void>
  readonly add: (input: Snapshot & {
    content: string
    priority?: Info["priority"]
    goalId?: string
  }) => Effect.Effect<Info | undefined>
  readonly updateSingle: (input: Snapshot & {
    position: number
    status?: Info["status"]
    content?: string
  }) => Effect.Effect<Info | undefined>
  readonly remove: (input: Snapshot & { position: number }) => Effect.Effect<boolean>
  readonly getByGoal: (input: { goalId: string; sessionID: SessionID }) => Effect.Effect<Info[]>
}

export class Service extends Context.Service<Service, Interface>()("@novaway/SessionTodo") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const visibleWhere = (sessionID: SessionID, turnID?: string) =>
      and(
        eq(TodoTable.session_id, sessionID),
        turnID
          ? or(
              eq(TodoTable.scope_id, turnScope(turnID)),
              like(TodoTable.scope_id, "goal:%"),
              and(eq(TodoTable.scope_id, legacyScope), isNotNull(TodoTable.goal_id)),
            )
          : or(eq(TodoTable.scope_id, legacyScope), like(TodoTable.scope_id, "goal:%")),
      )

    const rows = Effect.fnUntraced(function* (sessionID: SessionID, turnID?: string) {
      return yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(TodoTable)
            .where(visibleWhere(sessionID, turnID))
            .orderBy(asc(TodoTable.position), asc(TodoTable.scope_id))
            .all(),
        ),
      )
    })

    const toInfo = (row: typeof TodoTable.$inferSelect): Info => ({
      content: row.content,
      status: row.status,
      priority: row.priority,
      goalId: row.goal_id ?? undefined,
    })

    const get = Effect.fn("Todo.get")(function* (sessionID: SessionID, turnID?: string) {
      return (yield* rows(sessionID, turnID)).map(toInfo)
    })

    const publishUpdated = (sessionID: SessionID, turnID?: string, reset?: boolean) =>
      Effect.gen(function* () {
        yield* bus.publish(Event.Updated, {
          sessionID,
          turnID: turnID ?? legacyScope,
          ...(reset ? { reset: true } : {}),
          todos: yield* get(sessionID, turnID),
        })
      })

    const activate = Effect.fn("Todo.activate")(function* (input: Parameters<Interface["activate"]>[0]) {
      const previous = input.resumeFrom
      if (previous && previous !== input.turnID) {
        Database.transaction((db) => {
          const scope = (id: string) =>
            and(eq(TodoTable.session_id, input.sessionID), eq(TodoTable.scope_id, turnScope(id)))
          if (db.select().from(TodoTable).where(scope(input.turnID)).get()) return
          // Goal rows are already visible. Keep original positions and closed siblings
          // so the model's existing todoedit references remain valid.
          const source = db.select().from(TodoTable).where(scope(previous)).all()
          if (!source.some((row) => row.status === "pending" || row.status === "in_progress")) return
          db.insert(TodoTable).values(source.map((row) => ({
            session_id: input.sessionID,
            scope_id: turnScope(input.turnID),
            position: row.position,
            content: input.links?.size && row.status !== "cancelled"
              ? row.content.replace(/\bC[1-9]\d*-[a-f0-9]{12}\b/g, (id) => input.links?.get(id) ?? id)
              : row.content,
            priority: row.priority,
            status: row.status,
          }))).run()
        }, { behavior: "immediate" })
      }
      yield* publishUpdated(input.sessionID, input.turnID, true)
    })

    // Compare inside the write transaction. A different goal can shift every visible index.
    const checkedRows = (db: Database.TxOrDb, input: Snapshot) => {
      const visible = db.select().from(TodoTable).where(visibleWhere(input.sessionID, input.turnID))
        .orderBy(asc(TodoTable.position), asc(TodoTable.scope_id)).all()
      return input.expected && !matchesSnapshot(visible.map(toInfo), input.expected) ? undefined : visible
    }

    const update = Effect.fn("Todo.update")(function* (input: Parameters<Interface["update"]>[0]) {
      const currentScope = input.turnID ? turnScope(input.turnID) : legacyScope
      const applied = yield* Effect.sync(() =>
        Database.transaction((db) => {
          if (input.expected && !checkedRows(db, input)) return false
          db.delete(TodoTable)
            .where(and(eq(TodoTable.session_id, input.sessionID), eq(TodoTable.scope_id, currentScope)))
            .run()

          if (!input.turnID) {
            if (input.todos.length === 0) return true
            db.insert(TodoTable)
              .values(
                input.todos.map((todo, position) => ({
                  session_id: input.sessionID,
                  scope_id: legacyScope,
                  content: todo.content,
                  status: todo.status,
                  priority: todo.priority,
                  goal_id: todo.goalId ?? null,
                  position,
                })),
              )
              .run()
            return true
          }

          const goalScopes = new Set(input.todos.flatMap((todo) => (todo.goalId ? [goalScope(todo.goalId)] : [])))
          for (const scope of goalScopes) {
            db.delete(TodoTable)
              .where(and(eq(TodoTable.session_id, input.sessionID), eq(TodoTable.scope_id, scope)))
              .run()
          }
          const values = input.todos.map((todo, position) => ({
            session_id: input.sessionID,
            scope_id: todo.goalId ? goalScope(todo.goalId) : currentScope,
            content: todo.content,
            status: todo.status,
            priority: todo.priority,
            goal_id: todo.goalId ?? null,
            position,
          }))
          if (values.length > 0) db.insert(TodoTable).values(values).run()
          return true
        }, { behavior: "immediate" }),
      )
      if (applied) yield* publishUpdated(input.sessionID, input.turnID)
      return applied
    })

    const add = Effect.fn("Todo.add")(function* (input: Parameters<Interface["add"]>[0]) {
      const result = yield* Effect.sync(() =>
        Database.transaction((db) => {
          const scope = input.turnID ? (input.goalId ? goalScope(input.goalId) : turnScope(input.turnID)) : legacyScope
          const visible = checkedRows(db, input)
          if (!visible) return undefined
          const position = Math.max(-1, ...visible.map((row) => row.position)) + 1
          db.insert(TodoTable)
            .values({
              session_id: input.sessionID,
              scope_id: scope,
              content: input.content,
              status: "pending",
              priority: input.priority ?? "medium",
              goal_id: input.goalId ?? null,
              position,
            })
            .run()
          return {
            content: input.content,
            status: "pending",
            priority: input.priority ?? "medium",
            goalId: input.goalId,
          }
        }, { behavior: "immediate" }),
      )
      if (result) yield* publishUpdated(input.sessionID, input.turnID)
      return result
    })

    const updateSingle = Effect.fn("Todo.updateSingle")(function* (input: Parameters<Interface["updateSingle"]>[0]) {
      const result = yield* Effect.sync(() =>
        Database.transaction((db) => {
          const visible = checkedRows(db, input)
          if (!visible) return undefined
          const row = visible[input.position]
          if (!row) throw new Error(`Todo not found at position ${input.position}`)
          db.update(TodoTable)
            .set({
              ...(input.status !== undefined ? { status: input.status } : {}),
              ...(input.content !== undefined ? { content: input.content } : {}),
            })
            .where(
              and(
                eq(TodoTable.session_id, input.sessionID),
                eq(TodoTable.scope_id, row.scope_id),
                eq(TodoTable.position, row.position),
              ),
            )
            .run()
          return toInfo({
            ...row,
            ...(input.status !== undefined ? { status: input.status } : {}),
            ...(input.content !== undefined ? { content: input.content } : {}),
          })
        }, { behavior: "immediate" }),
      )
      if (result) yield* publishUpdated(input.sessionID, input.turnID)
      return result
    })

    const remove = Effect.fn("Todo.remove")(function* (input: Parameters<Interface["remove"]>[0]) {
      const applied = yield* Effect.sync(() =>
        Database.transaction((db) => {
          const row = checkedRows(db, input)?.[input.position]
          if (!row) return false
          db.delete(TodoTable)
            .where(
              and(
                eq(TodoTable.session_id, input.sessionID),
                eq(TodoTable.scope_id, row.scope_id),
                eq(TodoTable.position, row.position),
              ),
            )
            .run()
          return true
        }, { behavior: "immediate" }),
      )
      if (applied) yield* publishUpdated(input.sessionID, input.turnID)
      return applied
    })

    const getByGoal = Effect.fn("Todo.getByGoal")(function* (input: { goalId: string; sessionID: SessionID }) {
      const result = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(TodoTable)
            .where(and(eq(TodoTable.goal_id, input.goalId), eq(TodoTable.session_id, input.sessionID)))
            .orderBy(asc(TodoTable.position), asc(TodoTable.scope_id))
            .all(),
        ),
      )
      return result.map(toInfo)
    })

    return Service.of({ update, get, activate, add, updateSingle, remove, getByGoal })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(Bus.layer))

export * as Todo from "./todo"
