// Remote listings can select only these bundled adapters.
export const protocols = {
  chat: { label: "OpenAI Chat Completions", npm: "@ai-sdk/openai-compatible", path: "/chat/completions" },
  responses: { label: "OpenAI Responses", npm: "@ai-sdk/openai", path: "/responses" },
  anthropic: { label: "Anthropic Messages", npm: "@ai-sdk/anthropic", path: "/messages" },
  gemini: { label: "Google Gemini", npm: "@ai-sdk/google", path: "/models" },
} as const

export type Protocol = keyof typeof protocols
export type ProtocolChoice = Protocol | "auto"
export type ModelProtocol = ProtocolChoice | "inherit"
export const protocolIDs = Object.keys(protocols).filter((key): key is Protocol => Object.hasOwn(protocols, key))

export function parseProtocol(value: unknown): Protocol | undefined {
  if (typeof value !== "string") return undefined
  const key = value
    .trim()
    .toLowerCase()
    .replace(/^\/?v1(?:beta)?\//, "")
    .replace(/[\s_./-]/g, "")
  if (["chat", "chatcompletions", "openaichat", "openaichatcompletions", "openaicompatible", "openai"].includes(key))
    return "chat"
  if (["responses", "responsesapi", "openairesponses", "openairesponse"].includes(key)) return "responses"
  if (["anthropic", "messages", "anthropicmessages"].includes(key)) return "anthropic"
  if (["gemini", "googlegemini", "generatecontent", "streamgeneratecontent"].includes(key)) return "gemini"
  return undefined
}

export function endpointProtocol(url: string) {
  if (!URL.canParse(url)) return undefined
  const path = new URL(url).pathname.replace(/\/+$/, "")
  if (/\/models\/[^/]+:(?:streamGenerateContent|generateContent)$/.test(path)) return "gemini" as const
  return protocolIDs.find((id) => id !== "gemini" && path.endsWith(protocols[id].path))
}

export function modelProtocol(value: unknown): ModelProtocol {
  return value === "auto" ? value : (parseProtocol(value) ?? "inherit")
}
