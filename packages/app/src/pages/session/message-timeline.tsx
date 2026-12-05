import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Index,
  Match,
  Switch,
  on,
  onCleanup,
  onMount,
  Show,
  mapArray,
  untrack,
  type Accessor,
  type Component,
  type JSX,
} from "solid-js"
import { createStore, produce } from "solid-js/store"
import { SelectionActionMenu } from "@/pages/session/selection-action-menu"
import { useSideChat } from "@/pages/session/use-side-chat"
import "@/components/session/knowledge-tool"
import "@/components/session/team-run-tool"
import "@/components/session/review-document-card"
import "@/components/session/plan-approval-card"
import { useNavigate } from "@solidjs/router"
import { useMutation, useQueryClient } from "@tanstack/solid-query"
import { Virtualizer, type VirtualizerHandle } from "virtua/solid"
import { Button } from "@novaway/ui/button"
import { Card } from "@novaway/ui/card"
import { SessionErrorCard } from "@/components/session/session-error-card"
import {
  ContextToolGroup,
  Message,
  MessageDivider,
  mergeReasoningParts,
  Part as MessagePart,
  partDefaultOpen,
  type MessagePartProps,
  type UserActions,
} from "@novaway/ui/message-part"
import { DiffChanges } from "@novaway/ui/diff-changes"
import { FileIcon } from "@novaway/ui/file-icon"
import { Icon } from "@novaway/ui/icon"
import { IconButton } from "@novaway/ui/icon-button"
import { ImagePreview } from "@novaway/ui/image-preview"
import { Tooltip } from "@novaway/ui/tooltip"
import { DropdownMenu } from "@novaway/ui/dropdown-menu"
import { Dialog } from "@novaway/ui/dialog"
import { InlineInput } from "@novaway/ui/inline-input"
import { SessionRetry } from "@novaway/ui/session-retry"
import { ScrollView, scrollKey } from "@novaway/ui/scroll-view"
import { TextReveal } from "@novaway/ui/text-reveal"
import { TextShimmer } from "@novaway/ui/text-shimmer"
import type {
  AssistantMessage,
  Message as MessageType,
  Part as PartType,
  ReasoningPart,
  ToolPart,
  UserMessage,
} from "@novaway/sdk/v2"
import { showToast } from "@novaway/ui/toast"
import { writeClipboard } from "@novaway/ui/util/clipboard"
import { Binary } from "@novaway/core/util/binary"
import { getDirectory, getFilename } from "@novaway/core/util/path"
import { shouldMarkBoundaryGesture, normalizeWheelDelta } from "@/pages/session/message-gesture"
import { useDialog } from "@novaway/ui/context/dialog"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { useSessionLayout } from "@/pages/session/session-layout"
import { useGlobalSDK } from "@/context/global-sdk"
import { usePlatform } from "@/context/platform"
import { useSettings } from "@/context/settings"
import { PluginViewHost } from "@/components/plugin-view-host"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { useGlobalSync } from "@/context/global-sync"
import { useFile } from "@/context/file"
import { requestPreviewOpenMode } from "@/pages/session/editor-memory"
import { isOfficePreviewPath } from "@/pages/session/office-preview-utils"
import { messageAgentColor } from "@/utils/agent"
import { sessionTitle } from "@/utils/session-title"
import { relativeToWorkspace } from "@/utils/preview-sources"
import { uniqueSummaryDiffs } from "@/pages/session/message-timeline.summary-diffs"
import { approveTurn, isTurnApproved, undoTurnApproval } from "@/pages/session/message-timeline.turn-review"
import { previewCandidatesForTurn } from "./message-timeline.artifacts"
import { isBareFileName, matchUniqueFileName } from "./output-file-path"
import { TurnFoldView } from "./turn-fold-view"
import { normalizePathForCompare, PREVIEW_CARD_VISIBLE_LIMIT, projectCitationText } from "./preview-card-extract"
import { usePreview } from "@/context/preview"
import { useDevServers } from "@/context/dev-server"
import { makeTimer } from "@solid-primitives/timer"
import {
  MessageComment,
  SummaryDiff,
  Timeline,
  TodoGrouping,
  TurnFold,
  TimelineRow,
  TimelineRowMap,
} from "./message-timeline.data"
import { resolveTimelineViewportAnchor, timelineRecoveryWindow, type TimelineViewportAnchor } from "./message-timeline.viewport"
import { reuseKeyedRows } from "./message-timeline.reuse"
import { collectEvidenceImages, isVerificationTool } from "./message-timeline.evidence"
import type { WorkingActivity } from "./working-status"
import { useWorkingPhrase } from "./use-working-phrase"
import type { EvidenceImage, PreviewTarget } from "./message-timeline.data"
import { useOfficeAgent } from "./office-agent-context"
import { ProviderAvatar } from "@/components/provider-avatar"
import { MessageCommentCard } from "./message-comment-card"
import { isTodoDone } from "./status-panel/todo-section"
import { extractOfficeArtifact, visibleOfficeMessage, type OfficeArtifact, type OfficeSlide } from "./office-artifact"
import {
  bytesToBase64,
  createOfficeExportFile,
  createOfficeHtmlExportFile,
  isRealPptxTemplate,
  officeArtifactKind,
  officePptTemplateDescription,
  officePptTemplateName,
  type OfficePptTemplateChoice,
} from "./office-export"
import { createOfficeExportFileFromPptxTemplate } from "./office-ppt-template-fill"
import { evaluateOfficeArtifactQuality } from "./office-quality"
import {
  fillOfficePptxTemplate,
  officePptxFillPlanFromArtifact,
  officePptxFillPlanSummary,
  officePptxTemplateFillFilename,
} from "./office-template-fill"
import { PptxFilePreview } from "./pptx-file-preview"
import { OfficeSlideEditor } from "./office-slide-editor"
import { OfficePptTemplateGallery } from "@/components/office-ppt-template-gallery"
import { openCustomPptTemplateDialog } from "./office-custom-template"
import { createOfficeSlideRevisionPrompt } from "./office-slide-revise"
import { OfficeDataEditor } from "./office-data-editor"
import { OfficeDesignEditor } from "./office-design-editor"
import { OfficeWebEditor } from "./office-web-editor"

const emptyMessages: MessageType[] = []
const emptyParts: PartType[] = []
const emptyTools: ToolPart[] = []
const emptyAssistantMessages: AssistantMessage[] = []
const idle = { type: "idle" as const }

type PluginSurfaceContribution = {
  pluginID: string
  kind: string
  slot?: string
  status: string
  match?: { tool?: string; partType?: string }
  renderer?: { type: "builtin"; id: string } | { type: "iframe"; url: string }
}

const pluginBuiltinPartRenderers: Record<string, Component<MessagePartProps>> = {
  "novaway.fixture-tool-result": (props) => {
    const tool = () => (props.part.type === "tool" ? props.part.tool : props.part.type)
    const output = () => {
      if (props.part.type !== "tool") return ""
      const value = (props.part.state as { output?: unknown }).output
      if (typeof value === "string") return value
      if (value === undefined) return ""
      try {
        return JSON.stringify(value, null, 2)
      } catch {
        return String(value)
      }
    }

    return (
      <div
        data-slot="plugin-message-part-renderer"
        data-renderer-id="novaway.fixture-tool-result"
        data-tool={tool()}
        class="rounded-md border border-border bg-surface px-3 py-2"
      >
        <div class="text-12-medium text-foreground-subtle">Plugin tool result · {tool()}</div>
        <pre data-slot="plugin-message-part-output" class="mt-2 whitespace-pre-wrap text-13-regular text-foreground">
          {output()}
        </pre>
      </div>
    )
  },
}

const pluginIframeRendererCache = new Map<string, Component<MessagePartProps> | undefined>()

function iframeRenderer(url: string, pluginID: string) {
  const cacheKey = `${pluginID}\0${url}`
  const cached = pluginIframeRendererCache.get(cacheKey)
  if (cached !== undefined || pluginIframeRendererCache.has(cacheKey)) return cached
  let parsed: URL
  try {
    parsed = new URL(url, window.location.origin)
  } catch {
    pluginIframeRendererCache.set(cacheKey, undefined)
    return undefined
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    pluginIframeRendererCache.set(cacheKey, undefined)
    return undefined
  }

  // Third-party renderers stay in a browser sandbox and never receive host tokens or DOM access.
  const component: Component<MessagePartProps> = (props) => (
    <PluginViewHost
      pluginID={pluginID}
      viewID="message.part.renderer"
      render={{ type: "iframe", url: parsed.href }}
      data={{ part: props.part, pluginID }}
    />
  )
  pluginIframeRendererCache.set(cacheKey, component)
  return component
}

function pluginPartRenderer(part: PartType, contributions: readonly PluginSurfaceContribution[]) {
  const contribution = contributions.find((item) => {
    if (item.kind !== "surface" || item.slot !== "message.part.renderer" || item.status !== "active") return false
    const match = item.match
    if (!match || (!match.tool && !match.partType)) return false
    if (match.partType && match.partType !== part.type) return false
    if (match.tool && (part.type !== "tool" || match.tool !== part.tool)) return false
    return item.renderer !== undefined
  })
  if (!contribution?.renderer) return undefined
  if (contribution.renderer.type === "builtin") return pluginBuiltinPartRenderers[contribution.renderer.id]
  return iframeRenderer(contribution.renderer.url, contribution.pluginID)
}

// ===== 轮尾操作行的时间标签 =====
type MessageTimeKind = "time" | "monthDayTime" | "yearMonthDayTime" | "full"
const messageTimeFormatterCache = new Map<string, Intl.DateTimeFormat>()

function messageTimeFormatter(locale: string, kind: MessageTimeKind) {
  const key = `${locale}:${kind}`
  const cached = messageTimeFormatterCache.get(key)
  if (cached) return cached
  const formatter = new Intl.DateTimeFormat(locale, {
    ...(kind === "full"
      ? {
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        }
      : {
          hour: "2-digit",
          minute: "2-digit",
          ...(kind === "time"
            ? {}
            : kind === "monthDayTime"
              ? { month: "numeric", day: "numeric" }
              : { year: "numeric", month: "numeric", day: "numeric" }),
        }),
  })
  messageTimeFormatterCache.set(key, formatter)
  return formatter
}

function sameDay(left: Date, right: Date) {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  )
}

/** 消息创建时间标签:当天只显时分;昨天加"昨天";同年月日时分;跨年补年份;无效时间不显示。 */
function formatMessageTimeLabel(timestamp: number | undefined, locale: string, yesterdayLabel: string) {
  if (!Number.isFinite(timestamp) || !timestamp || timestamp <= 0) return undefined
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return undefined
  const now = new Date()
  const time = messageTimeFormatter(locale, "time").format(date)
  if (sameDay(date, now)) return time
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (sameDay(date, yesterday)) return `${yesterdayLabel} ${time}`
  if (date.getFullYear() === now.getFullYear()) return messageTimeFormatter(locale, "monthDayTime").format(date)
  return messageTimeFormatter(locale, "yearMonthDayTime").format(date)
}

function formatTurnHeaderTime(timestamp: number | undefined, locale: string) {
  if (!Number.isFinite(timestamp) || !timestamp || timestamp <= 0) return undefined
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return undefined
  return messageTimeFormatter(locale, "full").format(date)
}

type FramedTimelineRow = Exclude<TimelineRow.TimelineRow, { _tag: "BottomSpacer" }>
type TimelineRowByTag<T extends TimelineRow.TimelineRow["_tag"]> = Extract<TimelineRow.TimelineRow, { _tag: T }>

function sameKeys(a: readonly string[] | undefined, b: readonly string[] | undefined) {
  if (a === b) return true
  if (!a || !b) return false
  if (a.length !== b.length) return false
  return a.every((key, index) => key === b[index])
}

const timelineCacheLimit = 16
const timelineFallbackItemSize = 60
const timelineCache = new Map<string, { keys: readonly string[]; cache: VirtualizerHandle["cache"] }>()

function readTimelineCache(id: string, keys: readonly string[]) {
  const entry = timelineCache.get(id)
  if (!entry) return
  if (sameKeys(entry.keys, keys)) return entry.cache
  timelineCache.delete(id)
}

function writeTimelineCache(id: string, keys: readonly string[], handle: VirtualizerHandle | undefined) {
  if (!handle || keys.length === 0) return
  timelineCache.delete(id)
  timelineCache.set(id, { keys: keys.slice(), cache: handle.cache })
  while (timelineCache.size > timelineCacheLimit) timelineCache.delete(timelineCache.keys().next().value!)
}

function sameStableTimelineRow(a: TimelineRow.TimelineRow, b: TimelineRow.TimelineRow) {
  if (a._tag !== b._tag) return false
  switch (a._tag) {
    case "BottomSpacer":
      return true
    case "CommentStrip":
      return a.previousUserMessage === (b as typeof a).previousUserMessage
    case "UserMessage":
      return a.anchor === (b as typeof a).anchor && a.previousUserMessage === (b as typeof a).previousUserMessage
    case "TurnDivider":
      return a.label === (b as typeof a).label
    case "AssistantPart": {
      const next = b as typeof a
      return (
        a.group.key === next.group.key &&
        a.previousAssistantPart === next.previousAssistantPart &&
        a.lastAssistantPart === next.lastAssistantPart
      )
    }
    case "TurnActions": {
      const next = b as typeof a
      return a.copyText === next.copyText && a.createdAt === next.createdAt
    }
    default:
      return false
  }
}

function reuseTimelineRows(previous: TimelineRow.TimelineRow[] | undefined, rows: TimelineRow.TimelineRow[]) {
  return reuseKeyedRows(previous, rows, TimelineRow.key, (existing, row) =>
    sameStableTimelineRow(existing, row) || TimelineRow.equals(existing, row),
  )
}

const taskDescription = (part: PartType, sessionID: string) => {
  if (part.type !== "tool" || part.tool !== "task") return
  const metadata = "metadata" in part.state ? part.state.metadata : undefined
  if (metadata?.sessionId !== sessionID) return
  const value = part.state.input?.description
  if (typeof value === "string" && value) return value
}

const officeArtifact = (part: PartType) => {
  if (part.type !== "text") return
  return extractOfficeArtifact(part.text ?? "")
}

const visibleOfficePart = (part: PartType): PartType => {
  if (part.type !== "text" || !part.text?.includes("可沉淀记忆/可进化建议")) return part
  return { ...part, text: visibleOfficeMessage(part.text) }
}

/** 正文渲染前的文本投影:office 记忆段裁剪 + citation 指令隐藏(卡片已代替它展示)。 */
const visiblePart = (part: PartType, message: MessageType): PartType => {
  const projected = visibleOfficePart(part)
  if (projected.type !== "text") return projected
  const streaming = message.role === "assistant" && typeof message.time.completed !== "number"
  const text = projectCitationText(projected.text ?? "", { streaming })
  if (text === projected.text) return projected
  return { ...projected, text }
}

const pace = (width: number) => Math.round(Math.max(1200, Math.min(3200, (Math.max(width, 360) * 2000) / 900)))

const boundaryTarget = (root: HTMLElement, target: EventTarget | null) => {
  const current = target instanceof Element ? target : undefined
  const nested = current?.closest("[data-scrollable]")
  if (!nested || nested === root) return root
  if (!(nested instanceof HTMLElement)) return root
  return nested
}

const markBoundaryGesture = (input: {
  root: HTMLDivElement
  target: EventTarget | null
  delta: number
  onMarkScrollGesture: (target?: EventTarget | null) => void
}) => {
  const target = boundaryTarget(input.root, input.target)
  if (target === input.root) {
    input.onMarkScrollGesture(input.root)
    return
  }
  if (
    shouldMarkBoundaryGesture({
      delta: input.delta,
      scrollTop: target.scrollTop,
      scrollHeight: target.scrollHeight,
      clientHeight: target.clientHeight,
    })
  ) {
    input.onMarkScrollGesture(input.root)
  }
}

/** 轮首工作指示:流式期间一直显示,头部同步走实时耗时("正在执行中 · X 秒")。
 * 计时用 1s 间隔的定时器,只在本行挂载期间运行;轮次结束后由 TurnFold
 * 折叠成"已执行 X",所以这里不做"到点停止"的截断。 */
function TimelineThinkingRow(props: {
  reasoningHeading?: string
  showReasoningSummaries: boolean
  startedAt?: number
  /** 本轮此刻正在做的事;缺省时退回"工作中…"。 */
  activity?: WorkingActivity
  /** 折叠容器头部已经在计时,容器底部这行只留 spinner + 当前思考标题,不再重复显示耗时。 */
  hideElapsed?: boolean
}) {
  const language = useLanguage()
  const mountedAt = Date.now()
  const [now, setNow] = createSignal(mountedAt)
  onMount(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    onCleanup(() => clearInterval(timer))
  })

  const elapsed = createMemo(() => {
    const start = typeof props.startedAt === "number" ? props.startedAt : mountedAt
    return Math.max(0, Math.floor((now() - start) / 1000))
  })
  const activityPhrase = useWorkingPhrase(() => props.activity)
  const label = createMemo(() => {
    const phrase = activityPhrase() || language.t("session.turn.fold.working")
    const seconds = elapsed()
    const duration =
      seconds < 60
        ? language.t("session.turn.fold.durationSec", { seconds })
        : language.t("session.turn.fold.durationMinSec", {
            minutes: Math.floor(seconds / 60),
            seconds: seconds % 60,
          })
    return `${phrase} · ${duration}`
  })

  return (
    <div data-slot="session-turn-thinking" class="flex items-center gap-1.5">
      <span class="shrink-0 text-foreground-subtle">
        <Icon name="lu-loader" size="small" class="animate-spin" />
      </span>
      <Show when={!props.hideElapsed}>
        <TextShimmer text={label()} class="text-foreground-subtle" />
      </Show>
      <Show when={!props.showReasoningSummaries}>
        <TextReveal text={props.reasoningHeading} class="session-turn-thinking-heading" travel={25} duration={700} />
      </Show>
    </div>
  )
}

