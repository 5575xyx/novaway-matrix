import type {
  Agent,
  Config,
  McpStatus,
  Part,
  SettingsProjectInstructionGetResponse,
  SettingsAgentListResponse,
  SettingsRuleListResponse,
  SettingsSkillListResponse,
  PluginContributionsResponse,
} from "@novaway/sdk/v2/client"
import { Button } from "@novaway/ui/button"
import { useDialog } from "@novaway/ui/context/dialog"
import { Dialog } from "@novaway/ui/dialog"
import { Icon, type IconProps } from "@novaway/ui/icon"
import { IconButton } from "@novaway/ui/icon-button"
import { Select } from "@novaway/ui/select"
import { Switch } from "@novaway/ui/switch"
import { Tag } from "@novaway/ui/tag"
import { TextField } from "@novaway/ui/text-field"
import { showToast } from "@novaway/ui/toast"
import { useMutation, useQuery, useQueryClient } from "@tanstack/solid-query"
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
  type Component,
  type JSX,
} from "solid-js"
import { createStore } from "solid-js/store"
import { MCP_CATALOG, catalogEntryInstalled } from "@/constants/mcp-catalog"
import { type PluginCatalogEntry, normalizeSourceUrl, parsePluginCatalog } from "@/constants/plugin-store"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { useLanguage } from "@/context/language"
import { useModels } from "@/context/models"
import { usePlatform } from "@/context/platform"
import { useServer } from "@/context/server"
import { agentColor, agentDescription, agentDisplayName, skillDisplayName } from "@/utils/agent"
import { agentAvatar, agentAvatarSeeds, agentAvatarSrc } from "@/utils/agent-avatar"
import { pathKey } from "@/utils/path-key"
import { AiFixButton } from "./ai-fix-button"
import { AppIcon, appIcon } from "./app-icon"
import { rowAccentTint, SettingsGroup, SettingsNumberField, SettingsPage, SettingsRow } from "./settings-parts"
import { matchesModeGroup, modeGroupLabel, modeGroups, type ModeGroup } from "./settings-mode-groups"
import { agentSkillPermission, hasSkillPermission, withAgentSkills } from "./settings-agent-config"
import { PluginViewHost, type PluginViewRender } from "@/components/plugin-view-host"

type ConfigKey = "agent" | "skills" | "permission" | "mcp" | "plugin"
type ConfigRecordKey = Exclude<ConfigKey, "plugin">
type RuntimeIcon = "brain" | "checklist" | "server" | "mcp" | "shield" | "dot-grid" | "prompt" | "console"
type RuleFile = SettingsRuleListResponse[number]
type ProjectInstructionFile = SettingsProjectInstructionGetResponse
type RuleTrigger = "always" | "mention" | "auto"
type SkillAsset = SettingsSkillListResponse[number]
type SourceFilter = "all" | "built-in" | "custom"
type ModeFilter = "all" | "primary" | "subagent"
type ProjectInstructionGenerateProgress = {
  step: "session" | "command" | "waiting" | "written"
  title: string
  detail?: string
  content?: string
  answer?: string
}

const statusLabels = {
  connected: "mcp.status.connected",
  failed: "mcp.status.failed",
  needs_auth: "mcp.status.needs_auth",
  needs_client_registration: "mcp.status.needs_client_registration",
  disabled: "mcp.status.disabled",
} as const

const sourceFilters: Array<{ value: SourceFilter; label: string }> = [
  { value: "all", label: "settings.filters.all" },
  { value: "built-in", label: "settings.filters.builtIn" },
  { value: "custom", label: "settings.filters.custom" },
]

const modeFilters: Array<{ value: ModeFilter; label: string }> = [
  { value: "all", label: "settings.filters.all" },
  { value: "primary", label: "settings.filters.primary" },
  { value: "subagent", label: "settings.filters.subagent" },
]

const allCategoryFilter = "all"

const ruleTriggerOptions: Array<{ value: RuleTrigger; label: string; description: string }> = [
  { value: "always", label: "settings.rules.trigger.always", description: "settings.rules.trigger.always.description" },
  {
    value: "mention",
    label: "settings.rules.trigger.mention",
    description: "settings.rules.trigger.mention.description",
  },
  { value: "auto", label: "settings.rules.trigger.auto", description: "settings.rules.trigger.auto.description" },
]

const configValue = (config: Config, key: ConfigKey) => {
  if (key === "plugin") return config.plugin ?? []
  return config[key] ?? {}
}

const pretty = (value: unknown) => JSON.stringify(value, null, 2)
const ignoreResult = <T,>(promise: Promise<T>) => promise.then(() => undefined)
const settingsQueryOptions = {
  staleTime: Infinity,
  refetchOnWindowFocus: false,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function safeArray<T>(value: T[] | readonly T[] | undefined | null): T[] {
  return Array.isArray(value) ? value.slice() : []
}

function configRecord(config: Config, key: ConfigRecordKey) {
  return isRecord(config[key]) ? (config[key] as Record<string, unknown>) : {}
}

function parseObject(value: string) {
  const parsed = JSON.parse(value) as unknown
  if (!isRecord(parsed)) throw new Error("Expected a JSON object")
  return parsed
}

function parsePluginSpec(value: string) {
  const trimmed = value.trim()
  if (!trimmed.startsWith("[") && !trimmed.startsWith("{") && !trimmed.startsWith('"')) return trimmed
  const parsed = JSON.parse(value) as unknown
  if (typeof parsed === "string") return parsed
  if (Array.isArray(parsed) && typeof parsed[0] === "string" && isRecord(parsed[1])) return parsed
  throw new Error("Expected a plugin string or [specifier, options] tuple")
}

function agentConfigFromRuntime(agent: Agent) {
  return {
    ...(agent.description ? { description: agent.description } : {}),
    mode: agent.mode,
    ...(agent.prompt ? { prompt: agent.prompt } : {}),
    ...(agent.variant ? { variant: agent.variant } : {}),
    ...(typeof agent.temperature === "number" && Number.isFinite(agent.temperature)
      ? { temperature: agent.temperature }
      : {}),
    ...(typeof agent.topP === "number" && Number.isFinite(agent.topP) ? { top_p: agent.topP } : {}),
    ...(agent.color ? { color: agent.color } : {}),
    ...(agent.hidden !== undefined ? { hidden: agent.hidden } : {}),
    ...(agent.steps !== undefined ? { steps: agent.steps } : {}),
    options: agent.options ?? {},
  }
}

function stringField(value: Record<string, unknown>, key: string) {
  return typeof value[key] === "string" ? value[key] : ""
}

function ruleTrigger(value: Record<string, unknown>) {
  const trigger = stringField(value, "trigger")
  if (trigger === "mention" || trigger === "auto") return trigger
  return "always"
}

function sessionAnswerText(messages: Array<{ info: { role: string }; parts: Part[] }>) {
  return messages
    .filter((message) => message.info.role === "assistant")
    .flatMap((message) => message.parts)
    .filter(
      (part): part is Extract<Part, { type: "text" }> =>
        part.type === "text" && !part.synthetic && !part.ignored && !!part.text.trim(),
    )
    .map((part) => part.text)
    .join("\n\n")
    .trim()
}

function humanValue(value: unknown): string {
  if (value === undefined || value === null) return ""
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (Array.isArray(value)) return value.map(humanValue).filter(Boolean).join(" ")
  if (!isRecord(value)) return String(value)
  return Object.entries(value)
    .map(([key, item]) => `${key}: ${humanValue(item)}`)
    .join("\n")
}

function humanSummary(value: unknown) {
  const text = humanValue(value).trim()
  if (!text) return ""
  return text.replace(/\s+/g, " ")
}

const agentCategoryLabels: Record<string, string> = {
  academic: "学术研究",
  design: "设计创意",
  engineering: "工程开发",
  finance: "财务金融",
  marketing: "营销增长",
  product: "产品管理",
  testing: "测试质量",
  support: "支持运营",
  specialized: "专项能力",
  "project-management": "项目管理",
  "game-development": "游戏开发",
}

const agentCategoryVisuals: Record<string, { color: string; icon: IconProps["name"] }> = {
  academic: { color: "#8b5cf6", icon: "book" },
  design: { color: "#ec4899", icon: "dot-grid" },
  engineering: { color: "#3b82f6", icon: "code-lines" },
  finance: { color: "#10b981", icon: "chart" },
  marketing: { color: "#f97316", icon: "paper-plane" },
  product: { color: "#06b6d4", icon: "target" },
  testing: { color: "#eab308", icon: "checklist" },
  support: { color: "#14b8a6", icon: "bubble-5" },
  specialized: { color: "#a855f7", icon: "brain" },
  "project-management": { color: "#6366f1", icon: "checklist" },
  "game-development": { color: "#ef4444", icon: "play" },
  "built-in": { color: "#64748b", icon: "brain" },
}

function categoryTag(value: unknown) {
  return typeof value === "string" && value ? value : undefined
}

function agentCategory(agent: Agent) {
  const options = isRecord(agent.options) ? agent.options : {}
  const agencyCategory = categoryTag(options.agencyCategory)
  const category = categoryTag(options.category)
  if (agencyCategory) {
    return {
      value: agencyCategory,
      label: agentCategoryLabels[agencyCategory] ?? category ?? agencyCategory,
    }
  }
  if (category) {
    return {
      value: category,
      label: agentCategoryLabels[category] ?? category,
    }
  }
  return {
    value: "built-in",
    label: "内置",
  }
}

function agentCategoryVisual(agent: Agent) {
  const category = agentCategory(agent)
  return {
    ...category,
    ...(agentCategoryVisuals[category.value] ?? agentCategoryVisuals["built-in"]),
  }
}

function matchesAgentCategory(agent: Agent, category: string) {
  if (category === allCategoryFilter) return true
  return agentCategory(agent).value === category
}

function matchesSourceFilter(filter: SourceFilter, builtIn: boolean) {
  if (filter === "all") return true
  return filter === "built-in" ? builtIn : !builtIn
}

function matchesModeFilter(agent: Agent, mode: ModeFilter) {
  if (mode === "all") return true
  return agent.mode === mode
}

function skillData(skill: { data?: Record<string, unknown> | null }): Record<string, unknown> {
  return isRecord(skill.data) ? skill.data : {}
}

function skillDescription(skill: { data?: Record<string, unknown> | null }) {
  const value = skillData(skill).description
  return typeof value === "string" ? value : ""
}

function skillModeSearchText(skill: SettingsSkillListResponse[number]) {
  return [skill.name, skillData(skill), skill.content]
}

function agentMode(value: unknown): Agent["mode"] {
  if (value === "primary" || value === "all") return value
  return "subagent"
}

function agentFromFile(file: SettingsAgentListResponse[number]): Agent {
  return {
    name: file.name,
    description: typeof file.data.description === "string" ? file.data.description : undefined,
    mode: agentMode(file.data.mode),
    native: !file.editable,
    permission: [],
    prompt: file.content,
    options: { ...file.data },
  }
}

function agentEditableData(
  value: Record<string, unknown>,
  input: { description: string; mode: string; avatar?: string | null },
) {
  const next: Record<string, unknown> = {
    ...value,
    description: input.description.trim() || undefined,
    mode: input.mode.trim() || undefined,
  }
  // `null` 表示用户明确选了「自动」（删掉这个键）；不传表示这个对话框不碰头像
  // （配置式员工不经过文件对话框，别把已有选择抹掉）。
  if (input.avatar !== undefined) {
    if (input.avatar) next.avatar = input.avatar
    else delete next.avatar
  }
  return next
}

function nextName(existing: Record<string, unknown>, base: string) {
  if (!existing[base]) return base
  for (let i = 2; i < 1000; i++) {
    const name = `${base}-${i}`
    if (!existing[name]) return name
  }
  return `${base}-${Date.now()}`
}

const SectionTitle: Component<{ title: string; description?: string }> = (props) => (
  <div class="flex flex-col gap-1 pb-2">
    <h3 class="text-14-medium text-foreground">{props.title}</h3>
    <Show when={props.description}>
      <p class="text-12-regular text-foreground-subtle">{props.description}</p>
    </Show>
  </div>
)

const EmptyState: Component<{ message: string; icon?: RuntimeIcon }> = (props) => (
  // 空状态给一张虚线卡 + 图标：之前只有一行灰字，看起来像"加载失败"而不是"还没有内容"。
  <div class="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
    <span class="grid size-10 place-items-center rounded-xl bg-background">
      <Icon name={props.icon ?? "dot-grid"} class="size-5 text-foreground-subtlest" />
    </span>
    <span class="text-13-regular text-foreground-subtle">{props.message}</span>
  </div>
)

const LoadingState: Component = () => (
  <div class="flex items-center gap-2 py-4 text-14-regular text-foreground-subtle">
    <span class="size-4 rounded-full border border-border-hover border-t-transparent animate-spin" />
    <span>加载中...</span>
  </div>
)

const AgentDirectoryLoading: Component = () => (
  <div class="col-span-full flex flex-col gap-3">
    <div class="flex items-center gap-2 py-1 text-12-regular text-foreground-subtle">
      <span class="size-3.5 rounded-full border border-border-hover border-t-transparent animate-spin" />
      <span>正在准备 AI 员工目录…</span>
    </div>
    <div class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
      <For each={[1, 2, 3, 4, 5, 6]}>
        {() => (
          <div class="flex min-h-36 flex-col gap-3 rounded-2xl border border-border bg-background p-4">
            <div class="flex items-center gap-3">
              <div class="size-14 animate-pulse rounded-2xl bg-surface" />
              <div class="flex min-w-0 flex-1 flex-col gap-2">
                <div class="h-4 w-2/3 animate-pulse rounded bg-surface" />
                <div class="h-3 w-1/2 animate-pulse rounded bg-surface" />
              </div>
            </div>
            <div class="h-3 w-full animate-pulse rounded bg-surface" />
            <div class="h-3 w-4/5 animate-pulse rounded bg-surface" />
          </div>
        )}
      </For>
    </div>
  </div>
)

const Toolbar: Component<{ children: JSX.Element }> = (props) => (
  <div class="flex flex-wrap items-center gap-2 pb-3">{props.children}</div>
)

const PageTabs: Component<{
  value: string
  onChange: (value: string) => void
  items: Array<{ value: string; label: string; count: number }>
  class?: string
}> = (props) => (
  <div class={`flex flex-wrap gap-1 ${props.class ?? "pb-3"}`}>
    <For each={safeArray(props.items)}>
      {(item) => (
        <button
          type="button"
          class="h-8 px-3 rounded-md text-13-medium border transition-colors"
          classList={{
            "bg-selected text-foreground border-border": props.value === item.value,
            "bg-transparent text-foreground-subtle border-transparent hover:bg-hover hover:text-foreground":
              props.value !== item.value,
          }}
          onClick={() => props.onChange(item.value)}
        >
          {item.label} {item.count}
        </button>
      )}
    </For>
  </div>
)

const JsonEntryDialog: Component<{
  title: string
  nameLabel: string
  valueLabel: string
  initialName: string
  initialValue: unknown
  lockName?: boolean
  onSave: (name: string, value: Record<string, unknown>) => Promise<void>
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const [name, setName] = createSignal(props.initialName)
  const [value, setValue] = createSignal(pretty(props.initialValue))
  const [error, setError] = createSignal("")

  const save = useMutation(() => ({
    mutationFn: async () => {
      const nextName = name().trim()
      if (!nextName) throw new Error("Name is required")
      await props.onSave(nextName, parseObject(value()) as Record<string, unknown>)
    },
    onSuccess: () => {
      dialog.close()
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.management.toast.saved.title"),
        description: language.t("settings.management.toast.saved.description"),
      })
    },
    onError: (err) => {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
    },
  }))

  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),800px)] max-h-[calc(100vh-80px)] overflow-hidden"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" form="settings-dialog-form-1" disabled={save.isPending} icon="check">
            {language.t("settings.management.action.save")}
          </Button>
        </>
      }
    >
      <form
        id="settings-dialog-form-1"
        class="flex flex-col gap-4 px-2.5 pb-3 max-h-[calc(100vh-160px)] overflow-y-auto no-scrollbar"
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending) save.mutate()
        }}
      >
        <TextField
          label={props.nameLabel}
          value={name()}
          onChange={setName}
          disabled={props.lockName}
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
        />
        <TextField
          label={props.valueLabel}
          multiline
          value={value()}
          onChange={setValue}
          class="font-mono min-h-56 max-h-[min(50vh,28rem)] overflow-y-auto"
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
          error={error()}
        />
      </form>
    </Dialog>
  )
}

const SkillSelectDialog: Component<{
  title: string
  skills: SkillAsset[]
  onSelect: (names: string[]) => Promise<void>
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const [error, setError] = createSignal("")
  const [selected, setSelected] = createSignal<string[]>([])
  const select = useMutation(() => ({
    mutationFn: props.onSelect,
    onSuccess: () => {
      dialog.close()
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.management.toast.saved.title"),
        description: language.t("settings.management.toast.saved.description"),
      })
    },
    onError: (err) => setError(err instanceof Error ? err.message : String(err)),
  }))
  const selectedSet = createMemo(() => new Set(selected()))
  const toggle = (name: string) =>
    setSelected((current) => (current.includes(name) ? current.filter((item) => item !== name) : [...current, name]))

  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),640px)] max-h-[calc(100vh-80px)] overflow-hidden"
      footer={
        <>
          <span class="mr-auto text-12-regular text-foreground-subtle">已选择 {selected().length} 个技能</span>
          <Button type="button" variant="secondary" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button
            type="button"
            variant="primary"
            icon="check"
            disabled={select.isPending || selected().length === 0}
            onClick={() => select.mutate(selected())}
          >
            {language.t("settings.agents.skills.action.addSelected")}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-3 px-2.5 pb-3 max-h-[calc(100vh-160px)] overflow-y-auto no-scrollbar">
        <Show when={error()}>
          <div class="text-12-regular text-critical-base">{error()}</div>
        </Show>
        <SettingsGroup>
          <Show
            when={safeArray(props.skills).length > 0}
            fallback={<EmptyState icon="checklist" message={language.t("settings.agents.skills.emptyAssignable")} />}
          >
            <For each={safeArray(props.skills)}>
              {(skill) => {
                const active = () => selectedSet().has(skill.name)
                const data = skillData(skill)
                return (
                  <button
                    type="button"
                    class="w-full text-left rounded-lg transition-colors"
                    classList={{ "bg-selected": active() }}
                    disabled={select.isPending}
                    onClick={() => toggle(skill.name)}
                  >
                    <RuntimeRow
                      title={skillDisplayName(skill.name, data)}
                      description={typeof data.description === "string" ? data.description : ""}
                      tags={[language.t("settings.management.tag.custom")]}
                      actions={
                        <span
                          class="flex size-6 items-center justify-center rounded-md border text-13-medium"
                          classList={{
                            "border-border-hover bg-surface text-foreground-subtle": !active(),
                            "border-border-hover bg-selected text-foreground": active(),
                          }}
                        >
                          {active() ? "✓" : "+"}
                        </span>
                      }
                    />
                  </button>
                )
              }}
            </For>
          </Show>
        </SettingsGroup>
      </div>
    </Dialog>
  )
}

