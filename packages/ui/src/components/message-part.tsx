import { useElapsedClock } from "./elapsed-clock"
import { reasoningPreview } from "./reasoning-preview"
import {
  Component,
  createEffect,
  createMemo,
  createSignal,
  untrack,
  For,
  Match,
  onMount,
  Show,
  Switch,
  onCleanup,
  Index,
  type JSX,
} from "solid-js"
import { createStore } from "solid-js/store"
import stripAnsi from "strip-ansi"
import { Dynamic, Portal } from "solid-js/web"
import {
  AgentPart,
  AssistantMessage,
  FilePart,
  Message as MessageType,
  Part as PartType,
  ReasoningPart,
  Session,
  TextPart,
  ToolPart,
  UserMessage,
  Todo,
  QuestionAnswer,
  QuestionInfo,
} from "@novaway/sdk/v2"
import { useData } from "../context"
import { useFileComponent } from "../context/file"
import { useDialog } from "../context/dialog"
import { type UiI18n, useI18n } from "../context/i18n"
import { writeClipboard } from "../util/clipboard"
import { agentAvatarSrc } from "../util/agent-avatar"
import { BasicTool, GenericTool } from "./basic-tool"
import { toolImageAttachments, type ToolAttachment } from "./tool-attachments"

export { BasicTool } from "./basic-tool"
import { MediaToolbar } from "./media-toolbar"
import { Accordion } from "./accordion"
import { StickyAccordionHeader } from "./sticky-accordion-header"
import { Collapsible } from "./collapsible"
import { FileIcon } from "./file-icon"
import { FileReferenceText } from "./file-reference-text"
import { fileReferences } from "./markdown-file-path"
import { Icon } from "./icon"
import { Checkbox } from "./checkbox"
import { DiffChanges } from "./diff-changes"
import { Markdown } from "./markdown"
import { canAppendPlainTail, plainParagraphText } from "./markdown-stream"
import { ImagePreview } from "./image-preview"
import { getDirectory as _getDirectory, getFilename } from "@novaway/core/util/path"
import { checksum } from "@novaway/core/util/encode"
import { Tooltip } from "./tooltip"
import { IconButton } from "./icon-button"
import { Breathing } from "./breathing"
import { TextShimmer } from "./text-shimmer"
import { AnimatedCountList } from "./tool-count-summary"
import { ToolStatusTitle } from "./tool-status-title"
import { toolActionKey } from "./tool-title"
import { ToolFileChips } from "./tool-file-chips"
import { patchFiles } from "./apply-patch-file"
import { animate } from "../util/motion"
import { useLocation } from "@solidjs/router"
import { attached, inline, kind } from "./message-file"
import { ReasoningIndicator } from "./reasoning-indicator"

function ShellSubmessage(props: { text: string; animate?: boolean }) {
  let widthRef: HTMLSpanElement | undefined
  let valueRef: HTMLSpanElement | undefined

  onMount(() => {
    if (!props.animate) return
    requestAnimationFrame(() => {
      if (widthRef) {
        animate(widthRef, { width: "auto" }, { type: "spring", visualDuration: 0.25, bounce: 0 })
      }
      if (valueRef) {
        animate(valueRef, { opacity: 1, filter: "blur(0px)" }, { duration: 0.32, ease: [0.16, 1, 0.3, 1] })
      }
    })
  })

  return (
    <span data-component="shell-submessage">
      <span ref={widthRef} data-slot="shell-submessage-width" style={{ width: props.animate ? "0px" : undefined }}>
        <span data-slot="basic-tool-tool-subtitle">
          <span
            ref={valueRef}
            data-slot="shell-submessage-value"
            style={props.animate ? { opacity: 0, filter: "blur(2px)" } : undefined}
          >
            {props.text}
          </span>
        </span>
      </span>
    </span>
  )
}

interface Diagnostic {
  range: {
    start: { line: number; character: number }
    end: { line: number; character: number }
  }
  message: string
  severity?: number
}

function getDiagnostics(
  diagnosticsByFile: Record<string, Diagnostic[]> | undefined,
  filePath: string | undefined,
): Diagnostic[] {
  if (!diagnosticsByFile || !filePath) return []
  const diagnostics = diagnosticsByFile[filePath] ?? []
  return diagnostics.filter((d) => d.severity === 1).slice(0, 3)
}

/**
 * Tool metadata is sent once while a tool is running and again when it finishes.
 * Keep the renderer tolerant of either shape so a streamed metadata update cannot
 * make the completed row lose its file name or its diff.
 */
function filePathOf(metadata: Record<string, any> | undefined, input: Record<string, any>, title?: string) {
  const candidates = [
    metadata?.filediff?.file,
    metadata?.filediff?.filePath,
    metadata?.fileDiff?.file,
    metadata?.fileDiff?.filePath,
    metadata?.filepath,
    metadata?.filePath,
    metadata?.path,
    metadata?.file,
    metadata?.filename,
    input.filePath,
    input.file_path,
    input.filepath,
    input.path,
    input.file,
    input.filename,
    title,
  ]
  return candidates.find((value): value is string => typeof value === "string" && value.length > 0) ?? ""
}

function fileDiffOf(metadata: Record<string, any> | undefined, input: Record<string, any>, title?: string) {
  const direct = metadata?.filediff
  if (direct && typeof direct === "object") return direct

  const file = filePathOf(metadata, input, title)
  const patch = metadata?.diff
  if (typeof file === "string" && typeof patch === "string" && patch) {
    return {
      file,
      patch,
      additions: Number(metadata?.additions) || 0,
      deletions: Number(metadata?.deletions) || 0,
    }
  }

  return undefined
}

function fileDiffView(filediff: Record<string, any> | undefined, input: Record<string, any>, filePath: string) {
  const hasPatch = typeof filediff?.patch === "string" && filediff.patch.length > 0
  const before =
    !hasPatch && typeof filediff?.before === "string" ? filediff.before : !hasPatch ? input.oldString : undefined
  const after =
    !hasPatch && typeof filediff?.after === "string" ? filediff.after : !hasPatch ? input.newString : undefined

  // Prefer complete contents when available. This bypasses patch parsing and
  // guarantees Pierre receives a real diff model with deletion/addition lines.
  if (!hasPatch && (typeof before === "string" || typeof after === "string")) {
    return fromContents({
      file: filePath,
      before: typeof before === "string" ? before : "",
      after: typeof after === "string" ? after : "",
      additions: Number(filediff?.additions) || undefined,
      deletions: Number(filediff?.deletions) || undefined,
      status: "modified",
    }).fileDiff
  }

  if (!filediff || !filePath) return undefined
  try {
    return normalize({
      file: filediff.file || filePath,
      patch: typeof filediff.patch === "string" ? filediff.patch : undefined,
      additions: Number(filediff.additions) || 0,
      deletions: Number(filediff.deletions) || 0,
      status: "modified",
    }).fileDiff
  } catch {
    return undefined
  }
}

function DiagnosticsDisplay(props: { diagnostics: Diagnostic[] }): JSX.Element {
  const i18n = useI18n()
  return (
    <Show when={props.diagnostics.length > 0}>
      <div data-component="diagnostics">
        <For each={props.diagnostics}>
          {(diagnostic) => (
            <div data-slot="diagnostic">
              <span data-slot="diagnostic-label">{i18n.t("ui.messagePart.diagnostic.error")}</span>
              <span data-slot="diagnostic-location">
                [{diagnostic.range.start.line + 1}:{diagnostic.range.start.character + 1}]
              </span>
              <span data-slot="diagnostic-message">{diagnostic.message}</span>
            </div>
          )}
        </For>
      </div>
    </Show>
  )
}

export type LinkOpenHandler = (url: string) => boolean | void

export interface MessageProps {
  message: MessageType
  parts: PartType[]
  actions?: UserActions
  showAssistantCopyPartID?: string | null
  showReasoningSummaries?: boolean
  onFileOpen?: (path: string) => void
  onLinkOpen?: LinkOpenHandler
}

export type SessionAction = (input: { sessionID: string; messageID: string }) => Promise<void> | void

export type UserActions = {
  fork?: SessionAction
  revert?: SessionAction
}

export interface MessagePartProps {
  part: PartType
  message: MessageType
  hideDetails?: boolean
  defaultOpen?: boolean
  deferToolContent?: boolean
  deferStreaming?: boolean
  showAssistantCopyPartID?: string | null
  turnDurationMs?: number
  onFileOpen?: (path: string) => void
  onLinkOpen?: LinkOpenHandler
  /** Active surface renderer selected by the host from the current plugin snapshot. */
  pluginRenderer?: PartComponent
}

export type PartComponent = Component<MessagePartProps>

export const PART_MAPPING: Record<string, PartComponent | undefined> = {}

// Catch up immediately once text falls behind, without rendering every delta synchronously.
const TEXT_RENDER_CATCHUP_BACKLOG = 0
const TEXT_RENDER_SNAP = /[\s.,!?;:)\]]/

function step(size: number) {
  if (size <= 12) return 2
  if (size <= 48) return 4
  if (size <= 96) return 8
  return Math.min(24, Math.ceil(size / 8))
}

function next(text: string, start: number) {
  const end = Math.min(text.length, start + step(text.length - start))
  const max = Math.min(text.length, end + 8)
  for (let i = end; i < max; i++) {
    if (TEXT_RENDER_SNAP.test(text[i] ?? "")) return i + 1
  }
  return end
}

function createPacedValue(getValue: () => string, live?: () => boolean) {
  const [value, setValue] = createSignal(getValue())
  let shown = getValue()
  let frame: number | undefined

  const clear = () => {
    if (frame === undefined) return
    cancelAnimationFrame(frame)
    frame = undefined
  }

  const sync = (text: string) => {
    shown = text
    setValue(text)
  }

  const run = () => {
    frame = undefined
    const text = getValue()
    if (!live?.()) {
      sync(text)
      return
    }
    if (!text.startsWith(shown) || text.length <= shown.length) {
      sync(text)
      return
    }
    const backlog = text.length - shown.length
    if (backlog > TEXT_RENDER_CATCHUP_BACKLOG) {
      sync(text)
      return
    }
    const end = next(text, shown.length)
    sync(text.slice(0, end))
    if (end < text.length) frame = requestAnimationFrame(run)
  }

  createEffect(() => {
    const text = getValue()
    if (!live?.()) {
      clear()
      sync(text)
      return
    }
    if (!text.startsWith(shown) || text.length < shown.length) {
      clear()
      sync(text)
      return
    }
    if (text.length === shown.length || frame !== undefined) return
    frame = requestAnimationFrame(run)
  })

  onCleanup(() => {
    clear()
  })

  return value
}

const LARGE_PLAIN_STREAM_THRESHOLD = 16_384

type TextChunks = { baseText: string; chunks: readonly string[]; length: number }
type MarkdownProps = {
  text: string
  cacheKey: string
  streaming: boolean
  onFileOpen?: (path: string) => void
  onLinkOpen?: LinkOpenHandler
}

function isPlainStream(text: string) {
  return text.split(/\r?\n[ \t]*\r?\n+/).every((paragraph) => plainParagraphText(paragraph) !== undefined)
}

function isLargePlainStream(text: string) {
  return text.length > LARGE_PLAIN_STREAM_THRESHOLD && isPlainStream(text)
}

function PacedMarkdown(props: MarkdownProps & { chunks?: () => TextChunks | undefined }) {
  const base = createMemo(() => props.chunks?.()?.baseText)
  const plain = createMemo(() => {
    const text = base()
    return text !== undefined && isPlainStream(text)
  })
  const richText = () => {
    const state = props.chunks?.()
    return state ? state.baseText + state.chunks.join("") : props.text
  }
  return (
    <Show
      when={plain()}
      fallback={
        <Show when={isLargePlainStream(props.text)} fallback={<PacedMarkdownContent {...props} text={richText()} />}>
          <Markdown
            text={props.text}
            cacheKey={props.cacheKey}
            streaming={props.streaming}
            onFileOpen={props.onFileOpen}
            onLinkOpen={props.onLinkOpen}
          />
        </Show>
      }
    >
      <ChunkedPlainMarkdown chunks={props.chunks!} {...props} />
    </Show>
  )
}

function ChunkedPlainMarkdown(props: MarkdownProps & { chunks: () => TextChunks | undefined }) {
  const baseText = () => props.text
  const fullText = () => {
    const state = props.chunks()
    return state ? state.baseText + state.chunks.join("") : baseText()
  }
  const [fallback, setFallback] = createSignal(!isPlainStream(baseText()))
  let root: HTMLDivElement | undefined
  let consumed = 0

  createEffect(() => {
    const state = props.chunks()
    const element = root
    if (!state || !element || fallback()) return
    if (state.baseText !== baseText() || !isPlainStream(state.baseText)) {
      setFallback(true)
      return
    }
    while (consumed < state.chunks.length) {
      const chunk = state.chunks[consumed]
      if (!canAppendPlainTail(chunk)) {
        setFallback(true)
        return
      }
      const paragraph = element.lastElementChild
      const textNode = paragraph?.firstChild
      if (!(paragraph instanceof HTMLParagraphElement) || !(textNode instanceof Text) || textNode !== paragraph.lastChild) {
        setFallback(true)
        return
      }
      const boundary = textNode.data.slice(-300).match(/\S+$/)?.[0] ?? ""
      if (fileReferences(boundary + chunk).length) {
        setFallback(true)
        return
      }
      textNode.appendData(chunk)
      consumed++
    }
  })

  return (
    <Show
      when={fallback()}
      fallback={
        <Markdown
          ref={(element) => (root = element)}
          text={baseText()}
          cacheKey={props.cacheKey}
          streaming={props.streaming}
          onFileOpen={props.onFileOpen}
          onLinkOpen={props.onLinkOpen}
        />
      }
    >
      <Markdown
        text={fullText()}
        cacheKey={props.cacheKey}
        streaming={props.streaming}
        onFileOpen={props.onFileOpen}
        onLinkOpen={props.onLinkOpen}
      />
    </Show>
  )
}

