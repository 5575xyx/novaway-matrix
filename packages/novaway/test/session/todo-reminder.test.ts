import { describe, expect, it } from "bun:test"
import { MessageV2 } from "../../src/session/message-v2"
import {
  decideStaleTodoReminder,
  decideTodoReminder,
  planCheckpoint,
  checklistWindow,
  resetStaleTodoReminders,
  staleTodoReminder,
  TODO_REMINDER_MARKER,
  todoReminder,
} from "../../src/session/prompt"
import type { Todo } from "../../src/session/todo"

// 提醒相关的判定都是纯函数,不碰 Effect,所以直接断言。
const text = (value: string): MessageV2.Part => ({ type: "text", text: value }) as unknown as MessageV2.Part
const toolCall = (tool: string): MessageV2.Part =>
  ({ type: "tool", callID: "call_1", tool, state: { status: "completed" } }) as unknown as MessageV2.Part
const message = (parts: MessageV2.Part[] = [], role: "assistant" | "user" = "assistant"): MessageV2.WithParts =>
  ({ info: { id: "msg", role }, parts }) as unknown as MessageV2.WithParts

const todo = (content: string, status = "pending"): Todo.Info => ({ content, status, priority: "medium" })

describe("decideTodoReminder", () => {
  const turns = (count: number, parts: MessageV2.Part[] = [text("working")]) =>
    Array.from({ length: count }, () => message(parts))

  it("stays quiet during a short turn", () => {
    expect(decideTodoReminder({ messages: turns(5), enabled: true })).toBe(false)
  })

  it("nudges after ten assistant turns without todo activity", () => {
    expect(decideTodoReminder({ messages: turns(10), enabled: true })).toBe(true)
  })

  it("a reminder on the original user message counts from its actual assistant round after reload", () => {
    const assistant = Array.from({ length: 20 }, (_, i) => ({
      ...message([toolCall("read"), toolCall("glob")]),
      info: { ...message().info, id: ("msg_" + i) as MessageV2.WithParts["info"]["id"] },
    }))
    const marker = { ...text(todoReminder([])), synthetic: true, metadata: { todoReminderAfter: assistant[9].info.id } }
    const user = message([marker], "user")
    const messages = structuredClone([user, ...assistant.slice(0, 19)])
    expect(decideTodoReminder({ messages, enabled: true })).toBe(false)
    expect(decideStaleTodoReminder({
      sessionID: "reload", messages, todos: [todo("active", "in_progress"), todo("next")],
    })).toBe(false)
    expect(decideTodoReminder({ messages: [user, ...assistant], enabled: true })).toBe(true)
  })

  it("does not nudge when the todo tool is disabled", () => {
    expect(decideTodoReminder({ messages: turns(10), enabled: false })).toBe(false)
  })

  it("resets the counter on todo activity", () => {
    const messages = [...turns(9), message([toolCall("todoedit")]), ...turns(3)]
    expect(decideTodoReminder({ messages, enabled: true })).toBe(false)
  })

  it("waits between two reminders", () => {
    const reminded = message(
      [
        text(`${TODO_REMINDER_MARKER}
body`),
      ],
      "user",
    )
    expect(decideTodoReminder({ messages: [reminded, ...turns(4)], enabled: true })).toBe(false)
    expect(decideTodoReminder({ messages: [reminded, ...turns(10)], enabled: true })).toBe(true)
  })
})

describe("todoReminder", () => {
  it("describes the current list without asking for a rewrite", () => {
    const body = todoReminder([todo("a", "completed"), todo("b", "in_progress")])
    expect(body.startsWith(TODO_REMINDER_MARKER)).toBe(true)
    expect(body).toContain("0. [completed] a")
    expect(body).toContain("1. [in_progress] b")
    expect(body).toContain("不要向用户提起这条提醒")
  })

  it("notes when no list exists yet", () => {
    expect(todoReminder([])).toContain("当前还没有待办清单")
  })
})