const PluginEntryDialog: Component<{
  title: string
  initialValue: unknown
  onSave: (value: unknown) => Promise<void>
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const [value, setValue] = createSignal(
    typeof props.initialValue === "string" ? props.initialValue : pretty(props.initialValue),
  )
  const [error, setError] = createSignal("")

  const save = useMutation(() => ({
    mutationFn: async () => props.onSave(parsePluginSpec(value())),
    onSuccess: () => {
      dialog.close()
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.management.toast.saved.title"),
        description: language.t("settings.management.toast.saved.description"),
      })
    },
    onError: (err) => setError(err instanceof Error ? err.message : String(err)),
  }))

  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),800px)] max-h-[calc(100vh-80px)] overflow-hidden"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" form="settings-dialog-form-2" disabled={save.isPending} icon="check">
            {language.t("settings.management.action.save")}
          </Button>
        </>
      }
    >
      <form
        id="settings-dialog-form-2"
        class="flex flex-col gap-4 px-2.5 pb-3 max-h-[calc(100vh-160px)] overflow-y-auto no-scrollbar"
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending) save.mutate()
        }}
      >
        <TextField
          label={language.t("settings.plugins.field.spec")}
          multiline
          value={value()}
          onChange={setValue}
          class="font-mono min-h-32 max-h-[min(50vh,28rem)] overflow-y-auto"
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
          error={error()}
        />
      </form>
    </Dialog>
  )
}

const SourceImportDialog: Component<{
  title: string
  placeholder: string
  extensions?: string[]
  onImport: (input: { source: string; overwrite: boolean }) => Promise<{ imported?: number; skipped?: number }>
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const platform = usePlatform()
  const server = useServer()
  const [source, setSource] = createSignal("")
  const [overwrite, setOverwrite] = createSignal(false)
  const [error, setError] = createSignal("")
  const [success, setSuccess] = createSignal("")

  const applyPickerResult = (result: string | string[] | null) => {
    const value = Array.isArray(result) ? result[0] : result
    if (!value) return
    setSource(value)
    setError("")
    setSuccess("")
  }

  const chooseDirectory = async () => {
    if (save.isPending || success()) return
    if (platform.openDirectoryPickerDialog && server.isLocal()) {
      applyPickerResult(
        await platform.openDirectoryPickerDialog({
          title: props.title,
          multiple: false,
        }),
      )
      return
    }

    const x = await import("@/components/dialog-select-directory")
    dialog.show(() => <x.DialogSelectDirectory title={props.title} onSelect={applyPickerResult} />)
  }

  const chooseFile = async () => {
    if (save.isPending || success()) return
    if (!platform.openFilePickerDialog) {
      setError("当前环境不支持直接选择文件，请手动输入文件路径，或使用选择文件夹。")
      return
    }

    applyPickerResult(
      await platform.openFilePickerDialog({
        title: props.title,
        multiple: false,
        extensions: props.extensions,
      }),
    )
  }

  const save = useMutation(() => ({
    mutationFn: async () => {
      setSuccess("")
      const next = source().trim()
      if (!next) throw new Error("Source is required")
      return props.onImport({ source: next, overwrite: overwrite() })
    },
    onSuccess: (result) => {
      const message = language.t("settings.management.toast.imported.description", {
        imported: String(result.imported ?? 0),
        skipped: String(result.skipped ?? 0),
      })
      setSuccess(message)
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.management.toast.imported.title"),
        description: message,
        duration: 6000,
      })
      setTimeout(() => dialog.close(), 1200)
    },
    onError: (err) => {
      setSuccess("")
      setError(err instanceof Error ? err.message : String(err))
    },
  }))

  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),720px)] max-h-[calc(100vh-80px)] overflow-hidden"
      footer={
        <>
          <Button type="button" variant="secondary" disabled={save.isPending} onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="settings-import-form"
            disabled={save.isPending || !!success()}
            icon={save.isPending ? undefined : "check"}
          >
            <Show when={save.isPending} fallback={language.t("settings.management.action.import")}>
              <span class="size-3.5 rounded-full border border-current border-t-transparent animate-spin" />
              {language.t("settings.management.action.import")}...
            </Show>
          </Button>
        </>
      }
    >
      <form
        id="settings-import-form"
        class="flex flex-col gap-4 px-2.5 pb-3 max-h-[calc(100vh-160px)] overflow-y-auto no-scrollbar"
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending) save.mutate()
        }}
      >
        <TextField
          label={language.t("settings.management.field.importSource")}
          value={source()}
          onChange={setSource}
          placeholder={props.placeholder}
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
          error={error()}
          disabled={save.isPending || !!success()}
        />
        <Show when={success()}>
          <div class="rounded-md border border-border-success-base/30 bg-surface-success-weak px-3 py-2 text-13-regular text-success-base">
            {success()}
          </div>
        </Show>
        <div class="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            icon="open-file"
            disabled={save.isPending || !!success()}
            onClick={() => void chooseFile()}
          >
            {language.t("settings.management.action.chooseFile")}
          </Button>
          <Button
            type="button"
            variant="secondary"
            icon="folder"
            disabled={save.isPending || !!success()}
            onClick={() => void chooseDirectory()}
          >
            {language.t("settings.management.action.chooseDirectory")}
          </Button>
        </div>
        <Switch checked={overwrite()} disabled={save.isPending || !!success()} onChange={setOverwrite}>
          {language.t("settings.management.field.overwriteExisting")}
        </Switch>
      </form>
    </Dialog>
  )
}

const ConfirmActionDialog: Component<{
  title: string
  description: string
  confirmLabel: string
  onConfirm: () => Promise<void>
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const [error, setError] = createSignal("")
  const confirm = useMutation(() => ({
    mutationFn: props.onConfirm,
    onSuccess: () => {
      dialog.close()
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.management.toast.saved.title"),
        description: language.t("settings.management.toast.saved.description"),
      })
    },
    onError: (err) => setError(err instanceof Error ? err.message : String(err)),
  }))

  return (
    <Dialog
      class="wb-dialog"
      variant="danger"
      title={props.title}
      fit
      footer={
        <>
          <Button autofocus variant="secondary" disabled={confirm.isPending} onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="destructive" disabled={confirm.isPending} onClick={() => confirm.mutate()}>
            {props.confirmLabel}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-4 pl-6 pr-2.5 pb-3">
        <div class="flex flex-col gap-1">
          <span class="text-14-regular text-foreground">{props.description}</span>
          <Show when={error()}>
            <span class="text-12-regular text-critical-base">{error()}</span>
          </Show>
        </div>
      </div>
    </Dialog>
  )
}

const SkillDetailDialog: Component<{
  title: string
  name: string
  description: string
  content: string
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),800px)] max-h-[calc(100vh-80px)] overflow-hidden"
      footer={
        <Button variant="secondary" onClick={() => dialog.close()}>
          {language.t("common.close")}
        </Button>
      }
    >
      <div class="flex flex-col gap-4 px-2.5 pb-3 max-h-[calc(100vh-160px)] overflow-y-auto no-scrollbar">
        <TextField
          label={language.t("settings.management.field.name")}
          value={props.name}
          onChange={() => {}}
          readOnly
        />
        <TextField
          label={language.t("settings.skills.field.description")}
          value={props.description}
          onChange={() => {}}
          readOnly
        />
        <TextField
          label={language.t("settings.skills.field.content")}
          multiline
          value={props.content}
          onChange={() => {}}
          readOnly
          class="min-h-64 max-h-[min(50vh,28rem)] overflow-y-auto"
        />
      </div>
    </Dialog>
  )
}

const RuleDetailDialog: Component<{
  title: string
  name: string
  description: string
  trigger: RuleTrigger
  content: string
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const triggerLabel = () =>
    language.t(
      ruleTriggerOptions.find((option) => option.value === props.trigger)?.label ?? "settings.rules.trigger.always",
    )
  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),800px)] max-h-[calc(100vh-80px)] overflow-hidden"
      footer={
        <Button variant="secondary" onClick={() => dialog.close()}>
          {language.t("common.close")}
        </Button>
      }
    >
      <div class="flex flex-col gap-4 px-2.5 pb-3 max-h-[calc(100vh-160px)] overflow-y-auto no-scrollbar">
        <TextField
          label={language.t("settings.management.field.name")}
          value={props.name}
          onChange={() => {}}
          readOnly
        />
        <TextField
          label={language.t("settings.rules.field.description")}
          value={props.description}
          onChange={() => {}}
          readOnly
        />
        <TextField
          label={language.t("settings.rules.field.trigger")}
          value={triggerLabel()}
          onChange={() => {}}
          readOnly
        />
        <TextField
          label={language.t("settings.rules.field.content")}
          multiline
          value={props.content}
          onChange={() => {}}
          readOnly
          class="min-h-64 max-h-[min(50vh,28rem)] overflow-y-auto"
        />
      </div>
    </Dialog>
  )
}

const AgentDetailDialog: Component<{
  title: string
  agent: Agent
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const prompt = () => props.agent.prompt || language.t("settings.agents.detail.prompt.inherited")
  const modeLabel = () => {
    if (props.agent.mode === "primary") return language.t("settings.management.tag.primary")
    if (props.agent.mode === "subagent") return language.t("settings.management.tag.subagent")
    return language.t("settings.management.tag.all")
  }

  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),800px)] max-h-[calc(100vh-80px)] overflow-hidden"
      footer={
        <Button variant="secondary" onClick={() => dialog.close()}>
          {language.t("common.close")}
        </Button>
      }
    >
      <div class="flex flex-col gap-4 px-2.5 pb-3 max-h-[calc(100vh-160px)] overflow-y-auto no-scrollbar">
        <div
          class="flex items-center gap-3 rounded-xl border border-border px-3 py-2.5"
          style={{ background: rowAccentTint(agentColor(props.agent.name), 8) }}
        >
          <img
            src={agentAvatar(props.agent.name, props.agent.options)}
            alt=""
            class="size-10 rounded-xl object-cover"
            style={{ "box-shadow": `0 0 0 1px ${rowAccentTint(agentColor(props.agent.name), 45)}` }}
          />
          <div class="flex min-w-0 flex-1 flex-col gap-1">
            <span class="min-w-0 truncate text-15-medium text-foreground">
              {agentDisplayName(props.agent.name, props.agent.options)}
            </span>
            <div
              class="flex items-center gap-1.5 text-12-regular"
              style={{ color: agentCategoryVisual(props.agent).color }}
            >
              <Icon name={agentCategoryVisual(props.agent).icon} size="small" class="size-3.5" />
              <span>{agentCategoryVisual(props.agent).label}</span>
            </div>
          </div>
        </div>
        <TextField
          label={language.t("settings.agents.detail.technicalId")}
          value={props.agent.name}
          onChange={() => {}}
          readOnly
        />
        <TextField
          label={language.t("settings.skills.field.description")}
          value={agentDescription(props.agent.name, props.agent.description, props.agent.options)}
          onChange={() => {}}
          readOnly
        />
        <TextField label={language.t("settings.agents.field.mode")} value={modeLabel()} onChange={() => {}} readOnly />
        <TextField
          label={language.t("settings.agents.field.prompt")}
          multiline
          value={prompt()}
          onChange={() => {}}
          readOnly
          class="min-h-56 max-h-[min(50vh,28rem)] overflow-y-auto"
        />
        <Show when={!props.agent.prompt}>
          <TextField
            label={language.t("settings.agents.field.promptSource")}
            multiline
            value={language.t("settings.agents.detail.prompt.source")}
            onChange={() => {}}
            readOnly
            class="min-h-24 max-h-[min(32vh,16rem)] overflow-y-auto"
          />
        </Show>
      </div>
    </Dialog>
  )
}

const AgentConfigDialog: Component<{
  title: string
  initialName: string
  initialData: Record<string, unknown>
  lockName?: boolean
  onSave: (name: string, value: Record<string, unknown>) => Promise<void>
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const [name, setName] = createSignal(props.initialName)
  const [description, setDescription] = createSignal(stringField(props.initialData, "description"))
  const [mode, setMode] = createSignal(stringField(props.initialData, "mode") || "primary")
  const [prompt, setPrompt] = createSignal(stringField(props.initialData, "prompt"))

  const save = useMutation(() => ({
    mutationFn: async () => {
      const nextName = name().trim()
      if (!nextName) throw new Error("Name is required")
      await props.onSave(nextName, {
        ...agentEditableData(props.initialData, {
          description: description(),
          mode: mode(),
        }),
        prompt: prompt().trim() || undefined,
      })
    },
    onSuccess: () => {
      dialog.close()
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.management.toast.saved.title"),
        description: language.t("settings.management.toast.saved.description"),
      })
    },
    onError: (err) =>
      showToast({
        title: language.t("common.requestFailed"),
        description: err instanceof Error ? err.message : String(err),
      }),
  }))

  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),800px)] max-h-[calc(100vh-80px)] overflow-hidden"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" form="settings-dialog-form-3" disabled={save.isPending} icon="check">
            {language.t("settings.management.action.save")}
          </Button>
        </>
      }
    >
      <form
        id="settings-dialog-form-3"
        class="flex flex-col gap-4 px-2.5 pb-3 max-h-[calc(100vh-160px)] overflow-y-auto no-scrollbar"
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending) save.mutate()
        }}
      >
        <TextField
          label={language.t("settings.management.field.name")}
          value={name()}
          onChange={setName}
          disabled={props.lockName}
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
        />
        <TextField
          label={language.t("settings.skills.field.description")}
          value={description()}
          onChange={setDescription}
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
        />
        <TextField
          label={language.t("settings.agents.field.mode")}
          value={mode()}
          onChange={setMode}
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
        />
        <TextField
          label={language.t("settings.agents.field.prompt")}
          multiline
          value={prompt()}
          onChange={setPrompt}
          class="min-h-56 max-h-[min(50vh,28rem)] overflow-y-auto"
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
        />
      </form>
    </Dialog>
  )
}

/**
 * AI 员工头像选择。
 *
 * 头像是按种子离线生成的 SVG（不联网、不用图床），所以这里给的就是一批稳定的
 * 候选；「自动」表示继续按名字生成。选中的种子写进员工配置的 `avatar`，
 * 之后列表、团队页、对话里都读同一个字段。
 */
const AvatarPicker: Component<{
  name: string
  seed?: string
  onChange: (seed: string | undefined) => void
}> = (props) => {
  const language = useLanguage()
  const cell = "size-10 shrink-0 overflow-hidden rounded-full border-2 transition-all hover:scale-105"
  return (
    <div class="flex flex-col gap-1.5">
      <span class="text-12-medium text-foreground-subtle">{language.t("settings.agents.field.avatar")}</span>
      <div class="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          class={cell}
          classList={{
            "border-interactive-selected": !props.seed,
            "border-transparent hover:border-border": !!props.seed,
          }}
          title={language.t("settings.agents.field.avatar.auto")}
          aria-label={language.t("settings.agents.field.avatar.auto")}
          onClick={() => props.onChange(undefined)}
        >
          <img src={agentAvatarSrc(props.name)} alt="" draggable={false} class="size-full object-cover" />
        </button>
        <For each={agentAvatarSeeds}>
          {(seed) => (
            <button
              type="button"
              class={cell}
              classList={{
                "border-interactive-selected": props.seed === seed,
                "border-transparent hover:border-border": props.seed !== seed,
              }}
              title={language.t("settings.agents.field.avatar.pick")}
              aria-label={language.t("settings.agents.field.avatar.pick")}
              onClick={() => props.onChange(seed)}
            >
              <img src={agentAvatarSrc(seed)} alt="" draggable={false} class="size-full object-cover" />
            </button>
          )}
        </For>
      </div>
      <span class="text-11-regular text-foreground-subtlest">{language.t("settings.agents.field.avatar.hint")}</span>
    </div>
  )
}

const AgentFileDialog: Component<{
  title: string
  initialName: string
  initialData: Record<string, unknown>
  initialContent: string
  lockName?: boolean
  onSave: (name: string, data: Record<string, unknown>, content: string) => Promise<void>
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const [name, setName] = createSignal(props.initialName)
  const [description, setDescription] = createSignal(stringField(props.initialData, "description"))
  const [mode, setMode] = createSignal(stringField(props.initialData, "mode") || "subagent")
  const [avatar, setAvatar] = createSignal(stringField(props.initialData, "avatar") || undefined)
  const [content, setContent] = createSignal(props.initialContent)
  const [error, setError] = createSignal("")

  const save = useMutation(() => ({
    mutationFn: async () => {
      const nextName = name().trim()
      if (!nextName) throw new Error("Name is required")
      if (!content().trim()) throw new Error("Prompt is required")
      await props.onSave(
        nextName,
        agentEditableData(props.initialData, {
          description: description(),
          mode: mode(),
          avatar: avatar() ?? null,
        }),
        content(),
      )
    },
    onSuccess: () => {
      dialog.close()
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.management.toast.saved.title"),
        description: language.t("settings.management.toast.saved.description"),
      })
    },
    onError: (err) => setError(err instanceof Error ? err.message : String(err)),
  }))

  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),800px)] max-h-[calc(100vh-80px)] overflow-hidden"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" form="settings-dialog-form-4" disabled={save.isPending} icon="check">
            {language.t("settings.management.action.save")}
          </Button>
        </>
      }
    >
      <form
        id="settings-dialog-form-4"
        class="flex flex-col gap-4 px-2.5 pb-3 max-h-[calc(100vh-160px)] overflow-y-auto no-scrollbar"
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending) save.mutate()
        }}
      >
        {/* 先给一张「这个人」的身份证：头像 + 名字 + 一句话职责，改字段时实时变。 */}
        <div class="flex items-center gap-3 rounded-xl border border-border bg-surface/60 px-3 py-2.5">
          <img
            src={agentAvatar(name(), { avatar: avatar() })}
            alt=""
            draggable={false}
            class="size-11 shrink-0 rounded-xl object-cover"
          />
          <div class="flex min-w-0 flex-1 flex-col">
            <span class="truncate text-14-medium text-foreground">
              {name().trim() || language.t("settings.management.field.name")}
            </span>
            <span class="truncate text-12-regular text-foreground-subtle">
              {description().trim() || language.t("settings.skills.field.description")}
            </span>
          </div>
        </div>
        <TextField
          label={language.t("settings.management.field.name")}
          value={name()}
          onChange={setName}
          disabled={props.lockName}
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
        />
        <TextField
          label={language.t("settings.skills.field.description")}
          value={description()}
          onChange={setDescription}
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
          error={error()}
        />
        <AvatarPicker name={name()} seed={avatar()} onChange={setAvatar} />
        <TextField
          label={language.t("settings.agents.field.mode")}
          value={mode()}
          onChange={setMode}
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
        />
        <TextField
          label={language.t("settings.agents.field.prompt")}
          multiline
          value={content()}
          onChange={setContent}
          class="min-h-48 max-h-[min(50vh,28rem)] overflow-y-auto"
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
        />
      </form>
    </Dialog>
  )
}