function PacedMarkdownContent(props: MarkdownProps) {
  const value = createPacedValue(
    () => props.text,
    () => props.streaming,
  )
  return (
    <Show when={value()}>
      <Markdown
        text={value()}
        cacheKey={props.cacheKey}
        streaming={props.streaming}
        onFileOpen={props.onFileOpen}
        onLinkOpen={props.onLinkOpen}
      />
    </Show>
  )
}

function relativizeProjectPath(path: string, directory?: string) {
  if (!path) return ""
  if (!directory) return path
  if (directory === "/") return path
  if (directory === "\\") return path
  if (path === directory) return ""

  const separator = directory.includes("\\") ? "\\" : "/"
  const prefix = directory.endsWith(separator) ? directory : directory + separator
  if (!path.startsWith(prefix)) return path
  return path.slice(directory.length)
}

function getDirectory(path: string | undefined) {
  const data = useData()
  return relativizeProjectPath(_getDirectory(path), data.directory)
}

import type { IconProps } from "./icon"
import { fromContents, normalize } from "./session-diff"

export type ToolInfo = {
  icon: IconProps["name"]
  title: string
  subtitle?: string
}

function agentTitle(i18n: UiI18n, type?: string) {
  if (!type) return i18n.t("ui.tool.agent.default")
  return i18n.t("ui.tool.agent", { type })
}

const agentTones: Record<string, string> = {
  ask: "var(--icon-agent-ask-base)",
  build: "var(--icon-agent-build-base)",
  docs: "var(--icon-agent-docs-base)",
  plan: "var(--icon-agent-plan-base)",
}

const agentPalette = [
  "var(--icon-agent-ask-base)",
  "var(--icon-agent-build-base)",
  "var(--icon-agent-docs-base)",
  "var(--icon-agent-plan-base)",
]

function tone(name: string) {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return agentPalette[hash % agentPalette.length]
}

function taskAgent(
  raw: unknown,
  list?: readonly { name: string; color?: string }[],
): { name?: string; color?: string } {
  if (typeof raw !== "string" || !raw) return {}
  const key = raw.toLowerCase()
  const item = list?.find((entry) => entry.name === raw || entry.name.toLowerCase() === key)
  return {
    name: item?.name ?? `${raw[0]!.toUpperCase()}${raw.slice(1)}`,
    color: item?.color ?? agentTones[key] ?? tone(key),
  }
}

function webSearchProviderLabel(provider: unknown) {
  if (provider === "parallel") return "Parallel Web Search"
  if (provider === "exa") return "Exa Web Search"
  return "Web Search"
}

export function getToolInfo(
  tool: string,
  input: any = {},
  metadata: Record<string, unknown> | undefined = {},
): ToolInfo {
  const i18n = useI18n()
  switch (tool) {
    case "read":
      return {
        icon: "glasses",
        title: i18n.t("ui.tool.read"),
        subtitle: input.filePath ? getFilename(input.filePath) : undefined,
      }
    case "list":
      return {
        icon: "bullet-list",
        title: i18n.t("ui.tool.list"),
        subtitle: input.path ? getFilename(input.path) : undefined,
      }
    case "glob":
      return {
        icon: "magnifying-glass-menu",
        title: i18n.t("ui.tool.glob"),
        subtitle: input.pattern,
      }
    case "grep":
      return {
        icon: "magnifying-glass-menu",
        title: i18n.t("ui.tool.grep"),
        subtitle: input.pattern,
      }
    case "webfetch":
      return {
        icon: "window-cursor",
        title: i18n.t("ui.tool.webfetch"),
        subtitle: input.url,
      }
    case "websearch":
      return {
        icon: "window-cursor",
        title: webSearchProviderLabel(metadata?.provider),
        subtitle: input.query,
      }
    case "task": {
      const type =
        typeof input.subagent_type === "string" && input.subagent_type
          ? input.subagent_type[0]!.toUpperCase() + input.subagent_type.slice(1)
          : undefined
      return {
        icon: "task",
        title: agentTitle(i18n, type),
        subtitle: input.description,
      }
    }
    case "bash":
      return {
        icon: "console",
        title: i18n.t("ui.tool.shell"),
        subtitle: input.description,
      }
    case "edit":
      return {
        icon: "code-lines",
        title: i18n.t("ui.messagePart.title.edit"),
        subtitle: input.filePath ? getFilename(input.filePath) : undefined,
      }
    case "write":
      return {
        icon: "code-lines",
        title: i18n.t("ui.messagePart.title.write"),
        subtitle: input.filePath ? getFilename(input.filePath) : undefined,
      }
    case "apply_patch":
      return {
        icon: "code-lines",
        title: i18n.t("ui.tool.patch"),
        subtitle: input.files?.length
          ? `${input.files.length} ${i18n.t(input.files.length > 1 ? "ui.common.file.other" : "ui.common.file.one")}`
          : undefined,
      }
    case "todowrite":
      return {
        icon: "checklist",
        title: i18n.t("ui.tool.todos"),
      }
    case "question":
      return {
        icon: "bubble-5",
        title: i18n.t("ui.tool.questions"),
      }
    case "skill":
      return {
        icon: "brain",
        title: input.name || i18n.t("ui.tool.skill"),
      }
    default:
      return {
        icon: "mcp",
        title: tool,
      }
  }
}

