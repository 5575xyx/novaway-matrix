import { APICallError, type LanguageModelV3, type LanguageModelV3CallOptions } from "@ai-sdk/provider"
import { endpointProtocol, modelProtocol, parseProtocol, protocols, type Protocol } from "@novaway/core/model-protocol"
import type { ConfigProvider } from "@/config/provider"

export function resolveProtocol(config: ConfigProvider.Info | undefined, id: string, url: string, remote?: Protocol) {
  const override = modelProtocol(config?.modelProtocols?.[id])
  const choice = override === "inherit" ? (config?.apiProtocol ?? "auto") : override
  const protocol =
    choice === "auto"
      ? (remote ?? parseProtocol(config?.discoveredProtocols?.[id]) ?? endpointProtocol(url) ?? "chat")
      : choice
  return { protocol, npm: protocols[protocol].npm, automatic: choice === "auto" }
}

// Only replay a rejected request, never a stream that already started or an ambiguous network failure.
export function suggestedProtocol(error: unknown, current: Protocol) {
  if (!APICallError.isInstance(error) || ![400, 404, 405, 410, 422].includes(error.statusCode ?? 0)) return undefined
  const text = [error.message, error.responseBody].join("\n")
  if (!text.includes(protocols[current].path) && !/(?:endpoint|接口|API|protocol|协议)/i.test(text)) return undefined
  const target =
    /(?:请?(?:改用|切换到|使用)|(?:please\s+)?(?:use|switch to|try))\s*["'“`]*\s*(?:\/v1(?:beta)?)?\/?(responses\b|chat\/completions\b|messages\b|anthropic messages\b|gemini\b)/i.exec(
      text,
    )
  const protocol = parseProtocol(target?.[1])
  if (!protocol || protocol === current) return undefined
  if (
    !/(?:停用|禁用|不支持|已关闭|已弃用|unsupported|not supported|does not support|disabled|deprecated|no longer|not available|only supports?)/i.test(
      text,
    )
  )
    return undefined
  return protocol
}

export function adaptiveLanguage(
  initial: LanguageModelV3,
  protocol: Protocol,
  load: (next: Protocol) => Promise<LanguageModelV3>,
  remember: (next: Protocol) => void,
): LanguageModelV3 {
  let active = { language: initial, protocol }
  async function run<T>(
    options: LanguageModelV3CallOptions,
    call: (model: LanguageModelV3, params: LanguageModelV3CallOptions) => PromiseLike<T>,
  ) {
    const start = active
    const invoke = (model: LanguageModelV3, current: Protocol) => {
      if (current !== "responses") return call(model, options)
      const previous = options.providerOptions
      return call(model, {
        ...options,
        providerOptions: { ...previous, openai: { store: false, ...previous?.openai } },
      })
    }
    return Promise.resolve(invoke(start.language, start.protocol)).catch(async (error: unknown) => {
      const next = suggestedProtocol(error, start.protocol)
      if (!next || options.abortSignal?.aborted) throw error
      const language = await load(next)
      const response = await invoke(language, next)
      active = { language, protocol: next }
      remember(next)
      return response
    })
  }
  return {
    specificationVersion: "v3",
    get provider() {
      return active.language.provider
    },
    modelId: initial.modelId,
    get supportedUrls() {
      return active.language.supportedUrls
    },
    doStream: (options) => run(options, (language, params) => language.doStream(params)),
    doGenerate: (options) => run(options, (language, params) => language.doGenerate(params)),
  }
}
