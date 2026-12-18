import { Show, type Component } from "solid-js"
import { useLanguage } from "@/context/language"

type InputKey = "text" | "image" | "audio" | "video" | "pdf"
type InputMap = Record<InputKey, boolean>

type ModelInfo = {
  id: string
  name: string
  provider: {
    id: string
    name: string
  }
  capabilities?: {
    reasoning: boolean
    input: InputMap
  }
  modalities?: {
    input: Array<string>
  }
  reasoning?: boolean
  limit?: {
    context: number
  }
}

export const ModelSummary: Component<{ model: ModelInfo }> = (props) => {
  const language = useLanguage()
  const details = () => {
    const item = props.model
    const limit = item.limit?.context
    return [
      item.provider.name,
      limit && Number.isFinite(limit) && limit > 0
        ? language.t("model.summary.context", { count: limit.toLocaleString(language.intl()) })
        : undefined,
      (item.capabilities?.reasoning ?? item.reasoning) && language.t("model.summary.reasoning"),
      (item.capabilities?.input?.image ?? item.modalities?.input?.includes("image")) && language.t("model.input.image"),
      (item.capabilities?.input?.pdf ?? item.modalities?.input?.includes("pdf")) && "PDF",
    ]
      .filter(Boolean)
      .join(" · ")
  }
  return (
    <span data-component="model-summary" class="flex min-w-0 flex-1 flex-col gap-0.5 text-start">
      <span class="truncate text-13-medium text-foreground" title={props.model.name}>
        {props.model.name}
      </span>
      <span class="whitespace-normal break-words text-12-regular text-foreground-subtle" title={details()}>
        {details()}
      </span>
    </span>
  )
}

export const ModelTooltip: Component<{ model: ModelInfo; latest?: boolean }> = (props) => {
  const language = useLanguage()
  const sourceName = (model: ModelInfo) => {
    const value = `${model.id} ${model.name}`.toLowerCase()

    if (/claude|anthropic/.test(value)) return language.t("model.provider.anthropic")
    if (/gpt|o[1-4]|codex|openai/.test(value)) return language.t("model.provider.openai")
    if (/gemini|palm|bard|google/.test(value)) return language.t("model.provider.google")
    if (/grok|xai/.test(value)) return language.t("model.provider.xai")
    if (/llama|meta/.test(value)) return language.t("model.provider.meta")

    return model.provider.name
  }
  const inputLabel = (value: string) => {
    if (value === "text") return language.t("model.input.text")
    if (value === "image") return language.t("model.input.image")
    if (value === "audio") return language.t("model.input.audio")
    if (value === "video") return language.t("model.input.video")
    if (value === "pdf") return language.t("model.input.pdf")
    return value
  }
  const title = () => {
    const tags: Array<string> = []
    if (props.latest) tags.push(language.t("model.tag.latest"))
    const suffix = tags.length ? ` (${tags.join(", ")})` : ""
    return `${sourceName(props.model)} ${props.model.name}${suffix}`
  }
  const inputs = () => {
    if (props.model.capabilities?.input) {
      const input = props.model.capabilities.input
      const order: Array<InputKey> = ["text", "image", "audio", "video", "pdf"]
      const entries = order.filter((key) => input[key]).map((key) => inputLabel(key))
      return entries.length ? entries.join(", ") : undefined
    }
    const raw = props.model.modalities?.input
    if (!raw) return
    const entries = raw.map((value) => inputLabel(value))
    return entries.length ? entries.join(", ") : undefined
  }
  const reasoning = () => {
    if (props.model.capabilities)
      return props.model.capabilities.reasoning
        ? language.t("model.tooltip.reasoning.allowed")
        : language.t("model.tooltip.reasoning.none")
    return props.model.reasoning
      ? language.t("model.tooltip.reasoning.allowed")
      : language.t("model.tooltip.reasoning.none")
  }
  const context = () => props.model.limit?.context

  return (
    <div class="flex flex-col gap-1 py-1">
      <div class="text-13-medium">{title()}</div>
      <Show when={inputs()}>
        {(value) => (
          <div class="text-12-regular text-foreground-subtle">
            {language.t("model.tooltip.allows", { inputs: value() })}
          </div>
        )}
      </Show>
      <Show when={(props.model.capabilities?.reasoning ?? props.model.reasoning) !== undefined}>
        <div class="text-12-regular text-foreground-subtle">{reasoning()}</div>
      </Show>
      <Show when={Number.isFinite(context()) && (context() ?? 0) > 0}>
        <div class="text-12-regular text-foreground-subtle">
          {language.t("model.tooltip.context", { limit: context()?.toLocaleString(language.intl()) ?? "" })}
        </div>
      </Show>
    </div>
  )
}
