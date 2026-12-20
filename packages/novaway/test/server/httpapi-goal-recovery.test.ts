import { NodeHttpServer, NodeServices } from "@effect/platform-node"
import { expect } from "bun:test"
import { goalCriteria } from "../../src/session/goal-criteria"
import { Config, Effect, Layer } from "effect"
import { GlobalBus } from "../../src/bus/global"
import { HttpClient, HttpClientRequest, HttpRouter, HttpServer } from "effect/unstable/http"
import * as Socket from "effect/unstable/socket/Socket"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, tmpdirScoped } from "../fixture/fixture"
import { awaitWithTimeout, testEffect, pollWithTimeout } from "../lib/effect"
import { TestLLMServer } from "../lib/llm-server"

const testStateLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* Effect.promise(() => resetDatabase())
    yield* Effect.addFinalizer(() => Effect.promise(() => resetDatabase()))
  }),
)

const servedRoutes: Layer.Layer<never, Config.ConfigError, HttpServer.HttpServer> = HttpRouter.serve(
  HttpApiApp.routes,
  { disableListenLog: true },
)

const layer = Layer.mergeAll(testStateLayer, servedRoutes, TestLLMServer.layer).pipe(
  Layer.provide(Socket.layerWebSocketConstructorGlobal),
  Layer.provideMerge(NodeHttpServer.layerTest),
  Layer.provideMerge(NodeServices.layer),
)

const it = testEffect(layer)

const post = (dir: string, path: string, body?: unknown) =>
  Effect.gen(function* () {
    const request = HttpClientRequest.post(path).pipe(
      HttpClientRequest.setHeader("x-novaway-directory", dir),
      HttpClientRequest.setUrlParam("directory", dir),
    )
    const ready = body === undefined ? request : yield* HttpClientRequest.bodyJson(body)(request)
    return yield* HttpClient.execute(ready)
  })

const get = (dir: string, path: string) =>
  HttpClient.execute(
    HttpClientRequest.get(path).pipe(
      HttpClientRequest.setHeader("x-novaway-directory", dir),
      HttpClientRequest.setUrlParam("directory", dir),
    ),
  )