const SkillFileDialog: Component<{
  title: string
  initialName: string
  initialDescription: string
  initialContent: string
  lockName?: boolean
  onSave: (name: string, description: string, content: string) => Promise<void>
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const [name, setName] = createSignal(props.initialName)
  const [description, setDescription] = createSignal(props.initialDescription)
  const [content, setContent] = createSignal(props.initialContent)
  const [error, setError] = createSignal("")

  const save = useMutation(() => ({
    mutationFn: async () => {
      const nextName = name().trim()
      if (!nextName) throw new Error("Name is required")
      if (!content().trim()) throw new Error("Content is required")
      await props.onSave(nextName, description().trim(), content())
    },
    onSuccess: () => {
      dialog.close()
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.management.toast.saved.title"),
        description: language.t("settings.management.toast.saved.description"),
      })
    },
    onError: (err) => setError(err instanceof Error ? err.message : String(err)),
  }))

  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),800px)] max-h-[calc(100vh-80px)] overflow-hidden"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" form="settings-dialog-form-5" disabled={save.isPending} icon="check">
            {language.t("settings.management.action.save")}
          </Button>
        </>
      }
    >
      <form
        id="settings-dialog-form-5"
        class="flex flex-col gap-4 px-2.5 pb-3 max-h-[calc(100vh-160px)] overflow-y-auto no-scrollbar"
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending) save.mutate()
        }}
      >
        <TextField
          label={language.t("settings.management.field.name")}
          value={name()}
          onChange={setName}
          disabled={props.lockName}
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
          error={error()}
        />
        <TextField
          label={language.t("settings.skills.field.description")}
          value={description()}
          onChange={setDescription}
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
        />
        <TextField
          label={language.t("settings.skills.field.content")}
          multiline
          value={content()}
          onChange={setContent}
          class="min-h-56 max-h-[min(50vh,28rem)] overflow-y-auto"
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
        />
      </form>
    </Dialog>
  )
}

const RuleFileDialog: Component<{
  title: string
  initialName: string
  initialDescription: string
  initialTrigger: RuleTrigger
  initialContent: string
  lockName?: boolean
  onSave: (name: string, description: string, trigger: RuleTrigger, content: string) => Promise<void>
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const [name, setName] = createSignal(props.initialName)
  const [description, setDescription] = createSignal(props.initialDescription)
  const [trigger, setTrigger] = createSignal<RuleTrigger>(props.initialTrigger)
  const [content, setContent] = createSignal(props.initialContent)
  const [error, setError] = createSignal("")
  const options = () =>
    ruleTriggerOptions.map((option) => ({
      ...option,
      labelText: language.t(option.label),
      descriptionText: language.t(option.description),
    }))

  const save = useMutation(() => ({
    mutationFn: async () => {
      const nextName = name().trim()
      if (!nextName) throw new Error("Name is required")
      if (!content().trim()) throw new Error("Content is required")
      await props.onSave(nextName, description().trim(), trigger(), content())
    },
    onSuccess: () => {
      dialog.close()
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.management.toast.saved.title"),
        description: language.t("settings.management.toast.saved.description"),
      })
    },
    onError: (err) => setError(err instanceof Error ? err.message : String(err)),
  }))

  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),800px)] max-h-[calc(100vh-80px)] overflow-hidden"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" form="settings-dialog-form-6" disabled={save.isPending} icon="check">
            {language.t("settings.management.action.save")}
          </Button>
        </>
      }
    >
      <form
        id="settings-dialog-form-6"
        class="flex flex-col gap-4 px-2.5 pb-3 max-h-[calc(100vh-160px)] overflow-y-auto no-scrollbar"
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending) save.mutate()
        }}
      >
        <TextField
          label={language.t("settings.management.field.name")}
          value={name()}
          onChange={setName}
          disabled={props.lockName}
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
          error={error()}
        />
        <TextField
          label={language.t("settings.rules.field.description")}
          value={description()}
          onChange={setDescription}
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
        />
        <div class="flex flex-col gap-1.5">
          <label class="text-sm font-medium text-foreground">{language.t("settings.rules.field.trigger")}</label>
          <Select
            options={options()}
            current={options().find((option) => option.value === trigger())}
            value={(option) => option.value}
            label={(option) => option.labelText}
            onSelect={(option) => option && setTrigger(option.value)}
            variant="secondary"
            triggerVariant="settings"
          />
          <p class="text-xs text-foreground-subtle">
            {options().find((option) => option.value === trigger())?.descriptionText}
          </p>
        </div>
        <TextField
          label={language.t("settings.rules.field.content")}
          multiline
          value={content()}
          onChange={setContent}
          class="min-h-56 max-h-[min(50vh,28rem)] overflow-y-auto"
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
        />
      </form>
    </Dialog>
  )
}

const ProjectInstructionDetailDialog: Component<{
  title: string
  file: ProjectInstructionFile
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),800px)] max-h-[calc(100vh-80px)] overflow-hidden"
      footer={
        <Button variant="secondary" onClick={() => dialog.close()}>
          {language.t("common.close")}
        </Button>
      }
    >
      <div class="flex flex-col gap-4 px-2.5 pb-3 max-h-[calc(100vh-160px)] overflow-y-auto no-scrollbar">
        <TextField
          label={language.t("settings.projectInstruction.field.path")}
          value={props.file.location}
          onChange={() => {}}
          readOnly
        />
        <TextField
          label={language.t("settings.projectInstruction.field.content")}
          multiline
          value={props.file.content}
          onChange={() => {}}
          readOnly
          class="min-h-64 max-h-[min(50vh,28rem)] overflow-y-auto"
        />
      </div>
    </Dialog>
  )
}

const ProjectInstructionDialog: Component<{
  title: string
  initialContent: string
  onSave: (content: string) => Promise<void>
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const [content, setContent] = createSignal(props.initialContent)
  const [error, setError] = createSignal("")

  const save = useMutation(() => ({
    mutationFn: async () => {
      if (!content().trim()) throw new Error(language.t("settings.projectInstruction.error.contentRequired"))
      await props.onSave(content())
    },
    onSuccess: () => {
      dialog.close()
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.management.toast.saved.title"),
        description: language.t("settings.management.toast.saved.description"),
      })
    },
    onError: (err) => setError(err instanceof Error ? err.message : String(err)),
  }))

  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),800px)] max-h-[calc(100vh-80px)] overflow-hidden"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" form="settings-dialog-form-7" disabled={save.isPending} icon="check">
            {language.t("settings.management.action.save")}
          </Button>
        </>
      }
    >
      <form
        id="settings-dialog-form-7"
        class="flex flex-col gap-4 px-2.5 pb-3 max-h-[calc(100vh-160px)] overflow-y-auto no-scrollbar"
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending) save.mutate()
        }}
      >
        <TextField
          label={language.t("settings.projectInstruction.field.content")}
          multiline
          value={content()}
          onChange={setContent}
          class="min-h-72 max-h-[min(58vh,34rem)] overflow-y-auto"
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
          error={error()}
        />
      </form>
    </Dialog>
  )
}

const ProjectInstructionGenerateDialog: Component<{
  title: string
  models: Array<{ providerID: string; modelID: string; label: string }>
  initialModel?: { providerID: string; modelID: string }
  onGenerate: (
    comment: string,
    model: { providerID: string; modelID: string },
    onProgress: (item: ProjectInstructionGenerateProgress) => void,
  ) => Promise<void>
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const [comment, setComment] = createSignal("")
  const [model, setModel] = createSignal(props.initialModel)
  const [error, setError] = createSignal("")
  const [elapsed, setElapsed] = createSignal(0)
  const [progress, setProgress] = createSignal<ProjectInstructionGenerateProgress[]>([])
  const options = () => props.models
  const current = () =>
    options().find((item) => item.providerID === model()?.providerID && item.modelID === model()?.modelID)
  const answer = () =>
    progress()
      .slice()
      .reverse()
      .find((item) => item.answer)?.answer ?? ""
  const written = () =>
    progress()
      .slice()
      .reverse()
      .find((item) => item.content)?.content ?? ""
  const preview = () => answer() || written() || language.t("settings.projectInstruction.generating.preview.empty")
  const pushProgress = (item: ProjectInstructionGenerateProgress) => setProgress((items) => [...items, item])

  const generate = useMutation(() => ({
    mutationFn: async () => {
      const selected = model()
      if (!selected) throw new Error(language.t("settings.projectInstruction.error.modelRequired"))
      setProgress([])
      await props.onGenerate(comment().trim(), selected, pushProgress)
    },
    onSuccess: () => {
      dialog.close()
    },
    onError: (err) => {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      showToast({ title: language.t("common.requestFailed"), description: message })
    },
  }))

  createEffect(() => {
    if (!generate.isPending) {
      setElapsed(0)
      return
    }
    const startedAt = Date.now()
    const interval = window.setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000)
    onCleanup(() => window.clearInterval(interval))
  })

  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),980px)]"
      footer={
        <>
          <Button type="button" variant="secondary" disabled={generate.isPending} onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="settings-project-instruction-form"
            disabled={generate.isPending}
            icon={generate.isPending ? undefined : "checklist"}
          >
            <Show when={generate.isPending} fallback={language.t("settings.projectInstruction.action.generate")}>
              <span class="size-4 rounded-full border-2 border-current border-t-transparent animate-spin" />
              {language.t("settings.projectInstruction.action.generating")}
            </Show>
          </Button>
        </>
      }
    >
      <form
        id="settings-project-instruction-form"
        class="grid gap-4 px-2.5 pb-3 lg:grid-cols-[minmax(0,1fr)_minmax(300px,0.9fr)]"
        onSubmit={(e) => {
          e.preventDefault()
          if (!generate.isPending) generate.mutate()
        }}
      >
        <div class="flex min-w-0 flex-col gap-4">
          <TextField
            label={language.t("settings.projectInstruction.field.comment")}
            placeholder={language.t("settings.projectInstruction.field.comment.placeholder")}
            multiline
            value={comment()}
            onChange={setComment}
            class="min-h-32 max-h-[min(40vh,18rem)] overflow-y-auto"
            error={error()}
          />
          <div class="flex flex-col gap-1.5">
            <label class="text-sm font-medium text-foreground">
              {language.t("settings.projectInstruction.field.model")}
            </label>
            <Select
              options={options()}
              current={current()}
              value={(option) => `${option.providerID}/${option.modelID}`}
              label={(option) => option.label}
              onSelect={(option) => option && setModel({ providerID: option.providerID, modelID: option.modelID })}
              variant="secondary"
              triggerVariant="settings"
            />
          </div>
          <Show when={generate.isPending}>
            <div class="flex items-start gap-3 rounded-md border border-border bg-surface px-3 py-3">
              <span class="mt-0.5 size-5 shrink-0 rounded-full border-2 border-border-hover border-t-transparent animate-spin" />
              <div class="min-w-0 flex-1 space-y-1">
                <div class="text-13-medium text-foreground">
                  {language.t("settings.projectInstruction.generating.title")}
                </div>
                <div class="text-12-regular text-foreground-subtle">
                  {language.t("settings.projectInstruction.generating.description")}
                </div>
                <div class="text-12-regular text-foreground-subtle" aria-live="polite">
                  {language.t("settings.projectInstruction.generating.elapsed", { seconds: elapsed() })}
                </div>
              </div>
            </div>
          </Show>
        </div>
        <div class="min-w-0 rounded-md border border-border bg-surface/70 p-3">
          <div class="mb-3 flex items-center justify-between gap-2">
            <div class="text-13-medium text-foreground">
              {language.t("settings.projectInstruction.generating.panel.title")}
            </div>
            <div class="text-11-regular text-foreground-subtle">
              {language.t("settings.projectInstruction.generating.panel.status")}
            </div>
          </div>
          <div class="mb-3 flex max-h-32 flex-col gap-2 overflow-y-auto pr-1">
            <Show
              when={progress().length > 0}
              fallback={
                <div class="text-12-regular text-foreground-subtle">
                  {language.t("settings.projectInstruction.generating.panel.idle")}
                </div>
              }
            >
              <For each={progress()}>
                {(item) => (
                  <div class="flex items-start gap-2 text-12-regular">
                    <span
                      classList={{
                        "mt-1 size-1.5 shrink-0 rounded-full": true,
                        "bg-surface-success-base": item.step === "written",
                        "bg-surface-interactive-base animate-pulse": item.step !== "written",
                      }}
                    />
                    <div class="min-w-0">
                      <div class="text-foreground">{item.title}</div>
                      <Show when={item.detail}>
                        <div class="truncate text-foreground-subtle">{item.detail}</div>
                      </Show>
                    </div>
                  </div>
                )}
              </For>
            </Show>
          </div>
          <div class="rounded-md border border-border bg-background/70">
            <div class="border-b border-border px-3 py-2 text-12-medium text-foreground-subtle">
              {language.t("settings.projectInstruction.generating.panel.preview")}
            </div>
            <pre class="max-h-64 min-h-40 overflow-auto whitespace-pre-wrap break-words p-3 text-11-regular leading-5 text-foreground-subtle">
              {preview()}
            </pre>
          </div>
        </div>
      </form>
    </Dialog>
  )
}

const McpEntryDialog: Component<{
  title: string
  initialName: string
  initialValue: Record<string, unknown>
  lockName?: boolean
  onSave: (name: string, value: Record<string, unknown>) => Promise<void>
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const [name, setName] = createSignal(props.initialName)
  const [value, setValue] = createSignal(pretty(props.initialValue))
  const [error, setError] = createSignal("")

  const save = useMutation(() => ({
    mutationFn: async () => {
      const nextName = name().trim()
      if (!nextName) throw new Error("Name is required")
      await props.onSave(nextName, parseMcpConfig(value()))
    },
    onSuccess: () => {
      dialog.close()
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.management.toast.saved.title"),
        description: language.t("settings.management.toast.saved.description"),
      })
    },
    onError: (err) => setError(err instanceof Error ? err.message : String(err)),
  }))

  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),800px)] max-h-[calc(100vh-80px)] overflow-hidden"
      footer={
        <>
          <Button type="button" variant="secondary" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" form="settings-dialog-form-8" disabled={save.isPending} icon="check">
            {language.t("settings.management.action.save")}
          </Button>
        </>
      }
    >
      <form
        id="settings-dialog-form-8"
        class="flex flex-col gap-4 px-2.5 pb-3 max-h-[calc(100vh-160px)] overflow-y-auto no-scrollbar"
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending) save.mutate()
        }}
      >
        <TextField
          label={language.t("settings.management.field.name")}
          value={name()}
          onChange={setName}
          disabled={props.lockName || save.isPending}
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
        />
        <TextField
          label={language.t("settings.management.field.config")}
          multiline
          value={value()}
          onChange={setValue}
          class="font-mono min-h-64 max-h-[min(50vh,30rem)] overflow-y-auto"
          spellcheck={false}
          autocorrect="off"
          autocomplete="off"
          autocapitalize="off"
          error={error()}
          disabled={save.isPending}
        />
      </form>
    </Dialog>
  )
}

function parseMcpConfig(value: string) {
  const config = parseObject(value)
  if (config.type !== "local" && config.type !== "remote") throw new Error("MCP 类型必须是 local 或 remote")
  if (config.type === "local") {
    if (
      !Array.isArray(config.command) ||
      !config.command.every((item) => typeof item === "string") ||
      config.command.length === 0
    ) {
      throw new Error("本地 MCP 配置需要 command，且必须是非空字符串数组")
    }
  }
  if (config.type === "remote" && typeof config.url !== "string") throw new Error("远程 MCP 配置需要 url")
  if (config.enabled !== undefined && typeof config.enabled !== "boolean") throw new Error("MCP enabled 必须是布尔值")
  return config
}

const McpDetailDialog: Component<{
  title: string
  name: string
  status: McpStatus
  config?: Record<string, unknown>
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const config = () => props.config ?? {}
  const command = () => humanValue(config().command)
  const url = () => stringField(config(), "url")
  const enabled = () =>
    config().enabled === undefined ? language.t("settings.management.value.none") : humanValue(config().enabled)
  const error = () =>
    props.status.status === "failed" || props.status.status === "needs_client_registration" ? props.status.error : ""

  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),800px)] max-h-[calc(100vh-80px)] overflow-hidden"
      footer={
        <Button variant="secondary" onClick={() => dialog.close()}>
          {language.t("common.close")}
        </Button>
      }
    >
      <div class="flex flex-col gap-4 px-2.5 pb-3 max-h-[calc(100vh-160px)] overflow-y-auto no-scrollbar">
        <TextField
          label={language.t("settings.management.field.name")}
          value={props.name}
          onChange={() => {}}
          readOnly
        />
        <TextField
          label={language.t("settings.mcp.field.status")}
          value={props.status.status}
          onChange={() => {}}
          readOnly
        />
        <TextField
          label={language.t("settings.mcp.field.type")}
          value={stringField(config(), "type")}
          onChange={() => {}}
          readOnly
        />
        <TextField label={language.t("settings.mcp.field.command")} value={command()} onChange={() => {}} readOnly />
        <TextField label={language.t("settings.mcp.field.url")} value={url()} onChange={() => {}} readOnly />
        <TextField label={language.t("settings.mcp.field.enabled")} value={enabled()} onChange={() => {}} readOnly />
        <Show when={error()}>
          {(value) => (
            <TextField
              label={language.t("settings.mcp.field.error")}
              multiline
              value={value()}
              onChange={() => {}}
              readOnly
              class="min-h-24 max-h-[min(32vh,16rem)] overflow-y-auto"
            />
          )}
        </Show>
      </div>
    </Dialog>
  )
}

