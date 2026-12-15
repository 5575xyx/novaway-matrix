import { endpointProtocol, parseProtocol, protocols, type Protocol } from "./model-protocol"

export type OpenAICompatibleEndpoint = {
  baseURL: string
  modelsURL: string
}

export type RemoteProviderModel = {
  protocol?: Protocol
  id: string
  name: string
  inputModalities?: string[]
  outputModalities?: string[]
  contextLength?: number
  pricing?: {
    prompt: number | null
    completion: number | null
  }
}

const SENSENOVA_BASE_URL = "https://token.sensenova.cn/v1"
const SENSENOVA_MODELS_URL = "https://token.sensenova.cn/v1/models"

function formatURL(url: URL) {
  url.search = ""
  url.hash = ""
  if (url.pathname === "/") return url.origin
  url.pathname = url.pathname.replace(/\/+$/, "")
  return url.toString().replace(/\/+$/, "")
}

function withPath(url: URL, path: string) {
  const next = new URL(url)
  next.pathname = `${next.pathname.replace(/\/+$/, "")}${path}`
  return formatURL(next)
}

function isSenseNova(url: URL) {
  const hostname = url.hostname.toLowerCase()
  return hostname === "api.sensenova.cn" || hostname === "token.sensenova.cn"
}

export function parseRemoteProviderModels(payload: unknown): RemoteProviderModel[] {
  const data = typeof payload === "object" && payload !== null ? Reflect.get(payload, "data") : undefined
  const models = typeof payload === "object" && payload !== null ? Reflect.get(payload, "models") : undefined
  const rows = Array.isArray(payload) ? payload : Array.isArray(data) ? data : Array.isArray(models) ? models : []
  const seen = new Set<string>()

  return rows
    .map((row) => {
      if (typeof row === "string") return { id: row.trim(), name: row.trim() }
      if (typeof row !== "object" || row === null) return undefined

      const resource = Reflect.get(row, "name")
      const gemini = typeof resource === "string" && resource.startsWith("models/") && !Reflect.has(row, "id")
      const id = gemini ? resource.slice(7) : Reflect.get(row, "id")
      const name = gemini ? Reflect.get(row, "displayName") : (resource ?? Reflect.get(row, "display_name"))
      if (typeof id !== "string" || !id.trim()) return undefined
      const inputModalities = Reflect.get(row, "input_modalities") ?? Reflect.get(row, "inputModalities")
      const outputModalities = Reflect.get(row, "output_modalities") ?? Reflect.get(row, "outputModalities")
      const model: RemoteProviderModel = {
        id: id.trim(),
        name: typeof name === "string" && name.trim() ? name.trim() : id.trim(),
      }
      const protocol = [
        "protocol",
        "api_protocol",
        "api_type",
        "wire_api",
        "supported_endpoints",
        "supported_endpoint_types",
      ]
        .flatMap((field) => Reflect.get(row, field))
        .map(parseProtocol)
        .find((value) => value !== undefined)
      if (protocol || gemini) model.protocol = protocol ?? "gemini"
      if (Array.isArray(inputModalities))
        model.inputModalities = inputModalities.filter((item): item is string => typeof item === "string")
      if (Array.isArray(outputModalities))
        model.outputModalities = outputModalities.filter((item): item is string => typeof item === "string")
      const toNumber = (value: unknown) => {
        if (typeof value !== "string" && typeof value !== "number") return null
        const parsed = Number(value)
        return Number.isFinite(parsed) ? parsed : null
      }
      // OpenRouter 风格的定价块（字符串数值，单位：美元/百万 token）。有就带上，
      // 让上层能按「prompt=0 且 completion=0」精确判定免费，不依赖 :free 后缀。
      // 同时兼容：
      //   1) Kenari / 国产网关风格的 { input, output } 字段
      //   2) 直接打 "free: true" 标志（pricing.free 表示厂商已声明该模型免费）
      const pricing = Reflect.get(row, "pricing")
      if (typeof pricing === "object" && pricing !== null) {
        const prompt = toNumber(Reflect.get(pricing, "prompt"))
        const completion = toNumber(Reflect.get(pricing, "completion"))
        const input = toNumber(Reflect.get(pricing, "input"))
        const output = toNumber(Reflect.get(pricing, "output"))
        const pricingFree = Reflect.get(pricing, "free")
        const parsedPrompt = prompt ?? input ?? (pricingFree === true ? 0 : null)
        const parsedCompletion = completion ?? output ?? (pricingFree === true ? 0 : null)
        if (parsedPrompt !== null || parsedCompletion !== null) {
          model.pricing = { prompt: parsedPrompt, completion: parsedCompletion }
        }
      }
      const contextLength = toNumber(
        Reflect.get(row, "context_length") ?? Reflect.get(row, "contextLength") ?? Reflect.get(row, "inputTokenLimit"),
      )
      if (contextLength !== null && contextLength > 0) model.contextLength = contextLength
      return model
    })
    .filter((model): model is RemoteProviderModel => {
      if (!model || !model.id || seen.has(model.id)) return false
      seen.add(model.id)
      return true
    })
}

export function resolveOpenAICompatibleEndpoint(input: string): OpenAICompatibleEndpoint | undefined {
  const value = input.trim()
  if (!URL.canParse(value)) return undefined

  const url = new URL(value)
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined

  url.search = ""
  url.hash = ""
  url.pathname = url.pathname.replace(/\/+$/, "") || "/"

  if (isSenseNova(url)) {
    return {
      baseURL: SENSENOVA_BASE_URL,
      modelsURL: SENSENOVA_MODELS_URL,
    }
  }

  const protocol = endpointProtocol(value)
  const isModelsURL = url.pathname.endsWith("/models")
  const base = new URL(url)

  if (protocol) base.pathname = base.pathname.slice(0, base.pathname.lastIndexOf(protocols[protocol].path)) || "/"
  if (isModelsURL) base.pathname = base.pathname.slice(0, -"/models".length) || "/"

  const baseURL = formatURL(base)
  const modelsURL = isModelsURL ? formatURL(url) : withPath(base, "/models")
  return {
    baseURL,
    modelsURL,
  }
}
