import { expect } from "bun:test"
import { goalCriteria } from "../../src/session/goal-criteria"
import { Database as Sqlite } from "bun:sqlite"
import { Effect } from "effect"
import fs from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { TestLLMServer } from "../lib/llm-server"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../lib/effect"

const it = testEffect(TestLLMServer.layer)
const root = process.cwd()
const tempRoot = path.join(os.tmpdir(), `novaway-goal-http-restart-${Date.now()}`)
const database = path.join(tempRoot, "goal-restart.sqlite")
const workspace = path.join(tempRoot, "workspace")
let port = 0
let serverURL = ""
let child: ReturnType<typeof Bun.spawn> | undefined

async function reservePort() {
  return await new Promise<number>((resolve, reject) => {
    const probe = net.createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address()
      const selected = typeof address === "object" && address ? address.port : 0
      probe.close((error) => (error ? reject(error) : resolve(selected)))
    })
  })
}

async function startServer() {
  const env: Record<string, string | undefined> = {
    ...process.env,
    NOVAWAY_DB: database,
    NOVAWAY_DISABLE_AUTOPROVISION: "1",
  }
  delete env.NOVAWAY_SERVER_PASSWORD
  child = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "run",
      "--conditions=browser",
      "./src/index.ts",
      "serve",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    { cwd: root, env, stdout: "inherit", stderr: "inherit" },
  )
}

async function stopServer() {
  const running = child
  child = undefined
  if (!running) return
  running.kill()
  await running.exited
}

async function waitForServer() {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if (!child) throw new Error("test-owned NovaWay backend exited before becoming ready")
    try {
      const response = await request("/global/health", { signal: AbortSignal.timeout(1_000) })
      if (response.ok) return
    } catch {
      // The isolated test server is still booting.
    }
    if (child.exitCode !== null) throw new Error(`test-owned NovaWay backend exited with ${child.exitCode}`)
    await Bun.sleep(100)
  }
  throw new Error("test-owned NovaWay backend did not start")
}

function readGoalLease(goalID: string) {
  const sqlite = new Sqlite(database, { readonly: true })
  try {
    return sqlite.query("SELECT run_owner, run_lease_until FROM goal WHERE id = ?").get(goalID) as {
      run_owner: string | null
      run_lease_until: number | null
    } | null
  } finally {
    sqlite.close()
  }
}

async function request(pathname: string, init?: RequestInit) {
  return fetch(`${serverURL}${pathname}`, {
    ...init,
    headers: {
      "x-novaway-directory": workspace,
      ...(init?.headers ?? {}),
    },
    // The first workspace request and the first model turn include cold instance startup.
    signal: init?.signal ?? AbortSignal.timeout(pathname === "/session" || pathname.endsWith("/message") ? 45_000 : 10_000),
  })
}

const post = (pathname: string, body: unknown) =>
  request(pathname, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })

const patch = (pathname: string, body: unknown) =>
  request(pathname, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })

const providerConfig = (url: string) => ({
  $schema: "https://novaway.ai/config.json",
  formatter: false,
  lsp: false,
  memory: { enabled: false },
  evolution: { enabled: false },
  model: "test/test-model",
  provider: {
    test: {
      name: "Test",
      id: "test",
      env: [],
      npm: "@ai-sdk/openai-compatible",
      models: {
        "test-model": {
          id: "test-model",
          name: "Test Model",
          attachment: false,
          reasoning: false,
          temperature: false,
          tool_call: true,
          release_date: "2025-01-01",
          limit: { context: 100000, output: 10000 },
          cost: { input: 0, output: 0 },
          options: {},
        },
      },
      options: { apiKey: "test-key", baseURL: url },
    },
  },
})

it.live(
  "preserves exhausted verification retries across backend process restart",
  () =>
    Effect.gen(function* () {
      const llm = yield* TestLLMServer
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          await stopServer()
          await fs.rm(tempRoot, { recursive: true, force: true })
        }),
      )
      port = yield* Effect.promise(reservePort)
      serverURL = `http://127.0.0.1:${port}`
      yield* Effect.promise(async () => {
        await fs.mkdir(workspace, { recursive: true })
        await Bun.write(path.join(workspace, "novaway.json"), JSON.stringify(providerConfig(llm.url)))
        await startServer()
      })
      yield* Effect.promise(waitForServer)
      const response = yield* Effect.promise(() => post("/session", {
        title: "Verification recovery",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      }))
      expect(response.status).toBe(200)
      const session = (yield* Effect.promise(() => response.json())) as { id: string }
      const endpoint = `/session/${session.id}/message`
      const send = (text: string) => Effect.promise(() => post(endpoint, { parts: [{ type: "text", text }] }))
      const filePath = path.join(workspace, "package.json")
      yield* llm.tool("write", { filePath, content: "{}" })
      yield* llm.text("Edited.")
      yield* llm.text("Checking.")
      yield* llm.text("Unable to verify.")
      expect((yield* send("Update the package manifest")).status).toBe(200)
      expect(yield* Effect.promise(() => Bun.file(filePath).text())).toBe("{}")
      expect(yield* llm.calls).toBe(4)
      yield* Effect.promise(stopServer)
      yield* Effect.promise(startServer)
      yield* Effect.promise(waitForServer)
      yield* llm.text("Unable to verify after restart.")
      expect((yield* send("继续")).status).toBe(200)
      expect(yield* llm.calls).toBe(5)
      const history = yield* Effect.promise(() => request(endpoint))
      expect(history.status).toBe(200)
      const messages = (yield* Effect.promise(() => history.json())) as Array<{
        parts: Array<{ type: string; synthetic?: boolean; text?: string }>
      }>
      expect(messages.flatMap((message) => message.parts).filter(
        (part) => part.type === "text" && part.synthetic && part.text?.startsWith("<verification-gate>"),
      )).toHaveLength(2)
    }),
  120_000,
)