const ConfigEditor: Component<{
  title: string
  description: string
  configKey: ConfigKey
  parse: (value: string) => unknown
}> = (props) => {
  const language = useLanguage()
  const globalSync = useGlobalSync()
  const [draft, setDraft] = createSignal(pretty(configValue(globalSync.data.config, props.configKey)))
  const [error, setError] = createSignal("")

  createEffect(() => {
    setDraft(pretty(configValue(globalSync.data.config, props.configKey)))
    setError("")
  })

  const save = useMutation(() => ({
    mutationFn: async () => {
      const next = props.parse(draft())
      setError("")
      await globalSync.updateConfig({ [props.configKey]: next } as Config)
    },
    onSuccess: () => {
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.management.toast.saved.title"),
        description: language.t("settings.management.toast.saved.description"),
      })
    },
    onError: (err) => {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      showToast({ title: language.t("common.requestFailed"), description: message })
    },
  }))

  return (
    <div class="flex flex-col gap-2">
      <SectionTitle title={props.title} description={props.description} />
      <TextField
        multiline
        value={draft()}
        onChange={setDraft}
        spellcheck={false}
        autocorrect="off"
        autocomplete="off"
        autocapitalize="off"
        class="font-mono min-h-48"
        error={error()}
      />
      <div class="flex flex-wrap gap-2">
        <Button variant="secondary" icon="copy" onClick={() => void navigator.clipboard.writeText(draft())}>
          {language.t("settings.management.action.export")}
        </Button>
        <Button
          variant="secondary"
          icon="reset"
          onClick={() => setDraft(pretty(configValue(globalSync.data.config, props.configKey)))}
        >
          {language.t("settings.management.action.reset")}
        </Button>
        <Button disabled={save.isPending} icon="check" onClick={() => save.mutate()}>
          {language.t("settings.management.action.save")}
        </Button>
      </div>
    </div>
  )
}

type AgentDraft = {
  name: string
  description: string
  mode: "primary" | "subagent"
  prompt: string
  /** 用户在预览里挑的头像种子；空表示按名字生成。 */
  avatar?: string
}

const agentModeOptions = [
  { value: "primary" as const, label: "settings.agents.ai.mode.primary" },
  { value: "subagent" as const, label: "settings.agents.ai.mode.subagent" },
]

const parseAgentDraft = (text: string): AgentDraft => {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/, "")
    .trim()
  const start = cleaned.indexOf("{")
  const end = cleaned.lastIndexOf("}")
  if (start === -1 || end === -1) throw new Error("AI did not return a JSON object")
  const value = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>
  const name = typeof value.name === "string" ? value.name.trim() : ""
  const description = typeof value.description === "string" ? value.description.trim() : ""
  const prompt = typeof value.prompt === "string" ? value.prompt.trim() : ""
  if (!name || !prompt) throw new Error("AI response is missing name or prompt")
  const mode = value.mode === "subagent" ? "subagent" : "primary"
  return { name, description, mode, prompt }
}

const AgentGenerateDialog: Component<{
  title: string
  models: Array<{ providerID: string; modelID: string; label: string }>
  initialModel?: { providerID: string; modelID: string }
  onGenerate: (
    input: { description: string; mode: "primary" | "subagent" },
    model: { providerID: string; modelID: string },
  ) => Promise<AgentDraft>
  onCreate: (draft: AgentDraft) => Promise<void>
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const [description, setDescription] = createSignal("")
  const [mode, setMode] = createSignal<"primary" | "subagent">("subagent")
  const [model, setModel] = createSignal(props.initialModel)
  const [draft, setDraft] = createSignal<AgentDraft>()
  const [avatar, setAvatar] = createSignal<string>()
  const [error, setError] = createSignal("")
  const options = () => props.models
  const currentModel = () =>
    options().find((item) => item.providerID === model()?.providerID && item.modelID === model()?.modelID)
  const currentMode = () => agentModeOptions.find((item) => item.value === mode())

  const generate = useMutation(() => ({
    mutationFn: async () => {
      const selected = model()
      if (!selected) throw new Error(language.t("settings.agents.ai.error.model"))
      if (!description().trim()) throw new Error(language.t("settings.agents.ai.error.description"))
      const result = await props.onGenerate({ description: description().trim(), mode: mode() }, selected)
      setDraft({ ...result, mode: mode() })
      return result
    },
    onError: (err) => {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      showToast({ title: language.t("common.requestFailed"), description: message })
    },
  }))

  const create = useMutation(() => ({
    mutationFn: async (value: AgentDraft) => props.onCreate({ ...value, avatar: avatar() }),
    onSuccess: () => dialog.close(),
    onError: (err) => {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      showToast({ title: language.t("common.requestFailed"), description: message })
    },
  }))

  return (
    <Dialog
      title={props.title}
      transition
      class="wb-dialog w-[min(calc(100vw-40px),880px)]"
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            disabled={generate.isPending || create.isPending}
            onClick={() => dialog.close()}
          >
            {language.t("common.cancel")}
          </Button>
          <Show
            when={draft()}
            fallback={
              <Button variant="primary" type="submit" form="settings-agent-generate-form" disabled={generate.isPending}>
                <Show when={generate.isPending} fallback={language.t("settings.agents.ai.generate")}>
                  <span class="size-4 rounded-full border-2 border-current border-t-transparent animate-spin" />
                  {language.t("settings.agents.ai.generating")}
                </Show>
              </Button>
            }
          >
            <Button variant="primary" type="submit" form="settings-agent-generate-form" disabled={create.isPending}>
              {create.isPending ? language.t("common.saving") : language.t("settings.agents.ai.create")}
            </Button>
          </Show>
        </>
      }
    >
      <form
        id="settings-agent-generate-form"
        class="flex max-h-[calc(100vh-160px)] flex-col gap-4 overflow-y-auto px-2.5 pb-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (draft() && !create.isPending) create.mutate(draft()!)
          else if (!generate.isPending) generate.mutate()
        }}
      >
        <div class="flex flex-col gap-4 rounded-xl border border-border bg-surface/40 p-4">
          <p class="text-12-regular leading-5 text-foreground-subtle">{language.t("settings.agents.ai.hint")}</p>
          <TextField
            label={language.t("settings.agents.ai.field.description")}
            placeholder={language.t("settings.agents.ai.field.description.placeholder")}
            multiline
            value={description()}
            onChange={(value) => {
              setDescription(value)
              setDraft(undefined)
              setError("")
            }}
            class="min-h-32 max-h-[min(40vh,18rem)] overflow-y-auto"
            error={error()}
          />
          <div class="grid gap-4 sm:grid-cols-2">
            <div class="flex flex-col gap-1.5">
              <label class="text-12-medium text-foreground-subtle">{language.t("settings.agents.field.mode")}</label>
              <Select
                options={agentModeOptions.map((item) => ({ ...item, label: language.t(item.label as never) }))}
                current={
                  currentMode() ? { ...currentMode()!, label: language.t(currentMode()!.label as never) } : undefined
                }
                value={(item) => item.value}
                label={(item) => item.label}
                onSelect={(item) => item && setMode(item.value)}
                variant="secondary"
                triggerVariant="settings"
              />
            </div>
            <div class="flex flex-col gap-1.5">
              <label class="text-12-medium text-foreground-subtle">
                {language.t("settings.agents.ai.field.model")}
              </label>
              <Select
                options={options()}
                current={currentModel()}
                value={(option) => `${option.providerID}/${option.modelID}`}
                label={(option) => option.label}
                onSelect={(option) => option && setModel({ providerID: option.providerID, modelID: option.modelID })}
                variant="secondary"
                triggerVariant="settings"
              />
            </div>
          </div>
        </div>

        <Show when={draft()}>
          {(value) => (
            <div class="flex flex-col gap-4 rounded-xl border border-border bg-surface/60 p-4">
              {/* 预览先给结果一张「身份证」：改名字/描述/头像，这里立刻跟着变。 */}
              <div class="flex items-center gap-3">
                <img
                  src={agentAvatar(value().name, { avatar: avatar() })}
                  alt=""
                  draggable={false}
                  class="size-11 shrink-0 rounded-xl object-cover"
                />
                <div class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate text-14-medium text-foreground">
                    {value().name.trim() || language.t("settings.management.field.name")}
                  </span>
                  <span class="truncate text-12-regular text-foreground-subtle">
                    {value().description.trim() || language.t("settings.skills.field.description")}
                  </span>
                </div>
                <span class="shrink-0 text-12-regular text-foreground-subtle">
                  {language.t("settings.agents.ai.preview")}
                </span>
              </div>
              <TextField
                label={language.t("settings.management.field.name")}
                value={value().name}
                onChange={(name) => setDraft({ ...value(), name })}
              />
              <TextField
                label={language.t("settings.skills.field.description")}
                value={value().description}
                onChange={(description) => setDraft({ ...value(), description })}
              />
              <AvatarPicker name={value().name} seed={avatar()} onChange={setAvatar} />
              <TextField
                label={language.t("settings.agents.field.prompt")}
                multiline
                value={value().prompt}
                onChange={(prompt) => setDraft({ ...value(), prompt })}
                class="min-h-40 max-h-[min(44vh,22rem)] overflow-y-auto"
              />
            </div>
          )}
        </Show>
      </form>
    </Dialog>
  )
}