function urls(text: string | undefined) {
  if (!text) return []
  const seen = new Set<string>()
  return [...text.matchAll(/https?:\/\/[^\s<>"'`)\]]+/g)]
    .map((item) => item[0].replace(/[),.;:!?]+$/g, ""))
    .filter((item) => {
      if (seen.has(item)) return false
      seen.add(item)
      return true
    })
}

function sessionLink(id: string | undefined, path: string, href?: (id: string) => string | undefined) {
  if (!id) return

  const direct = href?.(id)
  if (direct) return direct

  const idx = path.indexOf("/session")
  if (idx === -1) return
  return `${path.slice(0, idx)}/session/${id}`
}

function currentSession(path: string) {
  return path.match(/\/session\/([^/?#]+)/)?.[1]
}

function taskSession(
  input: Record<string, any>,
  path: string,
  sessions: Session[] | undefined,
  agents?: readonly { name: string; color?: string }[],
) {
  const parentID = currentSession(path)
  if (!parentID) return
  const description = typeof input.description === "string" ? input.description : ""
  const agent = taskAgent(input.subagent_type, agents).name
  return (sessions ?? [])
    .filter((session) => session.parentID === parentID && !session.time?.archived)
    .filter((session) => (description ? session.title.startsWith(description) : true))
    .filter((session) => (agent ? session.title.includes(`@${agent}`) : true))
    .sort((a, b) => (b.time.created ?? 0) - (a.time.created ?? 0))[0]?.id
}

const CONTEXT_GROUP_TOOLS = new Set(["read", "glob", "grep", "list"])
// todowrite 曾在这里被隐藏;现在聊天区按待办清单分组,待办创建/更新的工具卡
// 是分组锚点(与原型一致),不再隐藏。todoedit 一直都可见。
const HIDDEN_TOOLS = new Set<string>([])

function list<T>(value: T[] | undefined | null, fallback: T[]) {
  if (Array.isArray(value)) return value
  return fallback
}

function same<T>(a: readonly T[] | undefined, b: readonly T[] | undefined) {
  if (a === b) return true
  if (!a || !b) return false
  if (a.length !== b.length) return false
  return a.every((x, i) => x === b[i])
}

export type PartRef = {
  messageID: string
  partID: string
}

export type PartGroup =
  | {
      key: string
      type: "part"
      ref: PartRef
    }
  | {
      key: string
      type: "context"
      refs: PartRef[]
    }
  | {
      key: string
      type: "reasoning"
      refs: PartRef[]
    }

function sameRef(a: PartRef, b: PartRef) {
  return a.messageID === b.messageID && a.partID === b.partID
}

function sameGroup(a: PartGroup, b: PartGroup) {
  if (a === b) return true
  if (a.key !== b.key) return false
  if (a.type !== b.type) return false
  if (a.type === "part") {
    if (b.type !== "part") return false
    return sameRef(a.ref, b.ref)
  }
  if (b.type !== a.type) return false
  if (a.refs.length !== b.refs.length) return false
  return a.refs.every((ref, i) => sameRef(ref, b.refs[i]!))
}

export function sameGroups(a: readonly PartGroup[] | undefined, b: readonly PartGroup[] | undefined) {
  if (a === b) return true
  if (!a || !b) return false
  if (a.length !== b.length) return false
  return a.every((item, i) => sameGroup(item, b[i]!))
}

export function groupParts(parts: { messageID: string; part: PartType }[]) {
  const result: PartGroup[] = []
  let start = -1
  let reasoning: PartRef[] = []

  const flush = (end: number) => {
    if (start < 0) return
    const first = parts[start]
    const last = parts[end]
    if (!first || !last) {
      start = -1
      return
    }
    result.push({
      key: `context:${first.part.id}`,
      type: "context",
      refs: parts.slice(start, end + 1).map((item) => ({
        messageID: item.messageID,
        partID: item.part.id,
      })),
    })
    start = -1
  }

  // 连续的 reasoning 片段合并成一张「思考过程」卡片：部分网关（内置网关）会把一条思考
  // 拆成很多段落库，展示层再按段渲染就会出现一整屏的思考卡片。
  const flushReasoning = () => {
    if (reasoning.length === 0) return
    const first = reasoning[0]
    result.push({
      key: `reasoning:${first.messageID}:${first.partID}`,
      type: "reasoning",
      refs: reasoning,
    })
    reasoning = []
  }

  parts.forEach((item, index) => {
    if (item.part.type === "reasoning") {
      flush(index - 1)
      reasoning.push({ messageID: item.messageID, partID: item.part.id })
      return
    }

    flushReasoning()

    if (isContextGroupTool(item.part)) {
      if (start < 0) start = index
      return
    }

    flush(index - 1)
    result.push({
      key: `part:${item.messageID}:${item.part.id}`,
      type: "part",
      ref: {
        messageID: item.messageID,
        partID: item.part.id,
      },
    })
  })

  flushReasoning()
  flush(parts.length - 1)
  return result
}

/** 把同一段思考的多个 part 拼回一个 part（id / 时间沿用首尾片段）。 */
export function mergeReasoningParts(parts: ReasoningPart[]) {
  const first = parts[0]
  if (!first) return
  if (parts.length === 1) return first
  const last = parts[parts.length - 1]
  return {
    ...first,
    text: parts.map((part) => part.text).join(""),
    time: { start: first.time.start, end: last.time.end ?? first.time.end },
  } satisfies ReasoningPart
}

function index<T extends { id: string }>(items: readonly T[]) {
  return new Map(items.map((item) => [item.id, item] as const))
}

export function renderable(part: PartType, showReasoningSummaries = true) {
  if (part.type === "tool") {
    if (HIDDEN_TOOLS.has(part.tool)) return false
    if (part.tool === "question") return part.state.status !== "pending" && part.state.status !== "running"
    return true
  }
  if (part.type === "text") return !part.synthetic && !!part.text?.trim()
  if (part.type === "reasoning") return showReasoningSummaries && !!part.text?.trim()
  return !!PART_MAPPING[part.type]
}

function toolDefaultOpen(tool: string, shell = false, edit = false) {
  if (tool === "bash") return shell
  if (tool === "edit" || tool === "write" || tool === "apply_patch") return edit
}

export function partDefaultOpen(part: PartType, shell = false, edit = false) {
  if (part.type !== "tool") return
  return toolDefaultOpen(part.tool, shell, edit)
}

export function AssistantParts(props: {
  messages: AssistantMessage[]
  showAssistantCopyPartID?: string | null
  turnDurationMs?: number
  working?: boolean
  showReasoningSummaries?: boolean
  shellToolDefaultOpen?: boolean
  editToolDefaultOpen?: boolean
}) {
  const data = useData()
  const emptyParts: PartType[] = []
  const emptyTools: ToolPart[] = []
  const msgs = createMemo(() => index(props.messages))
  const part = createMemo(
    () =>
      new Map(
        props.messages.map((message) => [message.id, index(list(data.store.part?.[message.id], emptyParts))] as const),
      ),
  )

  const grouped = createMemo(
    () =>
      groupParts(
        props.messages.flatMap((message) =>
          list(data.store.part?.[message.id], emptyParts)
            .filter((part) => renderable(part, props.showReasoningSummaries ?? true))
            .map((part) => ({
              messageID: message.id,
              part,
            })),
        ),
      ),
    [] as PartGroup[],
    { equals: sameGroups },
  )

  const last = createMemo(() => grouped().at(-1)?.key)

  return (
    <Index each={grouped()}>
      {(entryAccessor) => {
        const entryType = createMemo(() => entryAccessor().type)

        return (
          <Switch>
            <Match when={entryType() === "context"}>
              {(() => {
                const parts = createMemo(
                  () => {
                    const entry = entryAccessor()
                    if (entry.type !== "context") return emptyTools
                    return entry.refs
                      .map((ref) => part().get(ref.messageID)?.get(ref.partID))
                      .filter((part): part is ToolPart => !!part && isContextGroupTool(part))
                  },
                  emptyTools,
                  { equals: same },
                )
                const busy = createMemo(() => props.working && last() === entryAccessor().key)

                return (
                  <Show when={parts().length > 0}>
                    <ContextToolGroup parts={parts()} busy={busy()} />
                  </Show>
                )
              })()}
            </Match>
            <Match when={entryType() === "reasoning"}>
              {(() => {
                const message = createMemo(() => {
                  const entry = entryAccessor()
                  if (entry.type !== "reasoning") return
                  return msgs().get(entry.refs[0]?.messageID ?? "")
                })
                const item = createMemo(() => {
                  const entry = entryAccessor()
                  if (entry.type !== "reasoning") return
                  return mergeReasoningParts(
                    entry.refs
                      .map((ref) => part().get(ref.messageID)?.get(ref.partID))
                      .filter((part): part is ReasoningPart => part?.type === "reasoning"),
                  )
                })

                return (
                  <Show when={message()}>
                    <Show when={item()}>
                      <Part
                        part={item()!}
                        message={message()!}
                        showAssistantCopyPartID={props.showAssistantCopyPartID}
                        turnDurationMs={props.turnDurationMs}
                      />
                    </Show>
                  </Show>
                )
              })()}
            </Match>
            <Match when={entryType() === "part"}>
              {(() => {
                const message = createMemo(() => {
                  const entry = entryAccessor()
                  if (entry.type !== "part") return
                  return msgs().get(entry.ref.messageID)
                })
                const item = createMemo(() => {
                  const entry = entryAccessor()
                  if (entry.type !== "part") return
                  return part().get(entry.ref.messageID)?.get(entry.ref.partID)
                })

                return (
                  <Show when={message()}>
                    <Show when={item()}>
                      <Part
                        part={item()!}
                        message={message()!}
                        showAssistantCopyPartID={props.showAssistantCopyPartID}
                        turnDurationMs={props.turnDurationMs}
                        defaultOpen={partDefaultOpen(item()!, props.shellToolDefaultOpen, props.editToolDefaultOpen)}
                      />
                    </Show>
                  </Show>
                )
              })()}
            </Match>
          </Switch>
        )
      }}
    </Index>
  )
}

function isContextGroupTool(part: PartType): part is ToolPart {
  return part.type === "tool" && CONTEXT_GROUP_TOOLS.has(part.tool)
}

function contextToolDetail(part: ToolPart): string | undefined {
  const info = getToolInfo(
    part.tool,
    part.state.input ?? {},
    "metadata" in part.state ? part.state.metadata : undefined,
  )
  if (info.subtitle) return info.subtitle
  if (part.state.status === "error") return part.state.error
  if ((part.state.status === "running" || part.state.status === "completed") && part.state.title)
    return part.state.title
  const description = part.state.input?.description
  if (typeof description === "string") return description
  return undefined
}

function contextToolTrigger(part: ToolPart, i18n: ReturnType<typeof useI18n>) {
  const input = (part.state.input ?? {}) as Record<string, unknown>
  const path = typeof input.path === "string" ? input.path : "/"
  const filePath = typeof input.filePath === "string" ? input.filePath : undefined
  const pattern = typeof input.pattern === "string" ? input.pattern : undefined
  const include = typeof input.include === "string" ? input.include : undefined
  const offset = typeof input.offset === "number" ? input.offset : undefined
  const limit = typeof input.limit === "number" ? input.limit : undefined

  switch (part.tool) {
    case "read": {
      const args: string[] = []
      if (offset !== undefined) args.push("offset=" + offset)
      if (limit !== undefined) args.push("limit=" + limit)
      return {
        title: i18n.t("ui.tool.read"),
        subtitle: filePath ? getFilename(filePath) : "",
        filePath,
        args,
      }
    }
    case "list":
      return {
        title: i18n.t("ui.tool.list"),
        subtitle: getDirectory(path),
      }
    case "glob":
      return {
        title: i18n.t("ui.tool.glob"),
        subtitle: getDirectory(path),
        args: pattern ? ["pattern=" + pattern] : [],
      }
    case "grep": {
      const args: string[] = []
      if (pattern) args.push("pattern=" + pattern)
      if (include) args.push("include=" + include)
      return {
        title: i18n.t("ui.tool.grep"),
        subtitle: getDirectory(path),
        args,
      }
    }
    default: {
      const info = getToolInfo(part.tool, input, "metadata" in part.state ? part.state.metadata : undefined)
      return {
        title: info.title,
        subtitle: info.subtitle || contextToolDetail(part),
        args: [],
      }
    }
  }
}

function contextToolSummary(parts: ToolPart[]) {
  const read = parts.filter((part) => part.tool === "read").length
  const search = parts.filter((part) => part.tool === "glob" || part.tool === "grep").length
  const list = parts.filter((part) => part.tool === "list").length
  return { read, search, list }
}

function ExaOutput(props: { output?: string }) {
  const links = createMemo(() => urls(props.output))

  return (
    <Show when={links().length > 0}>
      <div data-component="exa-tool-output">
        <div data-slot="exa-tool-links">
          <For each={links()}>
            {(url) => (
              <a
                data-slot="exa-tool-link"
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => event.stopPropagation()}
              >
                {url}
              </a>
            )}
          </For>
        </div>
      </div>
    </Show>
  )
}

export function registerPartComponent(type: string, component: PartComponent) {
  PART_MAPPING[type] = component
}

export function Message(props: MessageProps) {
  return (
    <Switch>
      <Match when={props.message.role === "user" && props.message}>
        {(userMessage) => (
          <UserMessageDisplay message={userMessage() as UserMessage} parts={props.parts} actions={props.actions} />
        )}
      </Match>
      <Match when={props.message.role === "assistant" && props.message}>
        {(assistantMessage) => (
          <AssistantMessageDisplay
            message={assistantMessage() as AssistantMessage}
            parts={props.parts}
            showAssistantCopyPartID={props.showAssistantCopyPartID}
            showReasoningSummaries={props.showReasoningSummaries}
            onFileOpen={props.onFileOpen}
            onLinkOpen={props.onLinkOpen}
          />
        )}
      </Match>
    </Switch>
  )
}

export function AssistantMessageDisplay(props: {
  message: AssistantMessage
  parts: PartType[]
  showAssistantCopyPartID?: string | null
  showReasoningSummaries?: boolean
  onFileOpen?: (path: string) => void
  onLinkOpen?: LinkOpenHandler
}) {
  const emptyTools: ToolPart[] = []
  const part = createMemo(() => index(props.parts))
  const grouped = createMemo(
    () =>
      groupParts(
        props.parts
          .filter((part) => renderable(part, props.showReasoningSummaries ?? true))
          .map((part) => ({
            messageID: props.message.id,
            part,
          })),
      ),
    [] as PartGroup[],
    { equals: sameGroups },
  )

  return (
    <Index each={grouped()}>
      {(entryAccessor) => {
        const entryType = createMemo(() => entryAccessor().type)

        return (
          <Switch>
            <Match when={entryType() === "context"}>
              {(() => {
                const parts = createMemo(
                  () => {
                    const entry = entryAccessor()
                    if (entry.type !== "context") return emptyTools
                    return entry.refs
                      .map((ref) => part().get(ref.partID))
                      .filter((part): part is ToolPart => !!part && isContextGroupTool(part))
                  },
                  emptyTools,
                  { equals: same },
                )

                return (
                  <Show when={parts().length > 0}>
                    <ContextToolGroup parts={parts()} />
                  </Show>
                )
              })()}
            </Match>
            <Match when={entryType() === "reasoning"}>
              {(() => {
                const item = createMemo(() => {
                  const entry = entryAccessor()
                  if (entry.type !== "reasoning") return
                  return mergeReasoningParts(
                    entry.refs
                      .map((ref) => part().get(ref.partID))
                      .filter((part): part is ReasoningPart => part?.type === "reasoning"),
                  )
                })

                return (
                  <Show when={item()}>
                    <Part
                      part={item()!}
                      message={props.message}
                      showAssistantCopyPartID={props.showAssistantCopyPartID}
                      onFileOpen={props.onFileOpen}
                      onLinkOpen={props.onLinkOpen}
                    />
                  </Show>
                )
              })()}
            </Match>
            <Match when={entryType() === "part"}>
              {(() => {
                const item = createMemo(() => {
                  const entry = entryAccessor()
                  if (entry.type !== "part") return
                  return part().get(entry.ref.partID)
                })

                return (
                  <Show when={item()}>
                    <Part
                      part={item()!}
                      message={props.message}
                      showAssistantCopyPartID={props.showAssistantCopyPartID}
                      onFileOpen={props.onFileOpen}
                      onLinkOpen={props.onLinkOpen}
                    />
                  </Show>
                )
              })()}
            </Match>
          </Switch>
        )
      }}
    </Index>
  )
}

export function ContextToolGroup(props: { parts: ToolPart[]; busy?: boolean }) {
  const i18n = useI18n()
  const [open, setOpen] = createSignal(false)
  const pending = createMemo(
    () =>
      !!props.busy || props.parts.some((part) => part.state.status === "pending" || part.state.status === "running"),
  )
  const summary = createMemo(() => contextToolSummary(props.parts))
  // 行首状态与工具行同一套(见 toolStatus)：这张卡不在 tool-part-wrapper 里,
  // 拿不到那个坑位,紧凑密度下徽标让位后就整行没图标,只能自己补一个。
  const status = createMemo(() => {
    if (props.parts.some((part) => part.state.status === "error")) return { tone: "error", icon: "lu-x" } as const
    if (pending()) return { tone: "active", icon: "lu-loader" } as const
    return { tone: "done", icon: "lu-check" } as const
  })

  return (
    <Collapsible
      open={open()}
      onOpenChange={setOpen}
      variant="ghost"
      class="tool-collapsible"
      data-timeline-part-ids={props.parts.map((part) => part.id).join(",")}
    >
      <Collapsible.Trigger>
        <div
          data-component="context-tool-group-trigger"
          data-tone={status().tone}
          class="relative rounded-[10px] px-3 py-2 transition-colors hover:bg-surface-interactive-weak"
        >
          <span
            data-slot="context-tool-group-title"
            class="min-w-0 flex items-center gap-2 text-14-medium text-foreground"
          >
            <span data-slot="tool-status-icon" data-tone={status().tone} aria-hidden="true">
              <Icon name={status().icon} size="small" class={status().tone === "active" ? "animate-spin" : undefined} />
            </span>
            <span
              data-slot="tool-badge-icon"
              class="grid size-7 place-items-center rounded-[8px] text-[var(--tool-category-2)]"
              style={{
                "background-color": "color-mix(in srgb, var(--tool-category-2) 14%, transparent)",
              }}
            >
              <Icon name="magnifying-glass" size="small" />
            </span>
            <span data-slot="context-tool-group-label" class="shrink-0">
              <ToolStatusTitle
                active={pending()}
                activeText={i18n.t("ui.sessionTurn.status.gatheringContext")}
                doneText={i18n.t("ui.sessionTurn.status.gatheredContext")}
                split={false}
              />
            </span>
            <span
              data-slot="context-tool-group-summary"
              class="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-normal text-foreground-subtle"
            >
              <AnimatedCountList
                items={[
                  {
                    key: "read",
                    count: summary().read,
                    one: i18n.t("ui.messagePart.context.read.one"),
                    other: i18n.t("ui.messagePart.context.read.other"),
                  },
                  {
                    key: "search",
                    count: summary().search,
                    one: i18n.t("ui.messagePart.context.search.one"),
                    other: i18n.t("ui.messagePart.context.search.other"),
                  },
                  {
                    key: "list",
                    count: summary().list,
                    one: i18n.t("ui.messagePart.context.list.one"),
                    other: i18n.t("ui.messagePart.context.list.other"),
                  },
                ]}
                fallback=""
              />
            </span>
          </span>
          <Collapsible.Arrow />
        </div>
      </Collapsible.Trigger>
      <Collapsible.Content>
        <div data-component="context-tool-group-list">
          <Index each={props.parts}>
            {(partAccessor) => {
              const trigger = createMemo(() => contextToolTrigger(partAccessor(), i18n))
              const running = createMemo(
                () => partAccessor().state.status === "pending" || partAccessor().state.status === "running",
              )
              return (
                <div data-slot="context-tool-group-item">
                  <div data-component="tool-trigger">
                    <div data-slot="basic-tool-tool-trigger-content">
                      <div data-slot="basic-tool-tool-info">
                        <div data-slot="basic-tool-tool-info-structured">
                          <div data-slot="basic-tool-tool-info-main">
                            <span data-slot="basic-tool-tool-title">
                              <TextShimmer text={trigger().title} active={running()} />
                            </span>
                            <Show when={!running() && trigger().subtitle}>
                              <span data-slot="basic-tool-tool-subtitle" data-file-reference="">
                                <Show when={trigger().filePath}>
                                  {(path) => <FileIcon node={{ path: path(), type: "file" }} />}
                                </Show>
                                {trigger().subtitle}
                              </span>
                            </Show>
                            <Show when={!running() && trigger().args?.length}>
                              <For each={trigger().args}>
                                {(arg) => <span data-slot="basic-tool-tool-arg">{arg}</span>}
                              </For>
                            </Show>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )
            }}
          </Index>
        </div>
      </Collapsible.Content>
    </Collapsible>
  )
}

function quoteAttachmentOf(
  part: PartType,
): { path?: string; label?: string; text?: string; comment?: string } | undefined {
  if (part.type !== "text" || !part.synthetic) return undefined
  const metadata = (part as TextPart & { metadata?: unknown }).metadata
  if (!metadata || typeof metadata !== "object") return undefined
  const raw = (metadata as Record<string, unknown>).quote
  if (!raw || typeof raw !== "object") return undefined
  const quote = raw as Record<string, unknown>
  if (typeof quote.path !== "string" && typeof quote.label !== "string") return undefined
  return {
    path: typeof quote.path === "string" ? quote.path : undefined,
    label: typeof quote.label === "string" ? quote.label : undefined,
    text: typeof quote.text === "string" ? quote.text : undefined,
    comment: typeof quote.comment === "string" ? quote.comment : undefined,
  }
}

export function UserMessageDisplay(props: { message: UserMessage; parts: PartType[]; actions?: UserActions }) {
  const data = useData()
  const dialog = useDialog()
  const i18n = useI18n()
  const [state, setState] = createStore({
    copied: false,
    busy: false,
  })
  const copied = () => state.copied
  const busy = () => state.busy

  const textPart = createMemo(
    () => props.parts?.find((p) => p.type === "text" && !(p as TextPart).synthetic) as TextPart | undefined,
  )

  const text = createMemo(() => textPart()?.text || "")

  const files = createMemo(() => (props.parts?.filter((p) => p.type === "file") as FilePart[]) ?? [])

  const attachments = createMemo(() => files().filter(attached))

  const inlineFiles = createMemo(() => files().filter(inline))

  const quoteAttachments = createMemo(() =>
    props.parts.flatMap((part) => {
      const quote = quoteAttachmentOf(part)
      return quote ? [quote] : []
    }),
  )

  const agents = createMemo(() => (props.parts?.filter((p) => p.type === "agent") as AgentPart[]) ?? [])

  const model = createMemo(() => {
    const providerID = props.message.model?.providerID
    const modelID = props.message.model?.modelID
    if (!providerID || !modelID) return ""
    const match = data.store.provider?.all?.find((p) => p.id === providerID)
    return match?.models?.[modelID]?.name ?? modelID
  })
  const timefmt = createMemo(() => new Intl.DateTimeFormat(i18n.locale(), { timeStyle: "short" }))

  const stamp = createMemo(() => {
    const created = props.message.time?.created
    if (typeof created !== "number") return ""
    return timefmt().format(created)
  })

  const metaHead = createMemo(() => {
    return ""
  })

  const metaTail = stamp

  const openImagePreview = (selected: FilePart) => {
    const images = attachments().filter((file) => kind(file) === "image")
    const items = images.map((file) => ({ src: file.url, alt: file.filename }))
    dialog.show(() => <ImagePreview src={selected.url} items={items} initial={images.indexOf(selected)} />)
  }

  const handleCopy = async () => {
    const content = text()
    if (!content) return
    if (await writeClipboard(content)) {
      setState("copied", true)
      setTimeout(() => setState("copied", false), 2000)
    }
  }

  const revert = () => {
    const act = props.actions?.revert
    if (!act || busy()) return
    setState("busy", true)
    void Promise.resolve()
      .then(() =>
        act({
          sessionID: props.message.sessionID,
          messageID: props.message.id,
        }),
      )
      .finally(() => setState("busy", false))
  }

  return (
    <div data-component="user-message" data-timeline-part-id={textPart()?.id}>
      <Show when={attachments().length > 0 || quoteAttachments().length > 0}>
        <div data-slot="user-message-attachments">
          <For each={quoteAttachments()}>
            {(quote) => (
              <div
                data-slot="user-message-attachment"
                data-type="quote"
                title={[quote.comment, quote.text].filter(Boolean).join("\n\n") || quote.label}
              >
                <div data-slot="user-message-attachment-file">
                  <Icon name="quote" />
                  <div data-slot="user-message-attachment-quote-body">
                    <span data-slot="user-message-attachment-name">
                      {quote.label || quote.path || i18n.t("ui.message.attachment.alt")}
                    </span>
                    <Show when={quote.comment}>
                      <span data-slot="user-message-attachment-comment">{quote.comment}</span>
                    </Show>
                    <Show when={!quote.comment && quote.text}>
                      <span data-slot="user-message-attachment-comment">{quote.text}</span>
                    </Show>
                  </div>
                </div>
              </div>
            )}
          </For>
          <For each={attachments()}>
            {(file) => {
              const type = kind(file)
              const name = file.filename ?? i18n.t("ui.message.attachment.alt")

              return (
                <div
                  data-slot="user-message-attachment"
                  role={type === "image" ? "button" : undefined}
                  tabIndex={type === "image" ? 0 : undefined}
                  onKeyDown={(event) => {
                    if (type !== "image" || !["Enter"," "].includes(event.key)) return
                    event.preventDefault()
                    event.stopPropagation()
                    openImagePreview(file)
                  }}
                  data-type={type}
                  data-clickable={type === "image" ? "true" : undefined}
                  title={type === "file" ? name : undefined}
                  onClick={() => {
                    if (type === "image") openImagePreview(file)
                  }}
                >
                  <Show
                    when={type === "image"}
                    fallback={
                      <div data-slot="user-message-attachment-file">
                        <FileIcon node={{ path: name, type: "file" }} />
                        <span data-slot="user-message-attachment-name">{name}</span>
                      </div>
                    }
                  >
                    <img data-slot="user-message-attachment-image" decoding="async" loading="lazy" src={file.url} alt={name} />
                  </Show>
                </div>
              )
            }}
          </For>
        </div>
      </Show>
      <Show when={text()}>
        <>
          <div data-slot="user-message-body">
            <div data-slot="user-message-text">
              <HighlightedText text={text()} references={inlineFiles()} agents={agents()} />
            </div>
          </div>
          <div data-slot="user-message-copy-wrapper">
            <Show when={metaHead() || metaTail()}>
              <span data-slot="user-message-meta-wrap">
                <Show when={metaHead()}>
                  <span data-slot="user-message-meta" class="text-12-regular text-foreground-subtle cursor-default">
                    {metaHead()}
                  </span>
                </Show>
                <Show when={metaHead() && metaTail()}>
                  <span data-slot="user-message-meta-sep" class="text-12-regular text-foreground-subtle cursor-default">
                    {"\u00A0\u00B7\u00A0"}
                  </span>
                </Show>
                <Show when={metaTail()}>
                  <span
                    data-slot="user-message-meta-tail"
                    class="text-12-regular text-foreground-subtle cursor-default"
                  >
                    {metaTail()}
                  </span>
                </Show>
              </span>
            </Show>
            <Show when={props.actions?.revert}>
              <Tooltip value={i18n.t("ui.message.revertMessage")} placement="top" gutter={4}>
                <IconButton
                  icon="reset"
                  size="normal"
                  variant="ghost"
                  disabled={!!busy()}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={(event) => {
                    event.stopPropagation()
                    revert()
                  }}
                  aria-label={i18n.t("ui.message.revertMessage")}
                />
              </Tooltip>
            </Show>
            <Tooltip
              value={copied() ? i18n.t("ui.message.copied") : i18n.t("ui.message.copyMessage")}
              placement="top"
              gutter={4}
            >
              <IconButton
                icon={copied() ? "check" : "copy"}
                size="normal"
                variant="ghost"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(event) => {
                  event.stopPropagation()
                  void handleCopy()
                }}
                aria-label={copied() ? i18n.t("ui.message.copied") : i18n.t("ui.message.copyMessage")}
              />
            </Tooltip>
          </div>
        </>
      </Show>
    </div>
  )
}

type HighlightSegment = { text: string; type?: "file" | "agent" }

function HighlightedText(props: { text: string; references: FilePart[]; agents: AgentPart[] }) {
  const segments = createMemo(() => {
    const text = props.text

    const allRefs: { start: number; end: number; type: "file" | "agent" }[] = [
      ...props.references
        .filter((r) => r.source?.text?.start !== undefined && r.source?.text?.end !== undefined)
        .map((r) => ({ start: r.source!.text!.start, end: r.source!.text!.end, type: "file" as const })),
      ...props.agents
        .filter((a) => a.source?.start !== undefined && a.source?.end !== undefined)
        .map((a) => ({ start: a.source!.start, end: a.source!.end, type: "agent" as const })),
    ].sort((a, b) => a.start - b.start)

    const result: HighlightSegment[] = []
    let lastIndex = 0

    for (const ref of allRefs) {
      if (ref.start < lastIndex) continue

      if (ref.start > lastIndex) {
        result.push({ text: text.slice(lastIndex, ref.start) })
      }

      result.push({ text: text.slice(ref.start, ref.end), type: ref.type })
      lastIndex = ref.end
    }

    if (lastIndex < text.length) {
      result.push({ text: text.slice(lastIndex) })
    }

    return result
  })

  return <For each={segments()}>{(segment) => <span data-highlight={segment.type}>{segment.text}</span>}</For>
}

export function Part(props: MessagePartProps) {
  const component = createMemo(() => props.pluginRenderer ?? PART_MAPPING[props.part.type])
  return (
    <Show when={component()}>
      <Dynamic
        component={component()}
        part={props.part}
        message={props.message}
        hideDetails={props.hideDetails}
        defaultOpen={props.defaultOpen}
        deferToolContent={props.deferToolContent}
        deferStreaming={props.deferStreaming}
        showAssistantCopyPartID={props.showAssistantCopyPartID}
        turnDurationMs={props.turnDurationMs}
        onFileOpen={props.onFileOpen}
        onLinkOpen={props.onLinkOpen}
      />
    </Show>
  )
}

export interface ToolProps {
  input: Record<string, any>
  metadata: Record<string, any>
  tool: string
  /** Backend result title; file tools use it as a final path fallback. */
  title?: string
  sessionID?: string
  output?: string
  status?: string
  /** 状态词覆盖：失败时为空字符串可只保留行首的红色错误图标。 */
  statusLabel?: string
  hideDetails?: boolean
  defaultOpen?: boolean
  deferContent?: boolean
  forceOpen?: boolean
  locked?: boolean
  /** 工具行展开态的持久化键（见 BasicTool 的说明）。 */
  persistKey?: string
  /** 运行结束后自动收起一次（见 BasicTool 的说明）。 */
  autoCollapseOnComplete?: boolean
  /** 失败原因：挂到工具行的状态词上（虚线下划线 + 悬停详情，可复制）。 */
  statusTooltip?: string
  /** 工具调用起止时间（`part.state.time`），用于运行中的实时计时。 */
  timing?: { start?: number; end?: number }
  /**
   * 结果里的图片附件（模型读进来的原型图 / PDF 页 / notebook 图表）。
   * 截图工具的图片不在这里 —— 它们作为「验证结果」挂在轮尾（见 ToolPartDisplay）。
   */
  attachments?: readonly ToolAttachment[]
}

export type ToolComponent = Component<ToolProps>

const state: Record<
  string,
  {
    name: string
    render?: ToolComponent
  }
> = {}

export function registerTool(input: { name: string; render?: ToolComponent }) {
  state[input.name] = input
  return input
}

export function getTool(name: string) {
  return state[name]?.render
}

export const ToolRegistry = {
  register: registerTool,
  render: getTool,
}

PART_MAPPING["tool"] = function ToolPartDisplay(props) {
  const data = useData()
  const i18n = useI18n()
  const part = () => props.part as ToolPart
  if (part().tool === "todowrite") return null

  const hideQuestion = createMemo(
    () => part().tool === "question" && (part().state.status === "pending" || part().state.status === "running"),
  )

  const emptyInput: Record<string, any> = {}
  const emptyMetadata: Record<string, any> = {}

  // 工具状态里带了起止时间：把它一路传给渲染器，让"执行中/写入中"后面
  // 能跟一个真实的耗时（运行中每秒跳，结束后定格）。
  const timing = createMemo(() => {
    const time = (part().state as { time?: { start?: unknown; end?: unknown } }).time
    if (!time || typeof time !== "object") return undefined
    return {
      start: typeof time.start === "number" ? time.start : undefined,
      end: typeof time.end === "number" ? time.end : undefined,
    }
  })
  const input = () => part().state?.input ?? emptyInput
  // @ts-expect-error
  const partMetadata = () => part().state?.metadata ?? emptyMetadata
  const taskId = createMemo(() => {
    if (part().tool !== "task") return
    const value = partMetadata().sessionId
    if (typeof value === "string" && value) return value
  })
  const taskHref = createMemo(() => {
    if (part().tool !== "task") return
    return sessionLink(taskId(), useLocation().pathname, data.sessionHref)
  })
  const taskSubtitle = createMemo(() => {
    if (part().tool !== "task") return undefined
    const value = input().description
    if (typeof value === "string" && value) return value
    return taskId()
  })
  const toolTitle = createMemo(() => {
    const value = (part().state as { title?: unknown }).title
    return typeof value === "string" && value.length > 0 ? value : undefined
  })

  const render = createMemo(() => ToolRegistry.render(part().tool) ?? GenericTool)

  // 图片归属见 ./tool-attachments：截图类工具走轮尾「验证结果」，其余留在本行。
  const attachments = createMemo<ToolAttachment[]>(() => toolImageAttachments(part().tool, part().state))

  /**
   * 行首状态：完成 / 进行中 / 失败。
   *
   * 放在 wrapper 而不是各渲染器里 —— 大部分工具（webfetch、bash、提问卡、MCP）
   * 传的是自定义 JSX trigger，各自实现的状态词没法统一改；挂在行外壳上，
   * 每一种工具行都能有同一个坑位，样式层再决定显不显示。
   */
  const toolStatus = createMemo(() => {
    const status = part().state.status
    if (status === "error") return { tone: "error", icon: "lu-x" } as const
    if (status === "pending" || status === "running") return { tone: "active", icon: "lu-loader" } as const
    if (part().tool === "bash") return { tone: "done", icon: "terminal" } as const
    return { tone: "done", icon: "lu-check" } as const
  })

  return (
    <Show when={!hideQuestion()}>
      {/* data-tool 让样式层能按工具区分摘要形态(文件名 chip / 命令行 / 提问卡),
          不用为每个渲染器再传一遍 class。 */}
      <div
        data-component="tool-part-wrapper"
        data-tool={part().tool}
        data-status={toolStatus().tone}
        data-timeline-part-id={part().id}
      >
        <span data-slot="tool-status-icon" data-tone={toolStatus().tone} aria-hidden="true">
          <Icon
            name={toolStatus().icon}
            size="small"
            class={toolStatus().tone === "active" ? "animate-spin" : undefined}
          />
        </span>
        <Switch>
          <Match when={part().state.status === "error" && (part().state as any).error}>
            {(error) => {
              const cleaned = error().replace("Error: ", "")
              if (part().tool === "question" && cleaned.includes("dismissed this question")) {
                return (
                  <div style="width: 100%; display: flex; justify-content: flex-end;">
                    <span class="text-13-regular text-foreground-subtle cursor-default">
                      {i18n.t("ui.messagePart.questions.dismissed")}
                    </span>
                  </div>
                )
              }
              // 失败不再换成一张独立错误卡：工具标题显示具体动作，通用工具只保留行首红色错误图标，
              // 原始错误仍通过展开详情查看。
              return (
                <Dynamic
                  component={render()}
                  input={input()}
                  tool={part().tool}
                  title={toolTitle()}
                  sessionID={part().sessionID}
                  metadata={partMetadata()}
                  // @ts-expect-error 错误态没有 output 字段
                  output={part().state.output}
                  status="error"
                  statusLabel=""
                  statusTooltip={cleaned}
                  timing={timing()}
                  attachments={attachments()}
                  hideDetails={props.hideDetails}
                  defaultOpen={props.defaultOpen}
                  deferContent={props.deferToolContent}
                  persistKey={part().id}
                  // 子代理在运行中会摊开一大串子调用；跑完不收回来的话
                  // 聊天流被永久撑长（autoCollapseOnComplete 只作用于 running → 完成 的边沿）。
                  autoCollapseOnComplete={part().tool === "task"}
                />
              )
            }}
          </Match>
          <Match when={true}>
            <Dynamic
              component={render()}
              input={input()}
              tool={part().tool}
              title={toolTitle()}
              sessionID={part().sessionID}
              metadata={partMetadata()}
              // @ts-expect-error
              output={part().state.output}
              status={part().state.status}
              timing={timing()}
              attachments={attachments()}
              hideDetails={props.hideDetails}
              defaultOpen={props.defaultOpen}
              deferContent={props.deferToolContent}
              persistKey={part().id}
            />
          </Match>
        </Switch>
      </div>
    </Show>
  )
}

export function MessageDivider(props: { label: string }) {
  return (
    <div data-component="compaction-part">
      <div data-slot="compaction-part-divider">
        <span data-slot="compaction-part-line" />
        <span data-slot="compaction-part-label" class="text-12-regular text-foreground-subtle">
          {props.label}
        </span>
        <span data-slot="compaction-part-line" />
      </div>
    </div>
  )
}

PART_MAPPING["compaction"] = function CompactionPartDisplay() {
  const i18n = useI18n()
  return <MessageDivider label={i18n.t("ui.messagePart.compaction")} />
}

function ResponseReader(props: { code?: HTMLElement; text: string; close: () => void }) {
  const i18n = useI18n()
  const title = () => i18n.t(props.code ? "ui.message.viewCode" : "ui.message.readResponse")
  const [wrap, setWrap] = createSignal(false)
  const [scale, setScale] = createSignal(100)
  const [feedback, setFeedback] = createSignal("")
  let dialog!: HTMLDialogElement
  let timer: number | undefined
  onMount(() => dialog.showModal())
  onCleanup(() => {
    window.clearTimeout(timer)
    dialog.close()
  })
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.text)
      setFeedback(i18n.t("ui.message.copied"))
    } catch {
      setFeedback(i18n.t("ui.message.copyFailed"))
    }
    window.clearTimeout(timer)
    timer = window.setTimeout(() => setFeedback(""), 3000)
  }
  const download = () => {
    const link = document.createElement("a")
    link.href = URL.createObjectURL(new Blob([props.text], { type: "text/plain;charset=utf-8" }))
    const language = props.code?.parentElement?.dataset.language ?? ""
    link.download = props.code
      ? "code." + (/^(ts|tsx|js|jsx|css|json|py|rs|go|java|md|sql|yaml|toml)$/.test(language) ? language : "txt")
      : "response.md"
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  return (
    <Portal>
      <dialog ref={dialog} data-component="response-reader" aria-label={title()} onClose={props.close}>
        <header>
          <strong>{title()}</strong>
          <div data-slot="reading-scale">
            <button
              type="button"
              aria-label={i18n.t("ui.message.smaller")}
              disabled={scale() <= 80}
              onClick={() => setScale(scale() - 10)}
            >
              A−
            </button>
            <button type="button" title={i18n.t("ui.message.resetScale")} onClick={() => setScale(100)}>
              {scale()}%
            </button>
            <button
              type="button"
              aria-label={i18n.t("ui.message.larger")}
              disabled={scale() >= 180}
              onClick={() => setScale(scale() + 10)}
            >
              A+
            </button>
          </div>
          <Show when={props.code}>
            <button type="button" aria-pressed={wrap()} onClick={() => setWrap(!wrap())}>
              {i18n.t("ui.message.wrapLines")}
            </button>
          </Show>
          <button type="button" onClick={copy}>
            {i18n.t("ui.message.copy")}
          </button>
          <button type="button" onClick={download}>
            {i18n.t("ui.message.download")}
          </button>
          <button type="button" autofocus onClick={() => dialog.close()}>
            {i18n.t("ui.common.close")}
          </button>
        </header>
        <div role="status">{feedback()}</div>
        <article
          tabindex="0"
          style={{ "--reading-scale": String(scale() / 100) }}
          data-code={!!props.code}
          data-wrap={wrap()}
          data-component="text-part"
        >
          <Show when={props.code} fallback={<Markdown text={props.text} streaming={false} />}>
            {(code) => <div data-component="markdown">{code().cloneNode(true) as HTMLElement}</div>}
          </Show>
        </article>
      </dialog>
    </Portal>
  )
}

function createStreamDisplay(
  part: () => TextPart | ReasoningPart,
  paused: () => boolean,
) {
  const data = useData()
  const current = createMemo((previous: { id: string; text: string; chunks?: TextChunks } | undefined) => {
    const id = part().id
    const hold = paused()
    // Chunks are appended in place. Detach the visible prefix only when
    // scrolling starts, without subscribing to subsequent array mutations.
    if (hold && previous?.id === id) return previous
    const read = () => {
      const text = (data.store.part_text_accum_delta?.[id] ?? part().text ?? "").trim()
      const chunks = data.store.part_text_accum_chunks?.[id]
      return { id, text, chunks }
    }
    return hold ? untrack(read) : read()
  })
  const chunks = createMemo(() => {
    const value = current().chunks
    if (!value || !paused()) return value
    return untrack(() => ({ ...value, chunks: value.chunks.slice() }))
  })
  return { text: () => current().text, chunks }
}

PART_MAPPING["text"] = function TextPartDisplay(props) {
  const data = useData()
  const i18n = useI18n()
  const numfmt = createMemo(() => new Intl.NumberFormat(i18n.locale()))
  const part = () => props.part as TextPart
  const interrupted = createMemo(
    () =>
      props.message.role === "assistant" && (props.message as AssistantMessage).error?.name === "MessageAbortedError",
  )

  const model = createMemo(() => {
    if (props.message.role !== "assistant") return ""
    const message = props.message as AssistantMessage
    const match = data.store.provider?.all?.find((p) => p.id === message.providerID)
    return match?.models?.[message.modelID]?.name ?? message.modelID
  })

  const duration = createMemo(() => {
    if (props.message.role !== "assistant") return ""
    const message = props.message as AssistantMessage
    const completed = message.time.completed
    const ms =
      typeof props.turnDurationMs === "number"
        ? props.turnDurationMs
        : typeof completed === "number"
          ? completed - message.time.created
          : -1
    if (!(ms >= 0)) return ""
    const total = Math.round(ms / 1000)
    if (total < 60) return i18n.t("ui.message.duration.seconds", { count: numfmt().format(total) })
    const minutes = Math.floor(total / 60)
    const seconds = total % 60
    return i18n.t("ui.message.duration.minutesSeconds", {
      minutes: numfmt().format(minutes),
      seconds: numfmt().format(seconds),
    })
  })

  const meta = createMemo(() => {
    if (props.message.role !== "assistant") return ""
    const items = [duration(), interrupted() ? i18n.t("ui.message.interrupted") : ""]
    return items.filter((x) => !!x).join(" \u00B7 ")
  })

  const streaming = createMemo(
    () => props.message.role === "assistant" && typeof (props.message as AssistantMessage).time.completed !== "number",
  )
  const { text, chunks } = createStreamDisplay(part, () => streaming() && !!props.deferStreaming)
  const isLastTextPart = createMemo(() => {
    const last = (data.store.part?.[props.message.id] ?? [])
      .filter((item): item is TextPart => item?.type === "text" && !!item.text?.trim())
      .at(-1)
    return last?.id === part().id
  })
  const showCopy = createMemo(() => {
    if (props.message.role !== "assistant") return isLastTextPart()
    if (props.showAssistantCopyPartID === null) return false
    if (typeof props.showAssistantCopyPartID === "string") return props.showAssistantCopyPartID === part().id
    return isLastTextPart()
  })
  const [copied, setCopied] = createSignal(false)

  const handleCopy = async () => {
    const accumulated = chunks()
    const content = accumulated ? accumulated.baseText + accumulated.chunks.join("") : text()
    if (!content) return
    if (await writeClipboard(content)) {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }
  }

  const [reader, setReader] = createSignal<{ code?: HTMLElement; text: string }>()
  return (
    <Show when={text()}>
      <div data-component="text-part" data-timeline-part-id={part().id} onClick={(event) => {
        if (!(event.target instanceof Element)) return
        const view = event.target.closest('[data-slot="markdown-view-button"]')
        const code = view?.parentElement?.querySelector("pre")
        if (code) setReader({ code, text: code.querySelector("code")?.textContent ?? code.textContent ?? "" })
      }}>
        <Show when={reader()} keyed>
          {(value) => <ResponseReader {...value} close={() => setReader(undefined)} />}
        </Show>
        <div data-slot="text-part-body">
          <Show
            when={streaming()}
            fallback={
              <Markdown
                text={text()}
                cacheKey={part().id}
                streaming={false}
                onFileOpen={props.onFileOpen}
                onLinkOpen={props.onLinkOpen}
              />
            }
          >
            <PacedMarkdown
              text={text()}
              chunks={chunks}
              cacheKey={part().id}
              streaming={streaming()}
              onFileOpen={props.onFileOpen}
              onLinkOpen={props.onLinkOpen}
            />
          </Show>
        </div>
        <Show when={showCopy()}>
          <div data-slot="text-part-copy-wrapper" data-interrupted={interrupted() ? "" : undefined}>
            <Tooltip
              value={copied() ? i18n.t("ui.message.copied") : i18n.t("ui.message.copyResponse")}
              placement="top"
              gutter={4}
            >
              <IconButton
                icon={copied() ? "check" : "copy"}
                size="normal"
                variant="ghost"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleCopy}
                aria-label={copied() ? i18n.t("ui.message.copied") : i18n.t("ui.message.copyResponse")}
              />
            </Tooltip>
            <Tooltip value={i18n.t("ui.message.readResponse")} placement="top" gutter={4}>
              <IconButton icon="expand" size="normal" variant="ghost" aria-label={i18n.t("ui.message.readResponse")}
                onClick={() => setReader({ text: text() })} />
            </Tooltip>
            <Show when={meta()}>
              <span data-slot="text-part-meta" class="text-12-regular text-foreground-subtle cursor-default">
                {meta()}
              </span>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  )
}

