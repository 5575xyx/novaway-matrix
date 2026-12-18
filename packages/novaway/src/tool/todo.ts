import { Effect, Option, Schema } from "effect"
import * as Tool from "./tool"
import DESCRIPTION_WRITE from "./todowrite.txt"
import DESCRIPTION_EDIT from "./todoedit.txt"
import { Todo } from "../session/todo"
import { Service as HookService } from "@/hook/service"
import type { Interface as HookServiceInterface } from "@/hook/service"

/**
 * 对比前后两份清单,把新增项与转为 completed 的项发给 TodoCreated / TodoCompleted 钩子。
 * 钩子是纯观察者:结果丢弃,不影响待办写入。
 */
const announceTodoChanges = (
  hooks: HookServiceInterface | undefined,
  sessionID: string,
  before: readonly Todo.Info[],
  after: readonly Todo.Info[],
) =>
  Effect.gen(function* () {
    if (!hooks) return
    const key = (item: Todo.Info) => `${item.goalId ?? ""}\u0000${item.content}`
    const previous = new Map(before.map((item) => [key(item), item]))
    for (const item of after) {
      const old = previous.get(key(item))
      if (!old) {
        yield* hooks.trigger({ event: "TodoCreated", sessionID, args: item, result: item.content }).pipe(Effect.ignore)
        continue
      }
      if (old.status !== "completed" && item.status === "completed") {
        yield* hooks
          .trigger({ event: "TodoCompleted", sessionID, args: item, result: item.content })
          .pipe(Effect.ignore)
      }
    }
  })

// Todo.Info is still a zod schema (session/todo.ts). Inline the field shape
// here rather than referencing its `.shape` — the LLM-visible JSON Schema is
// identical, and it removes the last zod dependency from this tool.
const TodoItem = Schema.Struct({
  content: Schema.String.annotate({ description: "Brief description of the task" }),
  status: Schema.String.annotate({
    description: "Current status of the task: pending, in_progress, completed, cancelled",
  }),
  priority: Schema.String.annotate({ description: "Priority level of the task: high, medium, low" }),
  goalId: Schema.optional(Schema.String.annotate({ description: "ID of the goal this todo is associated with" })),
})

export const Parameters = Schema.Struct({
  todos: Schema.mutable(Schema.Array(TodoItem)).annotate({ description: "The updated todo list" }),
})

type Metadata = {
  todos: Todo.Info[]
  /** The process lane subsequent work belongs to (used for parallel todo lanes). */
  focusPosition?: number
}

export const TodoWriteTool = Tool.define<typeof Parameters, Metadata, Todo.Service>(
  "todowrite",
  Effect.gen(function* () {
    const todo = yield* Todo.Service
    const hooks = Option.getOrUndefined(yield* Effect.serviceOption(HookService))

    return {
      description: DESCRIPTION_WRITE,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context<Metadata>) =>
        Effect.gen(function* () {
          yield* ctx.ask({
            permission: "todowrite",
            patterns: ["*"],
            always: ["*"],
            metadata: {},
          })

          const previous = yield* todo.get(ctx.sessionID, ctx.turnID)
          // Claude Code clears the stored list once every item is completed:
          // a finished checklist should not linger in the panel (or in the next
          // request) and the model already has the result it wrote.
          const allDone = params.todos.length > 0 && params.todos.every((item) => item.status === "completed")
          const stored = allDone && params.todos.every((item) => !item.goalId) ? [] : params.todos
          yield* todo.update({
            sessionID: ctx.sessionID,
            turnID: ctx.turnID,
            todos: stored,
          })
          yield* announceTodoChanges(hooks, ctx.sessionID, previous, params.todos)

          return {
            title: `${stored.filter((x) => x.status !== "completed").length} todos`,
            output: JSON.stringify(stored, null, 2),
            metadata: (() => {
              const active = stored
                .map((item, index) => (item.status === "in_progress" ? index : -1))
                .filter((index) => index >= 0)
              return {
                ...(active.length === 1 ? { focusPosition: active[0] } : {}),
                todos: stored,
              }
            })(),
          }
        }),
    } satisfies Tool.DefWithoutID<typeof Parameters, Metadata>
  }),
)

// 动作到状态值的映射。add/edit/focus/remove 不改状态,显式给 undefined 让索引类型闭合。
const STATUS_BY_ACTION: Record<
  "add" | "edit" | "complete" | "reopen" | "progress" | "focus" | "cancel" | "remove",
  string | undefined
> = {
  add: undefined,
  edit: undefined,
  complete: "completed",
  reopen: "pending",
  progress: "in_progress",
  focus: undefined,
  cancel: "cancelled",
  remove: undefined,
}

const MARK: Record<string, string> = {
  pending: "[ ]",
  in_progress: "[>]",
  completed: "[x]",
  cancelled: "[-]",
}

export const TodoEditParameters = Schema.Struct({
  action: Schema.Union([
    Schema.Literal("add"),
    Schema.Literal("edit"),
    Schema.Literal("complete"),
    Schema.Literal("reopen"),
    Schema.Literal("progress"),
    Schema.Literal("focus"),
    Schema.Literal("cancel"),
    Schema.Literal("remove"),
  ]).annotate({
    description: "The single change to apply: add, edit, complete, reopen, progress, focus, cancel or remove",
  }),
  position: Schema.optional(Schema.Number).annotate({
    description:
      "0-based index of the item to change, exactly as numbered in the current list. Required for every action except add.",
  }),
  nextPosition: Schema.optional(Schema.Number).annotate({
    description: "With complete only, also start this pending 0-based position in the same sequential checklist.",
  }),
  content: Schema.optional(Schema.String).annotate({ description: "New task text. Required for add and edit." }),
  priority: Schema.optional(
    Schema.Union([Schema.Literal("high"), Schema.Literal("medium"), Schema.Literal("low")]),
  ).annotate({
    description: "Priority for a newly added item. Defaults to medium.",
  }),
  goalId: Schema.optional(Schema.String).annotate({ description: "Goal ID to attach a newly added item to." }),
})