// 设置面板挂在 layout 层，**没有** Session 的 SDKProvider / LocalProvider；
// 这里只能依赖全局上下文（GlobalSDK / GlobalSync / Models），目录由调用方传入。
export const SettingsAgents: Component<{ directory?: string }> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const globalSDK = useGlobalSDK()
  const globalSync = useGlobalSync()
  const models = useModels()
  const queryClient = useQueryClient()
  const [categoryFilter, setCategoryFilter] = createSignal("all")
  const [sourceFilter, setSourceFilter] = createSignal<SourceFilter>("all")
  const [modeFilter, setModeFilter] = createSignal<ModeFilter>("all")
  const [agentSearch, setAgentSearch] = createSignal("")
  const [agentLayout, setAgentLayout] = createSignal<"grid" | "list">("grid")
  const [agentDisplayLimit, setAgentDisplayLimit] = createSignal(60)
  const [exportingRoster, setExportingRoster] = createSignal(false)

  const exportRuntimeRoster = () => {
    if (exportingRoster()) return
    setExportingRoster(true)
    const client = globalSDK.createClient({ directory: props.directory, throwOnError: true })
    const rosterRequest = Promise.allSettled([
      client.app.agents(),
      client.settings.agent.list(),
      client.settings.organization.roster(),
    ] as const)
    void rosterRequest
      .then(([agentsResult, filesResult, organizationResult]) => {
        if (agentsResult.status === "rejected") throw agentsResult.reason
        const agents = agentsResult.value.data ?? []
        const files = filesResult.status === "fulfilled" ? (filesResult.value.data ?? []) : []
        const organization = organizationResult.status === "fulfilled" ? organizationResult.value.data : undefined
        const organizationRows = new Map(organization?.rows.map((row) => [row.id, row]) ?? [])
        const agentIDs = new Set(agents.map((agent) => `agent:${agent.name}`))
        const payload = {
          format: "novaway-runtime-agent-roster-v1",
          exportedAt: new Date().toISOString(),
          runtimeTotal: agents.length,
          settingsFilesRead: filesResult.status === "fulfilled" ? "ok" : "unavailable",
          settingsFileTotal: files.length,
          settingsFileOnly: files
            .filter((file) => !agents.some((agent) => agent.name === file.name))
            .map((file) => ({
              id: `agent:${file.name}`,
              name:
                (typeof file.data.displayName === "string" && file.data.displayName) ||
                (typeof file.data.display_name === "string" && file.data.display_name) ||
                file.name,
            })),
          organizationRevision: organization?.revision,
          organizationRosterVersion: organization?.rosterVersion,
          organizationRead: organization ? "ok" : "unavailable",
          organizationOnly:
            organization?.rows
              .filter((row) => !agentIDs.has(row.id))
              .map((row) => ({
                id: row.id,
                name: row.name,
                source: row.source,
                platform: row.platform,
                assignment: row.assignment,
              })) ?? null,
          agents: agents.map((agent) => {
            const options = agent.options ?? {}
            const organizationRow = organizationRows.get(`agent:${agent.name}`)
            const displayName =
              typeof options.displayName === "string"
                ? options.displayName
                : typeof options.display_name === "string"
                  ? options.display_name
                  : undefined
            return {
              id: `agent:${agent.name}`,
              name: agent.name,
              ...(displayName ? { displayName } : {}),
              mode: agent.mode,
              native: agent.native === true,
              hidden: agent.hidden === true,
              ...(typeof options.category === "string" ? { category: options.category } : {}),
              ...(typeof options.agencyCategory === "string" ? { agencyCategory: options.agencyCategory } : {}),
              ...(typeof options.agencyPath === "string" ? { agencyPath: options.agencyPath } : {}),
              ...(organizationRow
                ? { source: organizationRow.source, assignment: organizationRow.assignment }
                : { source: null, assignment: null }),
            }
          }),
        }
        const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }))
        const anchor = document.createElement("a")
        anchor.href = url
        anchor.download = "novaway-runtime-agent-roster.json"
        anchor.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
        showToast({
          variant: "success",
          icon: "circle-check",
          title: language.t("settings.agents.roster.exported"),
          description: language.t("settings.agents.roster.exported.description", { count: agents.length }),
        })
      })
      .catch(() =>
        showToast({
          variant: "error",
          icon: "circle-x",
          title: language.t("settings.agents.roster.exportFailed"),
        }),
      )
      .finally(() => setExportingRoster(false))
  }
  const changeAgentLayout = (layout: "grid" | "list") => {
    setAgentLayout(layout)
    try {
      globalThis.localStorage?.setItem("novaway.settings.agents.layout", layout)
    } catch {
      // 某些受限 WebView 禁止访问 localStorage，布局切换仍然正常工作。
    }
  }

  onMount(() => {
    try {
      const saved = globalThis.localStorage?.getItem("novaway.settings.agents.layout")
      if (saved === "grid" || saved === "list") setAgentLayout(saved)
    } catch {
      // 使用默认网格布局。
    }
  })

  const agents = useQuery(() => ({
    queryKey: ["settings", "agents"],
    queryFn: () => globalSDK.client.app.agents().then((x) => x.data ?? []),
    ...settingsQueryOptions,
  }))
  const files = useQuery(() => ({
    queryKey: ["settings", "agent-files"],
    queryFn: () => globalSDK.client.settings.agent.list().then((x) => x.data ?? []),
    ...settingsQueryOptions,
  }))
  const skills = useQuery(() => ({
    queryKey: ["settings", "skill-files"],
    queryFn: () => globalSDK.client.settings.skill.list().then((x) => x.data ?? []),
    ...settingsQueryOptions,
  }))

  const list = createMemo(() => {
    const runtime = agents.data ?? []
    const runtimeNames = new Set(runtime.map((agent) => agent.name))
    const imported = (files.data ?? []).filter((file) => !runtimeNames.has(file.name)).map(agentFromFile)
    return [...runtime, ...imported].sort((a, b) => a.name.localeCompare(b.name))
  })
  const configured = createMemo(() => configRecord(globalSync.data.config, "agent"))
  const sourceAgents = createMemo(() =>
    list().filter((agent) => matchesSourceFilter(sourceFilter(), agent.native === true)),
  )
  const categoryAgents = createMemo(() => list().filter((agent) => matchesAgentCategory(agent, categoryFilter())))
  const visibleAgents = createMemo(() => {
    const query = agentSearch().trim().toLowerCase()
    return sourceAgents()
      .filter((agent) => matchesAgentCategory(agent, categoryFilter()))
      .filter((agent) => matchesModeFilter(agent, modeFilter()))
      .filter((agent) => {
        if (!query) return true
        return [
          agent.name,
          agentDisplayName(agent.name, agent.options),
          agent.description ?? "",
          agent.options?.category ?? "",
        ]
          .join(" ")
          .toLowerCase()
          .includes(query)
      })
  })
  const renderedAgents = createMemo(() => visibleAgents().slice(0, agentDisplayLimit()))
  const hasMoreAgents = createMemo(() => renderedAgents().length < visibleAgents().length)

  createEffect(() => {
    visibleAgents()
    setAgentDisplayLimit(60)
  })
  const agentByName = createMemo(() => new Map(list().map((item) => [item.name, item])))
  const fileByName = createMemo(
    () => new Map((files.data ?? []).map((item: SettingsAgentListResponse[number]) => [item.name, item])),
  )
  const skillList = createMemo(() => (skills.data ?? []).slice().sort((a, b) => a.name.localeCompare(b.name)))
  const builtInSkillNames = createMemo(() =>
    skillList()
      .filter((skill) => skill.builtIn)
      .map((skill) => skill.name),
  )
  const customSkills = createMemo(() => skillList().filter((skill) => !skill.builtIn))
  const skillByName = createMemo(() => new Map(skillList().map((skill) => [skill.name, skill])))
  const configuredNames = createMemo(() => new Set(Object.keys(configured())))
  const loading = createMemo(() => agents.isLoading || files.isLoading || skills.isLoading)
  const categoryTabs = createMemo(() => {
    const counts = new Map<string, { label: string; count: number }>()
    for (const agent of sourceAgents()) {
      const category = agentCategory(agent)
      const current = counts.get(category.value)
      counts.set(category.value, {
        label: current?.label ?? category.label,
        count: (current?.count ?? 0) + 1,
      })
    }
    const categoryOrder = ["核心", "办公模式"]
    return [
      { value: allCategoryFilter, label: language.t("settings.filters.all"), count: sourceAgents().length },
      ...Array.from(counts.entries())
        .map(([value, item]) => ({ value, label: item.label, count: item.count }))
        .sort((a, b) => {
          const aIndex = categoryOrder.indexOf(a.label)
          const bIndex = categoryOrder.indexOf(b.label)
          if (aIndex !== -1 && bIndex !== -1) return aIndex - bIndex
          if (aIndex !== -1) return -1
          if (bIndex !== -1) return 1
          return a.label.localeCompare(b.label)
        }),
    ]
  })
  const sourceCounts = createMemo(
    () =>
      Object.fromEntries(
        sourceFilters.map((filter) => [
          filter.value,
          categoryAgents().filter((agent) => matchesSourceFilter(filter.value, agent.native === true)).length,
        ]),
      ) as Record<SourceFilter, number>,
  )
  const modeCounts = createMemo(
    () =>
      Object.fromEntries(
        modeFilters.map((filter) => [
          filter.value,
          categoryAgents()
            .filter((agent) => matchesSourceFilter(sourceFilter(), agent.native === true))
            .filter((agent) => matchesModeFilter(agent, filter.value as ModeFilter)).length,
        ]),
      ) as Record<ModeFilter, number>,
  )

  createEffect(() => {
    if (categoryFilter() === allCategoryFilter) return
    if (categoryTabs().some((tab) => tab.value === categoryFilter())) return
    setCategoryFilter(allCategoryFilter)
  })

  const reloadAgents = async (deletedName?: string) => {
    const [nextAgents, nextFiles] = await Promise.all([
      globalSDK.client.app.agents().then((x) => x.data ?? []),
      globalSDK.client.settings.agent.list().then((x) => x.data ?? []),
    ])
    queryClient.setQueryData(
      ["settings", "agents"],
      deletedName ? nextAgents.filter((item) => item.name !== deletedName) : nextAgents,
    )
    queryClient.setQueryData(
      ["settings", "agent-files"],
      deletedName ? nextFiles.filter((item) => item.name !== deletedName) : nextFiles,
    )
  }

  const saveAgentFile = async (name: string, data: Record<string, unknown>, content: string) => {
    await globalSDK.client.settings.agent.save({ name, data, content })
    await reloadAgents()
  }

  const deleteAgentFile = async (name: string) => {
    await globalSDK.client.settings.agent.delete({ name })
    queryClient.setQueryData(["settings", "agents"], (current: Agent[] | undefined) =>
      (current ?? []).filter((item) => item.name !== name),
    )
    queryClient.setQueryData(["settings", "agent-files"], (current: SettingsAgentListResponse | undefined) =>
      (current ?? []).filter((item) => item.name !== name),
    )
    await reloadAgents(name)
  }

  const exportAgentFile = (file: SettingsAgentListResponse[number]) =>
    void navigator.clipboard.writeText(pretty({ name: file.name, data: file.data, content: file.content }))

  const importAgent = () => {
    dialog.show(() => (
      <SourceImportDialog
        title={language.t("settings.agents.action.import")}
        extensions={["md"]}
        placeholder={language.t("settings.agents.import.placeholder")}
        onImport={async (input) => {
          const result = await globalSDK.client.settings.agent.import(input).then((x) => x.data ?? {})
          setSourceFilter("custom")
          await reloadAgents()
          return result
        }}
      />
    ))
  }

  const updateAgent = async (name: string, value: Record<string, unknown>) => {
    await globalSync.updateConfig({ agent: { ...configured(), [name]: value } } as Config)
    await agents.refetch()
  }

  const deleteAgent = (name: string) => {
    const next = { ...configured(), [name]: undefined }
    return ignoreResult(globalSync.updateConfig({ agent: next } as Config))
  }

  const addAgent = () => {
    dialog.show(() => (
      <AgentFileDialog
        title={language.t("settings.agents.action.add")}
        initialName={nextName(configured(), "custom-agent")}
        initialData={{
          description: "Describe when this agent should be used",
          mode: "subagent",
          permission: {},
        }}
        initialContent="Write the agent system prompt here."
        onSave={saveAgentFile}
      />
    ))
  }

  const editAgent = (name: string) => {
    const file = fileByName().get(name)
    if (file?.editable) {
      dialog.show(() => (
        <AgentFileDialog
          title={language.t("settings.agents.action.edit")}
          initialName={name}
          initialData={file.data}
          initialContent={file.content}
          lockName
          onSave={saveAgentFile}
        />
      ))
      return
    }

    dialog.show(() => (
      <AgentConfigDialog
        title={language.t("settings.agents.action.edit")}
        initialName={name}
        initialData={
          (configured()[name] as Record<string, unknown> | undefined) ??
          (agentByName().get(name) ? agentConfigFromRuntime(agentByName().get(name)!) : {})
        }
        lockName
        onSave={updateAgent}
      />
    ))
  }

  const removeAgent = (name: string) => {
    const file = fileByName().get(name)
    if (file?.editable) return deleteAgentFile(name)
    return deleteAgent(name)
  }

  const confirmRemoveAgent = (agent: Agent) => {
    dialog.show(() => (
      <ConfirmActionDialog
        title={language.t("settings.management.action.delete")}
        description={`${language.t("settings.management.action.delete")} "${agentDisplayName(agent.name, agent.options)}"?`}
        confirmLabel={language.t("settings.management.action.delete")}
        onConfirm={() => removeAgent(agent.name)}
      />
    ))
  }

  const viewAgent = (agent: Agent) => {
    dialog.show(() => <AgentDetailDialog title={language.t("settings.agents.action.view")} agent={agent} />)
  }

  const configuredAgentData = (agent: Agent): Record<string, unknown> => {
    const value = configured()[agent.name]
    if (isRecord(value)) return value
    return agentConfigFromRuntime(agent)
  }

  const selectedCustomSkills = (agent: Agent) => {
    const rules = agentSkillPermission(configuredAgentData(agent))
    return customSkills()
      .filter((skill) => rules[skill.name] === "allow" || hasSkillPermission(skill.name, agent.permission))
      .map((skill) => skill.name)
  }

  const saveAgentSkills = (agent: Agent, custom: string[]) =>
    updateAgent(agent.name, withAgentSkills(configuredAgentData(agent), builtInSkillNames(), custom))

  const addAgentSkill = (agent: Agent) => {
    const selected = selectedCustomSkills(agent)
    const available = customSkills().filter((skill) => !selected.includes(skill.name))
    dialog.show(() => (
      <SkillSelectDialog
        title={language.t("settings.agents.skills.action.add")}
        skills={available}
        onSelect={(names) => saveAgentSkills(agent, [...selected, ...names])}
      />
    ))
  }

  const removeAgentSkill = (agent: Agent, name: string) =>
    saveAgentSkills(
      agent,
      selectedCustomSkills(agent).filter((item) => item !== name),
    )

  const confirmRemoveAgentSkill = (agent: Agent, name: string) => {
    const data = skillData(skillByName().get(name) ?? { data: {} })
    dialog.show(() => (
      <ConfirmActionDialog
        title={language.t("settings.agents.skills.remove.title")}
        description={language.t("settings.agents.skills.remove.confirm", {
          agent: agentDisplayName(agent.name, agent.options),
          skill: skillDisplayName(name, data),
        })}
        confirmLabel={language.t("settings.agents.skills.remove.button")}
        onConfirm={() => removeAgentSkill(agent, name)}
      />
    ))
  }

  const agentSkills = (agent: Agent) => [
    ...builtInSkillNames()
      .filter((name) => hasSkillPermission(name, agent.permission))
      .map((name) => ({ name, data: skillData(skillByName().get(name) ?? { data: {} }), builtIn: true })),
    ...selectedCustomSkills(agent).map((name) => ({
      name,
      data: skillData(skillByName().get(name) ?? { data: {} }),
      builtIn: false,
    })),
  ]
  const modeLabel = (mode: string) => {
    if (mode === "primary") return language.t("settings.management.tag.primary")
    if (mode === "subagent") return language.t("settings.management.tag.subagent")
    return language.t("settings.management.tag.all")
  }
  const agentTags = (agent: Agent) =>
    [
      agentCategory(agent).label,
      modeLabel(agent.mode),
      agent.native ? language.t("settings.management.tag.builtIn") : language.t("settings.management.tag.custom"),
    ].filter((tag): tag is string => !!tag)

  // AI 创建员工：模型默认跟随当前会话选择；没有会话时退回配置/第一个可用模型。
  const agentModelOptions = () =>
    models
      .list()
      .filter((model) => model.provider?.id && model.id)
      .map((model) => ({
        providerID: model.provider.id,
        modelID: model.id,
        label: `${model.provider.name ?? model.provider.id} / ${model.name}`,
      }))

  const defaultAgentModel = () => {
    // 设置面板拿不到当前会话的 Local 上下文，用最近使用的模型兜底；
    // 再退回配置里的 model、最后才是列表第一个。
    const recent = models.recent.list()[0]
    if (recent && models.find(recent)) return { providerID: recent.providerID, modelID: recent.modelID }
    const configured = globalSync.data.config.model?.split("/")
    if (configured?.[0] && configured[1]) return { providerID: configured[0], modelID: configured[1] }
    const first = agentModelOptions()[0]
    return first ? { providerID: first.providerID, modelID: first.modelID } : undefined
  }

  const generateAgentDraft = async (
    input: { description: string; mode: "primary" | "subagent" },
    model: { providerID: string; modelID: string },
  ): Promise<AgentDraft> => {
    const existing = list().map((agent) => agent.name)
    const response = await globalSDK.client.chat.send({
      directory: props.directory,
      chatPayload: {
        model,
        system: [
          "You are an AI employee designer for a coding agent.",
          "Turn the user's desired behavior into one agent definition.",
          "Return ONLY a JSON object, no markdown fences, no explanation.",
          'Schema: {"name":"kebab-case-name","description":"one sentence for the agent picker","mode":"primary|subagent","prompt":"complete system prompt"}',
          "The name must be short, lowercase ASCII with hyphens.",
          "Write the description and prompt in Simplified Chinese. Preserve the JSON keys, name, and mode values.",
          "The prompt must be self-contained, actionable, and describe role, boundaries, workflow, and output style.",
        ].join("\n"),
        message: [
          `Requested mode: ${input.mode}`,
          "Desired behavior:",
          input.description,
          "",
          `Existing agent names (must not collide): ${existing.join(", ") || "(none)"}`,
        ].join("\n"),
        temperature: 0.4,
      },
    })
    const payload = (response as { data?: { text?: string }; text?: string })?.data ?? response
    const text = (payload as { text?: string })?.text ?? ""
    return parseAgentDraft(text)
  }

  const uniqueAgentName = (value: string) => {
    const base =
      value
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || `agent-${Date.now().toString(36)}`
    const taken = new Set([...list().map((agent) => agent.name), ...Object.keys(configured())])
    let name = base
    let index = 2
    while (taken.has(name) || fileByName().has(name)) {
      name = `${base}-${index++}`
    }
    return name
  }

  const createGeneratedAgent = async (draft: AgentDraft) => {
    const name = uniqueAgentName(draft.name)
    await saveAgentFile(
      name,
      {
        description: draft.description || draft.name,
        mode: draft.mode,
        permission: {},
        // 用户在预览里挑过头像才写进 frontmatter；没挑就继续按名字生成。
        ...(draft.avatar ? { avatar: draft.avatar } : {}),
      },
      draft.prompt,
    )
    setSourceFilter("custom")
    await reloadAgents()
    showToast({
      variant: "success",
      icon: "circle-check",
      title: language.t("settings.agents.ai.toast.title"),
      description: language.t("settings.agents.ai.toast.description", { name }),
    })
  }

  const openGenerateAgent = () => {
    dialog.show(() => (
      <AgentGenerateDialog
        title={language.t("settings.agents.ai.title")}
        models={agentModelOptions()}
        initialModel={defaultAgentModel()}
        onGenerate={generateAgentDraft}
        onCreate={createGeneratedAgent}
      />
    ))
  }

  return (
    <SettingsPage
      icon="server"
      title={language.t("settings.agents.title")}
      description={language.t("settings.agents.description")}
    >
      <div>
        <SectionTitle title={language.t("settings.agents.section.available")} />
        <Toolbar>
          <Button variant="primary" icon="plus-small" onClick={addAgent}>
            {language.t("settings.agents.action.add")}
          </Button>
          <Button variant="secondary" icon="brain" onClick={openGenerateAgent}>
            {language.t("settings.agents.ai.action")}
          </Button>
          <Button variant="secondary" icon="copy" onClick={importAgent}>
            {language.t("settings.management.action.import")}
          </Button>
          <Button variant="secondary" icon="download" onClick={exportRuntimeRoster} disabled={exportingRoster()}>
            {language.t("settings.agents.roster.export")}
          </Button>
        </Toolbar>
        {/*
          原来这里并排三排标签（17 个分类 + 来源 + 模式），宽度一窄就折成好几行，
          再叠上每个 AI 员工下面的一整片技能胶囊，整页看起来非常乱。
          现在压成一行：搜索 + 分类下拉 + 两个紧凑分段，行内只留技能数量。
        */}
        <div class="flex flex-wrap items-center gap-2 pb-3">
          <input
            value={agentSearch()}
            onInput={(event) => setAgentSearch(event.currentTarget.value)}
            placeholder={language.t("settings.agents.search.placeholder" as never)}
            class="h-8 min-w-40 flex-1 rounded-md border border-border bg-background px-2.5 text-13-regular text-foreground outline-none placeholder:text-foreground-subtlest focus:border-border-hover"
          />
          <Select
            options={categoryTabs()}
            current={categoryTabs().find((item) => item.value === categoryFilter())}
            value={(item) => item.value}
            label={(item) => `${item.label} ${item.count}`}
            onSelect={(item) => item && setCategoryFilter(item.value)}
            variant="secondary"
            size="small"
            triggerStyle={{ "min-width": "140px" }}
          />
          <PageTabs
            class="pb-0"
            value={sourceFilter()}
            onChange={(value) => setSourceFilter(value as SourceFilter)}
            items={sourceFilters.map((filter) => ({
              value: filter.value,
              label: language.t(filter.label),
              count: sourceCounts()[filter.value],
            }))}
          />
          <PageTabs
            class="pb-0"
            value={modeFilter()}
            onChange={(value) => setModeFilter(value as ModeFilter)}
            items={modeFilters.map((filter) => ({
              value: filter.value,
              label: language.t(filter.label),
              count: modeCounts()[filter.value],
            }))}
          />
          <div class="ml-auto flex items-center rounded-lg border border-border bg-surface p-0.5">
            <IconButton
              icon="dot-grid"
              size="small"
              variant={agentLayout() === "grid" ? "secondary" : "ghost"}
              aria-label="网格视图"
              aria-pressed={agentLayout() === "grid"}
              title="网格视图"
              onClick={() => changeAgentLayout("grid")}
            />
            <IconButton
              icon="lu-list-checks"
              size="small"
              variant={agentLayout() === "list" ? "secondary" : "ghost"}
              aria-label="列表视图"
              aria-pressed={agentLayout() === "list"}
              title="列表视图"
              onClick={() => changeAgentLayout("list")}
            />
          </div>
        </div>
        <div
          class={
            agentLayout() === "grid"
              ? "grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3"
              : "flex flex-col overflow-hidden rounded-2xl border border-border bg-background"
          }
        >
          <Show when={!loading()} fallback={<AgentDirectoryLoading />}>
            <Show
              when={safeArray(visibleAgents()).length > 0}
              fallback={<EmptyState icon="brain" message={language.t("settings.agents.empty")} />}
            >
              <For each={renderedAgents()}>
                {(agent: Agent) => (
                  <RuntimeRow
                    icon="brain"
                    variant={agentLayout() === "grid" ? "card" : "row"}
                    category={agentCategoryVisual(agent)}
                    avatar={agentAvatar(agent.name, agent.options)}
                    title={agentDisplayName(agent.name, agent.options)}
                    description={agentDescription(agent.name, agent.description, agent.options)}
                    tags={agentTags(agent)}
                    footer={
                      <AgentSkillList
                        skills={agentSkills(agent)}
                        onAdd={() => addAgentSkill(agent)}
                        onRemove={(name) => confirmRemoveAgentSkill(agent, name)}
                      />
                    }
                    actions={
                      <>
                        <Show
                          when={!agent.native}
                          fallback={
                            <IconButton
                              icon="eye"
                              variant="ghost"
                              onClick={() => viewAgent(agent)}
                              aria-label={language.t("settings.management.action.view")}
                            />
                          }
                        >
                          <IconButton
                            icon="edit"
                            variant="ghost"
                            onClick={() => editAgent(agent.name)}
                            aria-label={language.t("settings.management.action.edit")}
                          />
                          <Show when={fileByName().get(agent.name)}>
                            {(file) => (
                              <IconButton
                                icon="copy"
                                variant="ghost"
                                onClick={() => exportAgentFile(file())}
                                aria-label={language.t("settings.management.action.export")}
                              />
                            )}
                          </Show>
                          <IconButton
                            icon="trash"
                            variant="ghost"
                            disabled={!configuredNames().has(agent.name) && !fileByName().get(agent.name)?.editable}
                            onClick={() => confirmRemoveAgent(agent)}
                            aria-label={language.t("settings.management.action.delete")}
                          />
                        </Show>
                      </>
                    }
                  />
                )}
              </For>
              <Show when={hasMoreAgents()}>
                <Button
                  variant="secondary"
                  class="col-span-full mx-auto mt-1"
                  onClick={() => setAgentDisplayLimit((limit) => limit + 60)}
                >
                  {language.t("settings.agents.loadMore", {
                    shown: renderedAgents().length,
                    total: visibleAgents().length,
                  })}
                </Button>
              </Show>
            </Show>
          </Show>
        </div>
      </div>
    </SettingsPage>
  )
}