it("replanning distinguishes outdated tasks from missing current requirements", () => {
  const criteria = ["export", "search"].map((text, i) => ({ id: "C" + (i + 1) + "-0123456789ab", text }))
  expect(planCheckpoint([todo("review", "completed")], true, criteria)).toContain("共 2 项")
  const old = todo("C2-aaaaaaaaaaaa obsolete", "in_progress")
  const body = planCheckpoint([old, todo(criteria[0].id, "completed"), todo(criteria[1].id, "cancelled")], true, criteria)!
  expect(body).toContain("旧版或未知验收项")
  expect(body).toContain("：" + criteria[1].id + "，共 1 项")
  const recovery = planCheckpoint([old, ...Array.from({ length: 12 }, (_, i) => todo("step " + i))], true, criteria, true)!
  const data = JSON.parse(recovery.split("\n").at(-1)!)
  expect(data.needsReview.map((item: { position: number }) => item.position)).toEqual([0])
  expect(data.items.map((item: { position: number }) => item.position)).toEqual([5, 6, 7, 8, 9, 10, 11, 12])
  expect(data.remaining).toBe(13)
  const removed = JSON.parse(planCheckpoint([old], true, [])!.split("\n").at(-1)!)
  expect(removed.items).toEqual([])
  expect(removed.reviewCount).toBe(1)
  const complete = planCheckpoint(criteria.map((item) => todo(item.id)), true, criteria)!
  expect(complete).not.toContain("未关联待办")
  expect(complete).not.toContain("旧版或未知验收项")
})

it("goal reminders preserve original positions and exclude unrelated or retired progress", () => {
  const tasks = [
    { ...todo("other active", "in_progress"), goalId: "other" },
    todo("shared"),
    { ...todo("current task", "in_progress"), goalId: "current" },
    { ...todo("other closed", "completed"), goalId: "other" },
    todo("C1-aaaaaaaaaaaa retired", "completed"),
    todo("finished", "completed"),
  ]
  const body = planCheckpoint(tasks, true, [], false, "current")!
  const data = JSON.parse(body.split("\n").at(-1)!)
  expect(data.items.map((item: { position: number }) => item.position)).toEqual([2, 1])
  expect(data.closedItems).toEqual([{ position: 5, content: "finished" }])
  expect(data.completed).toBe(1)
  expect(body).not.toContain("other")
  const reminder = todoReminder(tasks, "current")
  expect(reminder).toContain("2. [in_progress] current task")
  expect(reminder).not.toContain("other")
  expect(reminder).not.toContain("retired")
  expect(reminder).toContain("旧验收项")
  expect(todoReminder(tasks, "current", [{ id: "C1-aaaaaaaaaaaa", text: "valid" }])).toContain("4. [completed]")
  expect(todoReminder(tasks)).not.toContain("current task")
  expect(planCheckpoint([tasks[0]], true)).toContain("todowrite")
})

it("long plans retain active criteria and later integration checks within a bounded preview", () => {
  const criteria = Array.from({ length: 80 }, (_, index) => ({
    id: "C" + (index + 1) + "-0123456789ab", text: "x".repeat(200) + " verify CLI " + index,
  }))
  const body = planCheckpoint([todo(criteria[50].id, "in_progress")], true, criteria)!
  expect(body).toContain(criteria[50].id)
  expect(body).toContain("verify CLI 79")
  expect(body).toContain(criteria[0].id)
  expect(body.length).toBeLessThan(5000)
  const shorter = planCheckpoint([], true, criteria.slice(0, 16))!
  for (const item of criteria.slice(0, 16)) expect(shorter).toContain(item.id)
  const tasks = Array.from({ length: 19 }, (_, position) => ({ position, status: position === 15 ? "in_progress" : "pending" }))
  expect(checklistWindow(tasks, 4).map((item) => item.position)).toEqual([15, 0, 1, 2])
  expect(checklistWindow(tasks, 4, true).map((item) => item.position)).toEqual([15, 16, 17, 18])
})

