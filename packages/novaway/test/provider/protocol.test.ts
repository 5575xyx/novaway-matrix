import { expect, test } from "bun:test"
import { APICallError, type LanguageModelV3CallOptions } from "@ai-sdk/provider"
import { Effect } from "effect"
import { CrossSpawnSpawner } from "@novaway/core/cross-spawn-spawner"
import { Provider } from "@/provider/provider"
import { isRecord } from "@/util/record"
import { ModelID, ProviderID } from "@/provider/schema"
import { resolveProtocol, suggestedProtocol } from "@/provider/protocol"
import { provideTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(Provider.defaultLayer)
const message = "本站已停用 /v1/chat/completions 接口，请改用 /v1/responses（Responses API）"

test("explicit model, provider, advertised API, path and legacy default in order", () => {
  const config = { apiProtocol: "anthropic", modelProtocols: { one: "gemini", two: "auto" } } as const
  expect(resolveProtocol(config, "one", "", "responses").protocol).toBe("gemini")
  expect(resolveProtocol(config, "two", "", "responses").protocol).toBe("responses")
  expect(resolveProtocol(config, "three", "", "responses").protocol).toBe("anthropic")
  expect(resolveProtocol(undefined, "four", "https://example.org/v1/responses").protocol).toBe("responses")
  expect(resolveProtocol(undefined, "gpt-6.3-astra", "").protocol).toBe("chat")
})

test("only explicit endpoint rejections allow a protocol retry", () => {
  const rejection = (statusCode: number, text: string) =>
    new APICallError({
      statusCode,
      message: text,
      url: "https://example.org/v1/chat/completions",
      requestBodyValues: {},
    })
  expect(suggestedProtocol(rejection(400, message), "chat")).toBe("responses")
  expect(suggestedProtocol(rejection(404, "Responses API disabled, use /v1/chat/completions"), "responses")).toBe(
    "chat",
  )
  expect(
    suggestedProtocol(rejection(400, "Unsupported parameter: input. Use messages instead"), "chat"),
  ).toBeUndefined()
  expect(suggestedProtocol(rejection(400, "Unsupported parameter"), "chat")).toBeUndefined()
  expect(suggestedProtocol(rejection(400, message), "responses")).toBeUndefined()
  for (const code of [401, 403, 429, 500]) expect(suggestedProtocol(rejection(code, message), "chat")).toBeUndefined()
})

it.live("routes mixed protocols and replays a rejected Chat request once using Responses", () =>
  Effect.gen(function* () {
    const calls: { path: string; body: Record<string, unknown>; headers: Headers }[] = []
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname
        const body: unknown = await request.json()
        if (!isRecord(body)) return new Response(null, { status: 400 })
        calls.push({ path, body, headers: request.headers })
        if (path.endsWith("/chat/completions")) return Response.json({ error: { message } }, { status: 400 })
        return new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } })
      },
    })
    yield* Effect.addFinalizer(() => Effect.sync(() => server.stop(true)))
    yield* provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const provider = yield* Provider.Service
          const invoke = (id: string) =>
            Effect.gen(function* () {
              const model = yield* provider.getModel(ProviderID.make("mixed"), ModelID.make(id))
              const language = yield* provider.getLanguage(model)
              const params: LanguageModelV3CallOptions = {
                prompt: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
              }
              return yield* Effect.promise(async () => {
                const result = await language.doStream(params)
                await result.stream.cancel()
              })
            })
          yield* invoke("auto-test")
          yield* invoke("auto-test")
          yield* invoke("native-a")
          yield* invoke("native-b")
          yield* invoke("native-c")
          const forced = yield* Effect.exit(invoke("pinned-chat"))
          expect(forced._tag).toBe("Failure")
          expect(calls.map((call) => call.path)).toEqual([
            "/v1/chat/completions",
            "/v1/responses",
            "/v1/responses",
            "/v1/messages",
            "/v1/models/native-b:streamGenerateContent",
            "/v1/responses",
            "/v1/chat/completions",
          ])
          expect(calls[0].body.messages).toBeArray()
          expect(calls[1].body.input).toBeArray()
          expect(calls[1].body.messages).toBeUndefined()
          expect(calls[1].body.store).toBe(false)
          expect(calls[3].headers.get("x-api-key")).toBe("test-key")
          expect(calls[4].headers.get("x-goog-api-key")).toBe("test-key")
          expect(calls[4].body.contents).toBeArray()
        }),
      {
        config: {
          enabled_providers: ["mixed"],
          provider: {
            mixed: {
              npm: "@ai-sdk/openai-compatible",
              options: { baseURL: server.url.href + "v1", apiKey: "test-key" },
              models: { "auto-test": {}, "native-a": {}, "native-b": {}, "native-c": {}, "pinned-chat": {} },
              modelProtocols: { "native-a": "anthropic", "native-b": "gemini", "pinned-chat": "chat" },
              discoveredProtocols: { "native-c": "responses" },
            },
          },
        },
      },
    ).pipe(Effect.provide(CrossSpawnSpawner.defaultLayer))
  }),
)