export const SettingsSkills: Component = () => {
  const dialog = useDialog()
  const language = useLanguage()
  const globalSDK = useGlobalSDK()
  const globalSync = useGlobalSync()
  const queryClient = useQueryClient()
  const [modeGroup, setModeGroup] = createSignal<ModeGroup>("all")
  const [sourceFilter, setSourceFilter] = createSignal<SourceFilter>("all")
  const skillBudget = createMemo(() => {
    const value = globalSync.data.config.skills?.listing_budget_fraction
    return typeof value === "number" ? value : undefined
  })

  const files = useQuery(() => ({
    queryKey: ["settings", "skill-files"],
    queryFn: () => globalSDK.client.settings.skill.list().then((x) => x.data ?? []),
    ...settingsQueryOptions,
  }))

  const list = createMemo(() => (files.data ?? []).slice().sort((a, b) => a.name.localeCompare(b.name)))
  const sourceSkills = createMemo(() =>
    list().filter((skill) => matchesSourceFilter(sourceFilter(), skill.builtIn ?? false)),
  )
  const modeSkills = createMemo(() =>
    list().filter((skill) => matchesModeGroup(skillModeSearchText(skill), modeGroup())),
  )
  const visibleSkills = createMemo(() =>
    sourceSkills().filter((skill) => matchesModeGroup(skillModeSearchText(skill), modeGroup())),
  )
  const modeCounts = createMemo(
    () =>
      Object.fromEntries(
        modeGroups.map((group) => [
          group.value,
          sourceSkills().filter((skill) => matchesModeGroup(skillModeSearchText(skill), group.value)).length,
        ]),
      ) as Record<ModeGroup, number>,
  )
  const sourceCounts = createMemo(
    () =>
      Object.fromEntries(
        sourceFilters.map((filter) => [
          filter.value,
          modeSkills().filter((skill) => matchesSourceFilter(filter.value, skill.builtIn ?? false)).length,
        ]),
      ) as Record<SourceFilter, number>,
  )
  const fileByName = createMemo(
    () => new Map((files.data ?? []).map((item: SettingsSkillListResponse[number]) => [item.name, item])),
  )
  const reloadSkills = async () => {
    queryClient.setQueryData(
      ["settings", "skill-files"],
      await globalSDK.client.settings.skill.list().then((x) => x.data ?? []),
    )
  }

  const saveSkillFile = async (name: string, description: string, content: string) => {
    await globalSDK.client.settings.skill.save({ name, description: description || undefined, content })
    setSourceFilter("custom")
    await reloadSkills()
  }

  const deleteSkillFile = async (name: string) => {
    await globalSDK.client.settings.skill.delete({ name })
    queryClient.setQueryData(["settings", "skill-files"], (current: SettingsSkillListResponse | undefined) =>
      (current ?? []).filter((item) => item.name !== name),
    )
    await reloadSkills()
  }

  const exportSkillFile = (file: SettingsSkillListResponse[number]) =>
    void navigator.clipboard.writeText(
      pretty({
        name: file.name,
        description: skillDescription(file),
        content: file.content,
      }),
    )

  const importSkill = () => {
    dialog.show(() => (
      <SourceImportDialog
        title={language.t("settings.skills.action.import")}
        extensions={["md"]}
        placeholder={language.t("settings.skills.import.placeholder")}
        onImport={async (input) => {
          const result = await globalSDK.client.settings.skill.import(input).then((x) => x.data ?? {})
          setSourceFilter("custom")
          await reloadSkills()
          return result
        }}
      />
    ))
  }

  const addSkill = () => {
    const existing = Object.fromEntries((files.data ?? []).map((item) => [item.name, true]))
    dialog.show(() => (
      <SkillFileDialog
        title={language.t("settings.skills.action.add")}
        initialName={nextName(existing, "custom-skill")}
        initialDescription="Describe when this skill should be used"
        initialContent="Write the skill instructions here."
        onSave={saveSkillFile}
      />
    ))
  }

  const editSkill = (name: string) => {
    const file = fileByName().get(name)
    if (!file?.editable) return
    dialog.show(() => (
      <SkillFileDialog
        title={language.t("settings.skills.action.edit")}
        initialName={name}
        initialDescription={skillDescription(file)}
        initialContent={file.content}
        lockName
        onSave={saveSkillFile}
      />
    ))
  }

  const viewSkill = (name: string) => {
    const file = fileByName().get(name)
    if (!file) return
    dialog.show(() => (
      <SkillDetailDialog
        title={language.t("settings.skills.action.view")}
        name={file.name}
        description={skillDescription(file)}
        content={file.content}
      />
    ))
  }

  const confirmDeleteSkill = (skill: SettingsSkillListResponse[number]) => {
    const data = skillData(skill)
    dialog.show(() => (
      <ConfirmActionDialog
        title={language.t("settings.management.action.delete")}
        description={`${language.t("settings.management.action.delete")} "${skillDisplayName(skill.name, data)}"?`}
        confirmLabel={language.t("settings.management.action.delete")}
        onConfirm={() => deleteSkillFile(skill.name)}
      />
    ))
  }

  return (
    <SettingsPage
      icon="archive"
      title={language.t("settings.skills.title")}
      description={language.t("settings.skills.description")}
    >
      <div>
        <SectionTitle title={language.t("settings.skills.section.available")} />
        <Toolbar>
          <Button variant="primary" icon="plus-small" onClick={addSkill}>
            {language.t("settings.skills.action.add")}
          </Button>
          <Button variant="secondary" icon="copy" onClick={importSkill}>
            {language.t("settings.management.action.import")}
          </Button>
        </Toolbar>
        <div class="flex flex-wrap items-center justify-between gap-3 pb-3">
          <PageTabs
            class="pb-0"
            value={modeGroup()}
            onChange={(value) => setModeGroup(value as ModeGroup)}
            items={modeGroups.map((group) => ({
              value: group.value,
              label: modeGroupLabel(group.value),
              count: modeCounts()[group.value],
            }))}
          />
          <PageTabs
            class="pb-0"
            value={sourceFilter()}
            onChange={(value) => setSourceFilter(value as SourceFilter)}
            items={sourceFilters.map((filter) => ({
              value: filter.value,
              label: language.t(filter.label),
              count: sourceCounts()[filter.value],
            }))}
          />
        </div>
        <SettingsGroup>
          <Show when={!files.isLoading} fallback={<LoadingState />}>
            <Show
              when={safeArray(visibleSkills()).length > 0}
              fallback={<EmptyState icon="checklist" message={language.t("settings.skills.empty")} />}
            >
              <For each={safeArray(visibleSkills())}>
                {(skill) => {
                  const data = skillData(skill)
                  return (
                    <RuntimeRow
                      title={skillDisplayName(skill.name, data)}
                      description={typeof data.description === "string" ? data.description : ""}
                      tags={[
                        categoryTag(data.category),
                        skill.builtIn
                          ? language.t("settings.management.tag.builtIn")
                          : language.t("settings.management.tag.custom"),
                      ].filter((tag): tag is string => !!tag)}
                      actions={
                        <>
                          <IconButton
                            icon="eye"
                            variant="ghost"
                            onClick={() => viewSkill(skill.name)}
                            aria-label={language.t("settings.management.action.view")}
                          />
                          <Show when={fileByName().get(skill.name)}>
                            {(file) => (
                              <Show when={file().editable}>
                                <IconButton
                                  icon="copy"
                                  variant="ghost"
                                  onClick={() => exportSkillFile(file())}
                                  aria-label={language.t("settings.management.action.export")}
                                />
                              </Show>
                            )}
                          </Show>
                          <Show when={fileByName().get(skill.name)?.editable}>
                            <>
                              <IconButton
                                icon="edit"
                                variant="ghost"
                                onClick={() => editSkill(skill.name)}
                                aria-label={language.t("settings.management.action.edit")}
                              />
                              <IconButton
                                icon="trash"
                                variant="ghost"
                                onClick={() => confirmDeleteSkill(skill)}
                                aria-label={language.t("settings.management.action.delete")}
                              />
                            </>
                          </Show>
                        </>
                      }
                    />
                  )
                }}
              </For>
            </Show>
          </Show>
        </SettingsGroup>
      </div>

      <div>
        <SectionTitle title="提示词预算" description="技能名称与说明会占用系统提示词；比例限制它们能用的上下文份额。" />
        <SettingsGroup>
          <SettingsRow
            label="技能列表预算"
            description="有效范围 0 到 1，默认 0.05；超出后只保留相关度最高的技能说明。"
            control={
              <SettingsNumberField
                value={skillBudget()}
                fallback={0.05}
                min={0.01}
                max={1}
                step={0.01}
                onSave={(value) =>
                  void globalSync.updateConfig({
                    skills: { ...(globalSync.data.config.skills ?? {}), listing_budget_fraction: value },
                  } as Config)
                }
              />
            }
          />
        </SettingsGroup>
      </div>
    </SettingsPage>
  )
}