PART_MAPPING["reasoning"] = function ReasoningPartDisplay(props) {
  const i18n = useI18n()
  const numfmt = createMemo(() => new Intl.NumberFormat(i18n.locale()))
  const part = () => props.part as ReasoningPart
  const streaming = createMemo(
    () =>
      props.message.role === "assistant" &&
      typeof props.message.time.completed !== "number" &&
      typeof part().time?.end !== "number",
  )
  const { text, chunks } = createStreamDisplay(part, () => streaming() && !!props.deferStreaming)

  // 思考过程**默认折叠**，标题行显示「思考 · 持续了 X 秒」，
  // 运行中同一行末尾跟一段浅色的实时内容，想看细节再点开。
  const [open, setOpen] = createSignal(false)

  // 只在本条思考仍在输出时计时；结束后用服务端给的 time.end 定格。
  const now = useElapsedClock(() => streaming() && typeof part().time?.start === "number")

  const elapsed = createMemo(() => {
    const start = part().time?.start
    const end = part().time?.end
    if (typeof start !== "number") return undefined
    if (typeof end === "number") return Math.max(0, Math.round((end - start) / 1000))
    if (!streaming()) return undefined
    return Math.max(0, Math.floor((now() - start) / 1000))
  })

  const duration = createMemo(() => {
    const total = elapsed()
    if (!total) return ""
    if (total < 60) return i18n.t("ui.message.duration.seconds", { count: numfmt().format(total) })
    return i18n.t("ui.message.duration.minutesSeconds", {
      minutes: numfmt().format(Math.floor(total / 60)),
      seconds: numfmt().format(total % 60),
    })
  })

  /** 运行中折叠态的实时预览：最后一行有内容的思考文本，浅色单行。 */
  const preview = createMemo(() => (streaming() && !open() ? reasoningPreview(text()) : ""))

  return (
    <Show when={text()}>
      <Collapsible open={open()} onOpenChange={setOpen} variant="ghost" class="reasoning-collapsible">
        <Collapsible.Trigger>
          <div data-component="reasoning-part-trigger" data-timeline-part-id={part().id}>
            <span
              data-slot="reasoning-part-indicator"
              class="flex size-3.5 shrink-0 items-center justify-center text-[var(--syntax-property)]"
            >
              {/* 宿主可以注册一个能反映当前思考强度的图标；没注册时用内置的脑图标。 */}
              <Show
                when={ReasoningIndicator.get()}
                keyed
                fallback={<Icon name="lu-brain" size="small" class={streaming() ? "animate-pulse" : ""} />}
              >
                {(Indicator) => <Indicator streaming={streaming()} />}
              </Show>
            </span>
            <span data-slot="reasoning-part-label" class="text-12-medium italic text-foreground-subtle">
              {streaming() ? i18n.t("ui.messagePart.reasoning.streaming") : i18n.t("ui.messagePart.reasoning.title")}
            </span>
            <Show when={duration()}>
              <span data-slot="reasoning-part-duration" class="text-11-regular text-foreground-subtlest">
                {i18n.t("ui.messagePart.reasoning.duration", { duration: duration() })}
              </span>
            </Show>
            <Show when={streaming() && !open() && preview()}>
              <span
                data-slot="reasoning-part-live"
                class="min-w-0 flex-1 truncate text-11-regular italic text-foreground-subtlest"
              >
                {preview()}
              </span>
            </Show>
            <Collapsible.Arrow />
          </div>
        </Collapsible.Trigger>
        <Collapsible.Content>
          <div data-component="reasoning-part" data-timeline-part-id={part().id}>
            <Show
              when={streaming()}
              fallback={<Markdown text={text()} cacheKey={part().id} streaming={false} onLinkOpen={props.onLinkOpen} />}
            >
              <PacedMarkdown
                text={text()}
                chunks={chunks}
                cacheKey={part().id}
                streaming={streaming()}
                onLinkOpen={props.onLinkOpen}
              />
            </Show>
          </div>
        </Collapsible.Content>
      </Collapsible>
    </Show>
  )
}

