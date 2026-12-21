import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Agent } from "../../src/agent/agent"
import { ProjectTable } from "../../src/project/project.sql"
import { ProjectID } from "../../src/project/schema"
import { Todo } from "../../src/session/todo"
import { MessageID, SessionID } from "../../src/session/schema"
import { SessionTable } from "../../src/session/session.sql"
import { Database } from "../../src/storage/db"
import { Tool } from "../../src/tool/tool"
import { TodoEditTool, TodoWriteTool } from "../../src/tool/todo"
import { Truncate } from "../../src/tool/truncate"
import { testEffect } from "../lib/effect"

// 工具包装层会截断输出并查一次 agent,所以除了 Todo 还要提供 Truncate 和 Agent。
const it = testEffect(Layer.mergeAll(Todo.defaultLayer, Truncate.defaultLayer, Agent.defaultLayer))

function seedSession(id: string): SessionID {
  const sessionID = SessionID.make(id)
  Database.use((db) => {
    db.insert(ProjectTable).values({ id: ProjectID.global, worktree: "", sandboxes: [] }).onConflictDoNothing().run()
    db.insert(SessionTable)
      .values({ id: sessionID, project_id: ProjectID.global, slug: id, directory: "", title: id, version: "test" })
      .onConflictDoNothing()
      .run()
  })
  return sessionID
}

const freshSession = () => seedSession(`ses_todoedit_${Date.now()}_${Math.random().toString(36).slice(2)}`)

const ctx = (sessionID: SessionID): Tool.Context => ({
  sessionID,
  messageID: MessageID.ascending(),
  agent: "build",
  abort: new AbortController().signal,
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
})

type ToolResult = {
  title: string
  output: string
  metadata: { todos: Todo.Info[]; closedCount?: number; focusPosition?: number; storagePosition?: number; truncated: boolean }
}

const call = (args: unknown, sessionID: SessionID, context = ctx(sessionID)) =>
  Effect.gen(function* () {
    const def = yield* Tool.init(yield* TodoEditTool)
    const execute = def.execute as unknown as (args: unknown, context: Tool.Context) => Effect.Effect<ToolResult>
    return yield* execute(args, context)
  })

const callWrite = (todos: unknown[], sessionID: SessionID, context = ctx(sessionID)) =>
  Effect.gen(function* () {
    const def = yield* Tool.init(yield* TodoWriteTool)
    const execute = def.execute as unknown as (args: unknown, context: Tool.Context) => Effect.Effect<ToolResult>
    return yield* execute({ todos }, context)
  })

const seed = (sessionID: SessionID, items: Array<{ content: string; status?: string; priority?: string }>) =>
  Todo.Service.use((svc) =>
    svc.update({
      sessionID,
      todos: items.map((item) => ({
        content: item.content,
        status: item.status ?? "pending",
        priority: item.priority ?? "medium",
      })),
    }),
  )

const rows = (sessionID: SessionID) => Todo.Service.use((svc) => svc.get(sessionID))

