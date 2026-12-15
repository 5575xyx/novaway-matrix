import { createNovawayClient } from "@novaway/sdk-v2-latest/v2"
import { expect, test, mock } from "bun:test"
import { goalApi, type GoalItem } from "../../src/util/mimo-panel-api"

const goal: GoalItem = {
  id: "g",
  title: "Verify export",
  status: "pending",
  priority: "medium",
  progress: 0,
  tags: [],
  createdAt: "",
}
function fixture(error?: string) {
  const post = mock(async (_request: unknown) => ({ error }))
  const patch = mock(async (_request: unknown) => ({ error }))
  const sdk = { client: { post, patch } } as unknown as Parameters<typeof goalApi.create>[0]
  return { sdk, post, patch }
}
test("create and start a pending goal with its objective", async () => {
  const f = fixture()
  expect(await goalApi.create(f.sdk, "s", goal.title)).toBe(true)
  expect(f.post).toHaveBeenCalledWith({ url: "/session/s/goals", body: { title: goal.title, priority: "medium" } })
  expect(await goalApi.updateStatus(f.sdk, "s", goal, "in_progress")).toBe(true)
  expect(f.post).toHaveBeenCalledWith({
    url: "/session/s/prompt_async",
    body: {
      goalExecution: { goalId: "g", maxIterations: 20 },
      goalResumeOnly: false,
      parts: [{ type: "text", text: goal.title }],
    },
  })
})
for (const status of ["paused", "blocked"] as const)
  test("resume " + status + " without a duplicate message", async () => {
    const f = fixture()
    expect(
      await goalApi.updateStatus(f.sdk, "s", { ...goal, status, executionConfig: { maxIterations: 0 } }, "in_progress"),
    ).toBe(true)
    expect(f.post).toHaveBeenCalledWith({
      url: "/session/s/prompt_async",
      body: { goalExecution: { goalId: "g", maxIterations: 0 }, goalResumeOnly: true, parts: [] },
    })
  })
test("pause and cancel are session scoped and report failures", async () => {
  const f = fixture("conflict")
  for (const status of ["paused", "cancelled"] as const) {
    expect(await goalApi.updateStatus(f.sdk, "s", { ...goal, status: "in_progress" }, status)).toBe(false)
    expect(f.patch).toHaveBeenCalledWith({ url: "/session/s/goals/g", body: { status } })
  }
})
test("unlinked durable and finished goals cannot be restarted", async () => {
  const f = fixture()
  expect(await goalApi.updateStatus(f.sdk, "s", { ...goal, executionConfig: { mode: "durable" } }, "in_progress")).toBe(
    false,
  )
  expect(await goalApi.updateStatus(f.sdk, "s", { ...goal, status: "completed" }, "in_progress")).toBe(false)
  expect(f.post).not.toHaveBeenCalled()
})

const durable: GoalItem = { ...goal, status: "paused", executionConfig: { mode: "durable", superAgentRunId: "run1" } }

test("durable actions use the linked run through the real SDK and verify the resulting status", async () => {
  const requests: string[] = []
  let status = "paused"
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      requests.push(req.method + " " + path)
      if (path.endsWith("/pause") && (await req.text()) === "{}") status = "paused"
      if (path.endsWith("/resume")) status = "running"
      if (path.endsWith("/cancel")) status = "cancelled"
      return Response.json({ id: "run1", status, goal: { sessionId: "s", goalId: "g" } })
    },
  })
  try {
    const sdk = createNovawayClient({ baseUrl: server.url.origin })
    expect(await goalApi.updateStatus(sdk, "s", durable, "in_progress")).toBe(true)
    expect(await goalApi.updateStatus(sdk, "s", { ...durable, status: "in_progress" }, "paused")).toBe(true)
    expect(await goalApi.updateStatus(sdk, "s", durable, "cancelled")).toBe(true)
    expect(requests).toEqual(
      ["resume", "pause", "cancel"].flatMap((action) => [
        "GET /super-agent/runs/run1",
        "POST /super-agent/runs/run1/" + action,
      ]),
    )
  } finally {
    server.stop(true)
  }
})

test("refuses unrelated runs and waits, and detects another planning failure", async () => {
  const post = mock(async () => ({ data: { id: "run1", status: "paused" } }))
  for (const status of ["waiting_approval", "needs_review", "waiting_input", "failed", "paused"]) {
    const get = async () => ({ data: { id: "run1", status, goal: { sessionId: "s", goalId: "g" } } })
    const client = { client: { get, post } } as unknown as Parameters<typeof goalApi.create>[0]
    expect(await goalApi.updateStatus(client, "other", durable, "in_progress")).toBe(false)
    expect(await goalApi.updateStatus(client, "s", { ...durable, id: "other" }, "in_progress")).toBe(false)
    expect(await goalApi.updateStatus(client, "s", durable, "in_progress")).toBe(false)
  }
  expect(post).toHaveBeenCalledTimes(1)
})