export const TodoEditTool = Tool.define<typeof TodoEditParameters, Metadata, Todo.Service>(
  "todoedit",
  Effect.gen(function* () {
    const todo = yield* Todo.Service
    const hooks = Option.getOrUndefined(yield* Effect.serviceOption(HookService))

    return {
      description: DESCRIPTION_EDIT,
      parameters: TodoEditParameters,
      execute: (params: Schema.Schema.Type<typeof TodoEditParameters>, ctx: Tool.Context<Metadata>) =>
        Effect.gen(function* () {
          yield* ctx.ask({
            permission: "todoedit",
            patterns: ["*"],
            always: ["*"],
            metadata: {},
          })

          const current = yield* todo.get(ctx.sessionID, ctx.turnID)
          // 越界与缺参在这里拦下,而不是让 updateSingle 抛异常:抛异常会被工具包装层 orDie 变成缺陷,
          // 直接打死会话;返回可读文本则让模型自己改参数重试。
          const rejected = (message: string) => ({
            title: "todoedit",
            output: message,
            metadata: { todos: current } satisfies Metadata,
          })
          const inRange =
            params.position === undefined ||
            (Number.isInteger(params.position) && params.position >= 0 && params.position < current.length)
          const validRange = current.length === 0 ? "no valid position (the list is empty)" : `0..${current.length - 1}`

          if (params.position !== undefined && !inRange)
            return rejected(
              `position ${params.position} is out of range: the current list has ${current.length} item(s), valid range is ${validRange}.`,
            )
          if (params.action !== "add" && params.position === undefined)
            return rejected(
              `action "${params.action}" needs a 0-based position: the current list has ${current.length} item(s), valid range is ${validRange}.`,
            )
          if ((params.action === "add" || params.action === "edit") && !params.content?.trim())
            return rejected(`action "${params.action}" needs non-empty content.`)

          let focusedPosition: number | undefined
          if (params.nextPosition !== undefined) {
            const target = params.nextPosition
            if (
              params.action !== "complete" || !Number.isInteger(target) ||
              current[target]?.status !== "pending" || current[params.position!]?.status !== "in_progress" ||
              current.some((item, index) => item.goalId || (item.status === "in_progress" && index !== params.position))
            ) return rejected("nextPosition needs a single active ordinary item to complete and a pending target. Otherwise use separate actions.")
            yield* todo.update({
              sessionID: ctx.sessionID,
              turnID: ctx.turnID,
              todos: current.map((item, index) => index === params.position
                ? { ...item, status: "completed" }
                : index === target ? { ...item, status: "in_progress" } : item),
            })
          } else if (params.action === "add") {
            yield* todo.add({
              sessionID: ctx.sessionID,
              turnID: ctx.turnID,
              content: params.content!.trim(),
              priority: params.priority,
              goalId: params.goalId,
            })
          } else if (params.action === "focus") {
            const focused = current[params.position!]
            if (focused?.status !== "in_progress") {
              return rejected(`item ${params.position} must be in_progress before it can receive tool output.`)
            }
            focusedPosition = params.position
          } else if (params.action === "remove") {
            // remove 不能走 updateSingle:那里只有一个字段可改,空 set 会让 drizzle 抛 "No values to set"。
            yield* todo.remove({ sessionID: ctx.sessionID, turnID: ctx.turnID, position: params.position! })
          } else {
            const status = STATUS_BY_ACTION[params.action]
            yield* todo.updateSingle({
              sessionID: ctx.sessionID,
              turnID: ctx.turnID,
              position: params.position!,
              ...(status === undefined ? {} : { status }),
              ...(params.action === "edit" ? { content: params.content!.trim() } : {}),
            })
          }

          const next = yield* todo.get(ctx.sessionID, ctx.turnID)
          const done = next.filter((item) => item.status === "completed").length
          // Same rule as todowrite: a fully completed checklist is dropped.
          const allDone = next.length > 0 && next.every((item) => item.status === "completed")
          const clear = allDone && next.every((item) => !item.goalId)
          if (clear) yield* todo.update({ sessionID: ctx.sessionID, turnID: ctx.turnID, todos: [] })
          yield* announceTodoChanges(hooks, ctx.sessionID, current, next)
          return {
            title: `todoedit: ${params.action}`,
            output: [
              next.map((item, index) => `${index}. ${MARK[item.status] ?? "[ ]"} ${item.content}`).join("\n") ||
                "(no todos)",
              `${done}/${next.length} completed`,
              ...(focusedPosition === undefined
                ? []
                : [`Focused item ${focusedPosition}: ${next[focusedPosition]?.content ?? ""}`]),
              ...(clear ? ["All items are complete; the checklist was cleared."] : []),
            ].join("\n"),
            metadata: (() => {
              const automaticFocus =
                focusedPosition ??
                (() => {
                  const active = next
                    .map((item, index) => (item.status === "in_progress" ? index : -1))
                    .filter((index) => index >= 0)
                  return active.length === 1 ? active[0] : undefined
                })()
              return {
                ...(automaticFocus === undefined ? {} : { focusPosition: automaticFocus }),
                todos: clear ? [] : next,
              }
            })(),
          }
        }),
    } satisfies Tool.DefWithoutID<typeof TodoEditParameters, Metadata>
  }),
)
