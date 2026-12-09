import { MessageV2 } from "./message-v2"
import { Cause, Effect } from "effect"
import * as Log from "@novaway/core/util/log"
import { errorMessage } from "@/util/error"

const log = Log.create({ service: "session.subagent-run" })

export function hasHttpProxyEnv(env = process.env) {
  return ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].some((key) => env[key]?.trim())
}

function safeEndpoint(value: unknown) {
  if (typeof value !== "string") return undefined
  try {
    const url = new URL(value)
    return url.origin + url.pathname
  } catch {
    return undefined
  }
}

export type ModelRef = { readonly providerID: string; readonly modelID: string }

export interface Spec {
  readonly parentSessionID: string
  readonly childSessionID: string
  readonly agent: string
  readonly model: ModelRef
  readonly runID?: string
  readonly context: "fresh" | "resume" | "fork"
  readonly execution: "foreground" | "background"
  readonly workspace: "shared" | "isolated"
}

export function execute(input: {
  prepare: Effect.Effect<Effect.Effect<MessageV2.WithParts>>
  spec: Spec
  httpProxyEnvConfigured: boolean
}) {
  const trace = {
    subagentRunID: crypto.randomUUID(),
    runID: input.spec.runID,
    parentSessionID: input.spec.parentSessionID,
    childSessionID: input.spec.childSessionID,
    agent: input.spec.agent,
    providerID: input.spec.model.providerID,
    modelID: input.spec.model.modelID,
    context: input.spec.context,
    execution: input.spec.execution,
    workspace: input.spec.workspace,
  }
  const recordFailure = (stage: "prepare" | "request") =>
    Effect.tapCause((cause: Cause.Cause<unknown>) =>
      Effect.sync(() => {
        const failure = Cause.squash(cause)
        const apiError = MessageV2.APIError.isInstance(failure) ? failure.data : undefined
        const event = Cause.hasInterruptsOnly(cause) ? "cancelled" : "failed"
        log[event === "cancelled" ? "info" : "warn"](event, {
          ...trace,
          stage,
          statusCode: apiError?.statusCode,
          errorType: failure instanceof Error ? failure.name : typeof failure,
        })
      }),
    )
  return Effect.gen(function* () {
    yield* Effect.sync(() => log.info("started", trace))
    const prompt = yield* input.prepare.pipe(recordFailure("prepare"), Effect.orDie)
    return yield* prompt.pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          if (result.info.role === "assistant" && result.info.error) return
          log.info("completed", { ...trace, hasText: result.parts.some((part) => part.type === "text") })
        }),
      ),
      Effect.flatMap((result) =>
        result.info.role === "assistant" && result.info.error
          ? Effect.die(
              requestFailure({
                error: result.info.error,
                model: input.spec.model,
                httpProxyEnvConfigured: input.httpProxyEnvConfigured,
              }),
            )
          : Effect.succeed(result),
      ),
      recordFailure("request"),
      Effect.orDie,
    )
  })
}

export function extractText(parts: readonly { type: string; text?: string }[]) {
  return parts.findLast((part) => part.type === "text")?.text ?? ""
}

export function resolveModel<T extends ModelRef>(...candidates: (T | undefined)[]): T {
  const model = candidates.find((candidate): candidate is T => candidate !== undefined)
  if (model) return model
  throw new Error("Subagent model resolution requires a selected or inherited model")
}

export function requestFailure(input: { error: unknown; model: ModelRef; httpProxyEnvConfigured: boolean }) {
  const apiError = MessageV2.APIError.isInstance(input.error) ? input.error.data : undefined
  const requestID = apiError
    ? Object.entries(apiError.responseHeaders ?? {}).find(([key]) =>
        ["x-request-id", "request-id", "x-correlation-id", "x-amzn-requestid", "cf-ray"].includes(key.toLowerCase()),
      )?.[1]
    : undefined
  const endpoint = safeEndpoint(apiError?.metadata?.url)
  const edgeDenial =
    apiError?.statusCode === 403 && /<(?:!doctype\s+html|html)\b/i.test(apiError.responseBody?.slice(0, 2048) ?? "")
  const reason = edgeDenial
    ? "The gateway returned an HTML 403 denial; it was not automatically retried. Ask the gateway operator to inspect the request ID."
    : errorMessage(input.error)
  const diagnostic = [
    input.model.providerID + "/" + input.model.modelID,
    "httpProxyEnv=" + (input.httpProxyEnvConfigured ? "configured" : "not-configured"),
    apiError?.statusCode ? "HTTP " + apiError.statusCode : undefined,
    endpoint ? "endpoint " + endpoint : undefined,
    requestID ? "request ID " + requestID.slice(0, 128) : undefined,
  ]
    .filter(Boolean)
    .join(", ")
  return new Error("Subagent request failed" + (diagnostic ? " (" + diagnostic + ")" : "") + ": " + reason)
}

export * as SubagentRun from "./subagent-run"