it("restores active work before queued steps without renumbering or reopening closed items", () => {
  expect(planCheckpoint([], false)).toBeUndefined()
  expect(planCheckpoint([], true)).toContain("todowrite")
  expect(planCheckpoint([todo("finished", "completed")], true)).toBeUndefined()
  const body = planCheckpoint([
    todo("done", "completed"), todo("obsolete", "cancelled"),
    ...Array.from({ length: 10 }, (_, i) => todo("pending" + i)),
    todo("x".repeat(400), "in_progress"),
  ], false)!
  const data = JSON.parse(body.split("\n").at(-1)!)
  expect(data.remaining).toBe(11)
  expect(data.closedItems).toEqual([{ position: 0, content: "done" }])
  expect(data.completed).toBe(1)
  expect(data.items).toHaveLength(8)
  expect(data.items[0]).toEqual({ position: 12, status: "in_progress", content: "x".repeat(200) })
  expect(data.items[1].position).toBe(2)
})

describe("decideStaleTodoReminder", () => {
  const tools = (count: number): MessageV2.WithParts => message(Array.from({ length: count }, () => toolCall("bash")))

  const list = [todo("检查项目结构", "in_progress"), todo("实现接口", "pending"), todo("补测试", "pending")]

  it("stays quiet while the current item is still producing work", () => {
    resetStaleTodoReminders()
    const messages = [message([toolCall("todowrite")]), tools(4)]
    expect(decideStaleTodoReminder({ sessionID: "ses_a", messages, todos: list })).toBe(false)
  })

  it("nudges when one open item absorbed many tool calls while later items wait", () => {
    resetStaleTodoReminders()
    const messages = [message([toolCall("todowrite")]), tools(14)]
    expect(decideStaleTodoReminder({ sessionID: "ses_b", messages, todos: list })).toBe(true)
  })

  it("does not nudge when every item is already done or there is no pending work", () => {
    resetStaleTodoReminders()
    const messages = [message([toolCall("todowrite")]), tools(14)]
    expect(
      decideStaleTodoReminder({
        sessionID: "ses_c",
        messages,
        todos: [todo("检查项目结构", "in_progress"), todo("实现接口", "completed")],
      }),
    ).toBe(false)
  })

  it("throttles repeated nudges for the same snapshot", () => {
    resetStaleTodoReminders()
    const messages = [message([toolCall("todowrite")]), tools(14)]
    expect(decideStaleTodoReminder({ sessionID: "ses_d", messages, todos: list })).toBe(true)
    expect(decideStaleTodoReminder({ sessionID: "ses_d", messages, todos: list })).toBe(false)
  })
})

describe("staleTodoReminder", () => {
  it("names the open item and the items still waiting", () => {
    const body = staleTodoReminder([todo("检查项目结构", "in_progress"), todo("实现接口", "pending")])
    expect(body.startsWith(TODO_REMINDER_MARKER)).toBe(true)
    expect(body).toContain("检查项目结构")
    expect(body).toContain("实现接口")
    expect(body).toContain("不要向用户提起这条提醒")
  })
})

it("surfaces explicit focus and high priority work without renumbering stale or blocked rows", () => {
  const criteria = Array.from({ length: 70 }, (_, i) => ({ id: "C" + (i + 1) + "-0123456789ab", text: "step " + i }))
  const tasks = criteria.map((item, i) => ({
    ...todo(item.id, i === 0 ? "in_progress" : "pending"), priority: i === 60 ? "high" : "low",
  }))
  for (const stalled of [false, true]) {
    const body = planCheckpoint(tasks, true, criteria, stalled, undefined, criteria[51].id)!
    const data = JSON.parse(body.split("\n").at(-1)!)
    expect(body).toContain("step 51")
    expect(data.items.slice(0, 3).map((item: { position: number }) => item.position)).toEqual([51, 0, 60])
    expect(data.remaining).toBe(70)
  }
  const stale = { ...tasks[0], needsReview: true }
  expect(checklistWindow([stale, ...tasks.slice(1)], 1)).toEqual([tasks[60]])
  expect(tasks[0].content).toBe(criteria[0].id)
})
