/** @jsxImportSource @opentui/solid */
import { expect, mock, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { GoalList } from "../../src/component/goal-panel"
import { resolveTheme, type ThemeJson } from "../../src/theme"
import source from "../../src/theme/assets/novaway.json" with { type: "json" }
import type { GoalItem } from "../../src/util/mimo-panel-api"

const theme = resolveTheme(source as ThemeJson, "dark")
const goal: GoalItem = {
  id: "g",
  title: "Verify export",
  status: "blocked",
  priority: "medium",
  progress: 10,
  tags: [],
  createdAt: "",
  usage: { tokens: 14, activeMs: 3200, maxTokens: 20 },
}
async function render(get: (request: { url: string }) => Promise<unknown>) {
  const create = mock(() => {})
  const reveal = mock((_id: string) => {})
  const post = mock(async (_input: unknown) => ({}))
  const patch = mock(async (_input: unknown) => ({}))
  const client = { client: { get, post, patch } } as unknown as Parameters<typeof GoalList>[0]["client"]
  const app = await testRender(
    () => <GoalList sessionID="s" client={client} create={create} reveal={reveal} theme={theme} />,
    { width: 90, height: 32 },
  )
  const frame = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve))
    await app.renderOnce()
    return app.captureCharFrame()
  }
  return { app, frame, create, reveal, post, patch }
}

test("keyboard selects a blocked goal, resumes once and pauses it", async () => {
  let active = false
  const f = await render(async () => ({
    data: [
      { ...goal, id: "done", status: "completed", title: "Done" },
      { ...goal, status: active ? "in_progress" : "blocked" },
    ],
  }))
  try {
    expect(await f.frame()).toContain("14 tokens")
    f.app.mockInput.pressEnter()
    expect(f.post).not.toHaveBeenCalled()
    f.app.mockInput.pressArrow("down")
    expect(f.reveal).toHaveBeenCalledWith("g")
    active = true
    f.app.mockInput.pressEnter()
    f.app.mockInput.pressEnter()
    expect(await f.frame()).toContain("[暂停]")
    expect(f.post).toHaveBeenCalledTimes(1)
    f.app.mockInput.pressEnter()
    expect(f.patch).toHaveBeenCalledWith({ url: "/session/s/goals/g", body: { status: "paused" } })
    await f.frame()
    f.app.mockInput.pressKey("n")
    expect(f.create).toHaveBeenCalledTimes(1)
  } finally {
    f.app.renderer.destroy()
  }
})

test("failed refresh retains the previous goal and prevents stale actions", async () => {
  let offline = false
  const f = await render(async () => (offline ? { error: "offline" } : { data: [goal] }))
  try {
    expect(await f.frame()).toContain("Verify export")
    offline = true
    f.app.mockInput.pressKey("r")
    const failed = await f.frame()
    expect(failed).toContain("加载目标失败")
    expect(failed).toContain("Verify export")
    f.app.mockInput.pressEnter()
    expect(f.post).not.toHaveBeenCalled()
    offline = false
    f.app.mockInput.pressKey("r")
    expect(await f.frame()).not.toContain("加载目标失败")
  } finally {
    f.app.renderer.destroy()
  }
})

test("a slow initial response cannot overwrite a newer refresh", async () => {
  const initial = Promise.withResolvers<unknown>()
  let calls = 0
  const f = await render(async () => (++calls === 1 ? initial.promise : { data: [{ ...goal, status: "completed" }] }))
  try {
    expect(await f.frame()).toContain("加载中")
    f.app.mockInput.pressKey("r")
    expect(await f.frame()).toContain("Verify export")
    initial.resolve({ data: [goal] })
    expect(await f.frame()).not.toContain("[恢复]")
    f.app.mockInput.pressEnter()
    expect(f.post).not.toHaveBeenCalled()
  } finally {
    f.app.renderer.destroy()
  }
})

test("durable approval waits show guidance and never issue a resume", async () => {
  const f = await render(async ({ url }) =>
    url === "/session/s/goals"
      ? { data: [{ ...goal, status: "paused", executionConfig: { mode: "durable", superAgentRunId: "run1" } }] }
      : { data: { id: "run1", status: "waiting_approval", goal: { sessionId: "s", goalId: "g" } } },
  )
  try {
    expect(await f.frame()).toContain("长期任务")
    f.app.mockInput.pressEnter()
    expect(await f.frame()).toContain("任务正在等待审批")
    expect(f.post).not.toHaveBeenCalled()
    expect(f.patch).not.toHaveBeenCalled()
  } finally {
    f.app.renderer.destroy()
  }
})