for (const changed of [false, true]) it.live(
  changed ? "rereads an in-place rewrite with restored timestamps across backend process restart"
    : "resumes an interactive Goal through HTTP after a complete backend process restart",
  () =>
    Effect.gen(function* () {
      const llm = yield* TestLLMServer
      let releaseContinuation!: () => void
      const continuationGate = new Promise<void>((resolve) => {
        releaseContinuation = resolve
      })
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          releaseContinuation()
          await stopServer()
          await fs.rm(tempRoot, { recursive: true, force: true })
        }),
      )

      port = yield* Effect.promise(reservePort)
      serverURL = `http://127.0.0.1:${port}`
      yield* Effect.promise(async () => {
        await fs.mkdir(workspace, { recursive: true })
        await Bun.write(path.join(workspace, "novaway.json"), JSON.stringify(providerConfig(llm.url), null, 2))
        await startServer()
      })
      yield* Effect.promise(waitForServer)

      const sessionResponse = yield* Effect.promise(() => post("/session", { title: "Goal process restart recovery" }))
      expect(sessionResponse.status).toBe(200)
      const session = (yield* Effect.promise(() => sessionResponse.json())) as { id: string }
      const goalResponse = yield* Effect.promise(() =>
        post(`/session/${session.id}/goals`, {
          title: "Resume through a fresh backend process",
          description: "Continue the persisted checkpoint without a restart prompt.",
          status: "in_progress",
          successCriteria: [changed ? "Confirm the current greeting" : "The post-restart continuation is independently judged complete"],
          executionConfig: { mode: "interactive", maxIterations: 2, pauseRequested: true },
        }),
      )
      expect(goalResponse.status).toBe(200)
      const goal = (yield* Effect.promise(() => goalResponse.json())) as Parameters<typeof goalCriteria>[0]

      const filePath = path.join(workspace, "greeting.txt")
      const time = new Date(1700000000000)
      if (changed) {
        yield* Effect.promise(() => fs.writeFile(filePath, "alpha"))
        yield* Effect.promise(() => fs.utimes(filePath, time, time))
        yield* llm.tool("read", { filePath })
      }
      yield* llm.textMatch((hit) => hit.body.response_format === undefined, "Checkpoint before backend restart")
      const checkpointResponse = yield* Effect.promise(() =>
        post(`/session/${session.id}/message`, {
          parts: [{ type: "text", text: "Persist this user checkpoint before restart." }],
        }),
      )
      expect(checkpointResponse.status).toBe(200)
      const pauseResponse = yield* Effect.promise(() =>
        patch(`/session/${session.id}/goals/${goal.id}`, {
          status: "paused",
          executionConfig: { mode: "interactive", maxIterations: 2, pauseRequested: true },
        }),
      )
      expect(pauseResponse.status).toBe(200)
      expect(readGoalLease(goal.id)).toMatchObject({ run_owner: null, run_lease_until: null })

      yield* Effect.promise(stopServer)
      if (changed) {
        yield* Effect.promise(() => fs.writeFile(filePath, "bravo"))
        yield* Effect.promise(() => fs.utimes(filePath, time, time))
      }
      yield* Effect.promise(startServer)
      yield* Effect.promise(waitForServer)

      const persistedResponse = yield* Effect.promise(() => request(`/session/${session.id}/goals/${goal.id}`))
      expect(persistedResponse.status).toBe(200)
      const persisted = (yield* Effect.promise(() => persistedResponse.json())) as {
        status: string
        executionConfig?: { mode?: string; pauseRequested?: boolean }
      }
      expect(persisted).toMatchObject({
        status: "paused",
        executionConfig: { mode: "interactive", pauseRequested: true },
      })

      if (changed) yield* llm.tool("read", { filePath })
      if (!changed) yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
        id: "chatcmpl-restart-goal-first-judge",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "test-model",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({
                goalMet: false,
                reasoning: "The durable checkpoint needs one additional post-restart verification step.",
                nextAction: "Verify the recovered operation after restart.",
                completedGoalIds: [],
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      })
      yield* llm.hold("Recovered work after the backend process restarted.", continuationGate)
      yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
        id: "chatcmpl-restart-goal-final-judge",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "test-model",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({
                goalMet: true,
                checks: [{ criterion: goalCriteria(goal)[0].id, quote: changed ? "bravo" : "Recovered work after the backend process restarted" }],
                reasoning: "The verification after restart proves the goal criterion.",
                completedGoalIds: [goal.id],
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      })

      const resumeStateResponse = yield* Effect.promise(() =>
        patch(`/session/${session.id}/goals/${goal.id}`, {
          status: "in_progress",
          executionConfig: { mode: "interactive", maxIterations: 2, pauseRequested: false },
        }),
      )
      expect(resumeStateResponse.status).toBe(200)
      const resumeResponse = yield* Effect.promise(() =>
        post(`/session/${session.id}/prompt_async`, {
          goalResumeOnly: true,
          parts: [],
          goalExecution: { goalId: goal.id, maxIterations: 2, mode: "interactive" },
        }),
      )
      expect(resumeResponse.status).toBe(204)
      const offset = changed ? 1 : 0
      yield* awaitWithTimeout(llm.wait(2 + offset), "restarted Goal did not resume", "20 seconds")
      yield* awaitWithTimeout(llm.wait(3 + offset), "restarted Goal did not reach its continuation request", "20 seconds")

      const runningGoal = yield* pollWithTimeout(
        Effect.gen(function* () {
          const response = yield* Effect.promise(() => request(`/session/${session.id}/goals/${goal.id}`))
          if (response.status !== 200) return undefined
          const current = (yield* Effect.promise(() => response.json())) as {
            status: string
            runLeaseUntil?: string | null
          }
          return current.status === "in_progress" && current.runLeaseUntil ? current : undefined
        }),
        "post-restart Goal never acquired a live run lease",
        "10 seconds",
      )
      if (!runningGoal.runLeaseUntil) throw new Error("post-restart Goal did not expose its active lease")
      expect(Date.parse(runningGoal.runLeaseUntil)).toBeGreaterThan(Date.now())
      const liveLease = readGoalLease(goal.id)
      expect(liveLease?.run_owner).toMatch(/^novaway:/)
      expect(liveLease?.run_lease_until).toBeGreaterThan(Date.now())
      const statusResponse = yield* Effect.promise(() => request("/session/status"))
      const statuses = (yield* Effect.promise(() => statusResponse.json())) as Record<string, { type: string }>
      expect(statuses[session.id]?.type).toBe("busy")

      releaseContinuation()
      yield* awaitWithTimeout(llm.wait(4 + offset), "restarted Goal did not reach its final judge", "20 seconds")
      const completed = yield* pollWithTimeout(
        Effect.gen(function* () {
          const response = yield* Effect.promise(() => request(`/session/${session.id}/goals/${goal.id}`))
          if (response.status !== 200) return undefined
          const current = (yield* Effect.promise(() => response.json())) as {
            status: string
            runLeaseUntil?: string | null
          }
          return current.status === "completed" ? current : undefined
        }),
        "restarted Goal did not persist its completed terminal state",
        "20 seconds",
      )
      expect(completed.runLeaseUntil).toBeFalsy()

      const messagesResponse = yield* Effect.promise(() => request(`/session/${session.id}/message`))
      const messages = (yield* Effect.promise(() => messagesResponse.json())) as Array<{
        info: { role: string }
        parts: Array<{ type: string; text?: string }>
      }>
      const userMessages = messages.filter((message) => message.info.role === "user")
      expect(userMessages).toHaveLength(1)
      expect(userMessages[0]?.parts.map((part) => (part.type === "text" ? part.text : "")).join("\n")).toContain(
        "Persist this user checkpoint before restart.",
      )
      const inputs = yield* llm.inputs
      expect(inputs).toHaveLength(4 + offset)
      expect(JSON.stringify(inputs[1 + offset])).toContain("Checkpoint before backend restart")
      if (changed) {
        expect(JSON.stringify(inputs[2])).toContain("验收时发现文件已变化")
        expect(JSON.stringify(inputs[4])).toContain("bravo")
        expect(JSON.stringify(inputs[4])).not.toContain("alpha")
      } else {
        expect(JSON.stringify(inputs[2])).toContain("Verify the recovered operation after restart")
      }
      expect(JSON.stringify(inputs[3 + offset])).toContain("Recovered work after the backend process restarted")
    }),
  120_000,
)