export const SettingsRules: Component<{ directory?: string }> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const globalSDK = useGlobalSDK()
  const globalSync = useGlobalSync()
  const client = createMemo(() =>
    props.directory ? globalSDK.createClient({ directory: props.directory, throwOnError: true }) : globalSDK.client,
  )
  const queryClient = useQueryClient()
  const rules = useQuery(() => ({
    queryKey: ["settings", "global-rules"],
    queryFn: () =>
      client()
        .settings.rule.list({ scope: "global" })
        .then((x) => x.data ?? []),
    ...settingsQueryOptions,
  }))
  const projectRules = useQuery(() => ({
    queryKey: ["settings", "project-rules", props.directory ? pathKey(props.directory) : "none"],
    queryFn: () =>
      props.directory
        ? client()
            .settings.rule.list({ scope: "project" })
            .then((x) => x.data ?? [])
        : Promise.resolve([]),
    ...settingsQueryOptions,
  }))
  const projectInstructionFallbackPath = (directory: string) => {
    const separator = directory.includes("\\") ? "\\" : "/"
    return `${directory.replace(/[\\/]+$/, "")}${separator}AGENTS.md`
  }
  const loadProjectInstruction = async (directory: string) => {
    const file = await client()
      .settings.projectInstruction.get({ directory })
      .then((x) => x.data)
    if (file?.content.trim()) return file
    const location = projectInstructionFallbackPath(directory)
    const fallback = await client()
      .file.read({ directory, path: location })
      .then((x) => x.data)
      .catch(() => undefined)
    if (fallback?.type !== "text" || !fallback.content.trim()) return file
    return {
      name: "AGENTS.md",
      location,
      editable: true,
      data: {},
      content: fallback.content,
    }
  }
  const projectInstruction = useQuery(() => ({
    queryKey: ["settings", "project-instruction", props.directory ? pathKey(props.directory) : "none"],
    queryFn: () => (props.directory ? loadProjectInstruction(props.directory) : Promise.resolve(undefined)),
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  }))
  const ruleSet = (scope: "global" | "project") => (scope === "global" ? (rules.data ?? []) : (projectRules.data ?? []))
  const queryKey = (scope: "global" | "project") =>
    scope === "global"
      ? ["settings", "global-rules"]
      : ["settings", "project-rules", props.directory ? pathKey(props.directory) : "none"]
  const projectInstructionQueryKey = () => [
    "settings",
    "project-instruction",
    props.directory ? pathKey(props.directory) : "none",
  ]
  const fileByScope = (scope: "global" | "project") => new Map(ruleSet(scope).map((item) => [item.name, item]))
  const setRuleFiles = (scope: "global" | "project", updater: (files: RuleFile[]) => RuleFile[]) =>
    queryClient.setQueryData<RuleFile[]>(queryKey(scope), (current) => updater(safeArray(current)))
  const setProjectInstruction = (file: ProjectInstructionFile) =>
    queryClient.setQueryData<ProjectInstructionFile | undefined>(projectInstructionQueryKey(), file)
  const projectStore = () => (props.directory ? globalSync.child(props.directory)[0] : undefined)
  const providerState = () => {
    const store = projectStore()
    if (store?.provider_ready) return store.provider
    return globalSync.data.provider
  }
  const configState = () => projectStore()?.config ?? globalSync.data.config
  const modelExists = (model: { providerID: string; modelID: string }) => {
    const provider = providerState().all.find((item) => item.id === model.providerID)
    return !!provider?.models[model.modelID] && providerState().connected.includes(model.providerID)
  }
  const connectedProviders = () => providerState().all.filter((item) => providerState().connected.includes(item.id))
  const projectInstructionModels = () =>
    connectedProviders().flatMap((provider) =>
      Object.values(provider.models).map((model) => ({
        providerID: provider.id,
        modelID: model.id,
        label: model.name || model.id,
      })),
    )
  const firstProviderModel = (providerID: string) => {
    const provider = connectedProviders().find((item) => item.id === providerID)
    if (!provider) return
    const configuredModel = providerState().default[provider.id]
    if (configuredModel && provider.models[configuredModel])
      return { providerID: provider.id, modelID: configuredModel }
    const first =
      Object.values(provider.models).find((model) => !model.id.includes("-nano")) ?? Object.values(provider.models)[0]
    if (first) return { providerID: provider.id, modelID: first.id }
  }
  const defaultProjectInstructionModel = () => {
    const builtin = firstProviderModel("builtin")
    if (builtin) return builtin
    const configured = configState().model?.split("/")
    if (configured?.[0] && configured[1]) {
      const model = { providerID: configured[0], modelID: configured[1] }
      if (modelExists(model)) return model
    }
    for (const provider of connectedProviders()) {
      const model = firstProviderModel(provider.id)
      if (model) return model
    }
  }

  const triggerLabel = (trigger: RuleTrigger) =>
    language.t(ruleTriggerOptions.find((option) => option.value === trigger)?.label ?? "settings.rules.trigger.always")

  const requireDirectory = () => {
    if (props.directory) return props.directory
    showToast({
      title: language.t("settings.projectInstruction.toast.folderRequired.title"),
      description: language.t("settings.projectInstruction.toast.folderRequired.description"),
    })
  }

  const saveRuleFile = async (
    scope: "global" | "project",
    name: string,
    description: string,
    trigger: RuleTrigger,
    content: string,
  ) => {
    try {
      if (scope === "project" && !props.directory) throw new Error("Project directory is required")
      const saved = await client()
        .settings.rule.save({ scope, name, description: description || undefined, trigger, content })
        .then((x) => x.data)
      if (saved) {
        setRuleFiles(scope, (files) =>
          [...files.filter((file) => file.name !== saved.name), saved].sort((a, b) => a.name.localeCompare(b.name)),
        )
      }
      await queryClient.invalidateQueries({ queryKey: queryKey(scope) })
    } catch (err) {
      showToast({
        title: language.t("common.requestFailed"),
        description: err instanceof Error ? err.message : String(err),
      })
      throw err
    }
  }

  const deleteRuleFile = async (scope: "global" | "project", name: string) => {
    try {
      if (scope === "project" && !props.directory) throw new Error("Project directory is required")
      await client().settings.rule.delete({ scope, name })
      setRuleFiles(scope, (files) => files.filter((file) => file.name !== name))
      await queryClient.invalidateQueries({ queryKey: queryKey(scope) })
    } catch (err) {
      showToast({
        title: language.t("common.requestFailed"),
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const saveProjectInstruction = async (content: string) => {
    try {
      const directory = requireDirectory()
      if (!directory) throw new Error(language.t("settings.projectInstruction.error.folderRequired"))
      const saved = await client()
        .settings.projectInstruction.save({ directory, content })
        .then((x) => x.data)
      if (saved) setProjectInstruction(saved)
      await queryClient.invalidateQueries({ queryKey: projectInstructionQueryKey() })
    } catch (err) {
      showToast({
        title: language.t("common.requestFailed"),
        description: err instanceof Error ? err.message : String(err),
      })
      throw err
    }
  }

  const waitForProjectInstruction = async (
    directory: string,
    onProgress?: (item: ProjectInstructionGenerateProgress) => void,
  ) => {
    for (const _ of Array.from({ length: 60 })) {
      const saved = await client()
        .settings.projectInstruction.get({ directory })
        .then((x) => x.data)
      if (saved?.content.trim()) {
        onProgress?.({
          step: "written",
          title: language.t("settings.projectInstruction.generating.progress.written"),
          detail: saved.location,
          content: saved.content,
        })
        return saved
      }
      await new Promise((resolve) => window.setTimeout(resolve, 1000))
    }
    const saved = await client()
      .settings.projectInstruction.get({ directory })
      .then((x) => x.data)
    if (saved?.content.trim()) {
      onProgress?.({
        step: "written",
        title: language.t("settings.projectInstruction.generating.progress.written"),
        detail: saved.location,
        content: saved.content,
      })
    }
    return saved
  }

  const pollProjectInstructionSession = async (
    directory: string,
    sessionID: string,
    running: () => boolean,
    onProgress: (item: ProjectInstructionGenerateProgress) => void,
  ) => {
    let last = ""
    while (running()) {
      const answer = await client()
        .session.messages({ directory, sessionID, limit: 20 })
        .then((x) => sessionAnswerText(x.data ?? []))
        .catch(() => "")
      if (answer && answer !== last) {
        last = answer
        onProgress({
          step: "command",
          title: language.t("settings.projectInstruction.generating.progress.answer"),
          detail: language.t("settings.projectInstruction.generating.progress.answer.detail"),
          answer,
        })
      }
      await new Promise((resolve) => window.setTimeout(resolve, 1000))
    }
  }

  const generateProjectInstruction = async (
    comment: string,
    model: { providerID: string; modelID: string },
    onProgress: (item: ProjectInstructionGenerateProgress) => void,
  ) => {
    const directory = requireDirectory()
    if (!directory) return
    onProgress({
      step: "session",
      title: language.t("settings.projectInstruction.generating.progress.session"),
      detail: model.modelID,
    })
    const session = await client()
      .session.create({
        directory,
        title: language.t("settings.projectInstruction.session.title"),
        model: { providerID: model.providerID, id: model.modelID },
      })
      .then((x) => x.data)
    if (!session) throw new Error("Session creation failed")
    await client()
      .session.update({ directory, sessionID: session.id, time: { archived: Date.now() } })
      .catch(() => {})
    onProgress({
      step: "command",
      title: language.t("settings.projectInstruction.generating.progress.command"),
      detail: "/init",
    })
    const polling = { current: true }
    void pollProjectInstructionSession(directory, session.id, () => polling.current, onProgress)
    let commandError: unknown
    const command = client()
      .session.command({
        directory,
        sessionID: session.id,
        command: "init",
        arguments: comment,
        model: `${model.providerID}/${model.modelID}`,
      })
      .catch((err) => {
        commandError = err
      })
    onProgress({
      step: "waiting",
      title: language.t("settings.projectInstruction.generating.progress.waiting"),
      detail: "AGENTS.md",
    })
    const saved = await waitForProjectInstruction(directory, onProgress)
    polling.current = false
    if (!saved?.content.trim()) {
      await command
      const retry = await client()
        .settings.projectInstruction.get({ directory })
        .then((x) => x.data)
      if (retry?.content.trim()) setProjectInstruction(retry)
      if (!retry?.content.trim() && commandError) throw commandError
    }
    if (saved) setProjectInstruction(saved)
    await queryClient.invalidateQueries({ queryKey: projectInstructionQueryKey() })
    showToast({
      variant: "success",
      icon: "circle-check",
      title: language.t("settings.projectInstruction.toast.completed.title"),
      description: language.t("settings.projectInstruction.toast.completed.description"),
    })
  }

  const addRule = (scope: "global" | "project") => {
    const existing = Object.fromEntries(ruleSet(scope).map((item) => [item.name, true]))
    dialog.show(() => (
      <RuleFileDialog
        title={language.t("settings.rules.action.add")}
        initialName={nextName(existing, "rule")}
        initialDescription=""
        initialTrigger="always"
        initialContent=""
        onSave={(name, description, trigger, content) => saveRuleFile(scope, name, description, trigger, content)}
      />
    ))
  }

  const editRule = (scope: "global" | "project", name: string) => {
    const file = fileByScope(scope).get(name)
    if (!file?.editable) return
    dialog.show(() => (
      <RuleFileDialog
        title={language.t("settings.rules.action.edit")}
        initialName={name}
        initialDescription={stringField(file.data, "description")}
        initialTrigger={ruleTrigger(file.data)}
        initialContent={file.content}
        lockName
        onSave={(nextName, description, trigger, content) =>
          saveRuleFile(scope, nextName, description, trigger, content)
        }
      />
    ))
  }

  const viewRule = (scope: "global" | "project", name: string) => {
    const file = fileByScope(scope).get(name)
    if (!file) return
    dialog.show(() => (
      <RuleDetailDialog
        title={language.t("settings.management.action.view")}
        name={file.name}
        description={stringField(file.data, "description")}
        trigger={ruleTrigger(file.data)}
        content={file.content}
      />
    ))
  }

  const editProjectInstruction = () => {
    if (!requireDirectory()) return
    const file = projectInstruction.data
    dialog.show(() => (
      <ProjectInstructionDialog
        title={language.t(
          file?.content.trim()
            ? "settings.projectInstruction.action.edit"
            : "settings.projectInstruction.action.create",
        )}
        initialContent={file?.content ?? ""}
        onSave={saveProjectInstruction}
      />
    ))
  }

  const viewProjectInstruction = () => {
    const file = projectInstruction.data
    if (!file) return
    dialog.show(() => (
      <ProjectInstructionDetailDialog title={language.t("settings.projectInstruction.action.view")} file={file} />
    ))
  }

  const openGenerateProjectInstruction = () => {
    if (!requireDirectory()) return
    dialog.show(() => (
      <ProjectInstructionGenerateDialog
        title={language.t("settings.projectInstruction.action.generate")}
        models={projectInstructionModels()}
        initialModel={defaultProjectInstructionModel()}
        onGenerate={generateProjectInstruction}
      />
    ))
  }

  const ProjectInstructionSection: Component = () => (
    <div>
      <SectionTitle title={language.t("settings.projectInstruction.title")} />
      <Toolbar>
        <Button variant="secondary" icon="checklist" onClick={openGenerateProjectInstruction}>
          {language.t("settings.projectInstruction.action.generate")}
        </Button>
        <Button variant="secondary" icon="edit" onClick={editProjectInstruction}>
          {language.t(
            projectInstruction.data?.content.trim()
              ? "settings.projectInstruction.action.edit"
              : "settings.projectInstruction.action.create",
          )}
        </Button>
      </Toolbar>
      <Show
        when={!projectInstruction.isLoading}
        fallback={
          <SettingsGroup>
            <LoadingState />
          </SettingsGroup>
        }
      >
        <Show when={!props.directory}>
          <SettingsGroup>
            <EmptyState icon="prompt" message={language.t("settings.projectInstruction.empty.noProject")} />
          </SettingsGroup>
        </Show>
        <Show when={props.directory && projectInstruction.data?.content.trim()}>
          <SettingsGroup>
            <RuntimeRow
              icon="checklist"
              title="AGENTS.md"
              description={projectInstruction.data?.location ?? ""}
              tags={[
                language.t("settings.projectInstruction.tag.generated"),
                language.t("settings.management.tag.configured"),
              ]}
              actions={
                <>
                  <IconButton
                    icon="eye"
                    variant="ghost"
                    onClick={viewProjectInstruction}
                    aria-label={language.t("settings.management.action.view")}
                  />
                  <IconButton
                    icon="edit"
                    variant="ghost"
                    onClick={editProjectInstruction}
                    aria-label={language.t("settings.management.action.edit")}
                  />
                </>
              }
            />
          </SettingsGroup>
        </Show>
      </Show>
    </div>
  )

  const RuleSection: Component<{ scope: "global" | "project"; title: string }> = (props) => (
    <div>
      <SectionTitle title={props.title} />
      <Toolbar>
        <Button variant="secondary" icon="plus-small" onClick={() => addRule(props.scope)}>
          {language.t("settings.rules.action.add")}
        </Button>
      </Toolbar>
      <SettingsGroup>
        <Show when={!rules.isLoading && !projectRules.isLoading} fallback={<LoadingState />}>
          <Show
            when={safeArray(ruleSet(props.scope)).length > 0}
            fallback={<EmptyState icon="shield" message={language.t("settings.rules.empty")} />}
          >
            <For each={safeArray(ruleSet(props.scope))}>
              {(file) => (
                <RuntimeRow
                  icon="shield"
                  title={file.name}
                  description={stringField(file.data, "description")}
                  tags={[triggerLabel(ruleTrigger(file.data)), language.t("settings.management.tag.configured")]}
                  actions={
                    <>
                      <IconButton
                        icon="eye"
                        variant="ghost"
                        onClick={() => viewRule(props.scope, file.name)}
                        aria-label={language.t("settings.management.action.view")}
                      />
                      <IconButton
                        icon="edit"
                        variant="ghost"
                        onClick={() => editRule(props.scope, file.name)}
                        aria-label={language.t("settings.management.action.edit")}
                      />
                      <IconButton
                        icon="trash"
                        variant="ghost"
                        onClick={() => void deleteRuleFile(props.scope, file.name)}
                        aria-label={language.t("settings.management.action.delete")}
                      />
                    </>
                  }
                />
              )}
            </For>
          </Show>
        </Show>
      </SettingsGroup>
    </div>
  )

  return (
    <SettingsPage
      icon="shield"
      title={language.t("settings.rules.title")}
      description={language.t("settings.rules.description")}
    >
      <ProjectInstructionSection />
      <RuleSection scope="global" title={language.t("settings.rules.section.global")} />
      <RuleSection scope="project" title={language.t("settings.rules.section.project")} />
    </SettingsPage>
  )
}

export const SettingsMcp: Component = () => {
  const dialog = useDialog()
  const language = useLanguage()
  const globalSDK = useGlobalSDK()
  const globalSync = useGlobalSync()
  const queryClient = useQueryClient()

  const mcp = useQuery(() => ({
    queryKey: ["settings", "mcp"],
    queryFn: () => globalSDK.client.mcp.status().then((x) => x.data ?? {}),
    ...settingsQueryOptions,
  }))

  const items = createMemo(() =>
    Object.entries(isRecord(mcp.data) ? mcp.data : {})
      .map(([name, status]) => ({ name, status }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  )
  const configured = createMemo(() => configRecord(globalSync.data.config, "mcp"))

  const updateMcp = (name: string, value: Record<string, unknown>) =>
    ignoreResult(globalSync.updateConfig({ mcp: { ...configured(), [name]: value } } as Config))

  const deleteMcp = (name: string) =>
    ignoreResult(globalSync.updateConfig({ mcp: { ...configured(), [name]: undefined } } as Config))

  const viewMcp = (name: string, status: McpStatus) => {
    const value = configured()[name]
    dialog.show(() => (
      <McpDetailDialog
        title={language.t("settings.management.action.view")}
        name={name}
        status={status}
        config={isRecord(value) ? value : undefined}
      />
    ))
  }

  const addMcp = () => {
    dialog.show(() => (
      <McpEntryDialog
        title={language.t("settings.mcp.action.add")}
        initialName={nextName(configured(), "mcp-server")}
        initialValue={{
          type: "local",
          command: ["node", "server.js"],
          enabled: true,
        }}
        onSave={updateMcp}
      />
    ))
  }

  const editMcp = (name: string) => {
    dialog.show(() => (
      <McpEntryDialog
        title={language.t("settings.mcp.action.edit")}
        initialName={name}
        initialValue={(configured()[name] as Record<string, unknown> | undefined) ?? {}}
        lockName
        onSave={updateMcp}
      />
    ))
  }

  const toggle = useMutation(() => ({
    mutationFn: async (name: string) => {
      const status = mcp.data?.[name]
      if (status?.status === "connected") {
        await globalSDK.client.mcp.disconnect({ name })
        return
      }
      if (status?.status === "needs_auth") {
        await globalSDK.client.mcp.auth.authenticate({ name })
        return
      }
      await globalSDK.client.mcp.connect({ name })
    },
    onSuccess: () => queryClient.refetchQueries({ queryKey: ["settings", "mcp"] }),
  }))

  return (
    <SettingsPage
      icon="mcp"
      title={language.t("settings.mcp.title")}
      description={language.t("settings.mcp.description")}
    >
      <div>
        <SectionTitle title={language.t("settings.mcp.section.servers")} />
        <Toolbar>
          <Button variant="primary" icon="plus-small" onClick={addMcp}>
            {language.t("settings.mcp.action.add")}
          </Button>
          {/* 有失败/待授权的服务器时，给一个让 AI 直接排查并修复的入口。 */}
          <Show
            when={safeArray(items()).some((item) =>
              ["failed", "needs_auth", "needs_client_registration"].includes(item.status?.status ?? ""),
            )}
          >
            <AiFixButton
              promptKey="settings.mcp.aiFixPrompt"
              variant="secondary"
              class="h-7"
              context={() => ({
                status: "部分 MCP 服务器未连接",
                facts: {
                  servers: safeArray(items())
                    .map((item) => {
                      const status = item.status?.status ?? "unknown"
                      const error = item.status && "error" in item.status ? item.status.error : ""
                      return item.name + ": " + status + (error ? " (" + String(error).slice(0, 160) + ")" : "")
                    })
                    .join("; "),
                },
              })}
            />
          </Show>
        </Toolbar>
        <SettingsGroup>
          <Show when={!mcp.isLoading} fallback={<LoadingState />}>
            <Show
              when={safeArray(items()).length > 0}
              fallback={<EmptyState icon="mcp" message={language.t("dialog.mcp.empty")} />}
            >
              <For each={safeArray(items())}>
                {(item) => (
                  <McpRow
                    name={item.name}
                    status={item.status}
                    disabled={toggle.isPending && toggle.variables === item.name}
                    onToggle={() => toggle.mutate(item.name)}
                    onView={() => viewMcp(item.name, item.status)}
                    onEdit={configured()[item.name] ? () => editMcp(item.name) : undefined}
                    onDelete={configured()[item.name] ? () => void deleteMcp(item.name) : undefined}
                  />
                )}
              </For>
            </Show>
          </Show>
        </SettingsGroup>
      </div>
      <ConfiguredRecordSection
        title={language.t("settings.mcp.section.configured")}
        empty={language.t("settings.mcp.configured.empty")}
        items={configured()}
        icon="mcp"
        onEdit={editMcp}
        onDelete={(name) => void deleteMcp(name)}
      />
      {/* MCP 统一通过扩展市场管理，这里只保留已配置服务器和连接状态。 */}
    </SettingsPage>
  )
}

const McpCatalogSection: Component<{
  configured: Record<string, unknown>
  onAdd: (name: string, value: Record<string, unknown>) => void
}> = (props) => {
  const language = useLanguage()
  const [query, setQuery] = createSignal("")

  const matches = createMemo(() => {
    const q = query().trim().toLowerCase()
    if (!q) return MCP_CATALOG
    return MCP_CATALOG.filter(
      (entry) =>
        entry.name.toLowerCase().includes(q) ||
        entry.id.toLowerCase().includes(q) ||
        language
          .t(entry.descriptionKey as never)
          .toLowerCase()
          .includes(q),
    )
  })

  return (
    <div>
      <SectionTitle
        title={language.t("settings.mcp.catalog.title")}
        description={language.t("settings.mcp.catalog.description")}
      />
      <Toolbar>
        <TextField
          value={query()}
          onChange={setQuery}
          placeholder={language.t("settings.mcp.catalog.searchPlaceholder")}
          class="w-full max-w-xs"
        />
      </Toolbar>
      <SettingsGroup>
        <Show
          when={matches().length > 0}
          fallback={<EmptyState icon="mcp" message={language.t("settings.mcp.catalog.empty")} />}
        >
          <For each={matches()}>
            {(entry) => {
              const installed = () => catalogEntryInstalled(entry, props.configured)
              return (
                <RuntimeRow
                  icon="mcp"
                  title={entry.name}
                  description={language.t(entry.descriptionKey as never)}
                  tags={[
                    language.t(`settings.mcp.catalog.category.${entry.category}` as never),
                    ...(entry.requires ?? []).map((name) =>
                      language.t("settings.mcp.catalog.requires", { vars: name }),
                    ),
                  ]}
                  actions={
                    <Show when={!installed()}>
                      <Button variant="secondary" size="small" onClick={() => props.onAdd(entry.id, entry.template)}>
                        {language.t("settings.mcp.catalog.add")}
                      </Button>
                    </Show>
                  }
                  footer={
                    <Show when={installed()}>
                      <span class="text-12-regular text-foreground-subtle">
                        {language.t("settings.mcp.catalog.installed")}
                      </span>
                    </Show>
                  }
                />
              )
            }}
          </For>
        </Show>
      </SettingsGroup>
    </div>
  )
}

type PluginSettingsField =
  | { key: string; type: "text" | "secret" | "number"; label: string; placeholder?: string }
  | { key: string; type: "boolean"; label: string; default?: boolean }
  | { key: string; type: "select"; label: string; options: string[]; default?: string }
  | { key: string; type: "list"; label: string; item: "text" | "secret" }

type PluginSettingsSection = {
  pluginID: string
  localName: string
  title: string
  description?: string
  fields: PluginSettingsField[]
  render?: PluginViewRender
}

function parsePluginSettingsSections(items: PluginContributionsResponse): PluginSettingsSection[] {
  return items.flatMap((item) => {
    if (item.kind !== "surface" || item.slot !== "settings.section" || item.status !== "active") return []
    if (!item.title || typeof item.view !== "object" || item.view === null) return []
    const view = item.view as { type?: unknown; fields?: unknown; viewId?: unknown; render?: unknown; url?: unknown }
    const render = (() => {
      if (view.type === "iframe" && typeof view.url === "string") return { type: "iframe" as const, url: view.url }
      if (view.type === "view" && typeof view.viewId === "string") {
        const value = view.render as Record<string, unknown> | undefined
        if (value?.type === "iframe" && typeof value.url === "string")
          return { type: "iframe" as const, url: value.url }
        if (value?.type === "builtin" && typeof value.component === "string") {
          return { type: "builtin" as const, component: value.component }
        }
      }
      return undefined
    })()
    if (render) {
      return [
        {
          pluginID: item.pluginID,
          localName: item.localName,
          title: item.title,
          description: item.description,
          fields: [],
          render,
        },
      ]
    }
    if (view.type !== "declarative" || !Array.isArray(view.fields)) return []
    const fields = view.fields.filter((field): field is PluginSettingsField => {
      if (typeof field !== "object" || field === null) return false
      const value = field as Record<string, unknown>
      if (typeof value.key !== "string" || typeof value.label !== "string" || typeof value.type !== "string")
        return false
      if (value.type === "select")
        return Array.isArray(value.options) && value.options.every((option) => typeof option === "string")
      if (value.type === "list") return value.item === "text" || value.item === "secret"
      return value.type === "text" || value.type === "secret" || value.type === "number" || value.type === "boolean"
    })
    return fields.length > 0
      ? [
          {
            pluginID: item.pluginID,
            localName: item.localName,
            title: item.title,
            description: item.description,
            fields,
          },
        ]
      : []
  })
}

const PluginSettingsSections: Component<{ directory?: string }> = (props) => {
  const globalSync = useGlobalSync()
  const sections = createMemo(() => {
    if (!props.directory) return []
    const [store] = globalSync.child(props.directory, { bootstrap: false })
    return parsePluginSettingsSections(store.plugin_contributions)
  })

  const valueOf = (section: PluginSettingsSection, field: PluginSettingsField) =>
    globalSync.data.config.plugins?.config?.[section.pluginID]?.[field.key] ??
    (field.type === "boolean" ? field.default : field.type === "select" ? field.default : undefined)

  const save = (section: PluginSettingsSection, field: PluginSettingsField, raw: unknown) => {
    const config = globalSync.data.config
    const pluginConfig = config.plugins?.config ?? {}
    const current = pluginConfig[section.pluginID] ?? {}
    void globalSync.updateConfig({
      ...config,
      plugins: {
        ...config.plugins,
        config: {
          ...pluginConfig,
          [section.pluginID]: { ...current, [field.key]: raw },
        },
      },
    })
  }

  return (
    <Show when={sections().length > 0}>
      <div class="mt-8">
        <SectionTitle title="Plugin settings" description="Declarative settings supplied by active plugins." />
        <For each={sections()}>
          {(section) => (
            <div class="mb-6">
              <Show when={section.fields.some((field) => field.type === "secret")}>
                <p class="mb-3 text-12-regular text-warning">
                  Secret values are stored in plain text in the plugin configuration file.
                </p>
              </Show>
              <Show when={section.render}>
                {(render) => (
                  <div class="mb-4 h-96 overflow-hidden rounded-lg border border-border">
                    <PluginViewHost
                      pluginID={section.pluginID}
                      viewID={section.localName}
                      render={render()}
                      data={{ pluginID: section.pluginID, contribution: section.localName, settings: true }}
                    />
                  </div>
                )}
              </Show>
              <Show when={section.fields.length > 0}>
                <SettingsGroup>
                  <For each={section.fields}>
                    {(field) => {
                      const value = () => valueOf(section, field)
                      if (field.type === "boolean") {
                        return (
                          <RuntimeRow
                            icon="server"
                            title={field.label}
                            actions={
                              <Switch
                                checked={Boolean(value())}
                                onChange={(checked) => save(section, field, checked)}
                                hideLabel
                              />
                            }
                          />
                        )
                      }
                      if (field.type === "select") {
                        const options = field.options.map((option) => ({ value: option, label: option }))
                        const current = () => options.find((option) => option.value === value())
                        return (
                          <div class="flex items-center justify-between gap-4 border-b border-border px-3 py-3 last:border-b-0">
                            <span class="text-14-regular text-foreground">{field.label}</span>
                            <Select
                              options={options}
                              current={current()}
                              value={(option) => option.value}
                              label={(option) => option.label}
                              onSelect={(option) => option && save(section, field, option.value)}
                              variant="secondary"
                              triggerVariant="settings"
                            />
                          </div>
                        )
                      }
                      if (field.type === "list") {
                        const listValue = value()
                        const list = () =>
                          Array.isArray(listValue) ? listValue.map(String).join(", ") : String(listValue ?? "")
                        return (
                          <TextField
                            label={field.label}
                            value={list()}
                            onChange={(next) =>
                              save(
                                section,
                                field,
                                next
                                  .split(",")
                                  .map((item) => item.trim())
                                  .filter(Boolean),
                              )
                            }
                            placeholder={`comma-separated ${field.item} values`}
                          />
                        )
                      }
                      return (
                        <TextField
                          label={field.label}
                          type={field.type === "secret" ? "password" : field.type === "number" ? "number" : "text"}
                          value={String(value() ?? "")}
                          onChange={(next) => save(section, field, field.type === "number" ? Number(next) : next)}
                          placeholder={field.placeholder}
                        />
                      )
                    }}
                  </For>
                </SettingsGroup>
              </Show>
            </div>
          )}
        </For>
      </div>
    </Show>
  )
}

export const SettingsPlugins: Component<{ directory?: string }> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const globalSync = useGlobalSync()
  const configured = createMemo(() => globalSync.data.config.plugin ?? [])
  const plugins = createMemo(() =>
    safeArray(configured()).map((plugin) => (Array.isArray(plugin) ? plugin[0] : plugin)),
  )

  const updatePlugins = (next: unknown[]) => ignoreResult(globalSync.updateConfig({ plugin: next } as Config))

  const installPlugin = (spec: string) => updatePlugins([...configured(), spec])

  const addPlugin = () => {
    dialog.show(() => (
      <PluginEntryDialog
        title={language.t("settings.plugins.action.add")}
        initialValue="@scope/plugin"
        onSave={(value) => updatePlugins([...configured(), value])}
      />
    ))
  }

  const editPlugin = (index: number) => {
    dialog.show(() => (
      <PluginEntryDialog
        title={language.t("settings.plugins.action.edit")}
        initialValue={configured()[index] ?? ""}
        onSave={(value) => {
          const next = configured().slice()
          next[index] = value as never
          return updatePlugins(next)
        }}
      />
    ))
  }

  const deletePlugin = (index: number) => updatePlugins(configured().filter((_, i) => i !== index))

  return (
    <SettingsPage
      icon="dot-grid"
      title={language.t("settings.plugins.title")}
      description={language.t("settings.plugins.description")}
    >
      <div>
        <SectionTitle title={language.t("settings.plugins.section.installed")} />
        <Toolbar>
          <Button variant="primary" icon="plus-small" onClick={addPlugin}>
            {language.t("settings.plugins.action.add")}
          </Button>
        </Toolbar>
        <SettingsGroup>
          <Show
            when={safeArray(plugins()).length > 0}
            fallback={<EmptyState icon="server" message={language.t("settings.plugins.empty")} />}
          >
            <For each={safeArray(plugins())}>
              {(plugin, index) => (
                <RuntimeRow
                  icon="server"
                  title={plugin}
                  tags={[language.t("settings.plugins.tag.config")]}
                  actions={
                    <>
                      <IconButton
                        icon="edit"
                        variant="ghost"
                        onClick={() => editPlugin(index())}
                        aria-label={language.t("settings.management.action.edit")}
                      />
                      <IconButton
                        icon="trash"
                        variant="ghost"
                        onClick={() => void deletePlugin(index())}
                        aria-label={language.t("settings.management.action.delete")}
                      />
                    </>
                  }
                />
              )}
            </For>
          </Show>
        </SettingsGroup>
      </div>
      <PluginSettingsSections directory={props.directory} />
    </SettingsPage>
  )
}

const PLUGIN_SOURCES_FIELD = "plugin.sources.v1"

export const PluginStoreSection: Component<{
  installed: string[]
  onInstall: (spec: string) => void
  onUninstall: (index: number) => void
  /** 个人市场页里只想要「源 + 目录」，不再重复区块标题。 */
  hideTitle?: boolean
}> = (props) => {
  const language = useLanguage()
  const platform = usePlatform()
  const [sources, setSources] = createStore<{ list: string[] }>({ list: [] })
  const [entries, setEntries] = createSignal<PluginCatalogEntry[]>([])
  const [loading, setLoading] = createSignal(false)
  const [error, setError] = createSignal<string | undefined>()
  const [draft, setDraft] = createSignal("")

  const load = async () => {
    if (sources.list.length === 0) {
      setEntries([])
      return
    }
    setLoading(true)
    setError(undefined)
    const results = await Promise.all(
      sources.list.map(async (source) => {
        try {
          const response = await fetch(source)
          if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
          return parsePluginCatalog(await response.json())
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err))
          return [] as PluginCatalogEntry[]
        }
      }),
    )
    setEntries(results.flat())
    setLoading(false)
  }

  onMount(async () => {
    const raw = await platform.storage?.()?.getItem(PLUGIN_SOURCES_FIELD)
    if (typeof raw === "string") {
      const parsed = parseStringArray(raw)
      if (parsed.length > 0) {
        setSources("list", parsed)
      }
    }
    await load()
  })

  const persist = (next: string[]) => {
    setSources("list", next)
    void platform.storage?.()?.setItem(PLUGIN_SOURCES_FIELD, JSON.stringify(next))
  }

  const addSource = () => {
    const url = normalizeSourceUrl(draft())
    if (!url || sources.list.includes(url)) return
    persist([...sources.list, url])
    setDraft("")
    void load()
  }

  const removeSource = (url: string) => {
    persist(sources.list.filter((item) => item !== url))
    void load()
  }

  const indexOfSpec = (spec: string) => props.installed.findIndex((item) => item === spec)

  return (
    <div>
      <Show when={!props.hideTitle}>
        <SectionTitle
          title={language.t("settings.plugins.store.title")}
          description={language.t("settings.plugins.store.description")}
        />
      </Show>
      <Toolbar>
        <TextField
          value={draft()}
          onChange={setDraft}
          placeholder={language.t("settings.plugins.store.sourcePlaceholder")}
          class="w-full max-w-md"
        />
        <Button variant="secondary" icon="plus-small" disabled={!draft().trim()} onClick={addSource}>
          {language.t("settings.plugins.store.addSource")}
        </Button>
        <Button
          variant="ghost"
          icon="refresh"
          disabled={sources.list.length === 0 || loading()}
          onClick={() => void load()}
        >
          {language.t("settings.plugins.store.refresh")}
        </Button>
      </Toolbar>

      <Show when={sources.list.length > 0}>
        <div class="flex flex-wrap items-center gap-2 pb-3">
          <For each={sources.list}>
            {(source) => (
              <Tag>
                <span class="max-w-[280px] truncate">{source}</span>
                <button
                  type="button"
                  class="ml-1 cursor-pointer text-foreground-subtle hover:text-foreground"
                  aria-label={language.t("settings.plugins.store.removeSource")}
                  onClick={() => removeSource(source)}
                >
                  ×
                </button>
              </Tag>
            )}
          </For>
        </div>
      </Show>

      <SettingsGroup>
        <Show when={!loading()} fallback={<LoadingState />}>
          <Show
            when={entries().length > 0}
            fallback={
              <EmptyState
                icon="server"
                message={
                  sources.list.length === 0
                    ? language.t("settings.plugins.store.noSource")
                    : language.t("settings.plugins.store.noEntry")
                }
              />
            }
          >
            <For each={entries()}>
              {(entry) => {
                const index = () => indexOfSpec(entry.spec)
                return (
                  <RuntimeRow
                    icon="dot-grid"
                    title={entry.name}
                    description={entry.description}
                    tags={[
                      entry.author,
                      ...(entry.tags ?? []),
                      ...(entry.permissions ?? []).map((permission) => `permission:${permission}`),
                    ].filter((tag): tag is string => !!tag)}
                    footer={<span class="font-mono text-12-regular text-foreground-subtle truncate">{entry.spec}</span>}
                    actions={
                      <Show
                        when={index() === -1}
                        fallback={
                          <Button variant="ghost" size="small" onClick={() => props.onUninstall(index())}>
                            {language.t("settings.plugins.store.uninstall")}
                          </Button>
                        }
                      >
                        <Button variant="secondary" size="small" onClick={() => props.onInstall(entry.spec)}>
                          {language.t("settings.plugins.store.install")}
                        </Button>
                      </Show>
                    }
                  />
                )
              }}
            </For>
          </Show>
        </Show>
      </SettingsGroup>

      <Show when={error()}>
        {(message) => <div class="pt-2 text-12-regular text-critical-base break-words">{message()}</div>}
      </Show>
      <p class="pt-2 text-12-regular text-foreground-subtle">{language.t("settings.plugins.store.restartHint")}</p>
    </div>
  )
}

/** 源的持久化值是一个 JSON 字符串数组；解析失败就当作没配置。 */
function parseStringArray(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw)
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
  } catch {
    return []
  }
}