describe("todoedit", () => {
  it.instance("one model response cannot reuse shifted positions or overwrite new work", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      const service = yield* Todo.Service
      const turnID = "batch"
      const first = { content: "first", priority: "high", status: "pending" }
      const second = { ...first, content: "second" }
      const third = { ...first, content: "third" }
      yield* service.update({ sessionID, turnID, todos: [first, second, third] })
      const context = { ...ctx(sessionID), turnID, todoSnapshot: yield* service.get(sessionID, turnID) }
      yield* call({ action: "remove", position: 0 }, sessionID, context)
      const stale = yield* call({ action: "complete", position: 1 }, sessionID, context)
      expect(stale.output).toContain("No changes applied")
      expect(stale.metadata.todos).toEqual([second, third])
      expect((yield* callWrite([first], sessionID, context)).output).toContain("No changes applied")
      expect(yield* service.get(sessionID, turnID)).toEqual([second, third])
      const refreshed = { ...context, todoSnapshot: stale.metadata.todos }
      yield* call({ action: "complete", position: 0 }, sessionID, refreshed)
      expect(yield* service.get(sessionID, turnID)).toEqual([{ ...second, status: "completed" }, third])
    }),
  )

  it.instance("rejects stale checklist operations after concurrent changes during permission checks", () =>
    Effect.gen(function* () {
      const service = yield* Todo.Service
      const first = { content: "first", priority: "high", status: "in_progress" }
      const second = { content: "second", priority: "medium", status: "pending" }
      for (const args of [
        { action: "add", content: "new requirement" },
        { action: "remove", position: 0 },
        { action: "complete", position: 0 },
        { action: "focus", position: 0 },
        { action: "complete", position: 0, nextPosition: 1 },
        { action: "replace" },
      ]) {
        const sessionID = freshSession()
        const turnID = "current"
        yield* service.update({ sessionID, turnID, todos: [first, second] })
        const replacement = { ...first, content: "new requirement" }
        const context = {
          ...ctx(sessionID),
          turnID,
          ask: () => service.update({ sessionID, turnID, todos: [replacement, second] }).pipe(Effect.asVoid),
        }
        const result = args.action === "replace"
          ? yield* callWrite([], sessionID, context)
          : yield* call(args, sessionID, context)
        expect(result.output).toContain("No changes applied")
        expect(result.output).toContain("new requirement")
        expect(result.metadata.focusPosition).toBeUndefined()
        expect(yield* service.get(sessionID, turnID)).toEqual([replacement, second])
      }
    }),
  )

  it.instance("returns shifted positions without revealing the concurrent goal", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      const service = yield* Todo.Service
      const first = { content: "first", priority: "high", status: "in_progress" }
      const hidden = { ...first, content: "private", goalId: "other" }
      yield* service.update({ sessionID, turnID: "current", todos: [first] })
      const context = {
        ...ctx(sessionID),
        turnID: "current",
        ask: () => service.update({ sessionID, turnID: "parallel", todos: [hidden] }).pipe(Effect.asVoid),
      }
      const result = yield* call({ action: "remove", position: 0 }, sessionID, context)
      expect(result.output).toContain('"position":1')
      expect(result.output).not.toContain("private")
      expect(result.metadata.todos).toEqual([first])
      expect(yield* service.get(sessionID, "current")).toEqual([hidden, first])
      yield* call({ action: "remove", position: 1 }, sessionID, { ...ctx(sessionID), turnID: "current" })
      expect(yield* service.get(sessionID, "current")).toEqual([hidden])
    }),
  )

  it.instance("protects other goals across checklist replacement and sequential edits", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      const service = yield* Todo.Service
      const context = { ...ctx(sessionID), turnID: "turn1", extra: { goalId: "current" } }
      const hidden = { content: "unrelated", goalId: "other", status: "in_progress", priority: "high" }
      yield* service.update({ sessionID, turnID: "previous", todos: [hidden] })
      const first = { content: "first", status: "in_progress", priority: "high" }
      const second = { ...first, content: "second", status: "pending" }
      const written = yield* callWrite([first, second], sessionID, context)
      expect(written.metadata.focusPosition).toBe(0)
      expect(written.metadata.storagePosition).toBe(1)
      expect(written.output).not.toContain("unrelated")
      const before = yield* service.get(sessionID, context.turnID)
      yield* callWrite([{ ...hidden, status: "completed" }], sessionID, context)
      for (const args of [
        { action: "remove", position: 0 },
        { action: "add", goalId: "other", content: "wrong" },
        { action: "complete", position: 1, nextPosition: 0 },
        { action: "focus", position: 0 },
      ]) {
        const result = yield* call(args, sessionID, context)
        expect(result.output).not.toContain("unrelated")
        expect(result.metadata.todos.map((item) => item.content)).toEqual(["first", "second"])
      }
      expect(yield* service.get(sessionID, context.turnID)).toEqual(before)
      const result = yield* call({ action: "complete", position: 1, nextPosition: 2 }, sessionID, context)
      expect(result.output).toContain("2. [>] second")
      expect(result.output).toContain("1/2 completed")
      expect(result.metadata.focusPosition).toBe(1)
      expect(result.metadata.storagePosition).toBe(2)
      yield* call({ action: "complete", position: 2 }, sessionID, context)
      expect(yield* service.get(sessionID, context.turnID)).toEqual([hidden])
    }),
  )

  it.instance("switches sequential steps in one call and rejects invalid transitions without partial completion", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      yield* seed(sessionID, [{ content: "a", status: "in_progress" }, { content: "b" }, { content: "c" }])
      const before = yield* rows(sessionID)
      for (const nextPosition of [0, -1, 1.5, 3]) {
        yield* call({ action: "complete", position: 0, nextPosition }, sessionID)
        expect(yield* rows(sessionID)).toEqual(before)
      }
      const result = yield* call({ action: "complete", position: 0, nextPosition: 2 }, sessionID)
      expect(result.metadata.focusPosition).toBe(2)
      expect((yield* rows(sessionID)).map((item) => item.status)).toEqual(["completed", "pending", "in_progress"])
      yield* call({ action: "progress", position: 1 }, sessionID)
      const parallel = yield* rows(sessionID)
      yield* call({ action: "complete", position: 2, nextPosition: 0 }, sessionID)
      expect(yield* rows(sessionID)).toEqual(parallel)
    }),
  )

  it.instance("add appends an item with priority and goal", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      yield* seed(sessionID, [{ content: "a" }])

      const result = yield* call({ action: "add", content: "  c  ", priority: "high", goalId: "goal_1" }, sessionID)

      expect((yield* rows(sessionID)).map((row) => row.content)).toEqual(["a", "c"])
      expect(result.metadata.todos.at(-1)).toEqual({
        content: "c",
        status: "pending",
        priority: "high",
        goalId: "goal_1",
      })
      expect(result.output).toContain("1. [ ] c")
      expect(result.output).toContain("0/2 completed")
    }),
  )

  it.instance("edit replaces content without touching status or priority", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      yield* seed(sessionID, [{ content: "old", status: "in_progress", priority: "high" }, { content: "keep" }])

      yield* call({ action: "edit", position: 0, content: "new" }, sessionID)

      expect(yield* rows(sessionID)).toEqual([
        { content: "new", status: "in_progress", priority: "high" },
        { content: "keep", status: "pending", priority: "medium" },
      ])
    }),
  )

  it.instance("complete progress reopen and cancel set the requested status", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      yield* seed(sessionID, [{ content: "a" }, { content: "b" }, { content: "c" }, { content: "d" }])

      yield* call({ action: "progress", position: 0 }, sessionID)
      yield* call({ action: "complete", position: 1 }, sessionID)
      yield* call({ action: "cancel", position: 2 }, sessionID)
      yield* call({ action: "reopen", position: 3 }, sessionID)

      expect((yield* rows(sessionID)).map((row) => row.status)).toEqual([
        "in_progress",
        "completed",
        "cancelled",
        "pending",
      ])
    }),
  )

  it.instance("remove deletes the item and reindexes the rest", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      yield* seed(sessionID, [{ content: "a" }, { content: "b" }, { content: "c" }])

      const result = yield* call({ action: "remove", position: 0 }, sessionID)

      expect((yield* rows(sessionID)).map((row) => row.content)).toEqual(["b", "c"])
      expect(result.output).toContain("0. [ ] b")
      expect(result.output).toContain("1. [ ] c")
    }),
  )

  it.instance("rejects an out of range position without changing the list", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      yield* seed(sessionID, [{ content: "only" }])

      const result = yield* call({ action: "complete", position: 5 }, sessionID)

      expect(result.output).toContain("position 5 is out of range")
      expect((yield* rows(sessionID)).map((row) => row.status)).toEqual(["pending"])
    }),
  )

  it.instance("rejects a negative position", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      yield* seed(sessionID, [{ content: "only" }])

      const result = yield* call({ action: "complete", position: -1 }, sessionID)

      expect(result.output).toContain("position -1 is out of range")
      expect((yield* rows(sessionID)).map((row) => row.status)).toEqual(["pending"])
    }),
  )

  it.instance("rejects a non-integer position", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      yield* seed(sessionID, [{ content: "only" }])

      const result = yield* call({ action: "complete", position: 0.5 }, sessionID)

      expect(result.output).toContain("position 0.5 is out of range")
      expect((yield* rows(sessionID)).map((row) => row.status)).toEqual(["pending"])
    }),
  )

  it.instance("rejects a status change without a position", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      yield* seed(sessionID, [{ content: "only" }])

      const result = yield* call({ action: "complete" }, sessionID)

      expect(result.output).toContain('action "complete" needs a 0-based position')
      expect((yield* rows(sessionID)).map((row) => row.status)).toEqual(["pending"])
    }),
  )

  it.instance("rejects empty content for add and edit", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      yield* seed(sessionID, [{ content: "keep" }])

      const added = yield* call({ action: "add", content: "   " }, sessionID)
      const edited = yield* call({ action: "edit", position: 0, content: "" }, sessionID)

      expect(added.output).toContain('action "add" needs non-empty content.')
      expect(edited.output).toContain('action "edit" needs non-empty content.')
      expect((yield* rows(sessionID)).map((row) => row.content)).toEqual(["keep"])
    }),
  )

  it.instance("rejects a position on an empty list", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()

      const result = yield* call({ action: "remove", position: 0 }, sessionID)

      expect(result.output).toContain(
        "the current list has 0 item(s), valid range is no valid position (the list is empty)",
      )
    }),
  )

  it.instance("reports progress in the output line", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      yield* seed(sessionID, [
        { content: "a", status: "completed" },
        { content: "b" },
        { content: "c", status: "cancelled" },
      ])

      const result = yield* call({ action: "complete", position: 1 }, sessionID)

      expect(result.title).toBe("todoedit: complete")
      expect(result.output).toContain("2/3 completed")
      expect(result.output).toContain("0. [x] a")
      expect(result.output).toContain("1. [x] b")
      expect(result.output).toContain("2. [-] c")
    }),
  )

  it.instance("allows independent parallel items and focuses the active lane", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      yield* callWrite(
        [
          { content: "inspect", status: "in_progress", priority: "medium" },
          { content: "implement", status: "in_progress", priority: "medium" },
        ],
        sessionID,
      )

      const result = yield* call({ action: "focus", position: 1 }, sessionID)

      expect(result.metadata.focusPosition).toBe(1)
      expect(result.output).toContain("Focused item 1: implement")
      expect((yield* rows(sessionID)).map((row) => row.status)).toEqual(["in_progress", "in_progress"])
    }),
  )

  it.instance("drops the list when the last item completes", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      yield* seed(sessionID, [{ content: "a", status: "completed" }, { content: "b" }])

      const result = yield* call({ action: "complete", position: 1 }, sessionID)

      expect(result.output).toContain("2/2 completed")
      expect(result.output).toContain("the checklist was cleared")
      expect(result.metadata.todos).toEqual([])
      expect(result.metadata.closedCount).toBe(2)
      expect(yield* rows(sessionID)).toEqual([])
    }),
  )
})

describe("todowrite", () => {
  it.instance("clears the checklist once every item is completed", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      const result = yield* callWrite(
        [
          { content: "a", status: "completed", priority: "medium" },
          { content: "b", status: "completed", priority: "medium" },
        ],
        sessionID,
      )

      expect(result.title).toBe("0 todos")
      expect(result.metadata.todos).toEqual([])
      expect(result.metadata.closedCount).toBe(2)
      expect(yield* rows(sessionID)).toEqual([])
    }),
  )

  it.instance("keeps a list that still has open or cancelled items", () =>
    Effect.gen(function* () {
      const sessionID = freshSession()
      yield* callWrite(
        [
          { content: "a", status: "completed", priority: "medium" },
          { content: "b", status: "cancelled", priority: "medium" },
        ],
        sessionID,
      )

      expect((yield* rows(sessionID)).map((row) => row.status)).toEqual(["completed", "cancelled"])
    }),
  )
})