const patch = (dir: string, path: string, body: unknown) =>
  Effect.gen(function* () {
    const request = HttpClientRequest.patch(path).pipe(
      HttpClientRequest.setHeader("x-novaway-directory", dir),
      HttpClientRequest.setUrlParam("directory", dir),
    )
    return yield* HttpClient.execute(yield* HttpClientRequest.bodyJson(body)(request))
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
  "recovers a paused interactive Goal through prompt_async after instance service teardown",
  () =>
    Effect.gen(function* () {
      const llm = yield* TestLLMServer
      const recoveryErrors: string[] = []
      const onGlobalEvent = (event: {
        payload?: { type?: string; properties?: { sessionID?: string; error?: unknown } }
      }) => {
        if (event.payload?.type === "session.error" && event.payload.properties?.sessionID === session?.id) {
          recoveryErrors.push(JSON.stringify(event.payload.properties.error))
        }
      }
      const dir = yield* tmpdirScoped({ git: true })
      yield* Effect.promise(() => Bun.write(dir + "/novaway.json", JSON.stringify(providerConfig(llm.url), null, 2)))

      const sessionResponse = yield* post(dir, "/session", { title: "HTTP Goal recovery" })
      expect(sessionResponse.status).toBe(200)
      const session = (yield* sessionResponse.json) as { id: string }
      yield* Effect.sync(() => GlobalBus.on("event", onGlobalEvent))
      yield* Effect.addFinalizer(() => Effect.sync(() => GlobalBus.off("event", onGlobalEvent)))

      const goalResponse = yield* post(dir, `/session/${session.id}/goals`, {
        title: "Recover after checkpoint",
        description: "Continue the existing session checkpoint without adding a new user prompt.",
        status: "in_progress",
        successCriteria: ["The recovered execution is judged complete"],
        executionConfig: { mode: "interactive", maxIterations: 2, pauseRequested: true },
      })
      expect(goalResponse.status).toBe(200)
      const goal = (yield* goalResponse.json) as Parameters<typeof goalCriteria>[0]
      yield* llm.textMatch((hit) => hit.body.response_format === undefined, "Checkpoint before Goal recovery")
      const checkpointResponse = yield* post(dir, `/session/${session.id}/message`, {
        parts: [{ type: "text", text: "Establish a checkpoint before recovery." }],
      })
      expect(checkpointResponse.status).toBe(200)

      const pauseResponse = yield* patch(dir, `/session/${session.id}/goals/${goal.id}`, {
        status: "paused",
        executionConfig: { mode: "interactive", maxIterations: 2, pauseRequested: true },
      })
      expect(pauseResponse.status).toBe(200)
      expect(yield* pauseResponse.json).toMatchObject({status: "paused", stop: {reason: "user"}})

      // Recreate per-instance services while retaining the persisted session and Goal rows.
      yield* Effect.promise(() => disposeAllInstances())
      yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
        id: "chatcmpl-http-goal-recovery-first-judge",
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
                reasoning: "The existing checkpoint needs one more verifiable step.",
                nextAction: "Perform the final verification.",
                completedGoalIds: [],
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      })
      yield* llm.textMatch(
        (hit) => hit.body.response_format === undefined,
        "Recovered work from the existing checkpoint",
      )
      yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
        id: "chatcmpl-http-goal-recovery-final-judge",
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
                checks: [{ criterion: goalCriteria(goal)[0].id, quote: "Recovered work from the existing checkpoint" }],
                reasoning: "The recovered verification satisfies the criterion.",
                completedGoalIds: [goal.id],
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      })

      const resumeStateResponse = yield* patch(dir, `/session/${session.id}/goals/${goal.id}`, {
        status: "in_progress",
        executionConfig: { mode: "interactive", maxIterations: 2, pauseRequested: false },
      })
      expect(resumeStateResponse.status).toBe(200)
      const resumeResponse = yield* post(dir, `/session/${session.id}/prompt_async`, {
        goalResumeOnly: true,
        parts: [],
        goalExecution: { goalId: goal.id, maxIterations: 2, mode: "interactive" },
      })
      expect(resumeResponse.status).toBe(204)
      yield* awaitWithTimeout(llm.wait(4), "HTTP Goal recovery did not reach both turns and judges", "15 seconds")

      const completed = yield* pollWithTimeout(
        Effect.gen(function* () {
          const response = yield* get(dir, `/session/${session.id}/goals/${goal.id}`)
          if (response.status !== 200) return undefined
          const current = (yield* response.json) as { status: string; runLeaseUntil?: string | null }
          // Report a terminal failure directly instead of masking it as a polling timeout.
          return current.status === "in_progress" ? undefined : current
        }),
        "HTTP Goal recovery did not reach its persisted terminal state",
        "30 seconds",
      )
      expect(completed.status).toBe("completed")
      expect(completed).toMatchObject({usage: {turns: 1, maxTokens: 500000}})
      expect(completed.runLeaseUntil).toBeFalsy()
      expect(recoveryErrors).toEqual([])

      const messagesResponse = yield* get(dir, `/session/${session.id}/message`)
      expect(messagesResponse.status).toBe(200)
      const messages = (yield* messagesResponse.json) as Array<{
        info: { role: string }
        parts: Array<{ type: string; text?: string }>
      }>
      const userMessages = messages.filter((message) => message.info.role === "user")
      expect(userMessages).toHaveLength(1)
      expect(
        userMessages[0]?.parts
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n"),
      ).toContain("Establish a checkpoint before recovery.")
      const inputs = yield* llm.inputs
      expect(inputs).toHaveLength(4)
      expect(JSON.stringify(inputs[1])).toContain("Checkpoint before Goal recovery")
      expect(JSON.stringify(inputs[2])).toContain("Perform the final verification")
      expect(JSON.stringify(inputs[3])).toContain("Recovered work from the existing checkpoint")
    }),
  // Allow for instance teardown and setup in addition to the 15s and 30s waits.
  90_000,
)