ToolRegistry.register({
  name: "read",
  render(props) {
    const data = useData()
    const i18n = useI18n()
    const args: string[] = []
    if (props.input.offset) args.push("offset=" + props.input.offset)
    if (props.input.limit) args.push("limit=" + props.input.limit)
    const loaded = createMemo(() => {
      if (props.status !== "completed") return []
      const value = props.metadata.loaded
      if (!value || !Array.isArray(value)) return []
      return value.filter((p): p is string => typeof p === "string")
    })
    return (
      <>
        <BasicTool
          {...props}
          icon="lu-eye"
          badge={{ color: "blue" }}
          trigger={{
            title: i18n.t("ui.tool.read"),
            subtitle: props.input.filePath ? getFilename(props.input.filePath) : "",
            subtitleFilePath: props.input.filePath,
            args,
          }}
        />
        <For each={loaded()}>
          {(filepath) => (
            <div data-component="tool-loaded-file">
              <Icon name="enter" size="small" />
              <span>
                {i18n.t("ui.tool.loaded")} {relativizeProjectPath(filepath, data.directory)}
              </span>
            </div>
          )}
        </For>
      </>
    )
  },
})

ToolRegistry.register({
  name: "list",
  render(props) {
    const i18n = useI18n()
    return (
      <BasicTool
        {...props}
        icon="bullet-list"
        badge={{ color: "teal" }}
        trigger={{ title: i18n.t("ui.tool.list"), subtitle: getDirectory(props.input.path || "/") }}
      >
        <Show when={props.output}>
          <div data-component="tool-output" data-scrollable>
            <Markdown text={props.output!} />
          </div>
        </Show>
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "glob",
  render(props) {
    const i18n = useI18n()
    return (
      <BasicTool
        {...props}
        icon="magnifying-glass-menu"
        badge={{ color: "indigo" }}
        trigger={{
          title: i18n.t("ui.tool.glob"),
          subtitle: getDirectory(props.input.path || "/"),
          args: props.input.pattern ? ["pattern=" + props.input.pattern] : [],
        }}
      >
        <Show when={props.output}>
          <div data-component="tool-output" data-scrollable>
            <Markdown text={props.output!} />
          </div>
        </Show>
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "grep",
  render(props) {
    const i18n = useI18n()
    const args: string[] = []
    if (props.input.pattern) args.push("pattern=" + props.input.pattern)
    if (props.input.include) args.push("include=" + props.input.include)
    return (
      <BasicTool
        {...props}
        icon="magnifying-glass-menu"
        badge={{ color: "purple" }}
        trigger={{
          title: i18n.t("ui.tool.grep"),
          subtitle: getDirectory(props.input.path || "/"),
          args,
        }}
      >
        <Show when={props.output}>
          <div data-component="tool-output" data-scrollable>
            <Markdown text={props.output!} />
          </div>
        </Show>
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "webfetch",
  render(props) {
    const i18n = useI18n()
    const pending = createMemo(() => props.status === "pending" || props.status === "running")
    const url = createMemo(() => {
      const value = props.input.url
      if (typeof value !== "string") return ""
      return value
    })
    return (
      <BasicTool
        {...props}
        // 平时就是一行链接摘要；但抓到的是图片时（`webfetch` 直接给了图片 URL），
        // 不展开就什么也看不到 —— 这时允许展开看缩略图。
        hideDetails={props.hideDetails || !props.attachments?.length}
        icon="window-cursor"
        badge={{ color: "cyan" }}
        trigger={
          <div data-slot="basic-tool-tool-info-structured">
            <span data-slot="tool-badge-icon">
              <Icon name="window-cursor" size="small" />
            </span>
            <div data-slot="basic-tool-tool-info-main">
              <span data-slot="basic-tool-tool-title">
                <TextShimmer text={i18n.t("ui.tool.webfetch")} active={pending()} />
              </span>
              <Show when={!pending() && url()}>
                <a
                  data-slot="basic-tool-tool-subtitle"
                  class="clickable subagent-link"
                  href={url()}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => event.stopPropagation()}
                >
                  {url()}
                </a>
              </Show>
            </div>
            <Show when={!pending() && url()}>
              <div data-component="tool-action">
                <Icon name="square-arrow-top-right" size="small" />
              </div>
            </Show>
          </div>
        }
      />
    )
  },
})

ToolRegistry.register({
  name: "websearch",
  render(props) {
    const query = createMemo(() => {
      const value = props.input.query
      if (typeof value !== "string") return ""
      return value
    })
    const title = createMemo(() => webSearchProviderLabel(props.metadata.provider))

    return (
      <BasicTool
        {...props}
        icon="window-cursor"
        badge={{ color: "cyan" }}
        trigger={{
          title: title(),
          subtitle: query(),
          subtitleClass: "exa-tool-query",
        }}
      >
        <ExaOutput output={props.output} />
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "generate_image",
  render(props) {
    const i18n = useI18n()
    const prompt = createMemo(() => {
      const value = props.input.prompt
      return typeof value === "string" ? value : ""
    })
    const imageUrl = createMemo(() => {
      if (props.status !== "completed") return ""
      const url = props.output || props.metadata?.imageUrl
      return typeof url === "string" && url.startsWith("http") ? url : ""
    })

    return (
      <BasicTool
        {...props}
        icon="photo"
        defaultOpen
        trigger={{
          title: i18n.t("ui.tool.generateImage"),
          subtitle: prompt(),
        }}
      >
        <Show when={imageUrl()}>
          <div data-component="tool-output" data-scrollable>
            <div style={{ display: "flex", "justify-content": "flex-end", "margin-bottom": "8px" }}>
              <MediaToolbar url={imageUrl()} type="image" />
            </div>
            <Markdown text={`![generated image](${imageUrl()})`} />
          </div>
        </Show>
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "generate_video",
  render(props) {
    const i18n = useI18n()
    const prompt = createMemo(() => {
      const value = props.input.prompt
      return typeof value === "string" ? value : ""
    })
    const videoUrl = createMemo(() => {
      if (props.status !== "completed") return ""
      const url = props.output || props.metadata?.imageUrl
      return typeof url === "string" && url.startsWith("http") ? url : ""
    })

    return (
      <BasicTool
        {...props}
        icon="play"
        defaultOpen
        trigger={{
          title: i18n.t("ui.tool.generateVideo"),
          subtitle: prompt(),
        }}
      >
        <Show when={videoUrl()}>
          <div data-component="tool-output" data-scrollable>
            <div style={{ display: "flex", "justify-content": "flex-end", "margin-bottom": "8px" }}>
              <MediaToolbar url={videoUrl()} type="video" />
            </div>
            <video src={videoUrl()} controls width="100%" />
          </div>
        </Show>
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "task",
  render(props) {
    const data = useData()
    const i18n = useI18n()
    const location = useLocation()
    const childSessionId = createMemo(() => {
      const value = props.metadata.sessionId
      if (typeof value === "string" && value) return value
      return taskSession(props.input, location.pathname, data.store.session, data.store.agent)
    })
    const agent = createMemo(() => taskAgent(props.input.subagent_type, data.store.agent))
    const title = createMemo(() => agent().name ?? i18n.t("ui.tool.agent.default"))
    const tone = createMemo(() => agent().color)
    // 与设置页的 AI 员工头像同源：按 agent id 生成稳定头像。
    const avatar = createMemo(() => {
      const raw = typeof props.input.subagent_type === "string" ? props.input.subagent_type : agent().name
      return agentAvatarSrc((raw ?? "agent").toLowerCase())
    })
    const subtitle = createMemo(() => {
      const value =
        typeof props.input.description === "string" && props.input.description
          ? props.input.description
          : childSessionId()
      if (!value) return value
      if (props.metadata.background === true) return `${value} (background)`
      return value
    })
    const running = createMemo(() => props.status === "pending" || props.status === "running")

    const href = createMemo(() => sessionLink(childSessionId(), location.pathname, data.sessionHref))
    const clickable = createMemo(() => !!(childSessionId() && (data.navigateToSession || href())))

    const open = () => {
      const id = childSessionId()
      if (!id) return
      if (data.navigateToSession) {
        data.navigateToSession(id)
        return
      }
      const value = href()
      if (value) window.location.assign(value)
    }

    const navigate = (event: MouseEvent) => {
      if (!data.navigateToSession) return
      if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      event.preventDefault()
      open()
    }

    const trigger = () => (
      <div data-component="task-tool-card">
        <div data-slot="basic-tool-tool-info-structured">
          <div data-slot="basic-tool-tool-info-main">
            <img data-component="task-tool-avatar" src={avatar()} alt="" draggable={false} />
            <Show when={running()}>
              {/* 子代理运行中用统一呼吸灯：和重试提示、工具执行同一个动效语言。 */}
              <span data-component="task-tool-spinner" style={{ color: tone() ?? "var(--icon-interactive-base)" }}>
                <Breathing />
              </span>
            </Show>
            <span data-component="task-tool-title" style={{ color: tone() ?? "var(--foreground)" }}>
              {title()}
            </span>
            <Show when={subtitle()}>
              <span data-slot="basic-tool-tool-subtitle">{subtitle()}</span>
            </Show>
          </div>
        </div>
        <Show when={clickable()}>
          <div data-component="task-tool-action">
            <Icon name="square-arrow-top-right" size="small" />
          </div>
        </Show>
      </div>
    )

    return (
      <BasicTool
        icon="task"
        status={props.status}
        statusLabel={props.statusLabel}
        trigger={trigger()}
        hideDetails
        triggerHref={href()}
        clickable={clickable()}
        onTriggerClick={navigate}
        statusTooltip={props.statusTooltip}
        persistKey={props.persistKey}
        autoCollapseOnComplete={props.autoCollapseOnComplete}
      />
    )
  },
})

ToolRegistry.register({
  name: "bash",
  render(props) {
    const i18n = useI18n()
    const pending = () => props.status === "pending" || props.status === "running"
    const sawPending = pending()
    const action = createMemo(() => {
      if (props.status === "error") return i18n.t("ui.tool.action.run.failed")
      if (pending()) return i18n.t("ui.tool.action.run.running")
      const time = props.timing
      if (time?.start === undefined || time.end === undefined) return i18n.t("ui.tool.action.run.done")
      const seconds = Math.floor((time.end - time.start) / 1000)
      if (!Number.isFinite(seconds) || seconds < 1) return i18n.t("ui.tool.action.run.done")
      const duration =
        seconds < 60
          ? i18n.t("ui.message.duration.seconds", { count: seconds })
          : i18n.t("ui.message.duration.minutesSeconds", { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })
      return i18n.t("ui.tool.action.run.timed", { duration })
    })
    const text = createMemo(() => {
      const cmd = props.input.command ?? props.metadata.command ?? ""
      const out = stripAnsi(props.output || props.metadata.output || "").replace(/\r\n?/g, "\n")
      return `$ ${cmd}${out ? "\n\n" + out : ""}`
    })
    const [scroll, setScroll] = createStore({ above: false, below: false })
    let viewport: HTMLDivElement | undefined
    const measure = () => {
      if (!viewport || !viewport.clientHeight) return
      setScroll({
        above: viewport.scrollTop > 1,
        below: viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > 1,
      })
    }
    const [copyState, setCopyState] = createSignal<"copied" | "failed">()
    const copyLabel = () => {
      if (copyState() === "failed") return i18n.t("ui.message.copyFailed")
      return i18n.t(copyState() === "copied" ? "ui.message.copied" : "ui.message.copy")
    }
    let reset: ReturnType<typeof setTimeout> | undefined
    onCleanup(() => clearTimeout(reset))
    const handleCopy = async () => {
      const copied = await writeClipboard(text())
      clearTimeout(reset)
      setCopyState(copied ? "copied" : "failed")
      reset = setTimeout(() => setCopyState(undefined), 2000)
    }

    return (
      <BasicTool
        {...props}
        icon="lu-terminal"
        badge={{ color: "green" }}
        trigger={
          <div data-slot="basic-tool-tool-info-structured">
            <span data-slot="tool-badge-icon">
              <Icon name="lu-terminal" size="small" />
            </span>
            <div data-slot="basic-tool-tool-info-main">
              <span data-slot="basic-tool-tool-title" style={{ color: "inherit" }}>
                <TextShimmer text={action()} active={pending()} />
              </span>
              <Show when={typeof props.input.command === "string" && props.input.command}>
                <span data-slot="fold-command" class="hidden">
                  {props.input.command}
                </span>
              </Show>
              <Show when={!pending() && props.input.description}>
                <ShellSubmessage text={props.input.description} animate={sawPending} />
              </Show>
            </div>
          </div>
        }
      >
        <div data-component="bash-output">
          <div data-slot="bash-copy">
            <Icon name="lu-terminal" size="small" />
            <span role="status" class="min-w-0 flex-1 truncate text-ui-xs text-foreground-subtle">
              {copyState() ? copyLabel() : i18n.t("ui.tool.terminal")}
            </span>
            <Show when={scroll.above || scroll.below}>
              <IconButton
                icon="arrow-up"
                variant="ghost"
                size="small"
                disabled={!scroll.above}
                aria-label={i18n.t("ui.tool.terminalStart")}
                title={i18n.t("ui.tool.terminalStart")}
                onClick={() => viewport?.scrollTo({ top: 0 })}
              />
              <IconButton
                icon="arrow-down-to-line"
                variant="ghost"
                size="small"
                disabled={!scroll.below}
                aria-label={i18n.t("ui.tool.terminalEnd")}
                title={i18n.t("ui.tool.terminalEnd")}
                onClick={() => viewport?.scrollTo({ top: viewport.scrollHeight })}
              />
            </Show>
            <Tooltip value={copyLabel()} placement="top" gutter={4}>
              <IconButton
                icon={copyState() === "copied" ? "check" : "copy"}
                size="small"
                variant="secondary"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleCopy}
                aria-label={copyLabel()}
              />
            </Tooltip>
          </div>
          <div
            ref={(el) => (viewport = el)}
            data-slot="bash-scroll"
            role="region"
            aria-label={i18n.t("ui.tool.terminal")}
            tabIndex={0}
            data-scrollable
            onScroll={measure}
          >
            <pre
              data-slot="bash-pre"
              ref={(el) => {
                const observer = new ResizeObserver(measure)
                observer.observe(el)
                onCleanup(() => observer.disconnect())
              }}
            >
              <code>{text()}</code>
            </pre>
          </div>
        </div>
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "edit",
  render(props) {
    const i18n = useI18n()
    const fileComponent = useFileComponent()
    const diagnostics = createMemo(() => getDiagnostics(props.metadata.diagnostics, props.input.filePath))
    const filediff = createMemo(() => fileDiffOf(props.metadata, props.input, props.title))
    const path = createMemo(() => filePathOf(props.metadata, props.input, props.title))
    const filename = () => getFilename(path())
    const pending = () => props.status === "pending" || props.status === "running"
    const diff = createMemo(() => fileDiffView(filediff(), props.input, path()))

    const fileCompProps = createMemo(() => {
      const fileDiff = diff()
      if (fileDiff) {
        return { fileDiff, hunkSeparators: fileDiff.isPartial ? "simple" : "line-info-basic" }
      }

      return {
        before: {
          name: path(),
          contents: props.input.oldString || "",
        },
        after: {
          name: path(),
          contents: props.input.newString || "",
        },
      }
    })

    return (
      <div data-component="edit-tool">
        <BasicTool
          {...props}
          icon="lu-square-pen"
          badge={{ color: "purple" }}
          defer={props.deferContent !== false}
          trigger={
            <div data-component="edit-trigger">
              <span data-slot="tool-badge-icon">
                <Show when={pending()} fallback={<Icon name="lu-square-pen" size="small" />}>
                  <Icon name="lu-loader" size="small" class="animate-spin" aria-hidden="true" />
                </Show>
              </span>
              <div data-slot="message-part-title-area">
                <div data-slot="message-part-title">
                  <span
                    data-slot="message-part-title-text"
                    style={{
                      color:
                        props.status === "error"
                          ? "var(--icon-critical-base)"
                          : pending()
                            ? undefined
                            : "var(--icon-success-base)",
                    }}
                  >
                    <TextShimmer
                      text={i18n.t(
                        props.status === "error"
                          ? "ui.tool.action.file.failed"
                          : pending()
                            ? "ui.tool.action.file.running"
                            : "ui.tool.action.file.done",
                      )}
                      active={pending()}
                    />
                  </span>
                  <Show when={filename()}>
                    {/* 文件名会被省略，悬停看全路径。 */}
                    <span data-slot="message-part-title-filename" title={path()} data-file-reference="">
                      <FileIcon node={{ path: path(), type: "file" }} />
                      {filename()}
                    </span>
                  </Show>
                </div>
                <Show when={!pending() && path().includes("/")}>
                  <div data-slot="message-part-path">
                    <span data-slot="message-part-directory">{getDirectory(path())}</span>
                  </div>
                </Show>
              </div>
              <div data-slot="message-part-actions">
                <Show when={props.status === "completed" && filediff()}>
                  <DiffChanges changes={filediff()!} />
                </Show>
              </div>
            </div>
          }
        >
          <Show when={path()}>
            <div data-component="edit-content">
              <Dynamic component={fileComponent} mode="diff" {...fileCompProps()} />
            </div>
          </Show>
          <DiagnosticsDisplay diagnostics={diagnostics()} />
        </BasicTool>
      </div>
    )
  },
})

ToolRegistry.register({
  name: "write",
  render(props) {
    const i18n = useI18n()
    const fileComponent = useFileComponent()
    const diagnostics = createMemo(() => getDiagnostics(props.metadata.diagnostics, props.input.filePath))
    const filediff = createMemo(() => fileDiffOf(props.metadata, props.input, props.title))
    const path = createMemo(() => filePathOf(props.metadata, props.input, props.title))
    const filename = () => getFilename(path())
    const pending = () => props.status === "pending" || props.status === "running"
    const lineCount = createMemo(() => {
      if (filediff()) return null
      const content = props.input.content
      if (!content) return null
      return content.replace(/\n$/, "").split("\n").length
    })
    const fileDiff = createMemo(() => fileDiffView(filediff(), props.input, path()))
    return (
      <div data-component="write-tool">
        <BasicTool
          {...props}
          icon="lu-file-plus"
          badge={{ color: "blue" }}
          defer={props.deferContent !== false}
          trigger={
            <div data-component="write-trigger">
              <span data-slot="tool-badge-icon">
                <Show when={pending()} fallback={<Icon name="lu-file-plus" size="small" />}>
                  <Icon name="lu-loader" size="small" class="animate-spin" aria-hidden="true" />
                </Show>
              </span>
              <div data-slot="message-part-title-area">
                <div data-slot="message-part-title">
                  <span
                    data-slot="message-part-title-text"
                    style={{
                      color:
                        props.status === "error"
                          ? "var(--icon-critical-base)"
                          : pending()
                            ? undefined
                            : "var(--icon-success-base)",
                    }}
                  >
                    <TextShimmer
                      text={i18n.t(
                        props.status === "error"
                          ? "ui.tool.action.file.failed"
                          : pending()
                            ? "ui.tool.action.file.running"
                            : "ui.tool.action.file.done",
                      )}
                      active={pending()}
                    />
                  </span>
                  <Show when={filename()}>
                    {/* 文件名会被省略，悬停看全路径。 */}
                    <span data-slot="message-part-title-filename" title={path()} data-file-reference="">
                      <FileIcon node={{ path: path(), type: "file" }} />
                      {filename()}
                    </span>
                  </Show>
                </div>
                <Show when={!pending() && path().includes("/")}>
                  <div data-slot="message-part-path">
                    <span data-slot="message-part-directory">{getDirectory(path())}</span>
                  </div>
                </Show>
              </div>
              <Show when={props.status === "completed" && (filediff() || lineCount())}>
                <div data-slot="message-part-actions">
                  <DiffChanges changes={filediff() ? filediff()! : { additions: lineCount()!, deletions: 0 }} />
                </div>
              </Show>
            </div>
          }
        >
          <Show when={path() && (fileDiff() || typeof props.input.content === "string")}>
            <Show
              when={fileDiff()}
              fallback={
                <div data-component="write-content">
                  <Dynamic
                    component={fileComponent}
                    mode="text"
                    file={{
                      name: path(),
                      contents: props.input.content ?? "",
                      cacheKey: checksum(props.input.content ?? ""),
                    }}
                    overflow="wrap"
                  />
                </div>
              }
            >
              {(diff) => (
                <div data-component="edit-content">
                  <Dynamic
                    component={fileComponent}
                    mode="diff"
                    fileDiff={diff()}
                    hunkSeparators={diff()!.isPartial ? "simple" : "line-info-basic"}
                  />
                </div>
              )}
            </Show>
          </Show>
          <DiagnosticsDisplay diagnostics={diagnostics()} />
        </BasicTool>
      </div>
    )
  },
})

ToolRegistry.register({
  name: "apply_patch",
  render(props) {
    const i18n = useI18n()
    const fileComponent = useFileComponent()
    const files = createMemo(() => patchFiles(props.metadata.files))
    const fileChips = createMemo(() => {
      if (files().length) {
        return files().map((f) => ({ path: f.relativePath, additions: f.additions, deletions: f.deletions }))
      }
      // A failed or older call may have file paths but no parsed diff to render.
      const saved = props.metadata.filepaths
      if (Array.isArray(saved)) {
        const paths = saved.filter((path): path is string => typeof path === "string" && !!path.trim())
        if (paths.length) return [...new Set(paths)].map((path) => ({ path }))
      }
      const patch = props.input.patchText
      if (typeof patch === "string") {
        const paths = Array.from(patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm), (match) =>
          match[1].trim(),
        )
        if (paths.length) return [...new Set(paths)].filter(Boolean).map((path) => ({ path }))
      }
      const path = filePathOf(props.metadata, props.input)
      return path ? [{ path }] : []
    })
    const pending = createMemo(() => props.status === "pending" || props.status === "running")
    const single = createMemo(() => {
      const list = files()
      if (list.length !== 1) return
      return list[0]
    })
    const [expanded, setExpanded] = createSignal<string[]>([])
    let seeded = false

    createEffect(() => {
      const list = files()
      if (list.length === 0) return
      if (seeded) return
      seeded = true
      setExpanded(list.filter((f) => f.type !== "delete").map((f) => f.filePath))
    })

    const subtitle = createMemo(() => {
      const count = files().length
      if (count === 0) return ""
      return `${count} ${i18n.t(count > 1 ? "ui.common.file.other" : "ui.common.file.one")}`
    })

    return (
      <Show
        when={single()}
        fallback={
          <div data-component="apply-patch-tool">
            <BasicTool
              {...props}
              icon="code-lines"
              badge={{ color: "orange" }}
              defer={props.deferContent !== false}
              trigger={{
                title: i18n.t(
                  props.status === "error"
                    ? "ui.tool.action.file.failed"
                    : pending()
                      ? "ui.tool.action.file.running"
                      : "ui.tool.action.file.done",
                ),
                // 文件名逐个列出来（`编辑 [icon] a.ts [icon] b.ts +2`），
                // 而不是只写"N 个文件"——用户扫一眼就知道动了什么，不用展开。
                // 右侧再给汇总增删。
                detail: <ToolFileChips files={fileChips()} />,
                action: (
                  <DiffChanges changes={files().map((f) => ({ additions: f.additions, deletions: f.deletions }))} />
                ),
              }}
            >
              <Show when={files().length > 0}>
                <Accordion
                  multiple
                  data-scope="apply-patch"
                  style={{ "--sticky-accordion-offset": "calc(32px + var(--tool-content-gap))" }}
                  value={expanded()}
                  onChange={(value) => setExpanded(Array.isArray(value) ? value : value ? [value] : [])}
                >
                  <For each={files()}>
                    {(file) => {
                      const active = createMemo(() => expanded().includes(file.filePath))
                      const [visible, setVisible] = createSignal(false)

                      createEffect(() => {
                        if (!active()) {
                          setVisible(false)
                          return
                        }

                        requestAnimationFrame(() => {
                          if (!active()) return
                          setVisible(true)
                        })
                      })

                      return (
                        <Accordion.Item value={file.filePath} data-type={file.type}>
                          <StickyAccordionHeader>
                            <Accordion.Trigger>
                              <div data-slot="apply-patch-trigger-content">
                                <div data-slot="apply-patch-file-info">
                                  <FileIcon node={{ path: file.relativePath, type: "file" }} />
                                  <div data-slot="apply-patch-file-name-container">
                                    <Show when={file.relativePath.includes("/")}>
                                      <span data-slot="apply-patch-directory">{`\u202A${getDirectory(file.relativePath)}\u202C`}</span>
                                    </Show>
                                    <span data-slot="apply-patch-filename">{getFilename(file.relativePath)}</span>
                                  </div>
                                </div>
                                <div data-slot="apply-patch-trigger-actions">
                                  <Switch>
                                    <Match when={file.type === "add"}>
                                      <span data-slot="apply-patch-change" data-type="added">
                                        {i18n.t("ui.patch.action.created")}
                                      </span>
                                    </Match>
                                    <Match when={file.type === "delete"}>
                                      <span data-slot="apply-patch-change" data-type="removed">
                                        {i18n.t("ui.patch.action.deleted")}
                                      </span>
                                    </Match>
                                    <Match when={file.type === "move"}>
                                      <span data-slot="apply-patch-change" data-type="modified">
                                        {i18n.t("ui.patch.action.moved")}
                                      </span>
                                    </Match>
                                    <Match when={true}>
                                      <DiffChanges changes={{ additions: file.additions, deletions: file.deletions }} />
                                    </Match>
                                  </Switch>
                                  <Icon name="chevron-grabber-vertical" size="small" />
                                </div>
                              </div>
                            </Accordion.Trigger>
                          </StickyAccordionHeader>
                          <Accordion.Content>
                            <Show when={props.deferContent === false || visible()}>
                              <div data-component="apply-patch-file-diff">
                                <Dynamic
                                  component={fileComponent}
                                  mode="diff"
                                  fileDiff={file.view.fileDiff}
                                  hunkSeparators={file.view.fileDiff.isPartial ? "simple" : "line-info-basic"}
                                />
                              </div>
                            </Show>
                          </Accordion.Content>
                        </Accordion.Item>
                      )
                    }}
                  </For>
                </Accordion>
              </Show>
            </BasicTool>
          </div>
        }
      >
        <div data-component="apply-patch-tool" data-single-file="">
          <BasicTool
            {...props}
            icon="code-lines"
            badge={{ color: "orange" }}
            defer={props.deferContent !== false}
            trigger={
              <div data-component="edit-trigger">
                <span data-slot="tool-badge-icon">
                  <Show when={pending()} fallback={<Icon name="lu-square-pen" size="small" />}>
                    <Icon name="lu-loader" size="small" class="animate-spin" aria-hidden="true" />
                  </Show>
                </span>
                <div data-slot="message-part-title-area">
                  <div data-slot="message-part-title">
                    <span data-slot="message-part-title-text">
                      <TextShimmer
                        text={i18n.t(
                          props.status === "error"
                            ? "ui.tool.action.file.failed"
                            : pending()
                              ? "ui.tool.action.file.running"
                              : "ui.tool.action.file.done",
                        )}
                        active={pending()}
                      />
                    </span>
                    <span data-slot="message-part-title-filename" title={single()!.relativePath}>
                      <FileIcon node={{ path: single()!.relativePath, type: "file" }} />
                      {getFilename(single()!.relativePath)}
                    </span>
                  </div>
                  <Show when={!pending() && single()!.relativePath.includes("/")}>
                    <div data-slot="message-part-path">
                      <span data-slot="message-part-directory">{getDirectory(single()!.relativePath)}</span>
                    </div>
                  </Show>
                </div>
                <div data-slot="message-part-actions">
                  <Show when={!pending()}>
                    <Show when={single()!.type !== "update"}>
                      <span data-slot="apply-patch-change">
                        {i18n.t(
                          single()!.type === "add"
                            ? "ui.patch.action.created"
                            : single()!.type === "delete"
                              ? "ui.patch.action.deleted"
                              : "ui.patch.action.moved",
                        )}
                      </span>
                    </Show>
                    <DiffChanges changes={{ additions: single()!.additions, deletions: single()!.deletions }} />
                  </Show>
                </div>
              </div>
            }
          >
            <div data-component="apply-patch-file-diff">
              <Dynamic component={fileComponent} mode="diff" fileDiff={single()!.view.fileDiff} />
            </div>
          </BasicTool>
        </div>
      </Show>
    )
  },
})

ToolRegistry.register({
  name: "todowrite",
  render(props) {
    const i18n = useI18n()
    const todos = createMemo(() => {
      const meta = props.metadata?.todos
      if (Array.isArray(meta)) return meta

      const input = props.input.todos
      if (Array.isArray(input)) return input

      return []
    })

    const subtitle = createMemo(() => {
      const list = todos()
      if (list.length === 0) return ""
      return `${list.filter((t: Todo) => t.status === "completed").length}/${list.length}`
    })

    return (
      <BasicTool
        {...props}
        defaultOpen
        icon="checklist"
        badge={{ color: "green" }}
        trigger={{
          title: i18n.t("ui.tool.todos"),
          subtitle: subtitle(),
        }}
      >
        <Show when={todos().length}>
          <div data-component="todos">
            <For each={todos()}>
              {(todo: Todo) => (
                <Checkbox readOnly checked={todo.status === "completed"}>
                  <span
                    data-slot="message-part-todo-content"
                    data-completed={todo.status === "completed" ? "completed" : undefined}
                  >
                    <FileReferenceText text={todo.content} />
                  </span>
                </Checkbox>
              )}
            </For>
          </div>
        </Show>
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "question",
  render(props) {
    const i18n = useI18n()
    const questions = createMemo(() => (props.input.questions ?? []) as QuestionInfo[])
    const answers = createMemo(() => (props.metadata.answers ?? []) as QuestionAnswer[])
    const completed = createMemo(() => answers().length > 0)
    const pending = () => props.status === "pending" || props.status === "running"

    const subtitle = createMemo(() => {
      const count = questions().length
      if (count === 0) return ""
      if (completed()) return i18n.t("ui.question.subtitle.answered", { count })
      return `${count} ${i18n.t(count > 1 ? "ui.common.question.other" : "ui.common.question.one")}`
    })

    return (
      <BasicTool
        {...props}
        defaultOpen={completed()}
        icon="bubble-5"
        badge={{ color: "orange" }}
        trigger={
          <div data-slot="basic-tool-tool-info-structured">
            <span data-slot="tool-badge-icon">
              <Icon name="bubble-5" size="small" />
            </span>
            <div data-slot="basic-tool-tool-info-main">
              <span data-slot="basic-tool-tool-title">
                <TextShimmer text={i18n.t("ui.tool.questions")} active={pending()} />
              </span>
              <Show when={!pending()}>
                <span data-slot="basic-tool-tool-subtitle">{subtitle()}</span>
              </Show>
            </div>
          </div>
        }
      >
        <Show when={completed()}>
          <div data-component="question-answers">
            <For each={questions()}>
              {(q, i) => {
                const answer = () => answers()[i()] ?? []
                return (
                  <div data-slot="question-answer-item">
                    <div data-slot="question-text">{q.question}</div>
                    <div data-slot="answer-text">
                      <Show when={answer().length} fallback={i18n.t("ui.question.answer.none")}>
                        <Icon name="lu-check" size="small" aria-hidden="true" />
                        <span>{answer().join(", ")}</span>
                      </Show>
                    </div>
                  </div>
                )
              }}
            </For>
          </div>
        </Show>
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "skill",
  render(props) {
    const i18n = useI18n()
    const title = createMemo(() => skillToolTitle(props.input.name || i18n.t("ui.tool.skill")))
    const subtitle = createMemo(() =>
      skillToolSubtitle(props.input.name, props.status === "pending" || props.status === "running"),
    )

    // 之前这里手搓了一张"内嵌卡片"塞进 BasicTool，外面还有一层卡片和状态词：
    // 于是出现两层边框、状态词被挤到下一行压住标题。改成和其它工具完全一致的
    // 摘要行（徽标 + 标题 + 副标题 + 状态词），配色靠 data-badge 的 indigo 色相。
    return (
      <div data-component="skill-tool">
        <BasicTool
          icon="brain"
          badge={{ color: "indigo" }}
          status={props.status}
          statusLabel={props.statusLabel}
          trigger={{
            title: title(),
            subtitle: subtitle(),
          }}
          hideDetails
          statusTooltip={props.statusTooltip}
          persistKey={props.persistKey}
        />
      </div>
    )
  },
})

const skillTitleMap: Record<string, string> = {
  "customize-novaway": "自定义 NovaWay 技能",
  "office-ppt": "AI PPT 技能",
  "office-document": "AI 文档技能",
  "office-meeting": "AI 会议技能",
  "office-knowledge": "AI 资料库技能",
  "office-task": "AI 任务技能",
  "office-communication": "AI 沟通技能",
  "company-values": "公司价值观技能",
  "find-community": "社群寻找技能",
  "first-customers": "首批客户技能",
  "grow-sustainably": "可持续增长技能",
  "marketing-plan": "营销计划技能",
  "minimalist-review": "极简审查技能",
}

const skillWordMap: Record<string, string> = {
  agent: "智能体",
  agents: "智能体",
  ai: "AI",
  analysis: "分析",
  analyst: "分析师",
  api: "API",
  architecture: "架构",
  architect: "架构师",
  business: "业务",
  code: "代码",
  communication: "沟通",
  community: "社群",
  company: "公司",
  customer: "客户",
  customers: "客户",
  data: "数据",
  debug: "调试",
  debugger: "调试专家",
  design: "设计",
  designer: "设计师",
  document: "文档",
  engineer: "工程师",
  engineering: "工程",
  evolution: "进化",
  first: "首批",
  find: "寻找",
  growth: "增长",
  knowledge: "资料库",
  marketing: "营销",
  memory: "记忆",
  meeting: "会议",
  minimalist: "极简",
  office: "办公",
  plan: "计划",
  planner: "规划师",
  ppt: "PPT",
  review: "审查",
  reviewer: "审查员",
  skill: "技能",
  task: "任务",
  values: "价值观",
  writer: "撰写专家",
}

function skillToolTitle(name: string) {
  const clean = name.trim()
  if (!clean) return "技能"
  if (skillTitleMap[clean]) return skillTitleMap[clean]
  if (/[\u4e00-\u9fff]/.test(clean)) return clean.endsWith("技能") ? clean : `${clean}技能`
  const words = clean.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase().split(" ")
  if (words.every((word) => skillWordMap[word])) return `${words.map((word) => skillWordMap[word]).join("")}技能`
  return `${clean} 技能`
}

function skillToolSubtitle(name: unknown, running: boolean) {
  if (typeof name === "string" && name.startsWith("office-")) return running ? "正在加载办公技能" : "办公技能已加载"
  return running ? "正在加载技能" : "技能已加载"
}

// DBHub MCP tools
const DBHUB_TOOLS = new Set(["execute_sql", "list_tables", "describe_table", "search_objects"])

function isDbhubTool(tool: string): boolean {
  return DBHUB_TOOLS.has(tool)
}

const DBHUB_TOOL_LABELS: Record<string, string> = {
  execute_sql: "执行 SQL",
  list_tables: "列出表",
  describe_table: "表结构",
  search_objects: "搜索对象",
}

ToolRegistry.register({
  name: "execute_sql",
  render(props) {
    const pending = () => props.status === "pending" || props.status === "running"
    const sql = createMemo(() => props.input.query || "")
    const result = createMemo(() => {
      try {
        return JSON.parse(props.output || "{}")
      } catch {
        return { error: props.output }
      }
    })
    const columns = createMemo(() => result().columns ?? [])
    const rows = createMemo(() => result().rows ?? [])
    const affected = createMemo(() => result().affected_rows)

    return (
      <BasicTool
        {...props}
        icon="mcp"
        badge={{ color: "orange" }}
        trigger={
          <div data-slot="basic-tool-tool-info-structured">
            <span data-slot="tool-badge-icon">
              <Icon name="mcp" size="small" />
            </span>
            <div data-slot="basic-tool-tool-info-main">
              <span data-slot="basic-tool-tool-title" style={{ color: "inherit" }}>
                <TextShimmer text="执行 SQL" active={pending()} />
              </span>
              <Show when={!pending() && sql()}>
                <span
                  data-slot="basic-tool-tool-subtitle"
                  class="text-11-regular text-foreground-subtle font-mono truncate max-w-[200px]"
                >
                  {sql()}
                </span>
              </Show>
            </div>
          </div>
        }
      >
        <Show when={sql()}>
          <div class="px-3 py-2 border-b border-border">
            <pre class="text-12-regular text-foreground font-mono whitespace-pre-wrap">{sql()}</pre>
          </div>
        </Show>
        <Show when={!pending() && result()}>
          <div class="px-3 py-2 overflow-auto max-h-64">
            <Show when={result().error}>
              <div class="text-12-regular text-critical-base">{result().error}</div>
            </Show>
            <Show when={columns().length > 0}>
              <table class="w-full text-12-regular">
                <thead>
                  <tr class="border-b border-border">
                    <For each={columns()}>
                      {(col) => (
                        <th class="px-2 py-1 text-left text-11-medium text-foreground-subtle whitespace-nowrap">
                          {col}
                        </th>
                      )}
                    </For>
                  </tr>
                </thead>
                <tbody>
                  <For each={rows()}>
                    {(row) => (
                      <tr class="border-b border-border hover:bg-panel">
                        <For each={columns()}>
                          {(col) => (
                            <td class="px-2 py-1 text-foreground whitespace-nowrap">{String(row[col] ?? "NULL")}</td>
                          )}
                        </For>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </Show>
            <Show when={affected() !== undefined}>
              <div class="text-12-regular text-foreground-subtle mt-1">{affected()} 行受影响</div>
            </Show>
          </div>
        </Show>
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "list_tables",
  render(props) {
    const pending = () => props.status === "pending" || props.status === "running"
    const tables = createMemo(() => {
      try {
        return JSON.parse(props.output || "[]")
      } catch {
        return []
      }
    })

    return (
      <BasicTool
        {...props}
        icon="mcp"
        badge={{ color: "orange" }}
        trigger={
          <div data-slot="basic-tool-tool-info-structured">
            <span data-slot="tool-badge-icon">
              <Icon name="mcp" size="small" />
            </span>
            <div data-slot="basic-tool-tool-info-main">
              <span data-slot="basic-tool-tool-title" style={{ color: "inherit" }}>
                <TextShimmer text="列出表" active={pending()} />
              </span>
            </div>
          </div>
        }
      >
        <Show when={!pending() && tables().length > 0}>
          <div class="px-3 py-2">
            <For each={tables()}>
              {(table) => <div class="px-2 py-0.5 text-12-regular text-foreground">{String(table)}</div>}
            </For>
          </div>
        </Show>
      </BasicTool>
    )
  },
})

ToolRegistry.register({
  name: "describe_table",
  render(props) {
    const pending = () => props.status === "pending" || props.status === "running"
    const tableName = createMemo(() => props.input.table_name || "")
    const columns = createMemo(() => {
      try {
        const result = JSON.parse(props.output || "{}")
        return result.columns ?? result ?? []
      } catch {
        return []
      }
    })

    return (
      <BasicTool
        {...props}
        icon="mcp"
        badge={{ color: "orange" }}
        trigger={
          <div data-slot="basic-tool-tool-info-structured">
            <span data-slot="tool-badge-icon">
              <Icon name="mcp" size="small" />
            </span>
            <div data-slot="basic-tool-tool-info-main">
              <span data-slot="basic-tool-tool-title" style={{ color: "inherit" }}>
                <TextShimmer text={`表结构: ${tableName()}`} active={pending()} />
              </span>
            </div>
          </div>
        }
      >
        <Show when={!pending() && Array.isArray(columns()) && columns().length > 0}>
          <div class="px-3 py-2 overflow-auto max-h-64">
            <table class="w-full text-12-regular">
              <thead>
                <tr class="border-b border-border">
                  <th class="px-2 py-1 text-left text-11-medium text-foreground-subtle">字段名</th>
                  <th class="px-2 py-1 text-left text-11-medium text-foreground-subtle">类型</th>
                </tr>
              </thead>
              <tbody>
                <For each={columns()}>
                  {(col: any) => (
                    <tr class="border-b border-border">
                      <td class="px-2 py-1 text-foreground font-mono">{col.name ?? col}</td>
                      <td class="px-2 py-1 text-foreground-subtle">{col.type ?? ""}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </div>
        </Show>
      </BasicTool>
    )
  },
})