export function TimelineDiffSummaryRow(props: {
  diffs: SummaryDiff[]
  fallback: boolean
  sessionID: string
  userMessageID: string
  onOpen?: (path: string) => void
  onReview?: (files: string[]) => void
}): JSX.Element {
  const language = useLanguage()
  const maxFiles = 10
  const [state, setState] = createStore({
    showAll: false,
    // 会话级兜底卡默认只显示标题行,点击可展开文件清单;轮次卡保持常展开。
    collapsed: props.fallback,
  })
  const toggleCollapsed = () => {
    if (props.fallback) setState("collapsed", !state.collapsed)
  }
  const totalChanges = createMemo(() =>
    props.diffs.reduce(
      (acc, diff) => ({
        additions: acc.additions + (diff.additions ?? 0),
        deletions: acc.deletions + (diff.deletions ?? 0),
      }),
      { additions: 0, deletions: 0 },
    ),
  )
  const showAll = () => state.showAll
  // 列出来的文件已经在数据层滤过应用自己的产物（见 uniqueSummaryDiffs）。
  const files = () => props.diffs
  const overflow = createMemo(() => Math.max(0, files().length - maxFiles))
  const visible = createMemo(() => (showAll() ? files() : files().slice(0, maxFiles)))
  const approved = createMemo(() => isTurnApproved(props.sessionID, props.userMessageID, props.diffs))

  return (
    <div
      data-slot="session-turn-diffs"
      data-component="session-turn-diffs-group"
      data-show-all={showAll() || undefined}
      data-fallback={props.fallback || undefined}
      data-collapsed={state.collapsed || undefined}
      data-approved={approved() || undefined}
    >
      <div data-slot="session-turn-diffs-header" onClick={toggleCollapsed} role={props.fallback ? "button" : undefined}>
        <span data-slot="session-turn-diffs-indicator" class="shrink-0">
          <Icon name="lu-file-output" size="small" />
        </span>
        <div data-slot="session-turn-diffs-heading" class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span data-slot="session-turn-diffs-label">
            {language.t(props.fallback ? "session.turnDiffs.editedSession" : "session.turnDiffs.edited", {
              count: String(files().length),
            })}
          </span>
          <Show when={totalChanges().additions > 0 || totalChanges().deletions > 0}>
            <span data-slot="session-turn-diffs-total">
              <span data-slot="session-turn-diffs-total-add">{`+${totalChanges().additions}`}</span>
              <span data-slot="session-turn-diffs-total-del">{`-${totalChanges().deletions}`}</span>
            </span>
          </Show>
        </div>
        <div
          data-slot="session-turn-diffs-actions"
          class="flex shrink-0 items-center gap-1.5"
          onClick={(event) => event.stopPropagation()}
        >
          <Show
            when={approved()}
            fallback={
              <Button
                variant="secondary"
                size="small"
                data-action="turn-diffs-approve"
                title={language.t("session.turnDiffs.approveHint")}
                onClick={() => {
                  const saved = approveTurn(props.sessionID, props.userMessageID, props.diffs)
                  showToast({
                    variant: saved ? "success" : "error",
                    title: language.t(saved ? "session.turnDiffs.approvedToast" : "session.turnDiffs.saveFailed"),
                  })
                }}
              >
                {language.t("session.turnDiffs.approve")}
              </Button>
            }
          >
            <span data-slot="session-turn-diffs-approved-chip">
              <Icon name="check-small" size="small" />
              {language.t("session.turnDiffs.approved")}
            </span>
            <IconButton
              icon="lu-undo"
              variant="ghost"
              size="small"
              data-action="turn-diffs-undo-approve"
              class="text-foreground-subtle"
              aria-label={language.t("session.turnDiffs.undoApprove")}
              title={language.t("session.turnDiffs.undoApprove")}
              onClick={() => {
                const saved = undoTurnApproval(props.sessionID, props.userMessageID)
                showToast({
                  variant: saved ? "success" : "error",
                  title: language.t(saved ? "session.turnDiffs.undoToast" : "session.turnDiffs.saveFailed"),
                })
              }}
            />
          </Show>
          <Show when={props.onReview}>
            <Button
              variant="secondary"
              size="small"
              data-action="turn-diffs-review"
              title={language.t("session.turnDiffs.reviewHint")}
              onClick={() => props.onReview?.(files().map((diff) => diff.file))}
            >
              {language.t("session.turnDiffs.review")}
            </Button>
          </Show>
          <Show when={props.fallback}>
            <IconButton
              icon="chevron-down"
              variant="ghost"
              size="small"
              data-slot="session-turn-diffs-chevron"
              aria-expanded={!state.collapsed}
              aria-label={language.t(
                state.collapsed ? "ui.sessionTurn.diffs.showAll" : "ui.sessionTurn.diffs.showLess",
              )}
              onClick={toggleCollapsed}
            />
          </Show>
        </div>
      </div>
      <Show when={!state.collapsed}>
        <div data-component="session-turn-diffs-content">
          {/* 每一行是一个"入口"，不是折叠面板：点开去右侧面板看这个文件的改动
              （和用户在编辑器/IDE 里的习惯一致）。之前是在聊天流里就地展开整段 diff，
              一条长改动会把对话顶上去几百行，而且和右侧审查面板显示的是两套东西。 */}
          <For each={visible()}>
            {(diff) => (
              <button
                type="button"
                data-slot="session-turn-diff-trigger"
                data-file={diff.file}
                class="w-full text-left transition-colors hover:bg-hover"
                onClick={() => props.onOpen?.(diff.file)}
              >
                <span data-slot="session-turn-diff-path">
                  <Show when={diff.file.includes("/")}>
                    <span data-slot="session-turn-diff-directory">{`‪${getDirectory(diff.file)}‬`}</span>
                  </Show>
                  <span data-slot="session-turn-diff-filename">{getFilename(diff.file)}</span>
                </span>
                <div data-slot="session-turn-diff-meta">
                  <span data-slot="session-turn-diff-changes">
                    <DiffChanges changes={diff} />
                  </span>
                  <span data-slot="session-turn-diff-chevron">
                    {/* 这一行不再就地展开，箭头只表示"点开去别处看"：
                        CSS 把 chevron-down 旋转 -90°，落成朝右。 */}
                    <Icon name="chevron-down" size="small" />
                  </span>
                </div>
              </button>
            )}
          </For>
          <Show when={!showAll() && overflow() > 0}>
            <div data-slot="session-turn-diffs-more" onClick={() => setState("showAll", true)}>
              {language.t("ui.sessionTurn.diffs.more", { count: String(overflow()) })}
            </div>
          </Show>
        </div>
      </Show>
    </div>
  )
}

/**
 * 回答回执后的产物预览卡:
 * 左侧类型图标 + 标题 + 「类型 · 扩展名」副标题,右侧「打开 ▾」分裂按钮收次级操作;
 * 列表占满消息列宽、左对齐,不再居中限宽。路径不直接外显,收进菜单里复制。
 * 打开分流:本地服务与 HTML 原型 → 右侧「浏览器」标签的内置预览;
 * Office/PDF/图片 → 右侧「文件」标签按文件方式预览。
 */
function TimelinePreviewCardRow(props: { targets: PreviewTarget[] }) {
  const language = useLanguage()
  const layout = useLayout()
  const preview = usePreview()
  const file = useFile()
  const platform = usePlatform()
  const { tabs } = useSessionLayout()

  const open = (target: PreviewTarget) => {
    if (target.kind === "file" && target.path) {
      const normalized = file.normalize(target.path)
      if (!normalized) return
      void file.load(normalized).then(() => {
        if (file.get(normalized)?.error) return
        const tab = file.tab(normalized)
        void tabs().open(tab)
        tabs().setActive(tab)
        layout.sidePane.add(isOfficePreviewPath(normalized) ? "office" : "preview")
      })
      return
    }
    if (!preview.setUrl(target.url)) return
    layout.sidePane.add("browser")
  }

  const copy = (text: string) => {
    // 统一走 writeClipboard：桌面端经主进程写剪贴板，WebView 里 navigator.clipboard
    // 常常因为缺少焦点/安全上下文静默失败。
    void writeClipboard(text).then((copied) => {
      showToast(
        copied
          ? { variant: "success", icon: "circle-check", title: language.t("common.copied") }
          : { variant: "error", title: language.t("toast.copyFailed.title"), description: text },
      )
    })
  }

  // bind 拿到稳定引用:能力存在才渲染「在资源管理器中显示」,也避开 unbound-method 告警。
  const revealInExplorer = platform.showItemInFolder?.bind(platform)

  // 副标题用「类型 · 扩展名」标签;server 预览的 title 是 host:port(无扩展名)。
  const subtitle = (target: PreviewTarget) => {
    if (target.kind === "server") return language.t("session.previewCard.website")
    if (target.kind === "html") return language.t("session.previewCard.htmlWebsite")
    const ext = target.title.match(/\.([a-z0-9]{1,6})$/i)?.[1]?.toUpperCase()
    if (!ext) return language.t("session.filePreview.file")
    if (/^(MD|MARKDOWN)$/.test(ext)) return language.t("session.previewCard.markdown")
    if (/^(DOCX?|ODT|RTF)$/.test(ext)) return language.t("session.previewCard.docx")
    if (/^PPTX?$/.test(ext)) return language.t("session.previewCard.pptx")
    if (/^(XLSX?|CSV|TSV)$/.test(ext)) return language.t("session.previewCard.xlsx")
    if (ext === "PDF") return language.t("session.previewCard.pdf")
    return language.t("session.previewCard.image", { ext })
  }

  /**
   * 产物卡配色：按类型给一个色相（CSS 里用 `--preview-tone` 派生图标底色、
   * 边框、打开按钮）。灰白一片时用户扫不出"这是什么文件"，颜色是最省事的分类器。
   */
  const tone = (target: PreviewTarget) => {
    if (target.kind === "server") return "web"
    if (target.kind === "html") return "html"
    const ext = target.title.match(/\.([a-z0-9]{1,6})$/i)?.[1]?.toUpperCase() ?? ""
    if (/^(DOCX?|ODT|RTF|MD|MARKDOWN|TXT)$/.test(ext)) return "doc"
    if (/^(XLSX?|CSV|TSV)$/.test(ext)) return "sheet"
    if (/^PPTX?$/.test(ext)) return "slides"
    if (ext === "PDF") return "pdf"
    if (/^(PNG|JPE?G|GIF|WEBP|SVG|BMP|AVIF|ICO)$/.test(ext)) return "image"
    return "file"
  }

  // 本地服务可能已经停了（前台命令超时被回收 / 用户手动停了任务）。
  // 探测一次给卡片打个标签：停了的服务不再出现在产物区（用户看到"服务已停止"的
  // 死链只会困惑），还在跑的标成"服务运行中"，让用户知道任务结束后它仍占着端口。
  const [offline, setOffline] = createSignal<Record<string, boolean>>({})
  createEffect(() => {
    for (const target of props.targets) {
      if (target.kind !== "server") continue
      const url = target.url
      if (offline()[url] !== undefined) continue
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 2500)
      void fetch(url, { method: "HEAD", mode: "no-cors", signal: controller.signal })
        .then(() => setOffline((prev) => ({ ...prev, [url]: false })))
        .catch(() => setOffline((prev) => ({ ...prev, [url]: true })))
        .finally(() => clearTimeout(timer))
    }
  })
  const visibleTargets = createMemo(() =>
    props.targets.filter((target) => target.kind !== "server" || offline()[target.url] !== true),
  )

  return (
    <Show when={visibleTargets().length > 0}>
      <div data-slot="session-turn-preview" data-component="session-turn-preview" class="flex w-full flex-col gap-3">
        <For each={visibleTargets()}>
          {(target) => (
            <div
              data-preview-kind={target.kind}
              data-preview-tone={target.kind === "server" && offline()[target.url] === false ? "online" : tone(target)}
              aria-label={`${language.t("sidePane.tab.preview")} ${target.title}`}
              title={target.kind === "server" ? target.url : target.path}
              class="group flex w-full cursor-pointer items-center gap-3 rounded-xl border border-border bg-surface p-3 pr-3.5 text-foreground transition-all duration-150 hover:-translate-y-px hover:border-border-hover"
              onClick={() => open(target)}
            >
              <span
                data-slot="preview-card-icon"
                class="flex size-11 shrink-0 items-center justify-center rounded-[10px]"
              >
                <Show
                  when={target.kind === "server"}
                  fallback={
                    <FileIcon node={{ path: target.title, type: "file" }} style={{ width: "24px", height: "24px" }} />
                  }
                >
                  <Icon name="globe" size="medium" />
                </Show>
              </span>
              <span class="flex min-w-0 flex-1 flex-col gap-1">
                <span class="truncate text-ui-base font-medium leading-5">{target.title}</span>
                <span class="flex min-w-0 items-center gap-2">
                  <span data-slot="preview-card-subtitle" class="truncate text-ui-base leading-5">
                    {subtitle(target)}
                  </span>
                  <Show when={target.kind === "server" && offline()[target.url] === false}>
                    <span data-slot="preview-card-online">{language.t("session.previewCard.online")}</span>
                  </Show>
                </span>
              </span>
              <div
                data-slot="preview-card-open"
                class="flex h-8 shrink-0 items-center overflow-hidden rounded-lg border transition-colors"
                onClick={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
              >
                <button
                  type="button"
                  class="flex h-full cursor-pointer items-center rounded-none border-0 bg-transparent py-0 pl-3 pr-2 text-ui-base font-medium"
                  onClick={() => open(target)}
                >
                  {language.t("common.open")}
                </button>
                <span data-slot="preview-card-open-divider" class="h-4 w-px shrink-0" />
                <DropdownMenu placement="top" gutter={6}>
                  <DropdownMenu.Trigger
                    class="flex h-full !w-6 cursor-pointer items-center justify-center rounded-none border-0 bg-transparent p-0"
                    aria-label={language.t("session.previewCard.openOptions")}
                    title={language.t("session.previewCard.openOptions")}
                  >
                    <Icon name="chevron-down" size="small" />
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content class="w-44">
                      <Show
                        when={target.kind !== "file"}
                        fallback={
                          <Show when={target.path}>
                            {(path) => (
                              <>
                                <Show when={revealInExplorer}>
                                  <DropdownMenu.Item onSelect={() => void revealInExplorer?.(path())}>
                                    <Icon name="folder" size="small" />
                                    <span>{language.t("session.filePreview.revealInExplorer")}</span>
                                  </DropdownMenu.Item>
                                </Show>
                                <DropdownMenu.Item onSelect={() => copy(path())}>
                                  <Icon name="copy" size="small" />
                                  <span>{language.t("session.filePreview.copyAbsolutePath")}</span>
                                </DropdownMenu.Item>
                              </>
                            )}
                          </Show>
                        }
                      >
                        <DropdownMenu.Item onSelect={() => platform.openLink(target.url)}>
                          <Icon name="square-arrow-top-right" size="small" />
                          <span>{language.t("preview.openExternal")}</span>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item onSelect={() => copy(target.url)}>
                          <Icon name="copy" size="small" />
                          <span>{language.t("session.previewCard.copyLink")}</span>
                        </DropdownMenu.Item>
                      </Show>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu>
              </div>
            </div>
          )}
        </For>
      </div>
    </Show>
  )
}

/**
 * 验证结果行:工具产出的图片证据(浏览器截图)贴在轮尾。
 *
 * 过程行会被折进「已工作 X」的折叠卡里,截图若只挂在工具行内部,用户看到的
 * 永远只有一句"已验证"。这里把截图直接铺在回复最下面,点开可放大。
 *
 * 展示上只占一张:一次修改往往会产生好几张(改前/改后/交互后),平铺会变成图墙。
 * 默认第一张,左右箭头切换,切换时有短暂淡入过渡;数量与序号写在标题行里。
 *
 * 尺寸固定成缩略图(320×180,约为聊天列的四分之一)并靠左:
 * 1. 截图原尺寸铺满整行时,一条回复里半屏都是图,正文被挤得看不见;
 * 2. 之前每张图按自身比例撑高,切换时行高变化 → 虚拟列表重新量高 → 整段聊天区闪一下。
 *    外框固定后高度不再随图变化,过渡动画只发生在框内。
 */
function TimelineToolEvidenceRow(props: { images: EvidenceImage[] }) {
  const language = useLanguage()
  const dialog = useDialog()
  const [index, setIndex] = createSignal(0)

  // 附件可能是 data URL(截图走这条)或本地路径;后者在桌面端要换成受信任的协议地址。
  const source = (url: string) => {
    if (/^(data:|blob:|https?:)/i.test(url)) return url
    const absolute = url.startsWith("file:") ? url : `file:///${url.replace(/\\/g, "/").replace(/^\/+/, "")}`
    return window.api?.toPreviewUrl?.(absolute) ?? absolute
  }

  const total = () => props.images.length
  const current = () => props.images[Math.min(index(), total() - 1)]
  const step = (delta: number) => setIndex((value) => (value + delta + total()) % total())

  return (
    <div data-component="tool-evidence" class="flex w-full min-w-0 flex-col items-start gap-2">
      <div class="flex min-w-0 items-center gap-1.5 text-12-medium text-foreground-subtle">
        <Icon name="lu-image" size="small" class="text-foreground-subtlest" />
        <span>{language.t("session.evidence.title")}</span>
        <Show when={total() > 1}>
          <span class="ml-1 tabular-nums text-foreground-subtlest">
            {index() + 1}/{total()}
          </span>
          <IconButton
            icon="chevron-left"
            variant="ghost"
            size="small"
            class="ml-1"
            onClick={() => step(-1)}
            aria-label={language.t("session.evidence.previous")}
            title={language.t("session.evidence.previous")}
          />
          <IconButton
            icon="chevron-right"
            variant="ghost"
            size="small"
            onClick={() => step(1)}
            aria-label={language.t("session.evidence.next")}
            title={language.t("session.evidence.next")}
          />
        </Show>
      </div>
      <Show when={current()}>
        {(image) => (
          <div class="relative h-[180px] w-[320px] max-w-full overflow-hidden rounded-xl border border-border bg-surface">
            <Show keyed when={{ url: source(image().url), name: image().name, tool: image().tool, index: index() }}>
              {(frame) => (
                <button
                  type="button"
                  class="evidence-in absolute inset-0 block h-full w-full cursor-zoom-in"
                  title={frame.name ?? frame.tool}
                  onClick={() => dialog.show(() => <ImagePreview src={frame.url} alt={frame.name} />)}
                >
                  <img
                    src={frame.url}
                    alt={frame.name ?? frame.tool}
                    class="block h-full w-full object-cover"
                    loading="lazy"
                  />
                </button>
              )}
            </Show>
          </div>
        )}
      </Show>
    </div>
  )
}

