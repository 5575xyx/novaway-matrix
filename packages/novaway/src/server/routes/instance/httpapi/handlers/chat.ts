import { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { withResponseLanguage } from "@/session/response-language"
import { ChatPayload, ChatResponse } from "../groups/chat"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { Auth } from "@/auth"
import { InstallationVersion } from "@novaway/core/installation/version"
import { generateText, streamText } from "ai"
import * as Log from "@novaway/core/util/log"

const log = Log.create({ service: "chat-httpapi" })

function errorMessage(cause: unknown) {
  if (cause instanceof Error && cause.message) return cause.message
  if (typeof cause === "string" && cause) return cause
  if (cause && typeof cause === "object") {
    const obj = cause as {
      message?: unknown
      data?: { message?: unknown }
      error?: { message?: unknown }
      cause?: unknown
    }
    if (typeof obj.message === "string" && obj.message) return obj.message
    if (typeof obj.data?.message === "string" && obj.data.message) return obj.data.message
    if (typeof obj.error?.message === "string" && obj.error.message) return obj.error.message
    if (obj.cause) return errorMessage(obj.cause)
  }
  return "Chat request failed"
}

export const chatHandlers = HttpApiBuilder.group(InstanceHttpApi, "chat", (handlers) =>
  Effect.gen(function* () {
    const provider = yield* Provider.Service
    const auth = yield* Auth.Service

    const send = Effect.fn("ChatHttpApi.send")(function* (ctx: { payload: typeof ChatPayload.Type }) {
      const providerID = ctx.payload.model.providerID
      const modelID = ctx.payload.model.modelID

      const model = yield* provider.getModel(providerID, modelID).pipe(
        Effect.mapError((err) => {
          log.error("chat model not found", { providerID, modelID, err })
          return new HttpApiError.BadRequest({})
        }),
      )

      const item = yield* provider.getProvider(providerID)
      if (!item) {
        log.error("chat provider missing", { providerID })
        return yield* new HttpApiError.BadRequest({})
      }

      const language = yield* provider.getLanguage(model).pipe(
        Effect.mapError((err) => {
          log.error("chat language model failed", { providerID, modelID, err })
          return new HttpApiError.InternalServerError({})
        }),
      )

      const credential = yield* auth.get(providerID).pipe(Effect.catch(() => Effect.succeed(undefined)))
      const isOpenaiOauth = item.id === "openai" && credential?.type === "oauth"
      const system = withResponseLanguage(ctx.payload.system)

      const baseOptions = ProviderTransform.options({
        model,
        providerOptions: item.options,
        sessionID: "chat-optimize",
      })

      // 有图片时用多模态 content parts；没有则保持纯文本（兼容所有模型）。
      const images = ctx.payload.images ?? []
      const content =
        images.length === 0
          ? ctx.payload.message
          : [
              { type: "text" as const, text: ctx.payload.message },
              ...images.map((image) => ({
                type: "image" as const,
                image: Buffer.from(image.data, "base64"),
                mediaType: image.mimeType,
              })),
            ]

      const params = {
        messages: [{ role: "user" as const, content }],
        model: language,
        temperature: ctx.payload.temperature ?? ProviderTransform.temperature(model),
        topP: ctx.payload.topP ?? ProviderTransform.topP(model),
        maxOutputTokens: ctx.payload.maxOutputTokens ?? ProviderTransform.maxOutputTokens(model),
        providerOptions: ProviderTransform.providerOptions(
          model,
          isOpenaiOauth ? { ...baseOptions, instructions: system, store: false } : baseOptions,
        ),
        headers: {
          "User-Agent": `NovaWay/${InstallationVersion}`,
          ...model.headers,
        },
        maxRetries: 2,
      }

      // Codex OAuth takes the system prompt through Responses instructions and requires streaming.
      const result = yield* Effect.tryPromise({
        try: () =>
          isOpenaiOauth
            ? streamText({ ...params, onError: () => {} }).text
            : generateText({ ...params, system }).then((response) => response.text),
        catch: (cause) => cause,
      }).pipe(
        Effect.mapError((cause) => {
          const message = errorMessage(cause)
          log.error("chat send failed", { providerID, modelID, message, cause })
          const lower = message.toLowerCase()
          if (
            lower.includes("api key") ||
            lower.includes("unauthorized") ||
            lower.includes("invalid") ||
            lower.includes("not found") ||
            lower.includes("quota") ||
            lower.includes("rate limit") ||
            lower.includes("model") ||
            lower.includes("credit") ||
            lower.includes("permission")
          ) {
            return new HttpApiError.BadRequest({})
          }
          return new HttpApiError.InternalServerError({})
        }),
      )

      const text = result.trim()
      if (!text) {
        log.error("chat empty response", { providerID, modelID })
        return yield* new HttpApiError.InternalServerError({})
      }

      return ChatResponse.make({ text })
    })

    return handlers.handle("send", send)
  }),
)