const RuntimeRow: Component<{
  /** 不给就按标题猜（技能名里常带 ppt / excel / memory 这类词）。 */
  icon?: IconProps["name"]
  title: string
  description?: string
  tags?: string[]
  footer?: JSX.Element
  actions?: JSX.Element
  /** 卡片模式用于 AI 员工目录，普通资源继续使用紧凑行模式。 */
  variant?: "row" | "card"
  /** 员工分类的主题色和图标，用于建立稳定的视觉识别。 */
  category?: { label: string; color: string; icon: IconProps["name"] }
  /** 有头像时优先显示图片（AI 员工的确定性机器人头像）。 */
  avatar?: string
}> = (props) => {
  // 每个条目一份稳定色：图标块 / 头像描边 / 标题前的色点都读它，
  // 长列表里靠颜色就能区分"这是哪一条"。
  const accent = createMemo(() => appIcon(props.title, { fallback: "dot-grid" }).to)
  return (
    // 资源行（插件 / MCP / 技能 / 规则都是同一种）：左侧图标块，
    // 中间标题 + 标签 + 描述，右侧操作。行与行之间由外层 SettingsGroup 的分隔线切分。
    <div
      class={
        props.variant === "card"
          ? "relative flex min-w-0 flex-col gap-3 overflow-hidden rounded-2xl border border-border bg-background p-4 transition-all hover:-translate-y-0.5 hover:border-border-hover hover:shadow-lg"
          : "flex min-w-0 items-center gap-3 border-t border-border px-4 py-3 transition-colors first:border-t-0 hover:bg-hover"
      }
    >
      <Show when={props.variant === "card" && props.category}>
        <div class="absolute inset-x-0 top-0 h-1" style={{ background: props.category?.color ?? accent() }} />
      </Show>
      <Show when={props.avatar} fallback={<AppIcon seed={props.title} glyph={props.icon} fallback="dot-grid" />}>
        {(src) => (
          <img
            src={src()}
            alt=""
            draggable={false}
            class={
              props.variant === "card"
                ? "size-14 shrink-0 rounded-2xl object-cover"
                : "size-9 shrink-0 rounded-xl object-cover"
            }
            style={{ "box-shadow": `0 0 0 1px ${rowAccentTint(accent(), 45)}` }}
          />
        )}
      </Show>
      <div class={props.variant === "card" ? "flex min-w-0 w-full flex-col" : "flex min-w-0 flex-1 flex-col"}>
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <span class="size-1.5 shrink-0 rounded-full" style={{ background: props.category?.color ?? accent() }} />
          <Show when={props.category}>
            <Icon
              name={props.category!.icon}
              size="small"
              class="size-3.5 shrink-0"
              style={{ color: props.category!.color }}
            />
          </Show>
          <span class="truncate text-13-medium text-foreground">{props.title}</span>
          <For each={props.tags ?? []}>{(tag) => <Tag>{tag}</Tag>}</For>
        </div>
        <Show when={props.description}>
          <span class="mt-0.5 truncate text-12-regular text-foreground-subtle">{props.description}</span>
        </Show>
        <Show when={props.footer}>{props.footer}</Show>
      </div>
      <Show when={props.actions}>
        <div
          class={
            props.variant === "card"
              ? "absolute right-3 top-3 flex items-center gap-1"
              : "flex shrink-0 items-center gap-1"
          }
        >
          {props.actions}
        </div>
      </Show>
    </div>
  )
}

const AgentSkillList: Component<{
  skills: { name: string; data?: Record<string, unknown>; builtIn: boolean }[]
  onAdd: () => void
  onRemove: (name: string) => void
}> = (props) => {
  const language = useLanguage()
  // 默认只铺 4 个技能胶囊，其余折成「+N」。一个 AI 员工能挂几十个技能，
  // 全量铺开会让列表彻底失去可读性（用户反馈"太乱"）。
  const [expanded, setExpanded] = createSignal(false)
  const visible = createMemo(() => (expanded() ? safeArray(props.skills) : safeArray(props.skills).slice(0, 4)))
  const hidden = createMemo(() => Math.max(0, safeArray(props.skills).length - visible().length))
  return (
    <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
      <span class="text-12-regular text-foreground-subtle">
        {language.t("settings.agents.skills.title")} {safeArray(props.skills).length}
      </span>
      <Show
        when={safeArray(props.skills).length > 0}
        fallback={<Tag>{language.t("settings.agents.skills.empty")}</Tag>}
      >
        <For each={visible()}>
          {(skill) => (
            <span class="inline-flex h-6 max-w-44 items-center gap-1 rounded-md border border-border bg-surface px-2 text-12-regular text-foreground">
              <span class="truncate">{skillDisplayName(skill.name, skill.data)}</span>
              <Show when={skill.builtIn}>
                <span class="text-foreground-subtle">{language.t("settings.management.tag.builtIn")}</span>
              </Show>
              <Show when={!skill.builtIn}>
                <button
                  type="button"
                  class="text-foreground-subtle hover:text-foreground"
                  onClick={() => props.onRemove(skill.name)}
                  aria-label={language.t("settings.agents.skills.action.remove")}
                >
                  x
                </button>
              </Show>
            </span>
          )}
        </For>
        <Show when={hidden() > 0 || expanded()}>
          <button
            type="button"
            class="inline-flex h-6 items-center rounded-md border border-border px-2 text-12-regular text-foreground-subtle hover:bg-surface hover:text-foreground"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded() ? language.t("settings.agents.skills.collapse" as never) : `+${hidden()}`}
          </button>
        </Show>
      </Show>
      <button
        type="button"
        class="inline-flex h-6 items-center rounded-md border border-border px-2 text-12-regular text-foreground hover:bg-surface"
        onClick={props.onAdd}
      >
        {language.t("settings.agents.skills.action.add")}
      </button>
    </div>
  )
}

const ConfiguredRecordSection: Component<{
  title: string
  empty: string
  items: Record<string, unknown>
  icon: RuntimeIcon
  hideTitle?: boolean
  onEdit: (name: string) => void
  onDelete: (name: string) => void
}> = (props) => {
  const language = useLanguage()
  const entries = createMemo(() => Object.entries(props.items).sort(([a], [b]) => a.localeCompare(b)))

  return (
    <div>
      <Show when={!props.hideTitle}>
        <SectionTitle title={props.title} />
      </Show>
      <SettingsGroup>
        <Show when={safeArray(entries()).length > 0} fallback={<EmptyState message={props.empty} />}>
          <For each={safeArray(entries())}>
            {([name, value]) => (
              <RuntimeRow
                icon={props.icon}
                title={name}
                description={humanSummary(value)}
                tags={[language.t("settings.management.tag.configured")]}
                actions={
                  <>
                    <IconButton
                      icon="edit"
                      variant="ghost"
                      onClick={() => props.onEdit(name)}
                      aria-label={language.t("settings.management.action.edit")}
                    />
                    <IconButton
                      icon="trash"
                      variant="ghost"
                      onClick={() => props.onDelete(name)}
                      aria-label={language.t("settings.management.action.delete")}
                    />
                  </>
                }
              />
            )}
          </For>
        </Show>
      </SettingsGroup>
    </div>
  )
}

const McpRow: Component<{
  name: string
  status: McpStatus
  disabled: boolean
  onToggle: () => void
  onView: () => void
  onEdit?: () => void
  onDelete?: () => void
}> = (props) => {
  const language = useLanguage()
  const status = () => props.status.status
  const label = () => language.t(statusLabels[status()])
  const error = () =>
    props.status.status === "failed" || props.status.status === "needs_client_registration"
      ? props.status.error
      : undefined
  const configurable = () => !!props.onEdit || !!props.onDelete
  // MCP 图标色按名字保持稳定的识别色；连接状态标签则分开使用状态 surface、文字和边框角色。
  const accent = createMemo(() => appIcon(props.name, { fallback: "mcp" }).to)

  return (
    <div class="flex min-w-0 items-center gap-3 border-t border-border px-4 py-3 transition-colors first:border-t-0 hover:bg-hover">
      <AppIcon seed={props.name} fallback="mcp" />
      <div class="flex min-w-0 flex-1 flex-col">
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <span class="size-1.5 shrink-0 rounded-full" style={{ background: accent() }} />
          <span class="truncate text-13-medium text-foreground">{props.name}</span>
          <Tag
            classList={{
              "border-success-base/35 bg-surface-success-weak text-success-base": status() === "connected",
              "border-critical-base/35 bg-surface-critical-weak text-critical-base": status() === "failed",
              "border-warning-base/35 bg-surface-warning-weak text-warning-base":
                status() === "needs_auth" || status() === "needs_client_registration",
              "border-border bg-surface text-foreground-subtle":
                status() !== "connected" &&
                status() !== "failed" &&
                status() !== "needs_auth" &&
                status() !== "needs_client_registration",
            }}
          >
            {label()}
          </Tag>
        </div>
        <Show when={error()}>
          <span class="mt-0.5 truncate text-12-regular text-foreground-subtle">{error()}</span>
        </Show>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <Show when={configurable()}>
          <Switch checked={status() === "connected"} disabled={props.disabled} onChange={props.onToggle} hideLabel>
            {props.name}
          </Switch>
        </Show>
        <IconButton
          icon="eye"
          variant="ghost"
          onClick={props.onView}
          aria-label={language.t("settings.management.action.view")}
        />
        <Show when={props.onEdit}>
          {(onEdit) => (
            <IconButton
              icon="edit"
              variant="ghost"
              onClick={onEdit()}
              aria-label={language.t("settings.management.action.edit")}
            />
          )}
        </Show>
        <Show when={props.onDelete}>
          {(onDelete) => (
            <IconButton
              icon="trash"
              variant="ghost"
              onClick={onDelete()}
              aria-label={language.t("settings.management.action.delete")}
            />
          )}
        </Show>
        <Show when={configurable()}>
          <IconButton
            icon="reset"
            variant="ghost"
            disabled={props.disabled}
            onClick={props.onToggle}
            aria-label={language.t("settings.management.action.retry")}
          />
        </Show>
      </div>
    </div>
  )
}