export function MessageTimeline(props: {
  actions?: UserActions
  onReviewTurn?: (messageID: string, files: string[]) => void
  scroll: { overflow: boolean; bottom: boolean; jump: boolean }
  onResumeScroll: () => void
  setScrollRef: (el: HTMLDivElement | undefined) => void
  onScheduleScrollState: (el: HTMLDivElement) => void
  onAutoScrollHandleScroll: () => void
  onMarkScrollGesture: (target?: EventTarget | null) => void
  hasScrollGesture: () => boolean
  onUserScroll: () => void
  onHistoryScroll: () => void
  onAutoScrollInteraction: (event: MouseEvent) => void
  shouldAnchorBottom: () => boolean
  centered: boolean
  setContentRef: (el: HTMLDivElement) => void
  historyShift: boolean
  userMessages: UserMessage[]
  anchor: (id: string) => string
  onSuggestionSelect?: (text: string) => void
  setRevealMessage?: (fn: (id: string) => void) => void
}) {
  let touchGesture: number | undefined

  const navigate = useNavigate()
  const globalSDK = useGlobalSDK()
  const sdk = useSDK()
  const sync = useSync()
  const globalSync = useGlobalSync()
  const queryClient = useQueryClient()
  const settings = useSettings()
  const dialog = useDialog()
  const language = useLanguage()
  const { params, sessionKey, tabs } = useSessionLayout()
  const layout = useLayout()
  const file = useFile()
  const platform = usePlatform()
  const devServers = useDevServers()

  let virtualizer: VirtualizerHandle | undefined
  const sessionID = createMemo(() => params.id)
  const sessionMessages = createMemo(() => {
    const id = sessionID()
    if (!id) return emptyMessages
    return sync.data.message[id] ?? emptyMessages
  })
  const messageByID = createMemo(() => new Map(sessionMessages().map((message) => [message.id, message] as const)))
  const assistantMessagesByParent = createMemo(() => {
    const result = new Map<string, AssistantMessage[]>()
    for (const message of sessionMessages()) {
      if (message.role !== "assistant") continue
      const messages = result.get(message.parentID)
      if (messages) {
        messages.push(message)
        continue
      }
      result.set(message.parentID, [message])
    }
    return result
  })
  const pending = createMemo(() =>
    sessionMessages().findLast(
      (item): item is AssistantMessage => item.role === "assistant" && typeof item.time.completed !== "number",
    ),
  )
  const sessionStatus = createMemo(() => {
    const id = sessionID()
    if (!id) return idle
    return sync.data.session_status[id] ?? idle
  })
  const [turnSuggestions, setTurnSuggestions] = createSignal<string[]>([])
  let suggestionsRequestedFor = ""
  createEffect(() => {
    const id = sessionID()
    if (!id || sessionStatus().type !== "idle") {
      setTurnSuggestions([])
      return
    }

    const messages = sessionMessages()
    const latestAssistant = messages.findLast((message) => message.role === "assistant")
    if (!latestAssistant || latestAssistant.role !== "assistant") {
      setTurnSuggestions([])
      return
    }
    const parent = messages.find((message) => message.id === latestAssistant.parentID)
    const key = `${id}:${latestAssistant.id}`
    if (
      latestAssistant.time.completed === undefined ||
      latestAssistant.error ||
      parent?.role !== "user" ||
      suggestionsRequestedFor === key
    ) {
      return
    }
    suggestionsRequestedFor = key
    setTurnSuggestions([])
    void globalSDK.client.session
      .suggestions({ sessionID: id, directory: sdk.directory })
      .then((result) => {
        if (sessionID() === id && suggestionsRequestedFor === key) setTurnSuggestions(result.data ?? [])
      })
      .catch(() => {
        if (sessionID() === id && suggestionsRequestedFor === key) setTurnSuggestions([])
      })
  })
  const working = createMemo(() => sessionStatus().type !== "idle")
  const tint = createMemo(() => messageAgentColor(sessionMessages(), sync.data.agent))

  createEffect(() => {
    const id = sessionID()
    if (!id || sdk.directory === "global-chat" || sync.data.session_diff[id] !== undefined) return
    void sync.session.diff(id)
  })

  const [timeoutDone, setTimeoutDone] = createSignal(true)

  const workingStatus = createMemo<"hidden" | "showing" | "hiding">((prev) => {
    if (working()) return "showing"
    if (prev === "showing" || !timeoutDone()) return "hiding"
    return "hidden"
  })

  createEffect(() => {
    if (workingStatus() !== "hiding") return

    setTimeoutDone(false)
    makeTimer(() => setTimeoutDone(true), 260, setTimeout)
  })

  const activeMessageID = createMemo(() => {
    const parentID = pending()?.parentID
    if (parentID) {
      const messages = sessionMessages()
      const result = Binary.search(messages, parentID, (message) => message.id)
      const message = result.found ? messages[result.index] : messages.find((item) => item.id === parentID)
      if (message && message.role === "user") return message.id
    }

    const status = sessionStatus()
    if (status.type !== "idle") {
      const messages = sessionMessages()
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === "user") return messages[i].id
      }
    }

    return undefined
  })
  const info = createMemo(() => {
    const id = sessionID()
    if (!id) return
    return sync.session.get(id)
  })
  const titleValue = createMemo(() => info()?.title)
  const titleLabel = createMemo(() => sessionTitle(titleValue()))
  const parentID = createMemo(() => info()?.parentID)
  const parent = createMemo(() => {
    const id = parentID()
    if (!id) return
    return sync.session.get(id)
  })
  const parentMessages = createMemo(() => {
    const id = parentID()
    if (!id) return emptyMessages
    return sync.data.message[id] ?? emptyMessages
  })
  const parentTitle = createMemo(() => sessionTitle(parent()?.title) ?? language.t("command.session.new"))
  const getMsgParts = (msgId: string) => sync.data.part[msgId] ?? emptyParts
  const getMsgPart = (messageID: string, partID: string) => getMsgParts(messageID).find((part) => part.id === partID)

  const latestUserPrompt = createMemo(() => {
    const messages = sessionMessages()
    const recent: UserMessage[] = []
    for (let index = messages.length - 1; index >= 0 && recent.length < 3; index--) {
      const message = messages[index]!
      if (message.role === "user") recent.push(message)
    }
    recent.reverse()
    return recent
      .map((message) =>
        getMsgParts(message.id)
          .filter(
            (part): part is Extract<PartType, { type: "text" }> =>
              part.type === "text" && !part.synthetic && !part.ignored,
          )
          .map((part) => part.text)
          .filter(Boolean)
          .join("\n"),
      )
      .filter(Boolean)
      .join("\n\n")
      .trim()
  })
  const latestWorkflowScene = createMemo(() => {
    const messages = sessionMessages()
    let last: AssistantMessage | undefined
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index]!
      if (message.role !== "assistant") continue
      last = message
      break
    }
    const agent = last?.agent
    if (agent?.startsWith("office-")) return agent.slice("office-".length)
    return "document"
  })
  const childTaskDescription = createMemo(() => {
    const id = sessionID()
    if (!id) return
    return parentMessages()
      .flatMap((message) => getMsgParts(message.id))
      .map((part) => taskDescription(part, id))
      .findLast((value): value is string => !!value)
  })
  const childTitle = createMemo(() => {
    if (!parentID()) return titleLabel() ?? ""
    if (childTaskDescription()) return childTaskDescription()
    const value = titleLabel()?.replace(/\s+\(@[^)]+ subagent\)$/, "")
    if (value) return value
    return language.t("command.session.new")
  })
  // 桌面端不渲染 sticky 标题栏(标题改名、父会话跳转、存为工作流都在这行),聊天内容顶到最上;
  // 网页端/移动端照旧。--session-title-height/--sticky-accordion-top 已随 showHeader() 一并归零。
  const showHeader = createMemo(() => platform.platform !== "desktop" && !!(titleValue() || parentID()))

  const turnTimeByUserMessage = createMemo(() => {
    const result = new Map<string, { start?: number; end?: number }>()
    for (const [userMessageID, messages] of assistantMessagesByParent()) {
      if (messages.length === 0) continue
      let start: number | undefined
      let end: number | undefined
      const userCreated = messageByID().get(userMessageID)?.time?.created
      if (typeof userCreated === "number") start = userCreated
      for (const message of messages) {
        if (typeof message.time.created === "number")
          start = start === undefined ? message.time.created : Math.min(start, message.time.created)
        if (typeof message.time.completed === "number")
          end = end === undefined ? message.time.completed : Math.max(end, message.time.completed)
      }
      result.set(userMessageID, { start, end: end ?? undefined })
    }
    return result
  })

  const lastUserMessageID = createMemo(() => props.userMessages.at(-1)?.id)
  const [verifiedPreviewPaths, setVerifiedPreviewPaths] = createStore<Record<string, ReadonlySet<string> | undefined>>(
    {},
  )
  const messageTurns = createMemo(
    mapArray(
      () => props.userMessages,
      (userMessage, indexAccessor) => {
        const active = createMemo(() => activeMessageID() === userMessage.id)
        const last = createMemo(() => lastUserMessageID() === userMessage.id)
        const assistants = createMemo(
          () => assistantMessagesByParent().get(userMessage.id) ?? emptyAssistantMessages,
          emptyAssistantMessages,
          { equals: (a, b) => a.length === b.length && a.every((message, index) => message === b[index]) },
        )
        const rows = createMemo((previous: TimelineRow.TimelineRow[] | undefined) => {
          // Status only affects the active turn and the last turn's resume action. A new assistant
          // message or a busy/idle transition should not rebuild every historical turn.
          const status = active() || last() ? sessionStatus().type : "idle"
          const rows = Timeline.constructMessageRows(
            userMessage,
            getMsgParts,
            assistants(),
            indexAccessor(),
            settings.general.showReasoningSummaries(),
            status,
            active(),
            last(),
          )

          return reuseTimelineRows(previous, rows)
        })
        const preview = createMemo(
          () => previewCandidatesForTurn(userMessage, assistants(), sdk.directory, getMsgParts),
          undefined,
          { equals: (a, b) => a?.signature === b?.signature },
        )
        const evidence = createMemo(() => {
          const limit = 12
          const messages = assistants()
          const images: ReturnType<typeof collectEvidenceImages> = []
          for (let index = messages.length - 1; index >= 0 && images.length < limit; index--) {
            images.unshift(
              ...collectEvidenceImages(
                getMsgParts(messages[index]!.id).filter(
                  (part): part is ToolPart => part.type === "tool" && isVerificationTool(part.tool),
                ),
                limit - images.length,
              ),
            )
          }
          if (images.length > 0) return new TimelineRow.ToolEvidence({ userMessageID: userMessage.id, images })
        })
        const artifact = createMemo(() => {
          const entry = preview()
          if (!entry) return
          const existing = verifiedPreviewPaths[entry.signature]
          const targets = entry.candidates
            .filter((candidate) => !candidate.path || existing?.has(candidate.path))
            .slice(0, PREVIEW_CARD_VISIBLE_LIMIT)
            .map(({ kind, url, path, title, subtitle }): PreviewTarget => ({ kind, url, path, title, subtitle }))
          if (targets.length > 0) return new TimelineRow.PreviewCard({ userMessageID: userMessage.id, targets })
        })
        const withArtifacts = createMemo(() => {
          const body = rows()
          const previewRow = artifact()
          const evidenceRow = evidence()
          if (!previewRow && !evidenceRow) return body
          // Keep the original order: reply, deliverables, verification images.
          return [...body, ...(previewRow ? [previewRow] : []), ...(evidenceRow ? [evidenceRow] : [])]
        })
        const hasTodoTool = createMemo(() => TodoGrouping.hasTodoTool(withArtifacts(), getMsgPart))
        const foldedRows = createMemo(() => {
          const body = withArtifacts()
          const isActive = active()
          return TurnFold.fold(body, {
            getPart: getMsgPart,
            turnTime: (id) => turnTimeByUserMessage().get(id) ?? {},
            isTurnActive: () => isActive && working(),
          })
        })
        return { rows, preview, withArtifacts, hasTodoTool, foldedRows }
      },
    ),
  )

  const sessionHasTodoTool = createMemo(() => messageTurns().some((turn) => turn.hasTodoTool()))

  // File cards only render after the file has been confirmed. Key the result by candidate
  // signature (including the directory), not turn ID: an older request cannot overwrite a
  // corrected candidate, and unrelated updates don't clear already-verified cards.
  const previewStatInflight = new Set<string>()
  let previewValidationDisposed = false
  onCleanup(() => {
    previewValidationDisposed = true
  })
  createEffect(() => {
    const pending = new Map<string, string[]>()
    for (const turn of messageTurns()) {
      const entry = turn.preview()
      if (!entry || previewStatInflight.has(entry.signature) || pending.has(entry.signature)) continue
      if (untrack(() => verifiedPreviewPaths[entry.signature]) !== undefined) continue
      const paths = [...new Set(entry.candidates.flatMap((candidate) => (candidate.path ? [candidate.path] : [])))]
      if (paths.length > 0) pending.set(entry.signature, paths)
    }
    if (!pending.size) return
    for (const signature of pending.keys()) previewStatInflight.add(signature)
    const directory = sdk.directory
    const client = sdk.client
    void (async () => {
      const byDirectory = new Map<string, Set<string>>()
      const verified: Record<string, ReadonlySet<string>> = {}
      try {
        for (const [signature, paths] of pending) {
          if (previewValidationDisposed) return
          const existing = new Set<string>()
          for (const path of paths) {
            if (previewValidationDisposed) return
            const dir = getDirectory(relativeToWorkspace(path, directory))
            let names = byDirectory.get(dir)
            if (!names) {
              try {
                const response = await client.file.list({ path: dir })
                names = new Set(
                  (response.data ?? []).map((node) => normalizePathForCompare(node.absolute || node.path)),
                )
              } catch {
                names = new Set()
              }
              byDirectory.set(dir, names)
            }
            if (names.has(normalizePathForCompare(path))) existing.add(path)
          }
          verified[signature] = existing
        }
        if (!previewValidationDisposed) setVerifiedPreviewPaths(verified)
      } finally {
        for (const signature of pending.keys()) previewStatInflight.delete(signature)
      }
    })()
  })

  // 会话级文件变更兜底:最后一轮自己的 summary.diffs 缺失(比如文件是经 bash 间接写入的)
  // 时,用会话维度的 diff 在最底下补一张"文件更改"卡。
  const sessionDiffFallback = createMemo(() => {
    const id = sessionID()
    const last = props.userMessages.at(-1)
    if (!id || !last) return []
    if (sessionStatus().type !== "idle" && activeMessageID() === last.id) return []
    const turnRows = messageTurns().at(-1)?.rows() ?? []
    if (turnRows.some((row) => row._tag === "DiffSummary")) return []
    return uniqueSummaryDiffs(sync.data.session_diff[id]).slice(0, 20)
  })

  // 全局待办清单实时状态:分区头部的状态标签优先读它。服务端待办没有稳定 id,
  // 按 content(标题)匹配。
  const liveTodoStatusByContent = createMemo(() => {
    const id = sessionID()
    if (!id) return undefined
    const todos = globalSync.data.session_todo[id]
    if (!todos || todos.length === 0) return undefined
    return new Map(todos.map((todo) => [todo.content, todo.status] as const))
  })

  // 每轮的起止时间(用户消息/首条助手消息 time.created → 最后 completed),
  // 给按轮折叠的"已工作 X"和运行中的实时计时用。

  const timelineRows = createMemo((previous: TimelineRow.TimelineRow[] | undefined) => {
    const hasTodoTool = sessionHasTodoTool()
    const turns = messageTurns()
    const rows = turns.flatMap((turn) => (hasTodoTool ? turn.withArtifacts() : turn.foldedRows()))
    const last = props.userMessages.at(-1)
    const fallback = sessionDiffFallback()
    if (last && fallback.length > 0) {
      rows.push(new TimelineRow.DiffSummary({ userMessageID: last.id, diffs: fallback, fallback: true }))
    }
    if (rows.length === 0) return rows
    let folded = rows
    if (hasTodoTool) {
      const grouped = TodoGrouping.group(rows, {
        getPart: getMsgPart,
        liveStatus: (content) => liveTodoStatusByContent()?.get(content),
      })
      folded = TurnFold.fold(grouped, {
        getPart: getMsgPart,
        turnTime: (id) => turnTimeByUserMessage().get(id) ?? {},
        isTurnActive: (id) => working() && activeMessageID() === id,
      })
    }
    return reuseTimelineRows(previous, [...folded, new TimelineRow.BottomSpacer()])
  })
  let indexedTimelineRows: TimelineRow.TimelineRow[] | undefined
  let indexedTimelineRowByKey = new Map<string, TimelineRow.TimelineRow>()
  const timelineRowByKey = createMemo(() => {
    const rows = timelineRows()
    if (rows === indexedTimelineRows) return indexedTimelineRowByKey
    indexedTimelineRows = rows
    indexedTimelineRowByKey = new Map(rows.map((row) => [TimelineRow.key(row), row] as const))
    return indexedTimelineRowByKey
  })
  const timelineRowKeys = createMemo(() => [...timelineRowByKey().keys()], [] as string[], { equals: sameKeys })
  createEffect(
    on(sessionKey, () => {
      setVirtualFallback(false)
      setFallbackKey(undefined)
      readingAnchor = undefined
      recoverAttempts = 0
      widthAnchor = undefined
      previewAnchor = undefined
    }),
  )

  const virtualCache = createMemo(() => readTimelineCache(sessionKey(), timelineRowKeys()))
  const messageRowIndex = createMemo(() => {
    timelineRowKeys()
    const result = new Map<string, number>()
    untrack(timelineRows).forEach((row, index) => {
      if (!("userMessageID" in row)) return
      if (result.has(row.userMessageID)) return
      result.set(row.userMessageID, index)
    })
    return result
  })
  const keepMounted = createMemo(() => {
    const id = activeMessageID()
    const keys = timelineRowKeys()
    if (!id) return
    const rows = untrack(timelineRowByKey)
    for (let index = keys.length - 1; index >= 0; index--) {
      const row = rows.get(keys[index]!)
      if (row && "userMessageID" in row && row.userMessageID === id) return [index]
    }
  })
  createEffect(on(timelineRowKeys, scheduleMeasuredBottomAnchor, { defer: true }))

  createEffect(() => {
    props.setRevealMessage?.((id) => {
      const index = messageRowIndex().get(id)
      if (index === undefined) return
      if (virtualFallback()) {
        const key = timelineRowKeys()[index]
        if (key) showFallbackRow({ key, offset: 0 }, true)
        return
      }
      virtualizer?.scrollToIndex(index, { align: "center" })
    })
  })

  let cacheSessionKey = sessionKey()
  let cacheRowKeys = timelineRowKeys()
  let virtualizerSessionKey = cacheSessionKey
  let virtualizerRowKeys = cacheRowKeys
  let bottomAnchorSessionKey = ""

  const maybeAnchorBottom = () => {
    const key = sessionKey()
    if (bottomAnchorSessionKey === key) return
    if (!virtualizer) return
    const keys = timelineRowKeys()
    if (keys.length === 0) return
    bottomAnchorSessionKey = key
    if (!props.shouldAnchorBottom()) return
    virtualizer.scrollToIndex(keys.length - 1, { align: "end" })
  }

  createEffect(
    on(
      () => [sessionKey(), timelineRowKeys()] as const,
      (next, prev) => {
        if (prev && prev[0] !== next[0]) writeTimelineCache(prev[0], prev[1], virtualizer)
        cacheSessionKey = next[0]
        cacheRowKeys = next[1]
        if (virtualizer) {
          virtualizerSessionKey = cacheSessionKey
          virtualizerRowKeys = cacheRowKeys
          maybeAnchorBottom()
        }
      },
      { defer: true },
    ),
  )

  onCleanup(() => {
    writeTimelineCache(virtualizerSessionKey, virtualizerRowKeys, virtualizer)
    props.setRevealMessage?.(() => {})
  })

  const [title, setTitle] = createStore({
    draft: "",
    editing: false,
  })
  let titleRef: HTMLInputElement | undefined
  const [bar, setBar] = createStore({
    ms: pace(640),
  })

  let head: HTMLDivElement | undefined
  let listRoot: HTMLDivElement | undefined
  let listFrame: number | undefined
  let bottomAnchorFrame: number | undefined
  let measuredBottomAnchored = true
  const [scrollRoot, setScrollRoot] = createSignal<HTMLDivElement>()
  const [timelineContent, setTimelineContent] = createSignal<HTMLDivElement>()
  // 虚拟列表的强制重建计数：见 nudgeViewport 的说明。
  const [virtualGeneration, setVirtualGeneration] = createSignal(0)
  // virtua 在极端情况下（首次测量时容器不可见）会一直渲染 0 行。
  // 自动恢复多次仍失败时只渲染一段消息，不能让整份长历史阻塞主线程。
  // 切换会话时重置，下次回到正常的虚拟列表。
  const [virtualFallback, setVirtualFallback] = createSignal(false)
  const [fallbackKey, setFallbackKey] = createSignal<string>()
  const emptyFallbackWindow = timelineRecoveryWindow([])
  const fallbackWindow = createMemo(() =>
    virtualFallback() ? timelineRecoveryWindow(timelineRowKeys(), fallbackKey()) : emptyFallbackWindow,
  )
  let fallbackRows: HTMLDivElement | undefined
  let fallbackFrame: number | undefined
  let readingAnchor: TimelineViewportAnchor | undefined

  const showFallbackRow = (anchor: TimelineViewportAnchor, center = false) => {
    setFallbackKey(anchor.key)
    if (fallbackFrame !== undefined) cancelAnimationFrame(fallbackFrame)
    const session = sessionKey()
    fallbackFrame = requestAnimationFrame(() => {
      fallbackFrame = undefined
      if (!virtualFallback() || sessionKey() !== session || !listRoot?.isConnected) return
      const row = fallbackRows?.querySelector<HTMLElement>(`[data-fallback-row="${CSS.escape(anchor.key)}"]`)
      if (!row) return
      const rect = row.getBoundingClientRect()
      const viewport = listRoot.getBoundingClientRect()
      listRoot.scrollTop += rect.top - viewport.top + (center ? -(listRoot.clientHeight - rect.height) / 2 : anchor.offset)
      props.onScheduleScrollState(listRoot)
    })
  }

  const resumeTimelineScroll = () => {
    if (virtualFallback()) {
      if (fallbackFrame !== undefined) cancelAnimationFrame(fallbackFrame)
      fallbackFrame = undefined
      setFallbackKey(undefined)
    }
    props.onResumeScroll()
  }
  let recoverAttempts = 0
  let recoveryAnchorFrame: number | undefined
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined
  let restoreViewportPadding: (() => void) | undefined
  let disposed = false
  const sideChat = useSideChat()

  const updateTitleMetrics = () => {
    if (!head || head.clientWidth <= 0) return
    setBar("ms", pace(head.clientWidth))
  }

  createResizeObserver(() => head, updateTitleMetrics)

  const isMeasuredBottom = (root: HTMLDivElement) => root.scrollHeight - root.clientHeight - root.scrollTop <= 7

  // Follow actual layout changes, not the working flag. Virtua measures rows asynchronously;
  // its container grows when those measurements land, including after images or tools expand.
  function scheduleMeasuredBottomAnchor() {
    if (!listRoot || !props.shouldAnchorBottom() || fallbackKey() !== undefined || bottomAnchorFrame !== undefined) return
    bottomAnchorFrame = requestAnimationFrame(() => {
      bottomAnchorFrame = undefined
      const root = listRoot
      if (!root?.isConnected || !props.shouldAnchorBottom() || fallbackKey() !== undefined) return
      const lastIndex = timelineRowKeys().length - 1
      if (lastIndex < 0 || isMeasuredBottom(root)) return
      if (virtualizer && !virtualFallback()) {
        virtualizer.scrollToIndex(lastIndex, { align: "end" })
        return
      }
      if (root.clientHeight === 0) return
      const bottom = root.scrollHeight - root.clientHeight
      if (bottom - root.scrollTop > 1) root.scrollTop = bottom
    })
  }

  createResizeObserver(() => [timelineContent(), scrollRoot()], scheduleMeasuredBottomAnchor)
  createEffect(() => {
    if (props.shouldAnchorBottom()) scheduleMeasuredBottomAnchor()
  })
  createEffect(() => {
    const content = timelineContent()
    if (content && scrollRoot()) props.setContentRef(content)
  })

  // 虚拟行即使已挂载，也可能在视口外或尚未测量（visibility:hidden）。
  const hasVisibleRow = () => {
    const root = listRoot
    if (!root || root.clientHeight <= 0) return false
    const viewport = root.getBoundingClientRect()
    const rows = root.querySelectorAll<HTMLElement>('[data-timeline-row]:not([data-timeline-row="bottom-spacer"])')
    for (const row of rows) {
      const rect = row.getBoundingClientRect()
      if (rect.height <= 0) continue
      if (rect.bottom <= viewport.top + 1 || rect.top >= viewport.bottom - 1) continue
      if (getComputedStyle(row).visibility === "visible") return true
    }
    return false
  }

  /** 列表空白时按记录下来的锚点滚回去（底部跟随时回到底部）。 */
  const restoreAfterBlank = (root: HTMLDivElement) => {
    if (props.hasScrollGesture()) return
    if (props.shouldAnchorBottom()) {
      root.scrollTop = root.scrollHeight
      return
    }
    const handle = virtualizer
    const anchor = widthAnchor ?? previewAnchor
    if (!handle || !anchor) return
    const position = resolveTimelineViewportAnchor(anchor, timelineRowKeys())
    if (position) root.scrollTop = handle.getItemOffset(position.index) + position.offset
  }

  const nudgeViewport = () => {
    const root = listRoot
    if (disposed || !root?.isConnected || root.clientHeight === 0 || recoveryTimer !== undefined) return
    // 最后一行是底部留白，只有它时没有需要恢复的消息。
    if (virtualFallback() || timelineRowKeys().length <= 1) return
    if (hasVisibleRow()) {
      recoverAttempts = 0
      return
    }

    restoreAfterBlank(root)
    // 如果布局变化钳制了浏览器的滚动位置，让虚拟列表读到恢复后的 scrollTop。
    // 不需要制造滚轮输入，也不能将这次同步当成用户暂停跟随。
    if (virtualizer && virtualizer.scrollOffset !== root.scrollTop && !props.hasScrollGesture()) {
      root.dispatchEvent(new Event("scroll"))
    }
    if (hasVisibleRow()) {
      recoverAttempts = 0
      return
    }

    // 首次测量可能发生在隐藏容器内。错开两次尺寸变化，强制 ResizeObserver 重新测量；
    // 仍取不到可见行时才重建列表，避免在正常滚动中闪一下。
    const key = sessionKey()
    const padding = root.style.paddingBottom
    root.style.paddingBottom = "1px"
    recoveryTimer = setTimeout(() => {
      root.style.paddingBottom = padding
      restoreViewportPadding = undefined
      recoveryTimer = setTimeout(() => {
        recoveryTimer = undefined
        if (sessionKey() !== key || listRoot !== root || !root.isConnected || root.clientHeight === 0) return
        if (hasVisibleRow()) {
          recoverAttempts = 0
          scheduleMeasuredBottomAnchor()
          return
        }
        recoverAttempts += 1
        if (recoverAttempts >= 3) {
          const anchor = props.shouldAnchorBottom() ? undefined : widthAnchor ?? previewAnchor ?? readingAnchor
          setFallbackKey(anchor?.key)
          setVirtualFallback(true)
          if (anchor) showFallbackRow(anchor)
          else scheduleMeasuredBottomAnchor()
          return
        }
        setVirtualGeneration((value) => value + 1)
      }, 32)
    }, 32)
    restoreViewportPadding = () => {
      root.style.paddingBottom = padding
    }
  }

  const recoverViewport = () => {
    queueMicrotask(nudgeViewport)
  }

  createEffect(() => {
    if (typeof window === "undefined") return
    const onOverlayClosed = () => {
      recoverViewport()
      // 动画结束后再校验一次：面板卸载/布局回稳是两帧之后的事。
      setTimeout(recoverViewport, 120)
      setTimeout(recoverViewport, 1100)
    }
    const onVisibility = () => {
      if (document.visibilityState === "visible") onOverlayClosed()
    }
    window.addEventListener("focus", onOverlayClosed)
    window.addEventListener("novaway:overlay-closed", onOverlayClosed)
    document.addEventListener("visibilitychange", onVisibility)
    onCleanup(() => {
      window.removeEventListener("focus", onOverlayClosed)
      window.removeEventListener("novaway:overlay-closed", onOverlayClosed)
      document.removeEventListener("visibilitychange", onVisibility)
    })
  })

  const previewPath = createMemo(() => {
    const host = layout.sidePane.activeTab()
    if (!layout.sidePane.opened() || (host !== "preview" && host !== "office")) return
    const active = tabs().active()
    return active ? file.pathFromTab(active) : undefined
  })

  // 同一个文件宿主内切换预览不改聊天列宽，不能只靠窗口/面板 ResizeObserver。
  // 文件读完也再验证一次，覆盖异步加载晚于面板过渡的情况。
  createEffect(
    on(
      () => {
        const path = previewPath()
        return path && file.get(path)?.loading ? path : undefined
      },
      (_, previous) => {
        if (previous) recoverViewport()
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      () => [layout.sidePane.opened(), layout.sidePane.activeTab(), previewPath()] as const,
      ([opened, host, path], previous) => {
        const handle = virtualizer
        const paneChanged = !previous || opened !== previous[0] || host !== previous[1]
        // 文件读取可能很慢：单独保存预览前的阅读位置，不为此逐帧扫描时间线。
        if (!path) previewAnchor = undefined
        if (handle && !props.shouldAnchorBottom() && hasVisibleRow()) {
          const anchor = captureViewportAnchor(handle)
          if (path) previewAnchor = anchor
          if (paneChanged && anchor) {
            widthAnchor = anchor
            widthAnchorFrames = 60
            widthAnchorTicks = 0
            if (widthAnchorFrame === undefined) widthAnchorFrame = requestAnimationFrame(widthAnchorTick)
          }
        }
        recoverViewport()
        const timers = [120, 400, 1100].map((delay) => setTimeout(recoverViewport, delay))
        if (paneChanged) {
          // 宽度变化可能改变所有行高；仅在用户仍跟随对话时重新锚定底部。
          timers.push(setTimeout(scheduleMeasuredBottomAnchor, 400))
        }
        onCleanup(() => timers.forEach(clearTimeout))
      },
    ),
  )

  const connectListRoot = (root: HTMLDivElement) => {
    if (listRoot !== root) return
    if (!root.isConnected || !root.ownerDocument.defaultView) {
      listFrame = requestAnimationFrame(() => {
        listFrame = undefined
        connectListRoot(root)
      })
      return
    }

    props.setScrollRef(root)
    measuredBottomAnchored = isMeasuredBottom(root)
    setScrollRoot(root)
  }

  const bindListRoot = (root: HTMLDivElement) => {
    if (root === listRoot) return

    if (listFrame !== undefined) cancelAnimationFrame(listFrame)
    listRoot = root
    setScrollRoot(undefined)
    connectListRoot(root)
  }

  const handleListWheel = (event: WheelEvent & { currentTarget: HTMLDivElement }) => {
    const root = event.currentTarget
    const delta = normalizeWheelDelta({
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      rootHeight: root.clientHeight,
    })
    if (!delta) return
    markBoundaryGesture({ root, target: event.target, delta, onMarkScrollGesture: props.onMarkScrollGesture })
  }

  const handleListTouchStart = (event: TouchEvent) => {
    touchGesture = event.touches[0]?.clientY
  }

  const handleListTouchMove = (event: TouchEvent & { currentTarget: HTMLDivElement }) => {
    const next = event.touches[0]?.clientY
    const prev = touchGesture
    touchGesture = next
    if (next === undefined || prev === undefined) return

    const delta = prev - next
    if (!delta) return

    markBoundaryGesture({
      root: event.currentTarget,
      target: event.target,
      delta,
      onMarkScrollGesture: props.onMarkScrollGesture,
    })
  }

  const handleListTouchEnd = () => {
    touchGesture = undefined
  }

  const handleListPointerDown = (event: PointerEvent & { currentTarget: HTMLDivElement }) => {
    if (event.target !== event.currentTarget) return
    props.onMarkScrollGesture(event.currentTarget)
  }

  const handleListScroll = (event: Event & { currentTarget: HTMLDivElement }) => {
    // Programmatic virtualizer scrolls already follow the active bottom anchor.
    // Avoid scroll-state/scrollHeight work unless a recent user gesture can change it.
    if (!props.hasScrollGesture()) return
    if (fallbackFrame !== undefined) cancelAnimationFrame(fallbackFrame)
    fallbackFrame = undefined
    widthAnchor = undefined
    previewAnchor = undefined
    if (virtualizer) readingAnchor = captureViewportAnchor(virtualizer)
    measuredBottomAnchored = isMeasuredBottom(event.currentTarget)
    props.onUserScroll()
    props.onAutoScrollHandleScroll()
    props.onMarkScrollGesture(event.currentTarget)
    props.onHistoryScroll()
    props.onScheduleScrollState(event.currentTarget)
  }

  // 聊天列宽变化后的滚动补偿:开/关右侧面板、居中模式切换都会改列宽,行高随之重排。
  // virtua 对未挂载行沿用旧尺寸缓存,极端情况下(如 Virtualizer 重建、缓存失效)首屏
  // 内容会整体漂移,长会话能一路漂回第一条。记录视口顶部行,列宽变化稳定后若首屏行
  // 已经漂走再把它滚回原位;virtua 自身校正成功时这里不动作。
  let lastListWidth = 0
  const captureViewportAnchor = (handle: VirtualizerHandle): TimelineViewportAnchor | undefined => {
    const offset = handle.scrollOffset
    const index = handle.findItemIndex(offset + 1)
    const key = timelineRowKeys()[index]
    if (key === undefined) return
    return { key, offset: offset - handle.getItemOffset(index) }
  }
  let previewAnchor: TimelineViewportAnchor | undefined
  let widthAnchor: typeof previewAnchor
  let widthAnchorFrame: number | undefined
  let widthAnchorFrames = 0
  // tick 总帧数上限：blank 期间不递减 widthAnchorFrames（见下），靠它兜底防止死循环。
  let widthAnchorTicks = 0

  const listIsBlank = () => !hasVisibleRow()

  const widthAnchorTick = () => {
    widthAnchorFrame = undefined
    const handle = virtualizer
    const anchor = widthAnchor
    if (!handle || !anchor) return
    const keys = timelineRowKeys()
    const position = resolveTimelineViewportAnchor(anchor, keys)
    if (props.shouldAnchorBottom() || !position) {
      widthAnchor = undefined
      return
    }
    // 列表正处在 0 行空白（virtua 测量丢失待恢复）：此时滚动位置是被钳到 0 的垃圾，
    // 既不能据此判断"漂了"去 scrollTo，也不消耗帧数——等行渲染回来再纠偏。
    widthAnchorTicks += 1
    if (listIsBlank() && widthAnchorTicks < 180) {
      widthAnchorFrame = requestAnimationFrame(widthAnchorTick)
      return
    }
    const topIndex = handle.findItemIndex(handle.scrollOffset + 1)
    if (topIndex !== position.index) {
      handle.scrollTo(handle.getItemOffset(position.index) + position.offset)
      widthAnchor = undefined
      return
    }
    widthAnchorFrames -= 1
    if (widthAnchorFrames <= 0) {
      widthAnchor = undefined
      return
    }
    widthAnchorFrame = requestAnimationFrame(widthAnchorTick)
  }

  createResizeObserver(
    () => scrollRoot(),
    (rect) => {
      const handle = virtualizer
      if (!handle || rect.width <= 0 || rect.height <= 0) return
      const blank = timelineRowKeys().length > 1 && listIsBlank()
      if (blank) recoverViewport()
      if (lastListWidth === 0) {
        lastListWidth = rect.width
        return
      }
      if (Math.abs(rect.width - lastListWidth) < 1) return
      lastListWidth = rect.width
      // 底部锁定交给底部锚定逻辑接管,不重复纠偏。
      if (measuredBottomAnchored || props.shouldAnchorBottom()) return
      // 空白列表的 scrollOffset 已被钳到 0，据此记锚点会把好锚点覆盖成"回到顶部"。
      // 侧栏过渡开始前已经预记录了锚点（见侧栏 effect），这里保住它。
      if (blank || widthAnchor) return
      widthAnchor = captureViewportAnchor(handle)
      widthAnchorFrames = 12
      if (widthAnchorFrame === undefined) widthAnchorFrame = requestAnimationFrame(widthAnchorTick)
    },
  )

  onCleanup(() => {
    disposed = true
    if (recoveryTimer !== undefined) clearTimeout(recoveryTimer)
    if (recoveryAnchorFrame !== undefined) cancelAnimationFrame(recoveryAnchorFrame)
    if (fallbackFrame !== undefined) cancelAnimationFrame(fallbackFrame)
    restoreViewportPadding?.()
    if (listFrame !== undefined) cancelAnimationFrame(listFrame)
    if (bottomAnchorFrame !== undefined) cancelAnimationFrame(bottomAnchorFrame)
    if (widthAnchorFrame !== undefined) cancelAnimationFrame(widthAnchorFrame)
    setScrollRoot(undefined)
    props.setScrollRef(undefined)
  })

  const errorMessage = (err: unknown) => {
    if (err && typeof err === "object" && "data" in err) {
      const data = (err as { data?: { message?: string } }).data
      if (data?.message) return data.message
    }
    if (err instanceof Error) return err.message
    return language.t("common.requestFailed")
  }

  const titleMutation = useMutation(() => ({
    mutationFn: (input: { id: string; title: string }) =>
      sdk.client.session.update({ sessionID: input.id, title: input.title }),
    onSuccess: (_, input) => {
      sync.set(
        produce((draft) => {
          const index = draft.session.findIndex((s) => s.id === input.id)
          if (index !== -1) draft.session[index].title = input.title
        }),
      )
      setTitle("editing", false)
    },
    onError: (err) => {
      showToast({
        title: language.t("common.requestFailed"),
        description: errorMessage(err),
      })
    },
  }))

  const saveConversationWorkflow = useMutation(() => ({
    mutationFn: async () => {
      const id = sessionID()
      const prompt = latestUserPrompt()
      if (!id || !prompt) throw new Error("当前对话还没有可保存的需求")
      const result = await globalSDK.client.office.platform.workflow.create({
        title: titleLabel() || "自定义工作流",
        scene: latestWorkflowScene(),
        prompt,
        connectors: [],
        browser: { enabled: false },
        sourceSessionId: id,
      })
      return result.data
    },
    onSuccess: (result) => {
      showToast({ title: "已存为工作流", description: result?.title ?? "可在办公平台中再次运行" })
    },
    onError: () => {
      showToast({ title: "保存工作流失败", description: "请先在对话中描述办公需求。" })
    },
  }))

  createEffect(
    on(
      sessionKey,
      () =>
        setTitle({
          draft: "",
          editing: false,
        }),
      { defer: true },
    ),
  )

  createEffect(
    on(
      () => [parentID(), childTaskDescription()] as const,
      ([id, description]) => {
        if (!id || description) return
        if (sync.data.message[id] !== undefined) return
        void sync.session.sync(id)
      },
      { defer: true },
    ),
  )

  const openTitleEditor = () => {
    if (!sessionID() || parentID()) return
    setTitle({ editing: true, draft: titleLabel() ?? "" })
    requestAnimationFrame(() => {
      titleRef?.focus()
      titleRef?.select()
    })
  }

  const closeTitleEditor = () => {
    if (titleMutation.isPending) return
    setTitle("editing", false)
  }

  const saveTitleEditor = () => {
    const id = sessionID()
    if (!id) return
    if (titleMutation.isPending) return

    const next = title.draft.trim()
    if (!next || next === (titleLabel() ?? "")) {
      setTitle("editing", false)
      return
    }

    titleMutation.mutate({ id, title: next })
  }

  const navigateAfterSessionRemoval = (sessionID: string, parentID?: string, nextSessionID?: string) => {
    if (params.id !== sessionID) return
    if (parentID) {
      navigate(`/${params.dir}/session/${parentID}`)
      return
    }
    if (nextSessionID) {
      navigate(`/${params.dir}/session/${nextSessionID}`)
      return
    }
    navigate(`/${params.dir}/session`)
  }

  const deleteSession = async (sessionID: string) => {
    const session = sync.session.get(sessionID)
    if (!session) return false

    const sessions = (sync.data.session ?? []).filter((s) => !s.parentID && !s.time?.archived)
    const index = sessions.findIndex((s) => s.id === sessionID)
    const nextSession = index === -1 ? undefined : (sessions[index + 1] ?? sessions[index - 1])

    const result = await sdk.client.session
      .delete({ sessionID })
      .then((x) => x.data)
      .catch((err) => {
        showToast({
          title: language.t("session.delete.failed.title"),
          description: errorMessage(err),
        })
        return false
      })

    if (!result) return false

    sync.set(
      produce((draft) => {
        const removed = new Set<string>([sessionID])

        const byParent = new Map<string, string[]>()
        for (const item of draft.session) {
          const parentID = item.parentID
          if (!parentID) continue
          const existing = byParent.get(parentID)
          if (existing) {
            existing.push(item.id)
            continue
          }
          byParent.set(parentID, [item.id])
        }

        const stack = [sessionID]
        while (stack.length) {
          const parentID = stack.pop()
          if (!parentID) continue

          const children = byParent.get(parentID)
          if (!children) continue

          for (const child of children) {
            if (removed.has(child)) continue
            removed.add(child)
            stack.push(child)
          }
        }

        draft.session = draft.session.filter((s) => !removed.has(s.id))
      }),
    )

    navigateAfterSessionRemoval(sessionID, session.parentID, nextSession?.id)
    return true
  }

  const navigateParent = () => {
    const id = parentID()
    if (!id) return
    navigate(`/${params.dir}/session/${id}`)
  }

  function DialogDeleteSession(props: { sessionID: string }) {
    const name = createMemo(
      () => sessionTitle(sync.session.get(props.sessionID)?.title) ?? language.t("command.session.new"),
    )
    const handleDelete = async () => {
      await deleteSession(props.sessionID)
      dialog.close()
    }

    return (
    <Dialog
        title={language.t("session.delete.title")}
        fit
        variant="danger"
        footer={
          <>
            <Button variant="ghost" size="large" onClick={() => dialog.close()}>
              {language.t("common.cancel")}
            </Button>
            <Button variant="destructive" size="large" onClick={handleDelete}>
              {language.t("session.delete.button")}
            </Button>
          </>
        }
      >
      <p class="break-words px-6 pb-4 text-14-regular text-foreground">
          {language.t("session.delete.confirm", { name: name() })}
      </p>
    </Dialog>
    )
  }

  const workingTurn = (userMessageID: string) => sessionStatus().type !== "idle" && activeMessageID() === userMessageID

  const turnDurationMs = (userMessageID: string) => {
    const message = messageByID().get(userMessageID)
    if (!message || message.role !== "user") return
    const end = turnTimeByUserMessage().get(userMessageID)?.end
    if (typeof end !== "number" || end < message.time.created) return
    return end - message.time.created
  }

  const assistantCopyPartID = (userMessageID: string) => {
    if (workingTurn(userMessageID)) return null
    const messages = assistantMessagesByParent().get(userMessageID) ?? emptyAssistantMessages

    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i]
      if (!message) continue

      const parts = getMsgParts(message.id)
      for (let j = parts.length - 1; j >= 0; j--) {
        const part = parts[j]
        if (!part || part.type !== "text" || !part.text?.trim()) continue
        return part.id
      }
    }
  }

  /**
   * 裸文件名先换成带目录的真实路径（见 output-file-path.ts）。
   *
   * 模型在正文里通常只打文件名，而 `/file/content` 接的是项目根相对路径：
   * 不纠正的话，`product_promo_xxx.pptx` 会被当成根目录下的文件，读不到。
   * 没有唯一命中就原样交给面板 —— 预览现在会把失败原因说清楚，不再拿骨架屏冒充加载。
   */
  const resolveOutputFilePath = async (normalized: string) => {
    if (!isBareFileName(normalized)) return normalized
    const found = await sdk.client.find.files({ query: normalized, type: "file", dirs: "false", limit: 50 })
    return matchUniqueFileName(normalized, found.data ?? []) ?? normalized
  }

  /** 正文里的网页链接默认进入右侧内置浏览器；设置关闭时由 DevServer 上下文交给系统浏览器。 */
  const openContentLink = (url: string) => devServers.open(url, false, { preferEmbedded: true })

  /**
   * 点开消息里的文件链接。
   *
   * 除了开标签，还必须**把右侧面板切到预览并展开** —— 只 `tabs().open()` 的话，
   * 面板如果停在「审查 / 终端」或者干脆没开，用户点完什么也看不见
   * （这正是"点了文件名没反应"的原因）。
   */
  const openOutputFile = (path: string) => {
    void (async () => {
      const normalized = file.normalize(path)
      if (!normalized) return
      const target = await resolveOutputFilePath(normalized)
      await file.load(target)
      // 链接识别只能靠"看起来像路径"，目录也会被标成可点（`/e/AImoney/PowersNexus`
      // 这种没有扩展名的绝对路径）。读失败就当它不是一个文件：不开标签、不报错，
      // 否则会打开一个内容为空的假标签（而且会把真正的预览挤掉）。
      if (file.get(target)?.error) return
      const tab = file.tab(target)
      void tabs().open(tab)
      tabs().setActive(tab)
      layout.sidePane.add(isOfficePreviewPath(target) ? "office" : "preview")
    })()
  }

  /**
   * 在右侧面板打开某个文件的**改动**。
   *
   * 和 `openOutputFile` 的区别：这里不等文件读成功。被删掉的文件读一定失败，
   * 但"整段删除"恰恰是最该看的；预览面板的 diff 来自会话快照，不依赖当前文件内容。
   */
  const openDiffFile = (path: string) => {
    const normalized = file.normalize(path)
    if (!normalized) return
    requestPreviewOpenMode(sdk.directory, normalized, "diff")
    void file.load(normalized)
    const tab = file.tab(normalized)
    void tabs().open(tab)
    tabs().setActive(tab)
    layout.sidePane.add(isOfficePreviewPath(normalized) ? "office" : "preview")
  }

  const renderAssistantPartGroup = (row: Accessor<TimelineRowMap["AssistantPart"]>) => {
    if (untrack(row).group.type === "context") {
      const parts = createMemo(() => {
        const group = row().group
        if (group.type !== "context") return emptyTools
        return group.refs
          .map((ref) => getMsgPart(ref.messageID, ref.partID))
          .filter((part): part is ToolPart => part?.type === "tool")
      })

      return <ContextToolGroup parts={parts()} busy={workingTurn(row().userMessageID) && row().lastAssistantPart} />
    }

    if (untrack(row).group.type === "reasoning") {
      const message = createMemo(() => {
        const group = row().group
        if (group.type !== "reasoning") return
        return messageByID().get(group.refs[0]?.messageID ?? "")
      })
      const part = createMemo(() => {
        const group = row().group
        if (group.type !== "reasoning") return
        return mergeReasoningParts(
          group.refs
            .map((ref) => getMsgPart(ref.messageID, ref.partID))
            .filter((part): part is ReasoningPart => part?.type === "reasoning"),
        )
      })

      return (
        <Show when={message()}>
          {(message) => (
            <Show when={part()}>
              {(part) => (
                <MessagePart
                  part={part()}
                  message={message()}
                  showAssistantCopyPartID={assistantCopyPartID(row().userMessageID)}
                  turnDurationMs={turnDurationMs(row().userMessageID)}
                  deferToolContent={false}
                  onFileOpen={openOutputFile}
                  onLinkOpen={openContentLink}
                  pluginRenderer={pluginPartRenderer(part(), sync.data.plugin_contributions)}
                />
              )}
            </Show>
          )}
        </Show>
      )
    }

    const message = createMemo(() => {
      const group = row().group
      if (group.type !== "part") return
      return messageByID().get(group.ref.messageID)
    })
    const part = createMemo(() => {
      const group = row().group
      if (group.type !== "part") return
      return getMsgPart(group.ref.messageID, group.ref.partID)
    })

    return (
      <Show when={message()}>
        {(message) => (
          <Show when={part()}>
            {(part) => (
              <>
                <MessagePart
                  part={visiblePart(part(), message())}
                  message={message()}
                  showAssistantCopyPartID={assistantCopyPartID(row().userMessageID)}
                  turnDurationMs={turnDurationMs(row().userMessageID)}
                  defaultOpen={partDefaultOpen(
                    part(),
                    settings.general.shellToolPartsExpanded(),
                    settings.general.editToolPartsExpanded(),
                  )}
                  deferToolContent={false}
                  onFileOpen={openOutputFile}
                  onLinkOpen={openContentLink}
                  pluginRenderer={pluginPartRenderer(part(), sync.data.plugin_contributions)}
                />
                <Show when={officeArtifact(part())}>
                  {(artifact) => <OfficeArtifactActions artifact={artifact()} agent={message().agent} />}
                </Show>
              </>
            )}
          </Show>
        )}
      </Show>
    )
  }

  function OfficeArtifactActions(input: { artifact: OfficeArtifact; agent?: string }) {
    const office = useOfficeAgent()
    const kind = () => officeArtifactKind(input.artifact, input.agent)
    const quality = () => evaluateOfficeArtifactQuality(input.artifact, kind())
    /** 卡片左侧的类型图标 —— 让「这是份 PPT 还是 Word」在一眼之间可辨。 */
    const deliverableIcon = () => {
      if (input.artifact.slides.length > 0) return "lu-presentation"
      if (kind() === "data") return "lu-table"
      if (kind() === "web") return "lu-globe"
      if (kind() === "design") return "lu-square-pen"
      return "lu-file-text"
    }
    /** 副标题只说「交付物是什么」：以前那句「已识别 N 页 PPT 大纲，可预览、复制或导出 PPTX」
        把三个按钮的名字又念了一遍，信息量为零。 */
    const deliverableSummary = () => {
      if (input.artifact.slides.length > 0) return `PPTX · ${input.artifact.slides.length} 页`
      if (kind() === "data") return "XLSX 表格"
      if (kind() === "web") return "HTML 网页"
      if (kind() === "design") return "视觉设计稿"
      return "DOCX 文档"
    }
    const pptTemplate = () => office.pptTemplate()
    const setPptTemplate = (template: OfficePptTemplateChoice) => office.selectPptTemplate(template)
    const fillPlan = createMemo(() => officePptxFillPlanFromArtifact(input.artifact))
    const fillSummary = createMemo(() => officePptxFillPlanSummary(fillPlan()))
    const [savedPath, setSavedPath] = createSignal("")
    const actionButton =
      "group inline-flex items-center gap-1.5 rounded-[8px] border border-border bg-background px-2.5 py-1.5 text-12-medium text-foreground-subtle shadow-none outline-none transition-all duration-150 hover:-translate-y-px hover:border-interactive-hover/45 hover:bg-surface-interactive-weak hover:text-interactive-base hover:shadow-[0_8px_22px_color-mix(in_srgb,var(--surface-interactive-base)_12%,transparent)] active:translate-y-0 active:scale-[0.98] active:border-interactive-active/60 active:bg-surface-interactive-base/15 focus-visible:border-interactive-focus/60 focus-visible:ring-2 focus-visible:ring-border-interactive-focus/20"
    const primaryActionButton =
      "group inline-flex items-center gap-1.5 rounded-[8px] border border-interactive-base/40 bg-surface-interactive-weak px-2.5 py-1.5 text-12-medium text-interactive-base shadow-none outline-none transition-all duration-150 hover:-translate-y-px hover:border-interactive-hover/60 hover:bg-surface-interactive-weak-hover hover:shadow-[0_8px_24px_color-mix(in_srgb,var(--surface-interactive-base)_16%,transparent)] active:translate-y-0 active:scale-[0.98] active:bg-surface-interactive-base/25 focus-visible:border-interactive-focus/70 focus-visible:ring-2 focus-visible:ring-border-interactive-focus/25 disabled:cursor-not-allowed disabled:translate-y-0 disabled:scale-100 disabled:opacity-60 disabled:shadow-none"
    const save = useMutation(() => ({
      mutationFn: async () => {
        const file =
          pptTemplate() && isRealPptxTemplate(pptTemplate())
            ? await createOfficeExportFileFromPptxTemplate(input.artifact, pptTemplate(), {
                includeAnimations: office.pptAnimationEnabled(),
                includeNarration: office.pptNarrationEnabled(),
                readAsset: readOfficeAssetForExport,
              })
            : createOfficeExportFile(input.artifact, { pptTemplate: pptTemplate() })
        const result = await globalSDK.client.office.artifact.save({
          directory: sdk.directory,
          kind: kind() === "design" ? "ppt" : kind(),
          filename: file.filename,
          mime: file.mime,
          contentBase64: bytesToBase64(file.bytes),
        })
        return result.data
      },
      onSuccess: (result) => {
        setSavedPath(result?.path ?? "")
        void queryClient.invalidateQueries({ queryKey: ["office-artifacts", sdk.directory] })
        showToast({ title: "办公文件已保存", description: result?.path ?? ".novaway/office" })
      },
      onError: () => showToast({ title: "保存失败", description: "当前办公产物无法写入项目文件夹。" }),
    }))

    const saveWorkflow = useMutation(() => ({
      mutationFn: async () => {
        const scene =
          kind() === "ppt"
            ? "office-ppt"
            : kind() === "data"
              ? "office-data"
              : kind() === "design"
                ? "office-design"
                : kind() === "web"
                  ? "office-web"
                  : "office-document"
        const result = await globalSDK.client.office.platform.workflow.create({
          title: input.artifact.title,
          scene,
          prompt: `继续处理并完善以下办公产物，按需生成最终交付文件：\n\n${input.artifact.body}`,
          connectors: [],
          browser: { enabled: false },
          sourceSessionId: sessionID(),
        })
        return result.data
      },
      onSuccess: (result) => {
        showToast({ title: "已存为工作流", description: result?.title ?? "可在办公平台中再次运行" })
      },
      onError: () => showToast({ title: "保存工作流失败", description: "当前会话无法沉淀为工作流。" }),
    }))

    const fillTemplate = useMutation(() => ({
      mutationFn: async (file: File) => {
        const slides = fillPlan()
        const result = await fillOfficePptxTemplate({
          client: globalSDK.client,
          directory: sdk.directory,
          filename: officePptxTemplateFillFilename(input.artifact),
          templateBytes: new Uint8Array(await file.arrayBuffer()),
          slides,
        })
        return { data: result.data, slides }
      },
      onSuccess: (result) => {
        void queryClient.invalidateQueries({ queryKey: ["office-artifacts", sdk.directory] })
        openSavedOfficeArtifact(result.data?.path)
        showToast({
          title: "PPTX 模板已套用",
          description: `${officePptxFillPlanSummary(result.slides)} · ${result.data?.path ?? ".novaway/office/ppt"}`,
        })
      },
      onError: () => showToast({ title: "套用模板失败", description: "请选择有效的 PPTX 模板文件后重试。" }),
    }))

    function openSavedOfficeArtifact(relativePath: string | undefined) {
      if (!relativePath || !platform.openPath) return
      void platform.openPath(`${sdk.directory.replace(/[\\/]+$/, "")}/${relativePath}`).catch(() => undefined)
    }

    function selectPptxTemplateFile() {
      if (typeof document === "undefined") return
      const inputElement = document.createElement("input")
      inputElement.type = "file"
      inputElement.accept = ".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation"
      inputElement.addEventListener("change", () => {
        const file = inputElement.files?.[0]
        if (file) fillTemplate.mutate(file)
      })
      inputElement.click()
    }

    /**
     * 模板画廊：封面图直接铺出来挑，而不是在 60 行纯文字里猜「Swiss Grid」长什么样。
     * 「AI 自定义」和「上传自己的 .pptx」也收在同一个入口里。
     */
    function openTemplateGallery() {
      dialog.show(() => (
        <OfficePptTemplateGallery
          current={pptTemplate()}
          busy={fillTemplate.isPending}
          onSelect={(template) => {
            setPptTemplate(template)
            dialog.close()
          }}
          onCustom={() => {
            dialog.close()
            openCustomTemplateDialog()
          }}
          onUpload={() => {
            dialog.close()
            selectPptxTemplateFile()
          }}
        />
      ))
    }

    function openCustomTemplateDialog() {
      openCustomPptTemplateDialog({
        office,
        dialog,
        title: input.artifact.title,
      })
    }

    function openArtifactEditor() {
      const kindValue = kind()
      if (kindValue === "data") {
        dialog.show(
          () => (
            <Dialog title="表格编辑" class="w-full max-w-4xl mx-auto">
              <OfficeDataEditor artifact={input.artifact} onClose={() => dialog.close()} />
            </Dialog>
          ),
          () => dialog.close(),
        )
        return
      }
      if (kindValue === "design") {
        dialog.show(
          () => (
            <Dialog title="视觉设计画布" class="w-full max-w-4xl mx-auto">
              <OfficeDesignEditor artifact={input.artifact} onClose={() => dialog.close()} />
            </Dialog>
          ),
          () => dialog.close(),
        )
        return
      }
      if (kindValue === "web") {
        dialog.show(
          () => (
            <Dialog title="网页看板预览" class="w-full max-w-5xl mx-auto">
              <OfficeWebEditor artifact={input.artifact} onClose={() => dialog.close()} />
            </Dialog>
          ),
          () => dialog.close(),
        )
      }
    }

    function openArtifactHistory() {
      if (!savedPath()) {
        showToast({ title: "暂无可查看版本", description: "请先保存到项目后再查看历史版本。" })
        return
      }
      void globalSDK.client.office.platform.artifact.list().then((result) => {
        const versions = (result.data ?? [])
          .filter((artifact) => artifact.path === savedPath())
          .sort((a, b) => Number(a.version) - Number(b.version))
        dialog.show(
          () => (
            <Dialog title={`产物版本：${input.artifact.title}`} class="w-full max-w-[620px] mx-auto">
              <div class="flex flex-col gap-2 px-6 pb-5">
                <Show
                  when={versions.length > 0}
                  fallback={<div class="text-12-regular text-foreground-subtle">当前文件还没有可恢复的历史版本。</div>}
                >
                  <For each={versions}>
                    {(artifact) => (
                      <div class="flex items-center justify-between gap-3 rounded-[8px] border border-border bg-background p-3">
                        <div class="min-w-0">
                          <div class="text-12-medium text-foreground">v{artifact.version}</div>
                          <div class="mt-0.5 truncate text-11-regular text-foreground-subtle">{artifact.path}</div>
                        </div>
                        <button
                          type="button"
                          class="h-8 shrink-0 rounded-[7px] border border-border px-2.5 text-11-medium text-foreground-subtle hover:text-interactive-base"
                          onClick={() => void restoreArtifactVersion(artifact.id)}
                        >
                          恢复
                        </button>
                      </div>
                    )}
                  </For>
                </Show>
              </div>
            </Dialog>
          ),
          () => dialog.close(),
        )
      })
    }

    async function restoreArtifactVersion(id: string) {
      await globalSDK.client.office.platform.artifact.restore({ id })
      dialog.close()
      showToast({ title: "已恢复版本", description: "历史版本已复制回工作区。" })
    }

    return (
      // 交付卡片只回答一个问题：「这份东西叫什么、下一步做什么」。
      // 以前这里还挂着「质量：可交付 · 结构完整，可以导出或保存」——那句永远为真的话
      // 不提供任何决策信息，只占掉标题的位置。质量检查本身没删：只有真的查出问题时
      // 才以一行琥珀色提醒出现（见下面的 review 分支）。
      <div class="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-border bg-surface/60 px-3 py-2">
        <div class="flex min-w-0 items-center gap-2">
          <div class="grid size-7 shrink-0 place-items-center rounded-[8px] border border-border bg-background text-foreground-subtle">
            <Icon name={deliverableIcon()} size="small" />
          </div>
          <div class="min-w-0">
            <div class="truncate text-12-medium text-foreground">{input.artifact.title}</div>
            <div class="truncate text-11-regular text-foreground-subtle">{deliverableSummary()}</div>
            <Show when={quality().status === "review"}>
              <div class="mt-0.5 truncate text-10-regular text-warning-base" title={quality().summary}>
                质量提醒：{quality().summary}
              </div>
            </Show>
          </div>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          <Show when={input.artifact.slides.length > 0}>
            <button
              type="button"
              class="group inline-flex min-w-[168px] items-center justify-between gap-2 rounded-[8px] border border-border bg-background px-2.5 py-1.5 text-12-medium text-foreground outline-none transition-colors hover:border-interactive-hover/45 hover:bg-surface-interactive-weak focus-visible:border-interactive-focus/60 focus-visible:ring-2 focus-visible:ring-border-interactive-focus/20"
              title={officePptTemplateDescription(pptTemplate())}
              onClick={openTemplateGallery}
            >
              <span class="text-11-regular text-foreground-subtle">模板</span>
              <span class="min-w-0 flex-1 truncate text-left">{officePptTemplateName(pptTemplate())}</span>
              <Icon name="chevron-down" size="small" class="shrink-0 text-foreground-subtlest" />
            </button>
          </Show>
          <Show when={input.artifact.slides.length > 0}>
            <button type="button" class={actionButton} onClick={() => void previewOfficeSlides(input.artifact)}>
              <Icon name="layout-bottom" size="small" class="transition-transform duration-150 group-hover:scale-110" />
              <span>预览页</span>
            </button>
          </Show>
          <button type="button" class={primaryActionButton} disabled={save.isPending} onClick={() => save.mutate()}>
            <Icon
              name={save.isPending ? "status" : "check"}
              size="small"
              class="transition-transform duration-150 group-hover:scale-110"
            />
            <span>{save.isPending ? "保存中" : "保存到项目"}</span>
          </button>
          {/* 次级操作收进「⋯」：以前这里并排十二个按钮，谁都突出不了，常用的
              「预览 / 保存」反而要在一排里找。现在主行只留这两三个，其余按用途分组收起来。 */}
          <DropdownMenu placement="bottom-end" gutter={6}>
            <DropdownMenu.Trigger as={IconButton} icon="dot-grid" variant="ghost" aria-label="更多操作" />
            <DropdownMenu.Portal>
              <DropdownMenu.Content style={{ "min-width": "224px" }}>
                <DropdownMenu.Item onSelect={() => downloadOfficeArtifact(input.artifact, pptTemplate())}>
                  <Icon name="download" size="small" />
                  <DropdownMenu.ItemLabel>
                    {input.artifact.slides.length > 0 ? "导出 PPTX" : "导出 DOCX"}
                  </DropdownMenu.ItemLabel>
                </DropdownMenu.Item>
                <Show when={input.artifact.slides.length === 0}>
                  <DropdownMenu.Item onSelect={() => downloadOfficeHtmlArtifact(input.artifact)}>
                    <Icon name="code-lines" size="small" />
                    <DropdownMenu.ItemLabel>导出 HTML</DropdownMenu.ItemLabel>
                  </DropdownMenu.Item>
                </Show>
                <Show when={input.artifact.slides.length > 0}>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item onSelect={() => editOfficeSlides(input.artifact)}>
                    <Icon name="pencil-line" size="small" />
                    <DropdownMenu.ItemLabel>逐页编辑</DropdownMenu.ItemLabel>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item disabled={fillTemplate.isPending} onSelect={selectPptxTemplateFile}>
                    <Icon name="layout-bottom" size="small" />
                    <DropdownMenu.ItemLabel>
                      {fillTemplate.isPending ? "套版中" : "套用 PPTX 模板"}
                    </DropdownMenu.ItemLabel>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item onSelect={() => office.setPptAnimationEnabled(!office.pptAnimationEnabled())}>
                    <Icon name="sliders" size="small" />
                    <DropdownMenu.ItemLabel>动画：{office.pptAnimationEnabled() ? "开" : "关"}</DropdownMenu.ItemLabel>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item onSelect={() => office.setPptNarrationEnabled(!office.pptNarrationEnabled())}>
                    <Icon name="bubble-5" size="small" />
                    <DropdownMenu.ItemLabel>旁白：{office.pptNarrationEnabled() ? "开" : "关"}</DropdownMenu.ItemLabel>
                  </DropdownMenu.Item>
                </Show>
                <Show when={kind() === "data" || kind() === "design" || kind() === "web"}>
                  <DropdownMenu.Item onSelect={openArtifactEditor}>
                    <Icon name="edit-small-2" size="small" />
                    <DropdownMenu.ItemLabel>
                      {kind() === "data" ? "编辑表格" : kind() === "design" ? "编辑设计" : "预览网页"}
                    </DropdownMenu.ItemLabel>
                  </DropdownMenu.Item>
                </Show>
                <DropdownMenu.Separator />
                <DropdownMenu.Item onSelect={() => copyOfficeArtifact(input.artifact)}>
                  <Icon name="copy" size="small" />
                  <DropdownMenu.ItemLabel>复制产物</DropdownMenu.ItemLabel>
                </DropdownMenu.Item>
                <DropdownMenu.Item disabled={!savedPath()} onSelect={openArtifactHistory}>
                  <Icon name="archive" size="small" />
                  <DropdownMenu.ItemLabel>{savedPath() ? "历史版本" : "历史版本（先保存）"}</DropdownMenu.ItemLabel>
                </DropdownMenu.Item>
                <DropdownMenu.Item disabled={saveWorkflow.isPending} onSelect={() => saveWorkflow.mutate()}>
                  <Icon name="branch" size="small" />
                  <DropdownMenu.ItemLabel>{saveWorkflow.isPending ? "保存中" : "存为工作流"}</DropdownMenu.ItemLabel>
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu>
        </div>
      </div>
    )
  }

  function copyOfficeArtifact(artifact: OfficeArtifact) {
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard
    if (!clipboard?.writeText) {
      showToast({ title: "复制失败", description: "当前环境无法写入剪贴板。" })
      return
    }

    void clipboard.writeText(artifact.body).then(
      () => showToast({ title: "办公产物已复制", description: "已复制不含记忆与进化建议的 Markdown 正文。" }),
      () => showToast({ title: "复制失败", description: "当前环境无法写入剪贴板。" }),
    )
  }

  async function downloadOfficeArtifact(artifact: OfficeArtifact, pptTemplate?: OfficePptTemplateChoice) {
    const office = useOfficeAgent()
    if (typeof document === "undefined" || typeof URL === "undefined" || typeof Blob === "undefined") {
      showToast({ title: "导出失败", description: "当前环境无法创建办公文件。" })
      return
    }

    let file
    try {
      file =
        pptTemplate && isRealPptxTemplate(pptTemplate)
          ? await createOfficeExportFileFromPptxTemplate(artifact, pptTemplate, {
              includeAnimations: office.pptAnimationEnabled(),
              includeNarration: office.pptNarrationEnabled(),
              readAsset: readOfficeAssetForExport,
            })
          : createOfficeExportFile(artifact, { pptTemplate })
    } catch (error) {
      showToast({ title: "导出失败", description: error instanceof Error ? error.message : "模板填充失败。" })
      return
    }
    const body = file.bytes.buffer.slice(
      file.bytes.byteOffset,
      file.bytes.byteOffset + file.bytes.byteLength,
    ) as ArrayBuffer
    const url = URL.createObjectURL(new Blob([body], { type: file.mime }))
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = file.filename
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
    showToast({ title: "办公文件已导出", description: file.filename })
  }

  async function downloadOfficeHtmlArtifact(artifact: OfficeArtifact) {
    if (typeof document === "undefined" || typeof URL === "undefined" || typeof Blob === "undefined") {
      showToast({ title: "导出失败", description: "当前环境无法创建办公文件。" })
      return
    }

    const file = await createOfficeHtmlExportFile(artifact)
    const body = file.bytes.buffer.slice(
      file.bytes.byteOffset,
      file.bytes.byteOffset + file.bytes.byteLength,
    ) as ArrayBuffer
    const url = URL.createObjectURL(new Blob([body], { type: file.mime }))
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = file.filename
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
    showToast({ title: "办公文件已导出", description: file.filename })
  }

  /**
   * 「预览页」= 真的把要交付的那份 PPTX 渲染出来看。
   *
   * 以前这里是把 slide.content 逐行铺成文字：标题一行、要点几行，14 页的稿子
   * 看起来像 14 张便利贴 —— 用户没法从中判断「这页排出来是什么样」。现在直接把
   * 导出用的 OOXML 交给 pptx 渲染引擎（与文件预览同一个引擎、同一份版面），
   * 看到的就是打开 .pptx 会看到的东西，左侧还能翻缩略图。
   *
   * 渲染失败（模板填充异常 / 引擎不支持某种形状）时退回文本网格，不把用户卡死。
   */
  async function previewOfficeSlides(artifact: OfficeArtifact) {
    const office = useOfficeAgent()
    const template = office.pptTemplate()
    let base64 = ""
    try {
      const file =
        template && isRealPptxTemplate(template)
          ? await createOfficeExportFileFromPptxTemplate(artifact, template, {
              includeAnimations: office.pptAnimationEnabled(),
              includeNarration: office.pptNarrationEnabled(),
              readAsset: readOfficeAssetForExport,
            })
          : createOfficeExportFile(artifact, { pptTemplate: template })
      base64 = bytesToBase64(file.bytes)
    } catch {
      base64 = ""
    }

    if (!base64) {
      previewOfficeSlidesAsText(artifact)
      return
    }

    void dialog.show(() => (
      <Dialog title={`PPT 预览：${artifact.title}`} class="w-full max-w-[1180px] mx-auto">
        <div class="flex min-h-0 flex-col gap-3 px-4 pb-4">
          <div class="h-[74vh] min-h-0">
            <PptxFilePreview base64={base64} />
          </div>
          <div class="flex items-center justify-end gap-2">
            <button
              type="button"
              class="rounded-[8px] border border-border bg-background px-3 py-2 text-12-medium text-foreground-subtle transition-colors hover:bg-surface hover:text-foreground"
              onClick={() => {
                dialog.close()
                editOfficeSlides(artifact)
              }}
            >
              逐页编辑
            </button>
          </div>
        </div>
      </Dialog>
    ))
  }

  function previewOfficeSlidesAsText(artifact: OfficeArtifact) {
    void dialog.show(() => (
      <Dialog title={`PPT 页级预览：${artifact.title}`} class="w-full max-w-[860px] mx-auto">
        <div class="max-h-[72vh] overflow-auto p-6 pt-0">
          <div class="grid gap-3 md:grid-cols-2">
            <For each={artifact.slides}>
              {(slide) => (
                <div class="rounded-[8px] border border-border bg-surface/70 p-4">
                  <div class="flex items-start justify-between gap-3 border-b border-border pb-3">
                    <div class="min-w-0">
                      <div class="text-11-medium text-interactive-base">第 {slide.index} 页</div>
                      <div class="mt-1 truncate text-15-medium text-foreground">{slide.title}</div>
                    </div>
                    <Icon name="layout-bottom" size="small" class="shrink-0 text-foreground-subtlest" />
                  </div>
                  <div class="mt-3 flex flex-col gap-1.5">
                    <For each={slidePreviewLines(slide)}>
                      {(line) => <div class="text-12-regular leading-relaxed text-foreground-subtle">{line}</div>}
                    </For>
                    <Show when={slidePreviewLines(slide).length === 0}>
                      <div class="text-12-regular text-foreground-subtle">
                        暂无页面正文，建议继续让 AI 补充页面文案。
                      </div>
                    </Show>
                  </div>
                </div>
              )}
            </For>
          </div>
        </div>
      </Dialog>
    ))
  }

  function editOfficeSlides(artifact: OfficeArtifact) {
    const office = useOfficeAgent()
    const template = office.pptTemplate()
    void dialog.show(() => (
      <OfficeSlideEditor
        artifact={artifact}
        template={template}
        assets={office.launchConfig()?.assets ?? []}
        readAsset={readOfficeAssetForExport}
        onCopy={(next) => copyOfficeArtifact(next)}
        onExport={(next) => void downloadOfficeArtifact(next, template)}
        onSave={(next) => void saveEditedOfficeArtifact(next)}
        onRevise={(slide, mode) => requestOfficeSlideRevision(slide, mode)}
      />
    ))
  }

  async function readOfficeAssetForExport(file: string) {
    const isXlsx = /\.xlsx?$/i.test(file)
    const isImage = /\.(png|jpe?g|webp|gif)$/i.test(file)
    const isAudio = /\.(mp3|wav|m4a|aac)$/i.test(file)
    const needsBase64 = isXlsx || isImage || isAudio
    const result = await sdk.client.file.read({
      path: file,
      ...(needsBase64 ? { encoding: "base64" as const } : {}),
    })
    const data = result.data
    if (needsBase64 && data && typeof (data as { content?: unknown }).content === "string") {
      return { content: (data as { content: string }).content, encoding: "base64" as const }
    }
    if (typeof data === "string") return data
    if (data && typeof (data as { content?: unknown }).content === "string")
      return (data as { content: string }).content
    throw new Error(`无法读取素材：${file}`)
  }

  function requestOfficeSlideRevision(slide: OfficeSlide, mode: "polish" | "regenerate") {
    const prompt = createOfficeSlideRevisionPrompt(slide, mode)
    dialog.close()
    navigate(`/${params.dir}/session/${sessionID() ?? ""}?prompt=${encodeURIComponent(prompt)}&submit=1`)
  }

  async function saveEditedOfficeArtifact(artifact: OfficeArtifact) {
    const office = useOfficeAgent()
    const template = office.pptTemplate()
    try {
      const file =
        template && isRealPptxTemplate(template)
          ? await createOfficeExportFileFromPptxTemplate(artifact, template, {
              includeAnimations: office.pptAnimationEnabled(),
              includeNarration: office.pptNarrationEnabled(),
              readAsset: readOfficeAssetForExport,
            })
          : createOfficeExportFile(artifact, { pptTemplate: template })
      const result = await globalSDK.client.office.artifact.save({
        directory: sdk.directory,
        kind: officeArtifactKind(artifact, undefined) === "design" ? "ppt" : officeArtifactKind(artifact, undefined),
        filename: file.filename,
        mime: file.mime,
        contentBase64: bytesToBase64(file.bytes),
      })
      void queryClient.invalidateQueries({ queryKey: ["office-artifacts", sdk.directory] })
      showToast({ title: "修改已保存", description: result.data?.path ?? ".novaway/office" })
    } catch (error) {
      showToast({
        title: "保存修改失败",
        description: error instanceof Error ? error.message : "当前修改无法写入项目文件夹。",
      })
    }
  }

  function slidePreviewLines(slide: OfficeSlide) {
    return slide.content
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 8)
  }

  function TimelineRowFrame(input: { row: Accessor<FramedTimelineRow>; children: JSX.Element }) {
    // 「每个助手块 = 一张贴内容的小卡片」（原型 A1）：正文 / 思考 / 工具 / 变更摘要
    // 各自成块、各自留 8px 行距。这里不再给连续工具调用画整段外框，避免整屏横线。
    const replyBlock = () => {
      const tag = input.row()._tag
      return tag === "AssistantPart" || tag === "Thinking" || tag === "DiffSummary" || tag === "PreviewCard"
    }
    const anchor = () => {
      const row = input.row()
      return row._tag === "CommentStrip" || (row._tag === "UserMessage" && row.anchor)
    }
    const previousUserMessage = () => {
      const row = input.row()
      return (row._tag === "CommentStrip" || row._tag === "UserMessage") && row.previousUserMessage
    }

    // TodoOverview 行按 partID 锚定,没有 userMessageID:取字段前先收窄,不挂 data-message-id。
    const messageID = () => {
      const row = input.row()
      return "userMessageID" in row ? row.userMessageID : undefined
    }

    return (
      <div
        id={anchor() && messageID() ? props.anchor(messageID()!) : undefined}
        data-message-id={messageID()}
        data-timeline-row={input.row()._tag}
        class="group/turn"
        style={{ "max-width": "var(--session-content-max-width, 820px)" }}
        classList={{
          "min-w-0 w-full max-w-full mx-auto": true,
          // 卡片块之间靠行的 py-1 留缝：虚拟滚动按行高(offsetHeight)测量，padding 算进高度，
          // margin 会溢出到行框之外不被计入。
          "py-1": replyBlock(),
          "pt-6": previousUserMessage(),
        }}
      >
        <div
          data-component="session-turn"
          class="min-w-0 w-full relative"
          style={{ height: "auto", overflow: "visible" }}
        >
          {input.children}
        </div>
      </div>
    )
  }

  /**
   * 分支只在创建时跑一次 switch,但列表按位置复用组件实例(virtua 的 Index、
   * Show 的非 keyed 回调都是如此):折叠/展开切换后,同一位置上会从 AssistantPart
   * 变成 TurnFold,旧分支接着读 row().group 就崩在 "reading 'type'"。
   * keyed Show 盯住 _tag —— 类型一变就丢掉旧分支重建。
   */
  const TimelineRowDispatch = (props: { row: Accessor<TimelineRow.TimelineRow> }) => (
    <Show when={props.row()._tag} keyed>
      {(_tag) => renderTimelineRow(props.row)}
    </Show>
  )

  const renderTimelineRow = (row: Accessor<TimelineRow.TimelineRow>) => {
    switch (row()._tag) {
      case "CommentStrip": {
        const commentStripRow = row as Accessor<TimelineRowByTag<"CommentStrip">>
        const comments = createMemo(() =>
          getMsgParts(commentStripRow().userMessageID).flatMap((part) => MessageComment.fromPart(part) ?? []),
        )
        // 备注卡片一律**折叠成卡片**：只显示文件名 + 挂靠的元素/行号 + 用户写的那一句。
        // 之前把整段备注铺开，选元素类备注（修改要求 + CSS 路径 + 计算样式 + 源码）
        // 会在聊天区撑出好几列源码墙，一条消息就把这一屏占满了。
        return (
          <TimelineRowFrame row={commentStripRow}>
            <div class="w-full px-4 md:px-5 pb-2">
              <div class="ml-auto max-w-[82%] overflow-x-auto no-scrollbar">
                <div class="flex w-max min-w-full justify-end gap-2">
                  <Index each={comments()}>{(comment) => <MessageCommentCard comment={comment()} />}</Index>
                </div>
              </div>
            </div>
          </TimelineRowFrame>
        )
      }
      case "UserMessage": {
        const userMessageRow = row as Accessor<TimelineRowByTag<"UserMessage">>
        const message = createMemo(() => {
          const m = messageByID().get(userMessageRow().userMessageID)
          if (m?.role === "user") return m
        })
        const assistantHeaderTime = createMemo(() => formatTurnHeaderTime(message()?.time?.created, language.intl()))
        return (
          <TimelineRowFrame row={userMessageRow}>
            <Show when={message()}>
              {(message) => (
                <div data-slot="session-turn-message-container" class="w-full px-4 md:px-5">
                  <div data-slot="session-turn-message-content" aria-live="off">
                    <Message
                      message={message()}
                      parts={getMsgParts(userMessageRow().userMessageID)}
                      actions={props.actions}
                    />
                  </div>
                  {/* 头像和时间属于整轮回复，不属于某一条 assistant message。
                      因此从用户消息行就挂出来：请求刚发出时就能看到，而且无论后面
                      产生多少次思考、工具调用或重试，这一轮始终只有这一份头部。 */}
                  <div data-component="assistant-message-header" class="mt-3 flex min-w-0 items-start gap-3">
                    <div class="mt-0.5 flex size-8 shrink-0 items-start justify-center" aria-hidden="true">
                      <ProviderAvatar id="builtin" class="size-8 rounded-lg" />
                    </div>
                    <Show when={assistantHeaderTime()}>
                      <div class="text-11-regular tabular-nums text-foreground-subtlest">{assistantHeaderTime()}</div>
                    </Show>
                  </div>
                </div>
              )}
            </Show>
          </TimelineRowFrame>
        )
      }
      case "TurnDivider": {
        const turnDividerRow = row as Accessor<TimelineRowByTag<"TurnDivider">>
        return (
          <TimelineRowFrame row={turnDividerRow}>
            <div data-slot="session-turn-message-container" class="w-full px-4 md:px-5">
              <div data-slot="session-turn-compaction">
                <MessageDivider
                  label={language.t(
                    turnDividerRow().label === "compaction" ? "ui.messagePart.compaction" : "ui.message.interrupted",
                  )}
                />
              </div>
            </div>
          </TimelineRowFrame>
        )
      }
      case "AssistantPart": {
        const assistantPartRow = row as Accessor<TimelineRowByTag<"AssistantPart">>
        const assistantPartKind = createMemo(() => {
          const group = assistantPartRow().group
          if (group.type !== "part") return group.type
          return getMsgPart(group.ref.messageID, group.ref.partID)?.type ?? "part"
        })
        return (
          <TimelineRowFrame row={assistantPartRow}>
            <div data-slot="session-turn-message-container" class="w-full px-4 md:px-5">
              <div
                class="flex min-w-0 items-start gap-3"
                classList={{ "session-assistant-text-row": assistantPartKind() === "text" }}
              >
                {/* 工具/思考保留头像占位；正文在独立的正文列里展开，和上面的执行摘要对齐。 */}
                <div data-slot="assistant-avatar-spacer" class="mt-0.5 size-8 shrink-0" aria-hidden="true" />
                <div class="min-w-0 flex-1">
                  <div
                    data-slot="session-turn-assistant-content"
                    aria-hidden={workingTurn(assistantPartRow().userMessageID)}
                    class="min-w-0"
                  >
                    {renderAssistantPartGroup(assistantPartRow)}
                  </div>
                </div>
              </div>
            </div>
          </TimelineRowFrame>
        )
      }
      case "Thinking": {
        const thinkingRow = row as Accessor<TimelineRowByTag<"Thinking">>
        return (
          <TimelineRowFrame row={thinkingRow}>
            <div data-slot="session-turn-message-container" class="w-full px-4 md:px-5">
              <TimelineThinkingRow
                reasoningHeading={thinkingRow().reasoningHeading}
                showReasoningSummaries={settings.general.showReasoningSummaries()}
                startedAt={thinkingRow().startedAt}
                activity={thinkingRow().activity}
              />
            </div>
          </TimelineRowFrame>
        )
      }
      case "Retry": {
        const retryRow = row as Accessor<TimelineRowByTag<"Retry">>
        return (
          <TimelineRowFrame row={retryRow}>
            <div data-slot="session-turn-message-container" class="w-full px-4 md:px-5">
              <SessionRetry status={sessionStatus()} show={activeMessageID() === retryRow().userMessageID} />
            </div>
          </TimelineRowFrame>
        )
      }
      case "DiffSummary": {
        const diffSummaryRow = row as Accessor<TimelineRowByTag<"DiffSummary">>
        return (
          <TimelineRowFrame row={diffSummaryRow}>
            <div data-slot="session-turn-message-container" class="w-full px-4 md:px-5">
              <TimelineDiffSummaryRow
                diffs={diffSummaryRow().diffs}
                fallback={!!diffSummaryRow().fallback}
                sessionID={sessionKey()}
                userMessageID={diffSummaryRow().userMessageID}
                onOpen={openDiffFile}
                onReview={(files) => props.onReviewTurn?.(diffSummaryRow().userMessageID, files)}
              />
            </div>
          </TimelineRowFrame>
        )
      }
      case "ToolEvidence": {
        const evidenceRow = row as Accessor<TimelineRowByTag<"ToolEvidence">>
        return (
          <TimelineRowFrame row={evidenceRow}>
            <div data-slot="session-turn-message-container" class="w-full px-4 md:px-5">
              <TimelineToolEvidenceRow images={evidenceRow().images} />
            </div>
          </TimelineRowFrame>
        )
      }
      case "PreviewCard": {
        const previewRow = row as Accessor<TimelineRowByTag<"PreviewCard">>
        return (
          <TimelineRowFrame row={previewRow}>
            <div data-slot="session-turn-message-container" class="w-full px-4 md:px-5">
              <TimelinePreviewCardRow targets={previewRow().targets} />
            </div>
          </TimelineRowFrame>
        )
      }
      case "Error": {
        const errorRow = row as Accessor<TimelineRowByTag<"Error">>
        // 意外中断也要把报错原样留在聊天区：输入框上方的琥珀色提示条只说"中断了 + 继续"，
        // 用户还需要看到**到底报了什么错**（可展开原始详情、可复制排查）。
        // 两者职责不同，同时出现是有意的。
        //
        // 清掉是自动的：续跑会新建一条 assistant 消息，而 error 只取**最后一次尝试**，
        // 新消息没有 error，这张卡自然消失；正在续跑时上层也已经不再产出行。
        return (
          <TimelineRowFrame row={errorRow}>
            <div data-slot="session-turn-message-container" class="w-full px-4 md:px-5">
              <Card variant="error" class="error-card">
                <SessionErrorCard kind={errorRow().kind} detail={errorRow().detail} />
              </Card>
            </div>
          </TimelineRowFrame>
        )
      }
      case "BottomSpacer":
        return <div data-timeline-row="bottom-spacer" aria-hidden="true" class="h-16" />
      case "TodoOverview": {
        const overviewRow = row as Accessor<TimelineRowByTag<"TodoOverview">>
        return (
          <TimelineRowFrame row={overviewRow}>
            <div data-slot="session-turn-message-container" class="w-full px-4 md:px-5">
              <TimelineTodoOverview row={overviewRow} />
            </div>
          </TimelineRowFrame>
        )
      }
      case "TurnFold": {
        const foldRow = row as Accessor<TimelineRowByTag<"TurnFold">>
        return (
          <TimelineRowFrame row={foldRow}>
            <div data-slot="session-turn-message-container" class="w-full px-4 md:px-5">
              <TimelineTurnFold row={foldRow} />
            </div>
          </TimelineRowFrame>
        )
      }
      case "TurnActions": {
        const actionsRow = row as Accessor<TimelineRowByTag<"TurnActions">>
        return (
          <TimelineRowFrame row={actionsRow}>
            <div data-slot="session-turn-message-container" class="w-full px-4 md:px-5">
              <TimelineTurnActions row={actionsRow} />
            </div>
          </TimelineRowFrame>
        )
      }
      // TodoSection 不再作为独立行输出:分组算法把它嵌进 TodoOverview.sections,
      // 清单项原地展开。此分支只为类型闭合,正常不会走到。
      case "TodoSection":
        return null
    }
  }

  function TimelineRowView(props: { rowKey: string }) {
    return <Show when={timelineRowByKey().get(props.rowKey)}>{(item) => <TimelineRowDispatch row={item} />}</Show>
  }

  // 清单项的展开状态:按 todoID 记录用户的手动选择;未动过的默认折叠
  // (与原型一致 —— 用户只看主干,想看细节再点开)。
  // 轮次结束(idle)时把用户没手动操作过的项收拢成"结果视图";
  // 用户点过(开或关)的项尊重手动选择,不被自动折叠打扰。
  const [todoSectionOpen, setTodoSectionOpen] = createStore<Record<string, boolean>>({})
  const [todoSectionTouched, setTodoSectionTouched] = createStore<Record<string, boolean>>({})
  const [todoAutoCollapsed, setTodoAutoCollapsed] = createStore<Record<string, boolean>>({})

  const formatTodoDuration = (ms: number | undefined) => {
    if (ms === undefined || ms < 0) return undefined
    const seconds = Math.round(ms / 1000)
    if (seconds < 60) return `${seconds}s`
    return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
  }

  /** 最近的可滚动祖先：聊天区是 ScrollView 的 viewport，别的容器（如折叠卡）不是。 */
  const scrollParentOf = (element: HTMLElement) => {
    let node = element.parentElement
    while (node) {
      const overflow = getComputedStyle(node).overflowY
      if (overflow === "auto" || overflow === "scroll") return node
      node = node.parentElement
    }
    return undefined
  }

  function TimelineTodoOverview(props: { row: Accessor<TimelineRowByTag<"TodoOverview">> }) {
    // 清单是唯一入口:全部待办项铺在卡里,已开始/已完成的项可原地展开看细节。
    // 项与状态优先实时 session_todo;打开 idle 会话时用最新快照兜底。
    const liveTodos = createMemo(() => {
      const id = sessionID()
      if (!id) return []
      return globalSync.data.session_todo[id] ?? []
    })
    const snapshotRows = createMemo(() => TodoGrouping.latestSnapshot(sessionMessages(), getMsgParts))
    const items = createMemo(() => {
      const live = liveTodos()
      if (live.length > 0) {
        return live.map((todo, index) => ({
          id: String((todo as { id?: string }).id ?? index),
          content: todo.content,
          status: todo.status,
        }))
      }
      return snapshotRows()
    })
    const done = createMemo(
      () => items().filter((item) => item.status === "completed" || item.status === "cancelled").length,
    )
    const total = createMemo(() => items().length)
    // 同一待办的多段区间合并;耗时取并集(最早 start → 最晚 end),产出数取并集。
    // 起止时间同时带出来:进行中的项要用"现在 - 开始"实时跳秒。
    const sectionByTitle = createMemo(() => {
      const map = new Map<
        string,
        {
          rows: TimelineRow.TimelineRow[]
          durationMs?: number
          outputCount: number
          started: boolean
          startedAt?: number
          endedAt?: number
        }
      >()
      const mergeStart = (a: number | undefined, b: number | undefined) =>
        a === undefined ? b : b === undefined ? a : Math.min(a, b)
      const mergeEnd = (a: number | undefined, b: number | undefined) =>
        a === undefined ? b : b === undefined ? a : Math.max(a, b)
      for (const section of props.row().sections) {
        const existing = map.get(section.title)
        if (existing) {
          existing.rows.push(...section.rows)
          if (section.durationMs !== undefined) {
            const base = existing.durationMs ?? 0
            existing.durationMs = base + section.durationMs
          }
          existing.outputCount += section.outputCount
          existing.startedAt = mergeStart(existing.startedAt, section.startedAt)
          existing.endedAt = mergeEnd(existing.endedAt, section.endedAt)
          continue
        }
        map.set(section.title, {
          rows: [...section.rows],
          durationMs: section.durationMs,
          outputCount: section.outputCount,
          started: true,
          startedAt: section.startedAt,
          endedAt: section.endedAt,
        })
      }
      return map
    })
    // 「过程/结果」总开关:轮次结束后清单卡收拢成结果视图,这个开关一键
    // 展开全部过程(所有已开始项);用户单独点某项仍按单项手动状态走。
    const anyDetail = createMemo(() => props.row().sections.some((section) => section.rows.length > 0))
    const allOpen = createMemo(() => {
      const keys = items().map((item) => `${item.status}:${item.id}`)
      return keys.length > 0 && keys.every((key) => (todoSectionTouched[key] ? todoSectionOpen[key] : true))
    })
    const toggleAll = () => {
      const next = !allOpen()
      for (const item of items()) {
        const key = `${item.status}:${item.id}`
        if (!sectionByTitle().get(item.content)) continue
        setTodoSectionTouched(key, true)
        setTodoSectionOpen(key, next)
      }
    }
    // 头部总计时：清单里还有未完成的项且会话在跑时按秒跳动，全部收敛后定格成总用时。
    const unfinished = createMemo(() =>
      items().some((item) => item.status === "in_progress" || item.status === "pending"),
    )
    const live = createMemo(() => working() && unfinished() && props.row().startedAt !== undefined)
    // 会话停下来的时刻(最后一条 assistant 的完成时间)：任务被中断时用它给进行中的项定格，
    // 而不是拿"现在"一直往前算(截图里的 110m08s 就是没停下来)。
    const stoppedAt = createMemo(() => {
      let latest: number | undefined
      for (const message of sessionMessages()) {
        if (message.role !== "assistant") continue
        const at = message.time.completed ?? message.time.created
        if (typeof at === "number" && (latest === undefined || at > latest)) latest = at
      }
      return latest
    })
    const [now, setNow] = createSignal(Date.now())
    createEffect(
      on(live, (running) => {
        if (!running) return
        setNow(Date.now())
        const timer = setInterval(() => setNow(Date.now()), 1000)
        onCleanup(() => clearInterval(timer))
      }),
    )
    /**
     * 展开某一项后把它顶到可视区上部。
     *
     * 清单卡的明细是整段长在点击行下面的：最后一项展开后，明细全部落在视口之外
     * （往往还被输入框挡住），滚动条却还没变长，看起来就像「点了没反应 / 展不开」。
     * 第一项在卡片上部，明细正好落在可见区域，所以只有「最后一条展不开」。
     * 这里等 grid 过渡（300ms）把行高撑开后再校正一次位置：过渡中途 scrollHeight
     * 还是旧值，会把 scrollTop 钳住。
     */
    let revealTimer: number | undefined
    onCleanup(() => window.clearTimeout(revealTimer))
    const revealItem = (element: HTMLElement | undefined) => {
      if (!element) return
      const container = scrollParentOf(element)
      if (!container) return
      const headerOffset = 56 // 顶部 sticky 会话标题，别让明细盖住它
      const target = () =>
        element.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - headerOffset
      const apply = () => {
        if (!element.isConnected) return
        const max = Math.max(0, container.scrollHeight - container.clientHeight)
        container.scrollTop = Math.min(Math.max(0, target()), max)
      }
      apply()
      requestAnimationFrame(apply)
      // 过渡中途 scrollHeight 还是旧值，会把 scrollTop 钳住；等行高撑开后再校正一次。
      window.clearTimeout(revealTimer)
      revealTimer = window.setTimeout(apply, 340)
    }
    const totalDuration = createMemo(() => {
      const start = props.row().startedAt
      if (start === undefined) return undefined
      if (live()) return Math.max(0, now() - start)
      // 已结束：取所有分区里最晚的结束时间；有分区没跑完（被中断）就宁可不出数字，
      // 也不要用"现在"把等待时间算进去。
      const ends = props.row().sections.flatMap((section) => (section.endedAt === undefined ? [] : [section.endedAt]))
      if (ends.length === 0) return undefined
      return Math.max(0, Math.max(...ends) - start)
    })
    const todoActivityPhrase = useWorkingPhrase(() => props.row().activity)
    const totalLabel = createMemo(() => {
      const ms = totalDuration()
      if (ms === undefined) return undefined
      if (live()) {
        const phrase = todoActivityPhrase() || language.t("session.turn.fold.working")
        const seconds = Math.floor(ms / 1000)
        const duration =
          seconds < 60
            ? language.t("session.turn.fold.durationSec", { seconds })
            : language.t("session.turn.fold.durationMinSec", {
                minutes: Math.floor(seconds / 60),
                seconds: seconds % 60,
              })
        return `${phrase} · ${duration}`
      }
      return language.t("session.turn.fold.summary", { duration: formatTodoDuration(ms) ?? "" })
    })
    return (
      <Show when={total() > 0}>
        <div data-component="todo-grouped-overview" class="w-full rounded-xl border border-border bg-panel px-4 py-3.5">
          <div class="flex items-start gap-2.5">
            <span class="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg bg-surface-interactive-weak text-icon-interactive-base">
              <Icon name="lu-list-checks" size="normal" />
            </span>
            <div class="min-w-0 flex-1">
              <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span class="min-w-0 truncate text-16-semibold tracking-[-0.01em] text-foreground">
                  {language.t("session.todo.grouped.overview")}
                </span>
                <Show when={totalLabel()}>
                  {(label) => (
                    <span
                      class="flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-12-medium tabular-nums"
                      classList={{
                        "bg-surface-interactive-weak text-interactive-base": live(),
                        "bg-surface text-foreground-subtle": !live(),
                      }}
                    >
                      <Icon
                        name={live() ? "lu-loader" : "lu-clock"}
                        size="small"
                        class={live() ? "novaway-spinner" : "text-foreground-subtlest"}
                      />
                      <span classList={{ "novaway-breathe": live() }}>{label()}</span>
                    </span>
                  )}
                </Show>
                <Show when={anyDetail()}>
                  <button
                    type="button"
                    class="ml-auto flex shrink-0 items-center gap-1 rounded-full border border-border px-2 py-0.5 text-12-regular text-foreground-subtle transition-colors hover:border-border-hover hover:text-foreground"
                    aria-pressed={allOpen()}
                    onClick={toggleAll}
                  >
                    <Icon name={allOpen() ? "collapse" : "expand"} size="small" />
                    {language.t(allOpen() ? "session.todo.grouped.hideProcess" : "session.todo.grouped.showProcess")}
                  </button>
                </Show>
              </div>
              <div class="mt-1.5 flex items-center gap-2.5">
                <span class="shrink-0 text-12-regular tabular-nums text-foreground-subtle">
                  {language.t("session.todo.grouped.counts", { done: done(), total: total() })}
                </span>
                <div class="h-[5px] min-w-0 flex-1 overflow-hidden rounded-full bg-surface">
                  <div
                    class="h-full rounded-full bg-surface-interactive-base transition-[width] duration-500"
                    style={{ width: `${total() > 0 ? (done() / total()) * 100 : 0}%` }}
                  />
                </div>
              </div>
            </div>
          </div>
          <div class="mt-1.5 flex flex-col">
            <For each={items()}>
              {(item) => (
                <TimelineTodoItem
                  id={item.id}
                  content={item.content}
                  status={item.status}
                  now={now}
                  live={live()}
                  stoppedAt={stoppedAt()}
                  reveal={revealItem}
                  detail={sectionByTitle().get(item.content)}
                />
              )}
            </For>
          </div>
        </div>
      </Show>
    )
  }

  // 轮次过程折叠的展开状态:按 userMessageID 记录手动选择。
  // 跑完的轮次默认收起成一行"已执行 X";运行中的容器默认展开(过程在动,收起等于看不见进度),
  // 轮次结束后自动收起 —— 但用户手动点过之后以用户的选择为准。
  const [turnFoldOpen, setTurnFoldOpen] = createStore<Record<string, boolean>>({})
  const [turnFoldTouched, setTurnFoldTouched] = createStore<Record<string, boolean>>({})

  const formatTurnDuration = (ms: number | undefined) => {
    if (ms === undefined || ms < 0) return undefined
    const seconds = Math.round(ms / 1000)
    if (seconds < 60) return language.t("session.turn.fold.durationSec", { seconds })
    return language.t("session.turn.fold.durationMinSec", { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })
  }

  /** 轮次过程容器:运行中的末段显示"正在执行中 · X",模型开始讲正文后收成"已执行 X";
   * 一轮里的多段各自独立开合(键锚在段首,段与段不共用展开状态)。 */
  type TurnToolSummary = { commands: number; edited: number; failed: number }

  /**
   * Summarize the tool calls inside one fold. Orca keeps the header focused on
   * commands, edited files, and failures, while the detailed rows stay below.
   * IDs are de-duplicated because todo sections can also contain the source rows.
   */
  const summarizeTurnTools = (rows: TimelineRow.TimelineRow[]): TurnToolSummary => {
    const seen = new Set<string>()
    const editedFiles = new Set<string>()
    const summary: TurnToolSummary = { commands: 0, edited: 0, failed: 0 }
    const visit = (items: TimelineRow.TimelineRow[]) => {
      for (const item of items) {
        if (item._tag === "AssistantPart") {
          const refs = item.group.type === "part" ? [item.group.ref] : item.group.refs
          for (const ref of refs) {
            const part = getMsgPart(ref.messageID, ref.partID)
            if (!part || part.type !== "tool" || seen.has(part.id)) continue
            seen.add(part.id)
            if (part.tool === "bash") summary.commands += 1
            if (
              part.tool === "edit" ||
              part.tool === "write" ||
              part.tool === "apply_patch" ||
              part.tool === "multiedit"
            ) {
              const input = part.state.input as Record<string, unknown> | undefined
              const path = input?.filePath ?? input?.path ?? input?.file
              const normalizedPath = typeof path === "string" && path ? path.replaceAll("\\", "/") : undefined
              editedFiles.add(normalizedPath ?? part.id)
              summary.edited = editedFiles.size
            }
            if (
              part.state.status === "error" &&
              Boolean(part.state.error) &&
              !/abort|cancel|interrupt|stop/i.test(String(part.state.error))
            ) {
              summary.failed += 1
            }
          }
          continue
        }
        if (item._tag === "TurnFold") {
          visit(item.rows)
          continue
        }
        if (item._tag === "TodoOverview") {
          for (const section of item.sections) visit(section.rows)
        }
      }
    }
    visit(rows)
    return summary
  }

  function TimelineTurnFold(props: { row: Accessor<TimelineRowByTag<"TurnFold">> }) {
    const foldKey = createMemo(() => TimelineRow.key(props.row()))
    const open = createMemo(() => {
      if (turnFoldTouched[foldKey()]) return turnFoldOpen[foldKey()] ?? false
      return props.row().active === true
    })
    const toggle = () => {
      setTurnFoldTouched(foldKey(), true)
      setTurnFoldOpen(foldKey(), !open())
    }
    // 这段还在跑(会话忙 + 本轮的末段)才走实时计时;前面的段早已收尾,用段自己的耗时。
    const stillWorking = createMemo(
      () => props.row().active === true && working() && activeMessageID() === props.row().userMessageID,
    )
    const [now, setNow] = createSignal(Date.now())
    createEffect(
      on(stillWorking, (running) => {
        if (!running) return
        setNow(Date.now())
        const timer = setInterval(() => setNow(Date.now()), 1000)
        onCleanup(() => clearInterval(timer))
      }),
    )
    const liveDuration = createMemo(() => {
      const start = props.row().startedAt
      if (typeof start !== "number") return undefined
      return Math.max(0, now() - start)
    })
    const duration = createMemo(() =>
      stillWorking() ? formatTurnDuration(liveDuration()) : formatTurnDuration(props.row().durationMs),
    )
    const foldActivityPhrase = useWorkingPhrase(() => props.row().activity)
    const toolSummary = createMemo(() => summarizeTurnTools(props.row().rows))
    const label = createMemo(() => {
      const summary = toolSummary()
      const hasToolSummary = summary.commands > 0 || summary.edited > 0 || summary.failed > 0
      if (hasToolSummary) {
        const items: string[] = []
        if (summary.commands > 0) {
          items.push(
            language.t(stillWorking() ? "session.turn.fold.runningCommands" : "session.turn.fold.ranCommands", {
              count: summary.commands,
            }),
          )
        }
        if (summary.edited > 0) {
          items.push(
            language.t(stillWorking() ? "session.turn.fold.editingFiles" : "session.turn.fold.editedFiles", {
              count: summary.edited,
            }),
          )
        }
        const result = items.join(` ${language.t("session.turn.fold.and")} `)
        return summary.failed > 0
          ? `${result} · ${language.t("session.turn.fold.failed", { count: summary.failed })}`
          : result
      }
      if (stillWorking()) {
        const phrase = foldActivityPhrase() || language.t("session.turn.fold.working")
        const ms = liveDuration()
        if (ms === undefined) return phrase
        const seconds = Math.floor(ms / 1000)
        const elapsed =
          seconds < 60
            ? language.t("session.turn.fold.durationSec", { seconds })
            : language.t("session.turn.fold.durationMinSec", {
                minutes: Math.floor(seconds / 60),
                seconds: seconds % 60,
              })
        return `${phrase} · ${elapsed}`
      }
      const steps = language.t("session.turn.fold.steps", {
        count: props.row().stepCount ?? props.row().rows.length,
      })
      const completed = duration()
      return completed ? `${steps} · ${completed}` : steps
    })
    // 紧凑过程容器:一条左侧引导线 + 一行一条过程记录,不再框套框。
    const rail = () => (
      <div data-component="turn-fold-rows" data-tool-density="compact">
        <Index each={props.row().rows}>
          {(row) => (
            <div class="min-w-0 w-full">
              <TimelineRowDispatch row={row} />
            </div>
          )}
        </Index>
        {/* 运行中:容器底部一行实时思考(标题来自本轮最新的 reasoning),计时只在头部出现一次。 */}
        <Show when={props.row().active && !settings.general.showReasoningSummaries()}>
          <TimelineThinkingRow
            reasoningHeading={props.row().reasoningHeading}
            showReasoningSummaries={false}
            startedAt={props.row().startedAt}
            hideElapsed
          />
        </Show>
      </div>
    )
    // 只有一行的收尾段:直接把这一行摆在引导线上,不给折叠头 —— 点一下才能看见一步,比不折叠还累。
    if (props.row().bare) {
      return (
        <TurnFoldView label={label()} open={true} bare>
          {rail()}
        </TurnFoldView>
      )
    }
    return (
      <TurnFoldView label={label()} open={open()} working={stillWorking()} onToggle={toggle}>
        {rail()}
      </TurnFoldView>
    )
  }

  /** 轮尾操作行:复制整轮正文 / 赞 / 踩 / 分叉 / 消息创建时间。
   * 整轮 hover 或焦点停留时淡入。
   * 赞踩是纯本地反馈,组件重挂/刷新即清空,不落库、不进 prompt。 */
  function TimelineTurnActions(props: { row: Accessor<TimelineRowByTag<"TurnActions">> }) {
    const userMessageID = createMemo(() => props.row().userMessageID)
    const copyText = createMemo(() => props.row().copyText)
    const [copied, setCopied] = createSignal(false)
    const [feedback, setFeedback] = createSignal<"like" | "dislike" | undefined>(undefined)
    let copyTimer: number | undefined
    onCleanup(() => window.clearTimeout(copyTimer))

    const timeLabel = createMemo(() =>
      formatMessageTimeLabel(props.row().createdAt, language.intl(), language.t("session.turn.actions.yesterday")),
    )

    const handleCopy = () => {
      const text = copyText()
      if (!text || !navigator.clipboard) return
      void navigator.clipboard.writeText(text).then(() => {
        setCopied(true)
        window.clearTimeout(copyTimer)
        copyTimer = window.setTimeout(() => setCopied(false), 1200)
      })
    }

    const toggleFeedback = (next: "like" | "dislike") => {
      setFeedback(feedback() === next ? undefined : next)
    }

    const handleFork = () => {
      void import("@/components/dialog-fork").then((x) => dialog.show(() => <x.DialogFork />))
    }

    const copyLabel = () => language.t(copied() ? "session.turn.actions.copied" : "session.turn.actions.copy")
    const likeLabel = () =>
      language.t(feedback() === "like" ? "session.turn.actions.liked" : "session.turn.actions.like")
    const dislikeLabel = () =>
      language.t(feedback() === "dislike" ? "session.turn.actions.disliked" : "session.turn.actions.dislike")

    return (
      <div
        data-component="turn-actions"
        data-turn-actions={userMessageID()}
        class="flex items-center gap-2 py-0.5 pl-1 opacity-0 transition-opacity duration-150 group-hover/turn:opacity-100 focus-within:opacity-100"
      >
        <Tooltip value={copyLabel()} placement="top" gutter={4}>
          <IconButton
            icon={copied() ? "check" : "copy"}
            size="large"
            iconSize="normal"
            variant="ghost"
            onMouseDown={(event) => event.preventDefault()}
            onClick={handleCopy}
            aria-label={copyLabel()}
            data-copied={copied() ? "true" : undefined}
          />
        </Tooltip>
        <Tooltip value={likeLabel()} placement="top" gutter={4}>
          <IconButton
            icon="lu-thumbs-up"
            size="large"
            iconSize="normal"
            variant="ghost"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => toggleFeedback("like")}
            aria-label={likeLabel()}
            aria-pressed={feedback() === "like"}
          />
        </Tooltip>
        <Tooltip value={dislikeLabel()} placement="top" gutter={4}>
          <IconButton
            icon="lu-thumbs-down"
            size="large"
            iconSize="normal"
            variant="ghost"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => toggleFeedback("dislike")}
            aria-label={dislikeLabel()}
            aria-pressed={feedback() === "dislike"}
          />
        </Tooltip>
        <Tooltip value={language.t("session.turn.actions.fork")} placement="top" gutter={4}>
          <IconButton
            icon="branch"
            size="large"
            iconSize="normal"
            variant="ghost"
            onMouseDown={(event) => event.preventDefault()}
            onClick={handleFork}
            aria-label={language.t("session.turn.actions.fork")}
          />
        </Tooltip>
        <Show when={timeLabel()}>
          <span class="select-none pl-1 text-12-regular tabular-nums text-foreground-subtlest">{timeLabel()}</span>
        </Show>
      </div>
    )
  }

  /** 单个清单项:状态图标 + 标题 + 耗时/产出 + 展开箭头;有执行内容的项可原地展开细节。
   * 展开优先级:用户手动选择 > 自动规则(进行中展开,轮次结束收拢成结果视图)。
   * 自动规则由 effect 统一写 store,memo 只读。
   */
  function TimelineTodoItem(props: {
    id: string
    content: string
    status: string
    /** 清单头部的秒表时钟；进行中的项据此实时跳秒。 */
    now?: Accessor<number>
    /** 清单整体是否仍在执行：false 时计时定格，不回落到"现在"。 */
    live?: boolean
    /** 会话停下来的时刻(最后一条 assistant 完成时间)；中断时用来定格进行中的项。 */
    stoppedAt?: number
    /** 展开后把这一项滚进可视区；最后一项的明细整段长在视口之外，不滚就等于没展开。 */
    reveal?: (element: HTMLElement | undefined) => void
    detail?: {
      rows: TimelineRow.TimelineRow[]
      durationMs?: number
      outputCount: number
      started: boolean
      startedAt?: number
      endedAt?: number
    }
  }) {
    const started = createMemo(() => !!props.detail && props.detail.rows.length > 0)
    let root: HTMLDivElement | undefined
    const openKey = createMemo(() => `${props.status}:${props.id}`)
    const open = createMemo(() => {
      if (todoSectionTouched[openKey()]) return todoSectionOpen[openKey()] ?? false
      // 「进行中保持展开」只在会话真的在跑时生效;打开历史会话(idle)时
      // 即使快照状态是 in_progress 也收拢成结果视图。
      if (props.status === "in_progress" && working()) return true
      if (started()) return false
      return todoSectionOpen[openKey()] ?? false
    })
    // 进行中的项按"现在 - 开始"实时跳秒；其余项用区间耗时定格。
    // 关键：只有整张清单还在跑(live())时才走实时时钟 —— 任务被中断/报错之后
    // 会话已经停止，再用"现在"去减开始时间，计时会永远往前走（截图里的 110m08s 就是这么来的）。
    // 停止后定格到"会话停下来的那一刻"，没有这个时间(打开历史会话)才回落到区间耗时。
    const duration = createMemo(() => {
      const detail = props.detail
      if (!detail) return undefined
      if (props.status === "in_progress" && detail.startedAt !== undefined) {
        if (props.live) return formatTodoDuration(Math.max(0, (props.now?.() ?? Date.now()) - detail.startedAt))
        const stopped = props.stoppedAt ?? detail.endedAt
        if (stopped !== undefined) return formatTodoDuration(Math.max(0, stopped - detail.startedAt))
      }
      const span =
        detail.durationMs ??
        (detail.startedAt !== undefined && detail.endedAt !== undefined
          ? Math.max(0, detail.endedAt - detail.startedAt)
          : undefined)
      return formatTodoDuration(span)
    })
    const statusIcon = createMemo(() => {
      if (props.status === "completed") return "lu-check" as const
      if (props.status === "in_progress") return "lu-loader" as const
      return "lu-circle" as const
    })
    const body = (
      <>
        <span
          class="grid size-4 shrink-0 place-items-center"
          classList={{
            "text-success-base": props.status === "completed",
            // 只有真的在跑才转圈；中断后保持静态，避免"看起来还在执行"。
            "text-interactive-base": props.status === "in_progress",
            "novaway-spinner": props.status === "in_progress" && !!props.live,
            "text-border-hover": props.status === "pending" || props.status === "cancelled",
          }}
        >
          <Icon name={statusIcon()} size="small" />
        </span>
        <span
          class="min-w-0 flex-1 truncate text-13-regular"
          classList={{
            "text-foreground-subtle line-through decoration-foreground-subtlest":
              props.status === "completed" || props.status === "cancelled",
            "text-foreground font-medium": props.status === "in_progress",
            "novaway-breathe": props.status === "in_progress" && !!props.live,
            "text-foreground": props.status === "pending",
          }}
        >
          {props.content}
        </span>
        <Show when={duration()}>
          {(value) => (
            <span class="flex shrink-0 items-center gap-1 text-12-regular tabular-nums text-foreground-subtle">
              <Icon name="lu-clock" size="small" class="text-foreground-subtlest" />
              {value()}
            </span>
          )}
        </Show>
        <Show when={(props.detail?.outputCount ?? 0) > 0}>
          <span class="flex shrink-0 items-center gap-1 text-12-regular tabular-nums text-foreground-subtle">
            <Icon name="lu-file-output" size="small" class="text-foreground-subtlest" />
            {language.t("session.todo.grouped.outputs", { count: props.detail!.outputCount })}
          </span>
        </Show>
        <Show when={started()}>
          <span
            class="grid size-4 shrink-0 place-items-center text-foreground-subtlest transition-transform duration-200"
            classList={{ "rotate-180": open() }}
          >
            <Icon name="lu-chevron-down" size="small" />
          </span>
        </Show>
      </>
    )
    return (
      <div ref={(el) => (root = el)} data-component="todo-grouped-item" data-status={props.status} class="min-w-0">
        <Show
          when={started()}
          fallback={<div class="flex w-full min-w-0 items-center gap-2.5 rounded-lg px-1.5 py-1.5">{body}</div>}
        >
          <button
            type="button"
            class="flex w-full min-w-0 items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-hover"
            aria-expanded={open()}
            onClick={() => {
              // 手动点击优先生效(此后不被自动规则覆盖)。
              const next = !open()
              setTodoSectionTouched(openKey(), true)
              setTodoSectionOpen(openKey(), next)
              if (next) props.reveal?.(root)
            }}
          >
            {body}
          </button>
        </Show>
        <Show when={started()}>
          <div
            data-component="todo-grouped-detail"
            class="grid transition-[grid-template-rows] duration-300 ease-out"
            style={{ "grid-template-rows": open() ? "1fr" : "0fr" }}
            aria-hidden={!open()}
          >
            <div class="overflow-hidden">
              {/* 分区展开的过程区和轮次容器共用同一套紧凑样式:引导线 + 一行一条,不再框套框。 */}
              <div data-component="turn-fold-rows" data-variant="todo" data-tool-density="compact">
                <Index each={props.detail!.rows}>
                  {(row) => (
                    <div class="min-w-0 w-full">
                      <TimelineRowDispatch row={row} />
                    </div>
                  )}
                </Index>
              </div>
            </div>
          </div>
        </Show>
      </div>
    )
  }

  return (
    <div data-component="message-timeline" class="relative w-full h-full min-w-0">
      <div
        class="absolute left-1/2 -translate-x-1/2 bottom-6 z-[60] pointer-events-none transition-all duration-200 ease-out"
        classList={{
          "opacity-100 translate-y-0 scale-100": props.scroll.overflow && props.scroll.jump,
          "opacity-0 translate-y-2 scale-95 pointer-events-none": !props.scroll.overflow || !props.scroll.jump,
        }}
      >
        <button
          class="pointer-events-auto flex items-center justify-center w-10 h-8 bg-transparent border-none cursor-pointer p-0 group"
          onClick={resumeTimelineScroll}
        >
          <div
            class="flex items-center justify-center w-8 h-6 rounded-[6px] border border-border bg-[color-mix(in_srgb,var(--popover)_80%,transparent)] backdrop-blur-[0.75px] transition-colors group-hover:border-[var(--border)] group-hover:[--icon-base:var(--foreground)]"
            style={{
              "box-shadow":
                "0 51px 60px 0 color-mix(in srgb, var(--text-strong) 10%, transparent), 0 15px 18px 0 color-mix(in srgb, var(--text-strong) 12%, transparent), 0 6.386px 7.513px 0 color-mix(in srgb, var(--text-strong) 12%, transparent), 0 2.31px 2.717px 0 color-mix(in srgb, var(--text-strong) 20%, transparent)",
            }}
          >
            <Icon name="arrow-down-to-line" size="small" />
          </div>
        </button>
      </div>
      <ScrollView
        viewportRef={bindListRoot}
        hideScrollbar
        data-tool-density="compact"
        onWheel={handleListWheel}
        onTouchStart={handleListTouchStart}
        onTouchMove={handleListTouchMove}
        onTouchEnd={handleListTouchEnd}
        onTouchCancel={handleListTouchEnd}
        onPointerDown={handleListPointerDown}
        onScroll={handleListScroll}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget && scrollKey(event)) props.onMarkScrollGesture(event.currentTarget)
        }}
        onClick={props.onAutoScrollInteraction}
        class="session-timeline-scroll relative min-w-0 w-full h-full"
        style={{
          "--session-title-height": showHeader() ? "40px" : "0px",
          "--sticky-accordion-top": showHeader() ? "48px" : "0px",
        }}
      >
        <Show when={showHeader()}>
          <div
            ref={(el) => {
              head = el
              updateTitleMetrics()
            }}
            data-session-title
            classList={{
              "sticky top-0 z-30 bg-[linear-gradient(to_bottom,var(--panel)_48px,transparent)]": true,
              "w-full": true,
              "pb-4": true,
              "pl-2 pr-3 md:pl-4 md:pr-3": true,
            }}
          >
            <div class="h-12 w-full flex items-center justify-between gap-2">
              <div class="flex items-center gap-1 min-w-0 flex-1 pr-3">
                <div class="flex items-center min-w-0 grow-1">
                  <Show when={parentID()}>
                    <button
                      type="button"
                      data-slot="session-title-parent"
                      class="min-w-0 max-w-[40%] truncate text-14-medium text-foreground-subtle transition-colors hover:text-foreground"
                      onClick={navigateParent}
                    >
                      {parentTitle()}
                    </button>
                    <span
                      data-slot="session-title-separator"
                      class="px-2 text-14-medium text-foreground-subtle"
                      aria-hidden="true"
                    >
                      /
                    </span>
                  </Show>
                  <div
                    class="shrink-0 flex items-center justify-center overflow-hidden transition-[width,margin] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
                    style={{
                      width: working() ? "16px" : "0px",
                      "margin-right": working() ? "8px" : "0px",
                    }}
                    aria-hidden="true"
                  >
                    <Show when={workingStatus() !== "hidden"}>
                      <div
                        class="transition-opacity duration-200 ease-out"
                        classList={{ "opacity-0": workingStatus() === "hiding" }}
                      >
                        <div class="relative size-4 flex items-center justify-center">
                          <div class="absolute inset-0 rounded-full border-[1.5px] border-interactive-base animate-[ping_1.5s_cubic-bezier(0,0,0.2,1)_infinite] opacity-75" />
                          <div class="size-1.5 rounded-full bg-surface-interactive-base" />
                        </div>
                      </div>
                    </Show>
                  </div>
                  <Show when={childTitle() || title.editing}>
                    <Show
                      when={title.editing}
                      fallback={
                        <h1
                          data-slot="session-title-child"
                          class="text-14-medium text-foreground truncate grow-1 min-w-0"
                          onDblClick={openTitleEditor}
                        >
                          {childTitle()}
                        </h1>
                      }
                    >
                      <InlineInput
                        ref={(el) => {
                          titleRef = el
                        }}
                        data-slot="session-title-child"
                        value={title.draft}
                        disabled={titleMutation.isPending}
                        class="text-14-medium text-foreground grow-1 min-w-0 rounded-[6px] pl-1 -ml-1"
                        style={{ "--inline-input-shadow": "var(--shadow-xs-border-select)" }}
                        onInput={(event) => setTitle("draft", event.currentTarget.value)}
                        onKeyDown={(event) => {
                          event.stopPropagation()
                          if (event.key === "Enter") {
                            event.preventDefault()
                            void saveTitleEditor()
                            return
                          }
                          if (event.key === "Escape") {
                            event.preventDefault()
                            closeTitleEditor()
                          }
                        }}
                        onBlur={closeTitleEditor}
                      />
                    </Show>
                  </Show>
                </div>
              </div>
              <Show when={sessionID()} keyed>
                {(id) => (
                  <div class="shrink-0 flex items-center gap-3">
                    <button
                      type="button"
                      class="hidden h-8 items-center gap-1.5 rounded-[7px] border border-border bg-background px-2.5 text-11-medium text-foreground-subtle outline-none transition-colors hover:border-interactive-hover/40 hover:text-interactive-base md:inline-flex"
                      title="把当前对话需求保存为可复用工作流"
                      disabled={saveConversationWorkflow.isPending || !latestUserPrompt()}
                      onClick={() => saveConversationWorkflow.mutate()}
                    >
                      <Icon name="branch" size="small" />
                      <span>{saveConversationWorkflow.isPending ? "保存中" : "存为工作流"}</span>
                    </button>
                  </div>
                )}
              </Show>
            </div>
          </div>
        </Show>
        <div ref={setTimelineContent}>
          <Show
            when={!virtualFallback()}
            fallback={
              <div class="flex flex-col" ref={fallbackRows} data-slot="timeline-recovery-window">
                <Show when={fallbackWindow().start > 0}>
                  <Button variant="ghost" class="self-center" onClick={() => {
                    const key = timelineRowKeys()[fallbackWindow().start - 1]
                    if (key) showFallbackRow({ key, offset: 0 }, true)
                  }}>
                    {language.t("session.messages.renderEarlier")}
                  </Button>
                </Show>
                <For each={fallbackWindow().keys}>
                  {(key) => <div data-fallback-row={key}><TimelineRowView rowKey={key} /></div>}
                </For>
                <Show when={fallbackWindow().end < timelineRowKeys().length}>
                  <div class="flex justify-center gap-2">
                    <Button variant="ghost" onClick={() => {
                      const key = timelineRowKeys()[fallbackWindow().end]
                      if (key) showFallbackRow({ key, offset: 0 }, true)
                    }}>
                      {language.t("session.messages.renderLater")}
                    </Button>
                    <Button variant="ghost" onClick={resumeTimelineScroll}>
                      {language.t("session.messages.jumpToLatest")}
                    </Button>
                  </div>
                </Show>
              </div>
            }
          >
            <Show when={scrollRoot() ? virtualGeneration() + 1 : undefined} keyed>
              {(_generation) => {
                const root = () => scrollRoot()!
                return (
                  <Virtualizer
                    bufferSize={100}
                    data={timelineRowKeys()}
                    cache={virtualCache()}
                    itemSize={virtualCache() ? undefined : timelineFallbackItemSize}
                    scrollRef={root()}
                    shift={props.historyShift}
                    keepMounted={keepMounted()}
                    startMargin={showHeader() ? 64 : 0}
                    ref={(handle) => {
                      if (!handle) {
                        writeTimelineCache(virtualizerSessionKey, virtualizerRowKeys, virtualizer)
                        virtualizer = undefined
                        return
                      }
                      virtualizer = handle
                      virtualizerSessionKey = cacheSessionKey
                      virtualizerRowKeys = cacheRowKeys
                      maybeAnchorBottom()
                      if (recoverAttempts > 0) {
                        const key = sessionKey()
                        if (recoveryAnchorFrame !== undefined) cancelAnimationFrame(recoveryAnchorFrame)
                        recoveryAnchorFrame = requestAnimationFrame(() => {
                          recoveryAnchorFrame = undefined
                          if (disposed || virtualizer !== handle || sessionKey() !== key) return
                          const target = listRoot
                          if (target?.isConnected) restoreAfterBlank(target)
                        })
                      }
                      // 首次挂载时容器可能还在隐藏的过渡层里，virtua 收不到尺寸回调。
                      // 这里在几帧之后补一次强制测量，否则会出现「有数据但空白」。
                      setTimeout(nudgeViewport, 0)
                      setTimeout(nudgeViewport, 250)
                    }}
                  >
                    {(key) => <TimelineRowView rowKey={key} />}
                  </Virtualizer>
                )
              }}
            </Show>
          </Show>
          <Show when={turnSuggestions().length > 0}>
            <div
              class="mx-auto w-full px-4 md:px-5 pb-5 pt-3"
              style={{ "max-width": "var(--session-content-max-width, 820px)" }}
            >
              <div class="flex flex-wrap gap-2">
                <For each={turnSuggestions()}>
                  {(suggestion) => (
                    <button
                      type="button"
                      class="rounded-lg border border-border bg-surface px-3 py-2 text-left text-12-regular text-foreground-subtle transition-colors hover:border-interactive-hover/50 hover:bg-hover hover:text-foreground"
                      onClick={() => {
                        if (props.onSuggestionSelect) {
                          props.onSuggestionSelect(suggestion)
                          return
                        }
                        const id = sessionID()
                        if (!id) return
                        navigate(`/${params.dir}/session/${id}?prompt=${encodeURIComponent(suggestion)}&submit=1`)
                      }}
                    >
                      {suggestion}
                    </button>
                  )}
                </For>
              </div>
            </div>
          </Show>
        </div>
      </ScrollView>
      {/* 选中聊天内容后的浮动动作菜单（SelectionActionMenu）：
          「添加到当前任务」接着主线问；「在辅助对话中提问」开一条不打断主线的小会话。 */}
      <SelectionActionMenu
        container={scrollRoot}
        onAskSideChat={(text) =>
          void sideChat.open({ quote: { text, label: language.t("session.selection.quoteLabel") } })
        }
      />
    </div>
  )
}
