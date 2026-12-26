import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Index,
  lazy,
  Suspense,
  on,
  onCleanup,
  Show,
  mapArray,
  untrack,
  type Accessor,
  type Component,
  type JSX,
} from "solid-js"
import { createStore, produce } from "solid-js/store"
import { SelectionActionMenu } from "@/pages/session/selection-action-menu"
import { ConfirmDialog } from "@/components/dialog-confirm"
import { useSideChat } from "@/pages/session/use-side-chat"
import "@/components/session/register-lazy-tool-renderers"
import { useNavigate } from "@solidjs/router"
import { useMutation, useQueryClient } from "@tanstack/solid-query"
import { Virtualizer, type VirtualizerHandle } from "virtua/solid"
import { Button } from "@novaway/ui/button"
import { ContextMenu } from "@novaway/ui/context-menu"
import { Card } from "@novaway/ui/card"
import { Markdown } from "@novaway/ui/markdown"
import { SessionErrorCard } from "@/components/session/session-error-card"
import {
  ContextToolGroup,
  Message,
  MessageDivider,
  mergeReasoningParts,
  Part as MessagePart,
  partDefaultOpen,
  renderable,
  type MessagePartProps,
  type UserActions,
} from "@novaway/ui/message-part"
import { HoverCard } from "@kobalte/core/hover-card"
import { Dynamic } from "solid-js/web"
import { useFileComponent } from "@novaway/ui/context/file"
import { normalize as normalizeDiff } from "@novaway/ui/session-diff"
import { DiffChanges } from "@novaway/ui/diff-changes"
import { FileIcon } from "@novaway/ui/file-icon"
import { FileReferenceText } from "@novaway/ui/file-reference-text"
import { Icon } from "@novaway/ui/icon"
import { IconButton, MessageAction } from "@novaway/ui/icon-button"
import { ImagePreview } from "@novaway/ui/image-preview"
import { DropdownMenu } from "@novaway/ui/dropdown-menu"
import { InlineInput } from "@novaway/ui/inline-input"
import { SessionRetry } from "@novaway/ui/session-retry"
import { ScrollView, scrollKey } from "@novaway/ui/scroll-view"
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
import { useSessionKey, useSidePanelTabs } from "@/pages/session/session-layout"
import { useGlobalSDK } from "@/context/global-sdk"
import { usePlatform } from "@/context/platform"
import { useSettings } from "@/context/settings"
import { usePrompt } from "@/context/prompt"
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
import { useSessionDiff } from "@/context/session-diff"
import { DeliveryCard } from "@/components/session/delivery-card"
import { approveTurn, isTurnApproved, undoTurnApproval } from "@/pages/session/message-timeline.turn-review"
import { previewCandidatesForTurn } from "./message-timeline.artifacts"
import { isBareFileName, matchUniqueFileName } from "./output-file-path"
import type { createSavedTurns } from "./conversation-search"
import { isProcessFailure, processCount, processSummary } from "./process-summary"
import { TurnFoldView } from "./turn-fold-view"
import { normalizePathForCompare, PREVIEW_CARD_VISIBLE_LIMIT, projectCitationText } from "./preview-card-extract"
import { usePreview } from "@/context/preview"
import { useDevServers } from "@/context/dev-server"
import { collectMaterialsAssets } from "@/pages/materials-space-model"
import { indexMaterialsAssets } from "@/pages/materials-space-store"
import { makeTimer } from "@solid-primitives/timer"
import {
  MessageComment,
  SummaryDiff,
  Timeline,
  TodoGrouping,
  TurnFold,
  TimelineRow,
  TimelineRowMap,
  reuseTimelineRows,
} from "./message-timeline.data"
import {
  resolveTimelineViewportAnchor,
  timelineRecoveryWindow,
  type TimelineViewportAnchor,
} from "./message-timeline.viewport"
import { createTurnTime } from "./message-timeline.timing"
import { createRowIndex, findTimelinePart } from "./message-timeline.reuse"
import { collectEvidenceImages, isVerificationTool } from "./message-timeline.evidence"
import type { WorkingActivity } from "./working-status"
import { useWorkingPhrase } from "./use-working-phrase"
import { turnOwners, type EvidenceImage, type PreviewTarget } from "./message-timeline.data"
import { useBuiltinIcon } from "@/components/provider-avatar"
import { MessageCommentCard } from "./message-comment-card"
import { canRenderOfficeArtifact, extractOfficeArtifact, visibleOfficeMessage } from "./office-artifact"
import { promptMenuIconColors } from "@/components/prompt-input/icon-colors"

const OfficeArtifactActions = lazy(() =>
  import("./office-artifact-actions").then((module) => ({ default: module.OfficeArtifactActions })),
)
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
// A turn mixes short controls and taller text. A closer estimate avoids
// mounting extra rows that disappear again on the first height correction.
const timelineFallbackItemSize = 96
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

const taskDescription = (part: PartType, sessionID: string) => {
  if (part.type !== "tool" || part.tool !== "task") return
  const metadata = "metadata" in part.state ? part.state.metadata : undefined
  if (metadata?.sessionId !== sessionID) return
  const value = part.state.input?.description
  if (typeof value === "string" && value) return value
}

const officeArtifact = (part: PartType, message: MessageType, latestAssistantID?: string) => {
  if (part.type !== "text" || message.role !== "assistant") return
  // Intermediate assistant replies can contain draft artifacts; expose only the final reply for this turn.
  if (
    !canRenderOfficeArtifact({
      messageID: message.id,
      latestAssistantID,
      completed: message.time.completed,
      synthetic: part.synthetic,
      ignored: part.ignored,
      error: message.error,
    })
  )
    return
  return extractOfficeArtifact(part.text ?? "")
}

const officeArtifactCompletedAt = (message: MessageType) =>
  message.role === "assistant" ? message.time.completed : undefined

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

// Show live elapsed time only when the containing turn does not already show it.
function TimelineThinkingRow(props: {
  reasoningHeading?: string
  showReasoningSummaries: boolean
  startedAt?: number
  now?: Accessor<number>
  /** 本轮此刻正在做的事;缺省时退回"工作中…"。 */
  activity?: WorkingActivity
  /** 折叠容器头部已经在计时,容器底部这行只留 spinner + 当前思考标题,不再重复显示耗时。 */
  hideElapsed?: boolean
}) {
  const language = useLanguage()
  const mountedAt = Date.now()
  const activityPhrase = useWorkingPhrase(() => props.activity)
  const elapsed = createMemo(() => {
    if (props.hideElapsed) return ""
    const start = props.startedAt ?? mountedAt
    const seconds = Math.max(0, Math.floor(((props.now?.() ?? mountedAt) - start) / 1000))
    const duration =
      seconds < 60
        ? language.t("session.turn.fold.durationSec", { seconds })
        : language.t("session.turn.fold.durationMinSec", {
            minutes: Math.floor(seconds / 60),
            seconds: seconds % 60,
          })
    return duration
  })

  return (
    <div data-slot="session-turn-thinking" class="flex items-center gap-1.5">
      <span class="shrink-0 text-foreground-subtle">
        <Icon name="lu-loader" size="small" class="animate-spin" />
      </span>
      <Show when={!props.hideElapsed}>
        <span class="min-w-0 truncate">{activityPhrase() || language.t("session.turn.fold.working")}</span>
        <span data-slot="activity-elapsed">{elapsed()}</span>
      </Show>
      <Show when={!props.showReasoningSummaries}>
        <span class="min-w-0 truncate text-foreground-subtlest">{props.reasoningHeading}</span>
      </Show>
    </div>
  )
}

function CompactionGlyph(props: { animated: boolean }) {
  if (!props.animated) {
    return <Icon name="compress" size="small" style={{ color: "var(--compaction-accent)" }} />
  }

  return (
    <div
      data-component="icon"
      data-size="small"
      data-slot="session-compaction-icon"
      style={{ color: "var(--compaction-accent)" }}
    >
      <svg data-slot="icon-svg" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M3.5 3.5H16.5M3.5 16.5H16.5"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <g data-slot="compaction-arrow-top">
          <path
            d="M10 5.5V8M7.75 6.25L10 8.5L12.25 6.25"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </g>
        <g data-slot="compaction-arrow-bottom">
          <path
            d="M10 14.5V12M7.75 13.75L10 11.5L12.25 13.75"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </g>
      </svg>
    </div>
  )
}

function TimelineCompactionRow(props: {
  status: "running" | "done"
  auto: boolean
  startedAt?: number
  now?: Accessor<number>
}) {
  const language = useLanguage()
  const mountedAt = Date.now()
  const elapsed = createMemo(() => {
    if (props.status !== "running") return ""
    const start = props.startedAt ?? mountedAt
    const seconds = Math.max(0, Math.floor(((props.now?.() ?? Date.now()) - start) / 1000))
    return seconds < 60
      ? language.t("session.turn.fold.durationSec", { seconds })
      : language.t("session.turn.fold.durationMinSec", {
          minutes: Math.floor(seconds / 60),
          seconds: seconds % 60,
        })
  })
  const label = () => {
    if (props.status === "running") return language.t("session.compaction.running")
    return language.t(props.auto ? "session.compaction.doneAuto" : "session.compaction.done")
  }

  return (
    <div
      data-slot="session-turn-compaction"
      data-status={props.status}
      data-auto={props.auto ? "true" : undefined}
      class="flex items-center gap-2 px-1.5 py-1.5"
    >
      <span
        class="grid size-4 shrink-0 place-items-center rounded-[5px]"
        style={{
          "--compaction-accent": promptMenuIconColors.coral,
          background: "color-mix(in srgb, var(--compaction-accent) 12%, transparent)",
        }}
        aria-hidden="true"
      >
        <CompactionGlyph animated={props.status === "running"} />
      </span>
      <span
        class="min-w-0 truncate text-13-regular"
        classList={{
          "text-foreground-subtle": props.status === "done",
          "text-foreground": props.status === "running",
        }}
      >
        {label()}
      </span>
      <Show when={props.status === "running"}>
        <span data-slot="activity-elapsed">{elapsed()}</span>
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
  const maxFiles = 3
  const fileComponent = useFileComponent()
  const [state, setState] = createStore({
    showAll: false,
    preview: "",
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
        <div data-slot="session-turn-diffs-heading" class="flex min-w-0 flex-1 items-center gap-2">
          <span data-slot="session-turn-diffs-label">
            {language.t(props.fallback ? "session.turnDiffs.editedSession" : "session.turnDiffs.edited", {
              count: String(files().length),
            })}
          </span>
        </div>
        <div
          data-slot="session-turn-diffs-actions"
          class="flex shrink-0 items-center gap-1.5"
          onClick={(event) => event.stopPropagation()}
        >
          <Show when={totalChanges().additions > 0 || totalChanges().deletions > 0}>
            <span data-slot="session-turn-diffs-total">
              <span data-slot="session-turn-diffs-total-add">{`+${totalChanges().additions}`}</span>
              <span data-slot="session-turn-diffs-total-del">{`-${totalChanges().deletions}`}</span>
            </span>
          </Show>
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
          <For each={visible()}>
            {(diff) => (
              <HoverCard
                placement="bottom"
                gutter={5}
                openDelay={240}
                closeDelay={120}
                open={state.preview === diff.file}
                onOpenChange={(open) => {
                  if (open && diff.patch?.includes("@@")) setState("preview", diff.file)
                  if (!open && state.preview === diff.file) setState("preview", "")
                }}
              >
                <HoverCard.Trigger
                  as="button"
                  type="button"
                  data-slot="session-turn-diff-trigger"
                  data-file={diff.file}
                  data-file-status={diff.status}
                  data-previewing={state.preview === diff.file ? "true" : undefined}
                  class="w-full text-left transition-colors hover:bg-hover"
                  onClick={() => {
                    setState("preview", "")
                    props.onOpen?.(diff.file)
                  }}
                >
                  <FileIcon node={{ path: diff.file, type: "file" }} class="size-4 shrink-0" />
                  <span data-slot="session-turn-diff-path">
                    <Show when={diff.file.includes("/")}>
                      <span data-slot="session-turn-diff-directory">
                        <bdi dir="ltr">{getDirectory(diff.file)}</bdi>
                      </span>
                    </Show>
                    <span data-slot="session-turn-diff-filename">{getFilename(diff.file)}</span>
                  </span>
                  <span data-slot="session-turn-diff-meta">
                    <DiffChanges changes={diff} />
                  </span>
                  <span data-slot="session-turn-diff-open" aria-hidden="true">
                    <Icon name="chevron-right" size="small" />
                  </span>
                </HoverCard.Trigger>
                <HoverCard.Portal>
                  <HoverCard.Content data-component="turn-diff-preview">
                    <header>
                      <span dir="rtl" class="truncate" title={diff.file}>
                        <bdi dir="ltr">{diff.file}</bdi>
                      </span>
                      <DiffChanges changes={diff} />
                    </header>
                    <div data-slot="turn-diff-scroll">
                      <Dynamic
                        component={fileComponent}
                        mode="diff"
                        fileDiff={normalizeDiff(diff).fileDiff}
                        diffStyle="unified"
                        overflow="scroll"
                        class="select-text"
                      />
                    </div>
                  </HoverCard.Content>
                </HoverCard.Portal>
              </HoverCard>
            )}
          </For>
          <Show when={overflow() > 0}>
            <button
              type="button"
              data-slot="session-turn-diffs-more"
              aria-expanded={showAll()}
              onClick={() => setState("showAll", !showAll())}
            >
              {showAll()
                ? language.t("session.turnDiffs.less")
                : language.t("session.turnDiffs.more", { count: String(overflow()) })}
              <Icon name="chevron-down" size="small" />
            </button>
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
  const tabs = useSidePanelTabs()

  const open = (target: PreviewTarget) => {
    if (target.kind === "file" && target.path) {
      const normalized = file.normalize(target.path)
      if (!normalized) return
      const generation = layout.sidePane.generation()
      void file.load(normalized).then(() => {
        if (generation !== layout.sidePane.generation()) return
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
                    <FileIcon
                      node={{ path: target.path ?? target.title, type: "file" }}
                      style={{ width: "24px", height: "24px" }}
                    />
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
                  onClick={() => {
                    const items = props.images.map((item) => ({ src: source(item.url), alt: item.name ?? item.tool }))
                    dialog.show(() => <ImagePreview src={frame.url} items={items} initial={frame.index} />)
                  }}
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
  savedTurns?: ReturnType<typeof createSavedTurns>
  onFindConversation?: () => void
  onReturnToReading?: () => void
  onReviewTurn?: (messageID: string, files: string[]) => void
  onPreviewRevert?: (messageID: string) => void
  scroll: { overflow: boolean; bottom: boolean; jump: boolean }
  onResumeScroll: () => void
  setScrollRef: (el: HTMLDivElement | undefined) => void
  onTimelineTitleChange?: (visible: boolean) => void
  onScheduleScrollState: (el: HTMLDivElement) => void
  onAutoScrollHandleScroll: (offset: number) => void
  onPauseFollow: () => void
  onMarkScrollGesture: (target?: EventTarget | null) => void
  hasScrollGesture: () => boolean
  onUserScroll: () => void
  onHistoryScroll: (offset: number) => void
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
  const prompt = usePrompt()
  const preview = usePreview()
  const [contextMessageID, setContextMessageID] = createSignal<string>()
  const dialog = useDialog()
  const language = useLanguage()
  const { params, sessionKey } = useSessionKey()
  const changes = useSessionDiff()
  const tabs = useSidePanelTabs()
  const layout = useLayout()
  const file = useFile()
  const platform = usePlatform()
  const appIcon = useBuiltinIcon()
  const devServers = useDevServers()

  let virtualizer: VirtualizerHandle | undefined
  const sessionID = createMemo(() => params.id)
  const sessionMessages = createMemo(() => {
    const id = sessionID()
    if (!id) return emptyMessages
    return sync.data.message[id] ?? emptyMessages
  })
  const info = createMemo(() => {
    const id = sessionID()
    if (!id) return
    return sync.session.get(id)
  })
  const titleValue = createMemo(() => info()?.title)
  const titleLabel = createMemo(() => sessionTitle(titleValue()))
  const materialTitle = createMemo(() => (info() ? (titleLabel() ?? "") : undefined))
  const materialSource = createMemo(() => {
    const id = sessionID()
    if (!id || sdk.directory === "global-chat") return
    const title = materialTitle()
    if (title !== undefined) return { directory: sdk.directory, sessionID: id, sessionTitle: title }
  })
  // Keep part dependencies local to each message. A completed turn must not parse older patches again.
  const materialRows = mapArray(sessionMessages, (message) =>
    createMemo(() => {
      if (message.role === "assistant" && (message.time.completed === undefined || message.error)) return
      const source = materialSource()
      if (!source) return
      return collectMaterialsAssets({
        ...source,
        messageID: message.id,
        createdAt: "completed" in message.time ? message.time.completed ?? message.time.created : message.time.created,
        role: message.role,
        parts: sync.data.part[message.id] ?? emptyParts,
      })
    }),
  )
  const indexed = new WeakSet<ReturnType<typeof collectMaterialsAssets>>()
  createEffect(() => {
    const assets = materialRows().flatMap((read) => {
      const row = read()
      if (!row?.length || indexed.has(row)) return []
      indexed.add(row)
      return row
    })
    if (assets.length) untrack(() => indexMaterialsAssets(assets))
  })
  const messageByID = createMemo(() => new Map(sessionMessages().map((message) => [message.id, message] as const)))
  const owners = createMemo(() => turnOwners(props.userMessages, (id) => sync.data.part[id] ?? emptyParts))
  const ownerOf = (id: string) => owners().get(id) ?? id
  const roots = createMemo(() => props.userMessages.filter((user) => ownerOf(user.id) === user.id))
  const continuations = createMemo(() => {
    const result = new Map<string, UserMessage[]>()
    for (const user of props.userMessages) {
      const owner = ownerOf(user.id)
      if (owner === user.id) continue
      const group = result.get(owner)
      if (group) group.push(user)
      else result.set(owner, [user])
    }
    return result
  })
  const assistantMessagesByParent = createMemo(() => {
    const result = new Map<string, AssistantMessage[]>()
    for (const message of sessionMessages()) {
      if (message.role !== "assistant") continue
      const messages = result.get(ownerOf(message.parentID))
      if (messages) {
        messages.push(message)
        continue
      }
      result.set(ownerOf(message.parentID), [message])
    }
    return result
  })
  const latestAssistantIDForMessage = (message: MessageType) => {
    if (message.role !== "assistant") return
    return assistantMessagesByParent().get(ownerOf(message.parentID))?.at(-1)?.id
  }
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
  const suggestionTarget = createMemo(() => {
    if (sessionStatus().type !== "idle") return
    // A newly submitted user message invalidates suggestions immediately, even
    // before the server sends its busy event.
    const latest = sessionMessages().at(-1)
    if (latest?.role !== "assistant" || latest.time.completed === undefined || latest.error) return
    if (messageByID().get(latest.parentID)?.role !== "user") return
    return latest.id
  })
  // Suggestions invoke a model. Skip transient tabs and reuse only the last
  // successful response when a busy/idle event repeats for the same turn.
  let cachedSuggestions: { client: typeof globalSDK.client; key: string; items: string[] } | undefined
  createEffect(() => {
    const id = sessionID()
    const target = suggestionTarget()
    if (!id || !target) {
      setTurnSuggestions([])
      return
    }
    const directory = sdk.directory
    const client = globalSDK.client
    const key = JSON.stringify([directory, id, target])
    if (cachedSuggestions?.client === client && cachedSuggestions.key === key) {
      setTurnSuggestions(cachedSuggestions.items)
      return
    }
    setTurnSuggestions([])
    const controller = new AbortController()
    const timer = setTimeout(() => {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
      void client.session
        .suggestions({ sessionID: id, directory }, { signal })
        .then((result) => {
          if (signal.aborted || !result.data) return
          cachedSuggestions = { client, key, items: result.data }
          setTurnSuggestions(result.data)
        })
        .catch(() => undefined)
    }, 300)
    onCleanup(() => {
      clearTimeout(timer)
      controller.abort()
    })
  })
  const working = createMemo(() => sessionStatus().type !== "idle")
  // All elapsed labels share one clock; hidden windows catch up on visibility change.
  const [now, setNow] = createSignal(Date.now())
  createEffect(() => {
    if (!working()) return
    let timer: ReturnType<typeof setInterval> | undefined
    const syncClock = () => {
      clearInterval(timer)
      if (document.hidden) return
      setNow(Date.now())
      timer = setInterval(() => setNow(Date.now()), 1000)
    }
    document.addEventListener("visibilitychange", syncClock)
    syncClock()
    onCleanup(() => {
      document.removeEventListener("visibilitychange", syncClock)
      clearInterval(timer)
    })
  })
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
      if (message && message.role === "user") return ownerOf(message.id)
    }

    const status = sessionStatus()
    if (status.type !== "idle") {
      const messages = sessionMessages()
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === "user") return ownerOf(messages[i].id)
      }
    }

    return undefined
  })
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
  const runningBackgroundJobIDs = createMemo(() => {
    const jobs = sync.data.backgroundJob[sessionID() ?? ""] ?? []
    return new Set(jobs.filter((job) => job.status === "running").map((job) => job.id))
  })
  const getMsgPart = (messageID: string, partID: string) => findTimelinePart(getMsgParts(messageID), partID)
  const contextualTurn = (id?: string) => {
    const message = id ? messageByID().get(id) : undefined
    if (!message) return
    const userMessage = message.role === "user" ? message : messageByID().get(ownerOf(message.parentID))
    if (userMessage?.role !== "user") return
    return {
      userMessage,
      assistants: assistantMessagesByParent().get(userMessage.id) ?? emptyAssistantMessages,
    }
  }
  const contextualPreviewTargets = (id?: string) => {
    const turn = contextualTurn(id)
    if (!turn) return []
    return (
      previewCandidatesForTurn(turn.userMessage, turn.assistants, sdk.directory, getMsgParts, runningBackgroundJobIDs())
        ?.candidates ?? []
    )
  }
  const openContextualPreview = (target: PreviewTarget, axis: "right" | "below") => {
    if (target.kind === "file" && target.path) {
      const normalized = file.normalize(target.path)
      if (!normalized) return
      const generation = layout.sidePane.generation()
      void file.load(normalized).then(() => {
        if (generation !== layout.sidePane.generation()) return
        if (file.get(normalized)?.error) return
        const tab = file.tab(normalized)
        void tabs().open(tab)
        tabs().setActive(tab)
        const host = isOfficePreviewPath(normalized) ? "office" : "preview"
        layout.sidePane.add(host)
        layout.sidePane.openSecondary(tab, axis)
      })
      return
    }
    if (!preview.setUrl(target.url)) return
    layout.sidePane.add("browser")
    layout.sidePane.openSecondary("browser", axis)
  }
  const contextualTurnText = (id?: string) => {
    const turn = contextualTurn(id)
    const messages = turn ? [turn.userMessage, ...turn.assistants] : []
    return messages
      .flatMap((item) => getMsgParts(item.id))
      .filter(
        (part): part is Extract<PartType, { type: "text" }> => part.type === "text" && !part.synthetic && !part.ignored,
      )
      .map((part) => part.text)
      .filter(Boolean)
      .join("\n\n")
      .trim()
  }
  const contextualConversationText = () =>
    sessionMessages()
      .flatMap((message) => getMsgParts(message.id))
      .filter(
        (part): part is Extract<PartType, { type: "text" }> => part.type === "text" && !part.synthetic && !part.ignored,
      )
      .map((part) => part.text)
      .filter(Boolean)
      .join("\n\n")
      .trim()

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
    const messages = parentMessages()
    for (let i = messages.length - 1; i >= 0; i--) {
      const parts = getMsgParts(messages[i]!.id)
      for (let j = parts.length - 1; j >= 0; j--) {
        const description = taskDescription(parts[j]!, id)
        if (description) return description
      }
    }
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

  const lastUserMessageID = createMemo(() => roots().at(-1)?.id)
  const [verifiedPreviewPaths, setVerifiedPreviewPaths] = createStore<Record<string, ReadonlySet<string> | undefined>>(
    {},
  )
  const messageTurns = createMemo(
    mapArray(
      roots,
      (userMessage, indexAccessor) => {
        const merged = createMemo(() => {
          const extra = continuations().get(userMessage.id)
          if (!extra && !userMessage.summary?.diffs?.length) return userMessage
          const all = [userMessage, ...(extra ?? [])].flatMap((item) => item.summary?.diffs ?? [])
          const id = sessionID()
          const net = extra && id && roots().length === 1 && sessionMessages()[0]?.id === userMessage.id
            ? sync.data.session_diff[id] : undefined
          const diffs = changes.scoped(userMessage.id, net?.length ? net : all)
          return { ...userMessage, summary: { ...userMessage.summary, diffs } }
        })
        const active = createMemo(() => activeMessageID() === userMessage.id)
        const last = createMemo(() => lastUserMessageID() === userMessage.id)
        const assistants = createMemo(
          () => assistantMessagesByParent().get(userMessage.id) ?? emptyAssistantMessages,
          emptyAssistantMessages,
          { equals: (a, b) => a.length === b.length && a.every((message, index) => message === b[index]) },
        )
        // Text deltas update the mounted part directly. Only regroup the turn if a
        // part appears/disappears, e.g. when the first nonblank token arrives.
        const visible = mapArray(assistants, (message) => {
          const parts = createMemo(
            () => getMsgParts(message.id).filter((part) => renderable(part, settings.general.showReasoningSummaries())),
            emptyParts,
            { equals: (a, b) => a.length === b.length && a.every((part, i) => part === b[i]) },
          )
          return [message.id, parts] as const
        })
        const byMessage = createMemo(() => new Map(visible()))
        const rows = createMemo((previous: TimelineRow.TimelineRow[] | undefined) => {
          // Status only affects the active turn and the last turn's resume action. A new assistant
          // message or a busy/idle transition should not rebuild every historical turn.
          const status = active() || last() ? sessionStatus().type : "idle"
          const rows = Timeline.constructMessageRows(
            merged(),
            getMsgParts,
            assistants(),
            indexAccessor(),
            settings.general.showReasoningSummaries(),
            status,
            active(),
            last(),
            (id) => byMessage().get(id)?.() ?? emptyParts,
          )

          return reuseTimelineRows(previous, rows)
        })
        const preview = createMemo(
          () => {
            if (active() && sessionStatus().type !== "idle") return
            return previewCandidatesForTurn(merged(), assistants(), sdk.directory, getMsgParts, runningBackgroundJobIDs())
          },
          undefined,
          { equals: (a, b) => a?.signature === b?.signature },
        )
        const evidence = createMemo(() => {
          if (active() && sessionStatus().type !== "idle") return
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
          if (active() && sessionStatus().type !== "idle") return body
          const previewRow = artifact()
          const evidenceRow = evidence()
          if (!previewRow && !evidenceRow) return body
          // Keep the original order: reply, deliverables, verification images.
          return [...body, ...(previewRow ? [previewRow] : []), ...(evidenceRow ? [evidenceRow] : [])]
        })
        const hasTodoTool = createMemo(() => TodoGrouping.hasTodoTool(withArtifacts(), getMsgPart))
        const timing = createTurnTime(() => userMessage.time.created, assistants)
        const foldedRows = createMemo(() => {
          const body = withArtifacts()
          const isActive = active()
          return TurnFold.fold(body, {
            getPart: getMsgPart,
            turnTime: timing,
            isTurnActive: () => isActive && working(),
          })
        })
        return { id: userMessage.id, timing, rows, merged, preview, withArtifacts, hasTodoTool, foldedRows }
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
    const last = roots().at(-1)
    if (!id || !last) return []
    if (sessionStatus().type !== "idle" && activeMessageID() === last.id) return []
    const turnRows = messageTurns().at(-1)?.rows() ?? []
    if (turnRows.some((row) => row._tag === "DiffSummary")) return []
    return uniqueSummaryDiffs(changes.scoped(last.id, sync.data.session_diff[id])).slice(0, 20)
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

  const timingByID = createMemo(() => new Map(messageTurns().map((turn) => [turn.id, turn.timing] as const)))
  // 会话停下来的时刻(最后一条 assistant 的完成时间)：任务被中断时用它给进行中的项定格，
  // 而不是拿"现在"一直往前算(截图里的 110m08s 就是没停下来)。
  const stoppedAt = createMemo(() => {
    if (!sessionHasTodoTool()) return
    let latest: number | undefined
    for (const message of sessionMessages()) {
      if (message.role !== "assistant") continue
      const at = message.time.completed ?? message.time.created
      if (typeof at === "number" && (latest === undefined || at > latest)) latest = at
    }
    return latest
  })

  const timelineRows = createMemo((previous: TimelineRow.TimelineRow[] | undefined) => {
    const hasTodoTool = sessionHasTodoTool()
    const turns = messageTurns()
    const rows: TimelineRow.TimelineRow[] = []
    for (const turn of turns) {
      const body = hasTodoTool ? turn.withArtifacts() : turn.foldedRows()
      for (const row of body) rows.push(row)
    }
    const last = roots().at(-1)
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
        turnTime: (id) => timingByID().get(id)?.() ?? {},
        isTurnActive: (id) => working() && activeMessageID() === id,
      })
    }
    const result = folded === rows ? rows : folded.slice()
    result.push(new TimelineRow.BottomSpacer())
    return reuseTimelineRows(previous, result)
  })
  const indexRows = createRowIndex(TimelineRow.key)
  const rowIndex = createMemo(() => indexRows(timelineRows()))
  const timelineRowKeys = createMemo(() => rowIndex().keys, [] as string[], { equals: sameKeys })
  const timelineRowByKey = (key: string) => {
    const index = rowIndex().positions.get(key)
    return index === undefined ? undefined : timelineRows()[index]
  }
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
  const mountedRows = new Set<string>()
  const recentRows = new Map<string, number>()
  const recentRowLimit = 160
  let recentRowSequence = 0
  const [scrollTrail, setScrollTrail] = createSignal<string[]>([], { equals: sameKeys })
  let scrollTrailDirty = false
  const flushScrollTrail = () => {
    if (!scrollTrailDirty) return
    scrollTrailDirty = false
    setScrollTrail([...recentRows.keys()])
  }
  const markScrollTrailDirty = () => {
    if (scrollTrailDirty) return
    scrollTrailDirty = true
    queueMicrotask(flushScrollTrail)
  }
  const rememberRow = (key: string, touch = true) => {
    const existing = recentRows.has(key)
    if (!touch && existing) return
    recentRows.delete(key)
    recentRows.set(key, ++recentRowSequence)
    let changed = !existing
    if (recentRows.size > recentRowLimit) {
      const oldest = recentRows.keys().next().value
      if (oldest !== undefined) {
        recentRows.delete(oldest)
        changed = true
      }
    }
    if (changed) markScrollTrailDirty()
  }
  const liveRows = createMemo(() => {
    const id = activeMessageID()
    const keys = timelineRowKeys()
    if (!id) return
    const rows = untrack(timelineRows)
    const positions = untrack(rowIndex).positions
    // A running tool may follow the live answer. Keep both through the initial
    // height correction so the virtualizer doesn't discard the highlighted code.
    const retained: number[] = []
    for (let index = keys.length - 1; index >= 0; index--) {
      const row = rows[positions.get(keys[index]!)!]
      if (!row || !("userMessageID" in row) || row.userMessageID !== id) continue
      if (!retained.length || row._tag === "AssistantPart") retained.unshift(index)
      if (row._tag === "AssistantPart" || row._tag === "UserMessage") break
    }
    return retained.length ? retained : undefined
  })
  const keepMounted = createMemo<number[] | undefined>(
    () => {
      const live = liveRows()
      const trail = scrollTrail()
      if (!trail.length) return live
      const positions = rowIndex().positions
      const indexes = new Set<number>(live ?? [])
      for (const key of trail) {
        const index = positions.get(key)
        if (index !== undefined) indexes.add(index)
      }
      return [...indexes].sort((a, b) => a - b)
    },
    undefined,
    {
      equals: (a, b) => {
        if (a === b) return true
        if (!a || !b) return false
        return a.length === b.length && a.every((value, index) => value === b[index])
      },
    },
  )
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
  // Avoid a frame-wide :has() selector that invalidates the entire conversation
  // whenever streaming Markdown adds a node or the virtualizer moves a row.
  const hasTimelineTitle = createMemo(() => showHeader() && !!(childTitle() || title.editing))
  createEffect(() => props.onTimelineTitleChange?.(hasTimelineTitle()))
  onCleanup(() => props.onTimelineTitleChange?.(false))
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
      listRoot.scrollTop +=
        rect.top - viewport.top + (center ? -(listRoot.clientHeight - rect.height) / 2 : anchor.offset)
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
  let recoveryFrame: number | undefined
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
    if (!listRoot || !props.shouldAnchorBottom() || fallbackKey() !== undefined || bottomAnchorFrame !== undefined)
      return
    bottomAnchorFrame = requestAnimationFrame(() => {
      bottomAnchorFrame = undefined
      const root = listRoot
      if (!root?.isConnected || !props.shouldAnchorBottom() || fallbackKey() !== undefined) return
      // Initial positioning uses scrollToIndex. For measured growth, use a
      // single write so a pending index correction cannot override a later wheel.
      const height = root.clientHeight
      if (!height || !timelineRowKeys().length) return
      const bottom = root.scrollHeight - height
      if (bottom - root.scrollTop > 7) root.scrollTop = bottom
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
  // A divider drag often leaves the same row visible for many frames. Verify
  // its current bounds first without retaining a row evicted by the virtualizer.
  let visibleRow: WeakRef<HTMLElement> | undefined
  const hasVisibleRow = () => {
    const root = listRoot
    if (!root || root.clientHeight <= 0) return false
    const viewport = root.getBoundingClientRect()
    const visible = (row: HTMLElement) => {
      const rect = row.getBoundingClientRect()
      if (rect.height <= 0 || rect.bottom <= viewport.top + 1 || rect.top >= viewport.bottom - 1) return false
      return getComputedStyle(row).visibility === "visible"
    }
    const previous = visibleRow?.deref()
    const selector = '[data-timeline-row]:not([data-timeline-row="bottom-spacer"])'
    if (previous && root.contains(previous) && previous.matches(selector) && visible(previous)) return true
    visibleRow = undefined
    const rows = root.querySelectorAll<HTMLElement>(selector)
    for (const row of rows) {
      if (row === previous || !visible(row)) continue
      visibleRow = new WeakRef(row)
      return true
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
    const rows = rowIndex()
    const position = resolveTimelineViewportAnchor(anchor, rows.keys, rows.positions)
    if (position) root.scrollTop = handle.getItemOffset(position.index) + position.offset
  }

  // Fast scrolling can temporarily outrun mounted rows. Wait for input to
  // settle before scanning their bounds or rebuilding the virtualizer.
  const deferRecovery = () => {
    recoveryTimer = setTimeout(() => {
      recoveryTimer = undefined
      nudgeViewport()
    }, 260)
  }

  const nudgeViewport = () => {
    const root = listRoot
    if (disposed || !root?.isConnected || recoveryTimer !== undefined || recoveryFrame !== undefined) return
    // 最后一行是底部留白，只有它时没有需要恢复的消息。
    if (virtualFallback() || timelineRowKeys().length <= 1) return
    if (props.hasScrollGesture()) return deferRecovery()
    if (root.clientHeight === 0) return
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
      recoveryTimer = undefined
      // Timers can fire repeatedly before the first paint. Let ResizeObserver
      // measure the restored viewport before counting a failed recovery.
      const check = () => {
        recoveryFrame = undefined
        if (sessionKey() !== key || listRoot !== root || !root.isConnected) return
        if (props.hasScrollGesture()) return deferRecovery()
        if (root.clientHeight === 0) return
        if (hasVisibleRow()) {
          recoverAttempts = 0
          scheduleMeasuredBottomAnchor()
          return
        }
        recoverAttempts += 1
        if (recoverAttempts >= 3) {
          const anchor = props.shouldAnchorBottom() ? undefined : (widthAnchor ?? previewAnchor ?? readingAnchor)
          setFallbackKey(anchor?.key)
          setVirtualFallback(true)
          if (anchor) showFallbackRow(anchor)
          else scheduleMeasuredBottomAnchor()
          return
        }
        setVirtualGeneration((value) => value + 1)
      }
      recoveryFrame = requestAnimationFrame(() => {
        recoveryFrame = requestAnimationFrame(check)
      })
    }, 32)
    restoreViewportPadding = () => {
      root.style.paddingBottom = padding
    }
  }

  let recoveryQueued = false
  const recoverViewport = () => {
    if (disposed || recoveryQueued || recoveryTimer !== undefined) return
    recoveryQueued = true
    queueMicrotask(() => {
      recoveryQueued = false
      nudgeViewport()
    })
  }

  createEffect(() => {
    if (typeof window === "undefined") return
    let timers: ReturnType<typeof setTimeout>[] = []
    const onOverlayClosed = () => {
      recoverViewport()
      // 动画结束后再校验一次：面板卸载/布局回稳是两帧之后的事。
      timers.forEach(clearTimeout)
      timers = [120, 1100].map((delay) => setTimeout(recoverViewport, delay))
    }
    const onVisibility = () => {
      if (document.visibilityState === "visible") onOverlayClosed()
    }
    window.addEventListener("focus", onOverlayClosed)
    window.addEventListener("novaway:overlay-closed", onOverlayClosed)
    document.addEventListener("visibilitychange", onVisibility)
    onCleanup(() => {
      timers.forEach(clearTimeout)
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

  // 文件切换不改变聊天列宽。用虚拟列表已有的测量值保留阅读位置，
  // 等连续切换结束再检查可见行，避免每次挂载编辑器都强制同步布局。
  createEffect(
    on(previewPath, (path) => {
      if (!path) {
        previewAnchor = undefined
        return
      }
      if (virtualizer && !props.hasScrollGesture() && !props.shouldAnchorBottom()) {
        previewAnchor = captureViewportAnchor(virtualizer) ?? readingAnchor
      }
      const timer = setTimeout(recoverViewport, 120)
      onCleanup(() => clearTimeout(timer))
    }),
  )

  // 宿主变化的恢复检查独立于文件路径，快速切换文件不会取消面板过渡后的校正。
  createEffect(
    on(
      [layout.sidePane.opened, layout.sidePane.activeTab],
      () => {
        const handle = virtualizer
        if (handle && !props.hasScrollGesture() && !props.shouldAnchorBottom() && hasVisibleRow()) {
          const anchor = captureViewportAnchor(handle)
          if (anchor) {
            widthAnchor = anchor
            widthAnchorFrames = 60
            widthAnchorTicks = 0
            if (widthAnchorFrame === undefined) widthAnchorFrame = requestAnimationFrame(widthAnchorTick)
          }
        }
        recoverViewport()
        const timers = [400, 1100].map((delay) => setTimeout(recoverViewport, delay))
        if (!previewPath()) timers.push(setTimeout(recoverViewport, 120))
        // 宽度变化可能改变所有行高；仅在用户仍跟随对话时重新锚定底部。
        timers.push(setTimeout(scheduleMeasuredBottomAnchor, 400))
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

  createEffect(() => {
    const root = scrollRoot()
    if (!root) return
    const wheel = (event: WheelEvent) => handleListWheel(root, event)
    root.addEventListener("wheel", wheel, { passive: true })
    onCleanup(() => root.removeEventListener("wheel", wheel))
  })

  const retainScrollRows = () => {
    if (!virtualizer || virtualFallback()) return
    for (const key of mountedRows) rememberRow(key, false)
  }

  const handleListWheel = (root: HTMLDivElement, event: WheelEvent) => {
    const delta = normalizeWheelDelta({
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      rootHeight: event.deltaMode === 2 ? root.clientHeight : 0,
    })
    if (!delta) return
    if (delta < 0 || scrollTrail().length > 0 || !props.shouldAnchorBottom()) {
      retainScrollRows()
    }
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

    if (delta < 0 || scrollTrail().length > 0 || !props.shouldAnchorBottom()) {
      retainScrollRows()
    }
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

  // Both completed and active conversations can reverse direction during a
  // gesture. Only an active reply needs to defer Markdown while reading.
  const [readingHistory, setReadingHistory] = createSignal(false)
  const deferStreaming = createMemo(() => readingHistory() && working() && !props.shouldAnchorBottom())
  const pausedAnimations = new Set<Animation>()
  const pauseAnimation = (animation: Animation) => {
    if (animation.playState !== "running" || animation.effect?.getComputedTiming().iterations !== Infinity) return
    animation.pause()
    pausedAnimations.add(animation)
  }
  const resumePausedAnimations = (doc: Document) => {
    if (pausedAnimations.size === 0) return
    const active = new Set(doc.getAnimations())
    for (const animation of pausedAnimations) {
      if (!active.has(animation)) continue
      if (animation.playState === "paused") animation.play()
    }
    pausedAnimations.clear()
  }
  createEffect(() => {
    const active = readingHistory()
    const doc = scrollRoot()?.ownerDocument
    if (!doc) return
    if (active) {
      for (const animation of doc.getAnimations()) pauseAnimation(animation)
      const onAnimationStart = (event: AnimationEvent) => {
        if (event.target instanceof Element) {
          for (const animation of event.target.getAnimations()) pauseAnimation(animation)
        }
      }
      doc.addEventListener("animationstart", onAnimationStart, true)
      onCleanup(() => {
        doc.removeEventListener("animationstart", onAnimationStart, true)
        resumePausedAnimations(doc)
      })
      return
    }
    resumePausedAnimations(doc)
  })
  let readingTimer: ReturnType<typeof setTimeout> | undefined
  let retentionTimer: ReturnType<typeof setTimeout> | undefined
  const readingIdleMs = 250
  const retentionIdleMs = 1200
  const releaseScrollRows = () => {
    retentionTimer = undefined
    recentRows.clear()
    scrollTrailDirty = false
    setScrollTrail([])
  }
  const finishReading = () => {
    const remaining = readingIdleMs - (performance.now() - lastReadingScroll)
    if (remaining > 0) {
      readingTimer = setTimeout(finishReading, remaining)
      return
    }
    readingTimer = undefined
    setReadingHistory(false)
    if (listRoot) props.onScheduleScrollState(listRoot)
    clearTimeout(retentionTimer)
    retentionTimer = setTimeout(releaseScrollRows, retentionIdleMs)
  }
  let lastReadingScroll = 0
  createEffect(
    on(sessionKey, () => {
      recentRows.clear()
      scrollTrailDirty = false
      setScrollTrail([])
      setReadingHistory(false)
      onCleanup(() => {
        clearTimeout(readingTimer)
        clearTimeout(retentionTimer)
        readingTimer = undefined
        retentionTimer = undefined
      })
    }),
  )

  // Virtua reads the offset before mounting rows. Reuse that sample so that
  // follow mode and history pagination don't force layout after the DOM changes.
  const handleListScroll = (offset: number) => {
    // Programmatic virtualizer scrolls already follow the active bottom anchor.
    // Avoid scroll-state/scrollHeight work unless a recent user gesture can change it.
    const root = listRoot
    if (!root || !props.hasScrollGesture()) return
    if (fallbackFrame !== undefined) cancelAnimationFrame(fallbackFrame)
    fallbackFrame = undefined
    widthAnchor = undefined
    previewAnchor = undefined
    clearTimeout(retentionTimer)
    retentionTimer = undefined
    if (virtualizer) readingAnchor = captureViewportAnchor(virtualizer)
    props.onUserScroll()
    props.onAutoScrollHandleScroll(offset)
    measuredBottomAnchored = props.shouldAnchorBottom()
    if (!measuredBottomAnchored) setReadingHistory(true)
    if (!measuredBottomAnchored) {
      retainScrollRows()
    }
    if (!measuredBottomAnchored || scrollTrail().length > 0) {
      lastReadingScroll = performance.now()
      if (!readingTimer) {
        readingTimer = setTimeout(finishReading, readingIdleMs)
      }
    }
    props.onMarkScrollGesture(root)
    props.onHistoryScroll(offset)
    if (measuredBottomAnchored) props.onScheduleScrollState(root)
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
    if (props.hasScrollGesture()) {
      widthAnchor = undefined
      recoverViewport()
      return
    }
    const rows = rowIndex()
    const position = resolveTimelineViewportAnchor(anchor, rows.keys, rows.positions)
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
      if (props.hasScrollGesture()) {
        lastListWidth = rect.width
        recoverViewport()
        return
      }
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
      widthAnchorTicks = 0
      if (widthAnchorFrame === undefined) widthAnchorFrame = requestAnimationFrame(widthAnchorTick)
    },
  )

  onCleanup(() => {
    disposed = true
    if (recoveryTimer !== undefined) clearTimeout(recoveryTimer)
    if (recoveryFrame !== undefined) cancelAnimationFrame(recoveryFrame)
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

  const navigateParent = () => {
    const id = parentID()
    if (!id) return
    navigate(`/${params.dir}/session/${id}`)
  }

  const workingTurn = (userMessageID: string) => sessionStatus().type !== "idle" && activeMessageID() === userMessageID

  const turnDurationMs = (userMessageID: string) => {
    const message = messageByID().get(userMessageID)
    if (!message || message.role !== "user") return
    const end = timingByID().get(userMessageID)?.().end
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
      const generation = layout.sidePane.generation()
      const target = await resolveOutputFilePath(normalized)
      await file.load(target)
      if (generation !== layout.sidePane.generation()) return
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

  const assistantPartContentKind = (row: TimelineRowMap["AssistantPart"]) => {
    if (row.group.type === "context") return "context"
    if (row.group.type === "reasoning") return "reasoning"
    return getMsgPart(row.group.ref.messageID, row.group.ref.partID)?.type ?? "other"
  }

  const assistantPartStepLook = (row: TimelineRowMap["AssistantPart"]) => {
    if (row.group.type === "context") {
      const failed = row.group.refs.some((ref) => {
        const part = getMsgPart(ref.messageID, ref.partID)
        return part?.type === "tool" && part.state.status === "error"
      })
      return failed ? "error" : undefined
    }
    if (row.group.type === "reasoning") return "reasoning"
    const part = getMsgPart(row.group.ref.messageID, row.group.ref.partID)
    if (part?.type === "text") return "text"
    if (part?.type === "tool" && part.state.status === "error") return "error"
  }

  const foldStepLook = (row: TimelineRow.TimelineRow) => {
    if (row._tag === "Thinking") return "reasoning"
    if (row._tag !== "AssistantPart") return
    return assistantPartStepLook(row)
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
                  deferStreaming={deferStreaming()}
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
            {(part) => {
              const display = createMemo<PartType>((previous) => {
                const current = part()
                const parent = message()
                if (current.type !== "text" || parent.role !== "assistant" || parent.time.completed !== undefined)
                  return visiblePart(current, parent)
                if (deferStreaming() && previous?.id === current.id) return previous
                return visiblePart({ ...current }, parent)
              })
              return (
                <>
                  <MessagePart
                    part={display()}
                    message={message()}
                    deferStreaming={deferStreaming()}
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
                  <Show when={officeArtifact(part(), message(), latestAssistantIDForMessage(message()))}>
                    {(artifact) => (
                      <Suspense fallback={null}>
                        <OfficeArtifactActions
                          artifact={artifact()}
                          agent={message().agent}
                          generatedAt={officeArtifactCompletedAt(message())}
                          sessionID={sessionID}
                        />
                      </Suspense>
                    )}
                  </Show>
                </>
              )
            }}
          </Show>
        )}
      </Show>
    )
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
          style={{ height: "auto", overflow: "visible", contain: "layout style" }}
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
        const created = () => message()?.time?.created
        const assistantHeaderTime = createMemo(() =>
          formatMessageTimeLabel(created(), language.intl(), language.t("session.turn.actions.yesterday")),
        )
        const hasText = createMemo(() =>
          getMsgParts(userMessageRow().userMessageID).some(
            (part) => part.type === "text" && !part.synthetic && !!part.text,
          ),
        )
        return (
          <TimelineRowFrame row={userMessageRow}>
            <Show when={message()}>
              {(message) => (
                <div
                  data-slot="session-turn-message-container"
                  data-user-message-text={hasText() ? "true" : undefined}
                  class="w-full px-4 md:px-5"
                >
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
                  <div data-component="assistant-message-header" class="flex min-w-0 items-center gap-2">
                    <div data-slot="turn-avatar" aria-hidden="true">
                      <Show when={appIcon()} fallback={<span data-component="nova-avatar" class="size-4 rounded" />}>
                        {(src) => <img src={src()} alt="" class="size-4 rounded object-contain" draggable={false} />}
                      </Show>
                    </div>
                    <Show when={assistantHeaderTime()}>
                      <time
                        class="text-12-regular tabular-nums text-foreground-subtle"
                        title={formatTurnHeaderTime(created(), language.intl())}
                      >
                        {assistantHeaderTime()}
                      </time>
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
                <MessageDivider label={language.t("ui.message.interrupted")} />
              </div>
            </div>
          </TimelineRowFrame>
        )
      }
      case "Compaction": {
        const compactionRow = row as Accessor<TimelineRowByTag<"Compaction">>
        return (
          <TimelineRowFrame row={compactionRow}>
            <div data-slot="session-turn-message-container" class="w-full px-4 md:px-5">
              <TimelineCompactionRow
                status={compactionRow().status}
                auto={compactionRow().auto}
                startedAt={compactionRow().startedAt}
                now={now}
              />
            </div>
          </TimelineRowFrame>
        )
      }
      case "AssistantPart": {
        const assistantPartRow = row as Accessor<TimelineRowByTag<"AssistantPart">>
        const assistantPartKind = createMemo(() => assistantPartContentKind(assistantPartRow()))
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
                    data-content-kind={assistantPartKind()}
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
                now={now}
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
      case "VerificationResult": {
        const result = row as Accessor<TimelineRowByTag<"VerificationResult">>
        return (
          <TimelineRowFrame row={result}>
            <div data-slot="session-turn-message-container" class="w-full px-4 md:px-5">
              <Show when={result().answer}>{(answer) => <Markdown text={answer()} />}</Show>
              <p class="mt-2 text-text-weak">{result().text}</p>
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
              <Show when={!working() && lastUserMessageID() === actionsRow().userMessageID && sessionID()}>
                {(id) => (
                  <DeliveryCard
                    sessionID={id()}
                    turnID={actionsRow().userMessageID}
                    files={uniqueSummaryDiffs(messageTurns().at(-1)?.merged().summary?.diffs).map((diff) => diff.file)}
                    review={props.onReviewTurn}
                    previewRevert={props.onPreviewRevert}
                  />
                )}
              </Show>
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
    const key = props.rowKey
    rememberRow(key)
    mountedRows.add(key)
    onCleanup(() => mountedRows.delete(key))
    return <Show when={timelineRowByKey(props.rowKey)}>{(item) => <TimelineRowDispatch row={item} />}</Show>
  }

  // 清单项的展开状态:按 todoID 记录用户的手动选择;未动过的默认折叠
  // (与原型一致 —— 用户只看主干,想看细节再点开)。
  // 轮次结束(idle)时把用户没手动操作过的项收拢成"结果视图";
  // 用户点过(开或关)的项尊重手动选择,不被自动折叠打扰。
  const [todoSectionOpen, setTodoSectionOpen] = createStore<Record<string, boolean>>({})
  const [todoSectionTouched, setTodoSectionTouched] = createStore<Record<string, boolean>>({})
  const [todoAutoCollapsed, setTodoAutoCollapsed] = createStore<Record<string, boolean>>({})

  const [todoOverviewOpen, setTodoOverviewOpen] = createStore<Record<string, boolean>>({})
  const [todoOverviewTouched, setTodoOverviewTouched] = createStore<Record<string, boolean>>({})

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
    // 清单快照随 TodoOverview 一起按用户轮次保存；不读 session_todo 全局状态，
    // 否则后续轮次的列表会覆盖历史轮次中同一张卡片。
    const items = createMemo(() => props.row().todos)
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
      if (ms === undefined || (!live() && ms < 1000)) return undefined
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
    const overviewKey = () => props.row().userMessageID
    const expanded = createMemo(() => {
      if (todoOverviewTouched[overviewKey()]) return todoOverviewOpen[overviewKey()] ?? false
      return live()
    })
    const toggleOverview = () => {
      const next = !expanded()
      setTodoOverviewTouched(overviewKey(), true)
      setTodoOverviewOpen(overviewKey(), next)
    }
    const activeItem = createMemo(() => items().find((item) => item.status === "in_progress"))
    const progressSummary = createMemo(() => {
      if (live()) {
        const phrase = todoActivityPhrase() || activeItem()?.content || language.t("session.turn.fold.working")
        return `${phrase} · ${language.t("session.todo.grouped.counts", { done: done(), total: total() })}`
      }
      return `${language.t("session.todo.grouped.counts", { done: done(), total: total() })}${totalLabel() ? ` · ${totalLabel()}` : ""}`
    })
    return (
      <Show when={total() > 0}>
        <section data-component="todo-grouped-overview" class="w-full">
          <button
            type="button"
            class="flex w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-2 text-left text-13-regular text-foreground-subtle transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive-base"
            aria-expanded={expanded()}
            onClick={toggleOverview}
          >
            <Icon
              name={live() ? "lu-loader" : "lu-list-checks"}
              size="small"
              class={live() ? "shrink-0 text-interactive-base novaway-spinner" : "shrink-0 text-foreground-subtlest"}
            />
            <span class="min-w-0 flex-1 truncate">
              {progressSummary()}
            </span>
            <Show when={total() > 1}>
              <span data-slot="task-meter" aria-hidden="true" data-complete={done() === total()}>
                <span style={{ transform: "scaleX(" + done() / total() + ")" }} />
              </span>
            </Show>
            <span data-slot="task-chevron" class="shrink-0 text-foreground-subtlest">
              <Icon name="chevron-down" size="small" />
            </span>
          </button>
          <Show when={expanded()}>
            <div data-slot="task-list" class="py-1">
              <div data-slot="task-list-heading" class="flex items-center gap-2">
                <span class="text-12-medium text-foreground-subtle">{language.t("session.todo.grouped.overview")}</span>
                <Show when={anyDetail()}>
                  <button
                    type="button"
                    class="rounded-md px-2 py-1 text-12-regular text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
                    aria-pressed={allOpen()}
                    onClick={toggleAll}
                  >
                    {language.t(allOpen() ? "session.todo.grouped.hideProcess" : "session.todo.grouped.showProcess")}
                  </button>
                </Show>
              </div>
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
          </Show>
        </section>
      </Show>
    )
  }
  // 轮次过程折叠的展开状态:按 userMessageID 记录手动选择。
  // 自动/摘要模式保持过程收起,由摘要持续报告进度;详细模式展开。
  // 用户手动切换后以自己的选择为准。
  const [turnFoldOpen, setTurnFoldOpen] = createStore<Record<string, boolean>>({})
  const [turnFoldTouched, setTurnFoldTouched] = createStore<Record<string, boolean>>({})
  const collapsibleToolFoldKeys = createMemo(() => {
    const keys = new Set<string>()
    const visit = (rows: TimelineRow.TimelineRow[]) => {
      for (const row of rows) {
        if (row._tag === "TurnFold") {
          keys.add(TimelineRow.key(row))
          visit(row.rows)
          continue
        }
        if (row._tag === "TodoOverview") {
          for (const section of row.sections) visit(section.rows)
        }
      }
    }
    visit(timelineRows())
    return [...keys]
  })
  const collapseAllToolFolds = () => {
    for (const key of collapsibleToolFoldKeys()) {
      setTurnFoldTouched(key, true)
      setTurnFoldOpen(key, false)
    }
  }

  const formatTurnDuration = (ms: number | undefined) => {
    if (ms === undefined || ms < 0) return undefined
    const seconds = Math.round(ms / 1000)
    if (seconds < 60) return language.t("session.turn.fold.durationSec", { seconds })
    return language.t("session.turn.fold.durationMinSec", { minutes: Math.floor(seconds / 60), seconds: seconds % 60 })
  }

  /** 轮次过程容器:运行中的末段显示"正在执行中 · X",模型开始讲正文后收成"已执行 X";
   * 一轮里的多段各自独立开合(键锚在段首,段与段不共用展开状态)。 */
  type TurnToolKind = "search" | "fetch" | "read" | "command" | "edit" | "other"
  type TurnToolSummary = {
    tools: ToolPart[]
    calls: number
    kinds: Record<TurnToolKind, number>
    commands: number
    edited: number
    failed: number
  }

  /**
   * Summarize the tool calls inside one fold. Orca keeps the header focused on
   * commands, edited files, and failures, while the detailed rows stay below.
   * IDs are de-duplicated because todo sections can also contain the source rows.
   */
  const summarizeTurnTools = (rows: TimelineRow.TimelineRow[], history = false): TurnToolSummary => {
    const seen = new Set<string>()
    const editedFiles = new Set<string>()
    const summary: TurnToolSummary = {
      tools: [],
      calls: 0,
      kinds: { search: 0, fetch: 0, read: 0, command: 0, edit: 0, other: 0 },
      commands: 0,
      edited: 0,
      failed: 0,
    }
    const visit = (items: TimelineRow.TimelineRow[]) => {
      for (const item of items) {
        if (item._tag === "AssistantPart") {
          const refs = item.group.type === "part" ? [item.group.ref] : item.group.refs
          for (const ref of refs) {
            const part = getMsgPart(ref.messageID, ref.partID)
            if (!part || part.type !== "tool" || seen.has(part.id)) continue
            seen.add(part.id)
            if (isProcessFailure(part)) summary.failed += 1
            // History headers only show elapsed time and failures.
            if (history) continue
            summary.tools.push(part)
            summary.calls += 1
            const kind: TurnToolKind = /search|grep|lookup|discover|query/i.test(part.tool)
              ? "search"
              : /fetch|http|url|navigate/i.test(part.tool)
                ? "fetch"
                : /read|view|inspect|snapshot|describe|open|list/i.test(part.tool)
                  ? "read"
                  : /run|exec|shell|bash|command|build|test/i.test(part.tool)
                    ? "command"
                    : /edit|write|create|update|patch|replace|insert/i.test(part.tool)
                      ? "edit"
                      : "other"
            summary.kinds[kind] += 1
            if (part.tool === "bash" || part.tool === "shell") summary.commands += 1
            if (
              part.state.status !== "error" &&
              (part.tool === "edit" ||
                part.tool === "write" ||
                part.tool === "apply_patch" ||
                part.tool === "multiedit")
            ) {
              const input = part.state.input as Record<string, unknown> | undefined
              const path = input?.filePath ?? input?.path ?? input?.file
              const files = part.tool === "apply_patch" && "metadata" in part.state ? part.state.metadata?.files : undefined
              const paths = Array.isArray(files)
                ? files.flatMap((file) => (typeof file?.filePath === "string" ? [file.filePath] : []))
                : []
              for (const name of paths.length ? paths : [path]) {
                editedFiles.add(typeof name === "string" && name ? name.replaceAll("\\", "/") : part.id)
              }
              summary.edited = editedFiles.size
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
    const completed = () => props.row().completedTurn
    const toolSummary = createMemo(() => summarizeTurnTools(props.row().rows, completed()))
    const open = createMemo(() => {
      if (turnFoldTouched[foldKey()]) return turnFoldOpen[foldKey()] ?? false
      // Failed calls update the badge without expanding the group or moving the reading position.
      return settings.appearance.toolDetails() === "expanded"
    })
    // Keep the summary live. Build tool views on first expansion and retain them
    // for the closing transition and subsequent opens of this particular group.
    const revealed = createMemo<string | undefined>((previous) => {
      const key = foldKey()
      return key === previous || open() ? key : undefined
    })
    const toggle = () => {
      const next = !open()
      setTurnFoldOpen(foldKey(), next)
      setTurnFoldTouched(foldKey(), true)
    }
    // 这段还在跑(会话忙 + 本轮的末段)才走实时计时;前面的段早已收尾,用段自己的耗时。
    const stillWorking = createMemo(
      () => props.row().active === true && working() && activeMessageID() === props.row().userMessageID,
    )
    const liveDuration = createMemo(() => {
      if (!stillWorking()) return undefined
      const start = props.row().startedAt
      if (typeof start !== "number") return undefined
      return Math.max(0, now() - start)
    })
    const duration = createMemo(() =>
      stillWorking() ? formatTurnDuration(liveDuration()) : formatTurnDuration(props.row().durationMs),
    )
    const foldActivityPhrase = useWorkingPhrase(() => props.row().activity)
    const failure = createMemo(() => {
      const count = toolSummary().failed
      return count ? language.t("session.turn.fold.failed", { count }) : undefined
    })
    const intent = createMemo(() => processSummary(toolSummary().tools, language.locale()))
    const countLabel = createMemo(() => {
      const summary = toolSummary()
      if (!intent() || !summary.calls) return
      return processCount(summary.tools, language.locale(), summary.edited) ??
        language.t("session.turn.fold.toolCalls", { count: summary.calls })
    })
    const label = createMemo(() => {
      if (completed()) {
        const elapsed = duration()
        return elapsed ? language.t("session.turn.fold.summary", { duration: elapsed }) : language.t("session.turn.fold.done")
      }
      const summary = toolSummary()
      if (intent()) return stillWorking() ? [foldActivityPhrase(), intent()].filter(Boolean).join(" · ") : intent()
      if (stillWorking() && summary.calls < 4) {
        const activity = foldActivityPhrase()
        const steps = props.row().rows.length
        if (activity) {
          const stepLabel = language.t(steps === 1 ? "session.turn.fold.stepsOne" : "session.turn.fold.steps", {
            count: steps,
          })
          return `${activity} · ${stepLabel}`
        }
      }
      if (summary.calls >= 4 && summary.commands + summary.kinds.edit !== summary.calls) {
        const kinds = (Object.keys(summary.kinds) as TurnToolKind[])
          .filter((kind) => summary.kinds[kind] > 0)
          .sort((left, right) => summary.kinds[right] - summary.kinds[left])
          .slice(0, 3)
        const details = kinds.map((kind) => {
          const label = language.t(`session.turn.fold.kind.${kind}` as Parameters<typeof language.t>[0])
          return `${label} ×${summary.kinds[kind]}`
        })
        const count = language.t("session.turn.fold.toolCalls", { count: summary.calls })
        return [...(stillWorking() ? [foldActivityPhrase()] : []), ...details, count].filter(Boolean).join(" · ")
      }
      const items: string[] = []
      if (summary.edited > 0) {
        const key = stillWorking() ? "editingFiles" : "editedFiles"
        const count = summary.edited
        items.push(language.t(`session.turn.fold.${key}${count === 1 ? "One" : ""}`, { count }))
      }
      if (summary.commands > 0) {
        const key = stillWorking() ? "runningCommands" : "ranCommands"
        const count = summary.commands
        items.push(language.t(`session.turn.fold.${key}${count === 1 ? "One" : ""}`, { count }))
      }
      if (items.length) {
        const separator = language.locale() === "zh" ? "，" : ` ${language.t("session.turn.fold.and")} `
        return items.join(separator)
      }
      if (stillWorking()) return foldActivityPhrase() || language.t("session.turn.fold.working")
      const count = props.row().rows.length
      return language.t(count === 1 ? "session.turn.fold.stepsOne" : "session.turn.fold.steps", { count })
    })
    // 紧凑过程容器:一条左侧引导线 + 一行一条过程记录,不再框套框。
    const rail = () => (
      <div data-component="turn-fold-rows" data-variant={completed() ? "history" : undefined} data-tool-density="compact">
        <Index each={props.row().rows}>
          {(row) => (
            <div
              data-slot="fold-step"
              data-step-kind={row()._tag}
              data-step-look={foldStepLook(row())}
              class="min-w-0 w-full"
            >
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
    return (
      <TurnFoldView
        label={label()}
        count={countLabel()}
        completed={completed()}
        collapseLabel={completed() ? language.t("session.turn.fold.collapse") : undefined}
        duration={completed() ? undefined : duration()}
        failure={failure()}
        open={open()}
        working={stillWorking()}
        onToggle={toggle}
      >
        <Show when={revealed()} keyed>
          {rail()}
        </Show>
      </TurnFoldView>
    )
  }

  // 收藏与会话搜索共用持久化记录，赞踩仅在当前操作行内展示。
  function TimelineTurnActions(input: { row: Accessor<TimelineRowByTag<"TurnActions">> }) {
    const userMessageID = createMemo(() => input.row().userMessageID)
    const copyText = createMemo(() => input.row().copyText)
    const [state, setState] = createStore({
      copied: false,
      feedback: undefined as "like" | "dislike" | undefined,
    })
    const pinned = () => props.savedTurns?.has(userMessageID()) ?? false
    let copyTimer: number | undefined
    createEffect(() => {
      userMessageID()
      setState({ copied: false, feedback: undefined })
      onCleanup(() => window.clearTimeout(copyTimer))
    })

    const handleCopy = async () => {
      const id = userMessageID()
      const text = copyText()
      if (!text) return
      const copied = await writeClipboard(text)
      if (id !== userMessageID()) return
      window.clearTimeout(copyTimer)
      setState("copied", copied)
      if (!copied) return showToast({ variant: "error", title: language.t("toast.copyFailed.title") })
      copyTimer = window.setTimeout(() => setState("copied", false), 1600)
    }

    const toggleFeedback = (next: "like" | "dislike") => {
      setState("feedback", (current) => (current === next ? undefined : next))
    }

    const handleFork = () => {
      void import("@/components/dialog-fork").then((x) => dialog.show(() => <x.DialogFork />))
    }

    const copyLabel = () => language.t(state.copied ? "session.turn.actions.copied" : "session.turn.actions.copy")
    const likeLabel = () =>
      language.t(state.feedback === "like" ? "session.turn.actions.liked" : "session.turn.actions.like")
    const dislikeLabel = () =>
      language.t(state.feedback === "dislike" ? "session.turn.actions.disliked" : "session.turn.actions.dislike")

    return (
      <div
        data-component="turn-actions"
        data-turn-actions={userMessageID()}
        class="flex w-full min-w-0 items-center gap-0.5 py-1"
      >
        <MessageAction
          icon={state.copied ? "check" : "copy"}
          label={copyLabel()}
          onClick={handleCopy}
          copied={state.copied}
        />
        <Show when={props.savedTurns}>
          {(saved) => (
            <MessageAction
              icon="pin"
              label={language.t("session.find.pin")}
              disabled={!saved().ready()}
              onClick={() => saved().toggle(userMessageID())}
              pressed={pinned()}
            />
          )}
        </Show>
        <span data-slot="turn-action-divider" aria-hidden="true" />
        <MessageAction
          icon="lu-thumbs-up"
          label={likeLabel()}
          onClick={() => toggleFeedback("like")}
          pressed={state.feedback === "like"}
        />
        <MessageAction
          icon="lu-thumbs-down"
          label={dislikeLabel()}
          onClick={() => toggleFeedback("dislike")}
          pressed={state.feedback === "dislike"}
        />
        <MessageAction icon="branch" label={language.t("session.turn.actions.fork")} onClick={handleFork} />
        <span data-slot="turn-status" role="status" class="truncate text-12-regular">
          {state.copied ? copyLabel() : ""}
        </span>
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
    const detailID = createUniqueId()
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
    const body = (
      <>
        <span class="grid size-4 shrink-0 place-items-center" aria-hidden="true">
          <Show
            when={props.status === "completed"}
            fallback={
              <span
                class="size-1.5 rounded-full"
                classList={{
                  "bg-icon-interactive-base": props.status === "in_progress",
                  "novaway-breathe-dot": props.status === "in_progress" && !!props.live,
                  "bg-foreground-subtle": props.status !== "in_progress",
                }}
              />
            }
          >
            <Icon name="lu-check" size="small" class="text-text-success-base" />
          </Show>
        </span>
        <span
          data-slot="todo-item-title"
          class="min-w-0 flex-1 text-13-regular"
          classList={{
            "text-foreground-subtle line-through decoration-foreground-subtlest":
              props.status === "completed" || props.status === "cancelled",
            "text-foreground font-medium": props.status === "in_progress",
            "text-foreground": props.status === "pending",
          }}
        >
          <FileReferenceText text={props.content} />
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
            class="grid size-4 shrink-0 place-items-center text-foreground-subtlest motion-safe:transition-transform duration-150"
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
            aria-controls={detailID}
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
            id={detailID}
            data-component="todo-grouped-detail"
            class="grid motion-safe:transition-[grid-template-rows] duration-150 ease-out"
            style={{ "grid-template-rows": open() ? "1fr" : "0fr" }}
            aria-hidden={!open()}
            inert={!open()}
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
    <div
      data-component="message-timeline"
      data-reading-history={readingHistory() ? "" : undefined}
      class="relative w-full h-full min-w-0"
    >
      <button
        type="button"
        data-action="jump-to-latest"
        disabled={!props.scroll.overflow || !props.scroll.jump}
        aria-hidden={!props.scroll.overflow || !props.scroll.jump}
        aria-label={language.t("session.messages.jumpToLatest")}
        onClick={resumeTimelineScroll}
      >
        <span aria-hidden="true">{language.t("session.messages.jumpToLatest")}</span>
        <Icon name="arrow-down-to-line" size="small" />
      </button>
      <ContextMenu>
        <ContextMenu.Trigger
          as="div"
          class="contents"
          onContextMenu={(event) => {
            const target = event.target
            const row = target instanceof Element ? target.closest<HTMLElement>("[data-message-id]") : undefined
            setContextMessageID(row?.dataset.messageId)
          }}
        >
          <ScrollView
            viewportRef={bindListRoot}
            hideScrollbar
            data-tool-density="compact"
            onTouchStart={handleListTouchStart}
            onTouchMove={handleListTouchMove}
            onTouchEnd={handleListTouchEnd}
            onTouchCancel={handleListTouchEnd}
            onPointerDown={handleListPointerDown}
            onScroll={(event) => {
              if (virtualFallback()) handleListScroll(event.currentTarget.scrollTop)
            }}
            onKeyDown={(event) => {
              const key = scrollKey(event)
              if (event.target !== event.currentTarget || !key) return
              if (key === "page-up" || key === "up" || key === "home") props.onPauseFollow()
              props.onMarkScrollGesture(event.currentTarget)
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
                              <div
                                data-slot="working-ping"
                                class="absolute inset-0 rounded-full border-[1.5px] border-interactive-base animate-[ping_1.5s_cubic-bezier(0,0,0.2,1)_infinite] opacity-75"
                              />
                              <div class="size-1.5 rounded-full bg-surface-interactive-base" />
                            </div>
                          </div>
                        </Show>
                      </div>
                      <Show when={childTitle() || title.editing}>
                        <Show
                          when={title.editing}
                          fallback={
                            <div data-slot="conversation-title" class="flex items-center gap-1 min-w-0">
                              <h1
                                data-slot="session-title-child"
                                class="text-14-medium text-foreground truncate min-w-0"
                                title={childTitle()}
                                onDblClick={openTitleEditor}
                              >
                                {childTitle()}
                              </h1>
                              <Show when={sessionID() && !parentID()}>
                                <IconButton
                                  icon="edit-small-2"
                                  variant="ghost"
                                  class="shrink-0"
                                  aria-label={language.t("common.rename")}
                                  title={language.t("common.rename")}
                                  onClick={openTitleEditor}
                                />
                              </Show>
                            </div>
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
                      <div class="shrink-0 flex items-center gap-1">
                        <Show when={props.onReturnToReading}>
                          <IconButton
                            icon="lu-undo"
                            variant="ghost"
                            data-action="return-to-reading"
                            aria-label={language.t("session.find.return")}
                            title={language.t("session.find.return")}
                            onClick={() => props.onReturnToReading?.()}
                          />
                        </Show>
                        <Show when={props.onFindConversation}>
                          <IconButton
                            icon="magnifying-glass"
                            variant="ghost"
                            data-action="find-conversation"
                            aria-label={language.t("session.find.title")}
                            title={language.t("session.find.title")}
                            onClick={() => props.onFindConversation?.()}
                          />
                        </Show>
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
                      <Button
                        variant="ghost"
                        class="self-center"
                        onClick={() => {
                          const key = timelineRowKeys()[fallbackWindow().start - 1]
                          if (key) showFallbackRow({ key, offset: 0 }, true)
                        }}
                      >
                        {language.t("session.messages.renderEarlier")}
                      </Button>
                    </Show>
                    <For each={fallbackWindow().keys}>
                      {(key) => (
                        <div data-fallback-row={key}>
                          <TimelineRowView rowKey={key} />
                        </div>
                      )}
                    </For>
                    <Show when={fallbackWindow().end < timelineRowKeys().length}>
                      <div class="flex justify-center gap-2">
                        <Button
                          variant="ghost"
                          onClick={() => {
                            const key = timelineRowKeys()[fallbackWindow().end]
                            if (key) showFallbackRow({ key, offset: 0 }, true)
                          }}
                        >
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
                        item="section"
                        onScroll={handleListScroll}
                        bufferSize={240}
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
                  <div data-slot="turn-suggestions">
                    <For each={turnSuggestions()}>
                      {(suggestion) => (
                        <button
                          type="button"
                          class="flex items-start gap-2 rounded-md px-2 py-1.5 text-left text-12-regular text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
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
                          <span aria-hidden="true">↗</span>
                          <span class="min-w-0 [overflow-wrap:anywhere]">{suggestion}</span>
                        </button>
                      )}
                    </For>
                  </div>
                </div>
              </Show>
            </div>
          </ScrollView>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content class="novaway-remote-menu z-[200]">
            <div class="novaway-remote-menu__label">
              {contextMessageID() ? language.t("session.contextMenu.message") : language.t("session.contextMenu.chat")}
            </div>
            <ContextMenu.Item
              class="novaway-remote-menu__key"
              disabled={!contextMessageID()}
              onSelect={() => {
                const text = contextualTurnText(contextMessageID())
                if (text) void writeClipboard(text)
              }}
            >
              <Icon name="copy" size="small" />
              {language.t("session.contextMenu.copyMessage")}
            </ContextMenu.Item>
            <ContextMenu.Item
              class="novaway-remote-menu__key"
              disabled={!contextMessageID()}
              onSelect={() => {
                const text = contextualTurnText(contextMessageID())
                if (text) {
                  prompt.context.add({ type: "quote", text, label: language.t("session.selection.quoteLabel") })
                  document.querySelector<HTMLElement>("[data-component='prompt-input']")?.focus()
                }
              }}
            >
              <Icon name="quote" size="small" />
              {language.t("session.contextMenu.quote")}
            </ContextMenu.Item>
            <ContextMenu.Item
              class="novaway-remote-menu__key"
              disabled={!contextMessageID()}
              onSelect={() => {
                const text = contextualTurnText(contextMessageID())
                if (text) void sideChat.open({ quote: { text, label: language.t("session.selection.quoteLabel") } })
              }}
            >
              <Icon name="bubble-5" size="small" />
              {language.t("session.contextMenu.askSideChat")}
            </ContextMenu.Item>
            <Show when={contextualPreviewTargets(contextMessageID()).length > 0}>
              <ContextMenu.Separator class="novaway-remote-menu__separator" />
              <For each={["right", "below"] as const}>
                {(axis) => (
                  <ContextMenu.Sub>
                    <ContextMenu.SubTrigger class="novaway-remote-menu__key">
                      <Icon name={axis === "right" ? "layout-right-partial" : "layout-bottom-partial"} size="small" />
                      {axis === "right"
                        ? language.t("session.contextMenu.openRight")
                        : language.t("session.contextMenu.openBelow")}
                      <Icon name="chevron-right" size="small" class="ml-auto" />
                    </ContextMenu.SubTrigger>
                    <ContextMenu.Portal>
                      <ContextMenu.SubContent class="novaway-remote-menu novaway-remote-menu__sub z-[201]">
                        <div class="novaway-remote-menu__label">{language.t("session.contextMenu.deliverables")}</div>
                        <For each={contextualPreviewTargets(contextMessageID())}>
                          {(target) => (
                            <ContextMenu.Item
                              class="novaway-remote-menu__key"
                              onSelect={() => openContextualPreview(target, axis)}
                            >
                              <Icon name={target.kind === "server" ? "browser" : "folder"} size="small" />
                              <span class="min-w-0 flex-1 truncate">{target.title}</span>
                            </ContextMenu.Item>
                          )}
                        </For>
                      </ContextMenu.SubContent>
                    </ContextMenu.Portal>
                  </ContextMenu.Sub>
                )}
              </For>
            </Show>
            <ContextMenu.Separator class="novaway-remote-menu__separator" />
            <ContextMenu.Item
              class="novaway-remote-menu__key"
              onSelect={() => {
                const text = contextualConversationText()
                if (text) void writeClipboard(text)
              }}
            >
              <Icon name="copy" size="small" />
              {language.t("session.contextMenu.copyConversation")}
            </ContextMenu.Item>
            <Show when={!contextMessageID() && sessionID()}>
              <ContextMenu.Separator class="novaway-remote-menu__separator" />
              <ContextMenu.Item
                class="novaway-remote-menu__key text-text-critical-base"
                onSelect={() => {
                  const id = sessionID()
                  if (!id) return
                  dialog.show(() => (
                    <ConfirmDialog
                      open
                      variant="danger"
                      title={language.t("session.contextMenu.clearMessages.title")}
                      description={language.t("session.contextMenu.clearMessages.confirm")}
                      confirmText={language.t("session.contextMenu.clearMessages.action")}
                      onConfirm={() => {
                        void sdk.client.session.clearMessages({ sessionID: id }).then(
                          () => {
                            sync.session.dropMessages(id, () => true)
                            showToast({
                              variant: "success",
                              title: language.t("session.contextMenu.clearMessages.success"),
                            })
                          },
                          (error: unknown) => {
                            showToast({
                              variant: "error",
                              title: language.t("common.requestFailed"),
                              description: errorMessage(error),
                            })
                          },
                        )
                      }}
                      onClose={dialog.close}
                    />
                  ))
                }}
              >
                <Icon name="trash" size="small" />
                {language.t("session.contextMenu.clearMessages.action")}
              </ContextMenu.Item>
            </Show>
            <Show when={!contextMessageID() && sessionID()}>
              <ContextMenu.Separator class="novaway-remote-menu__separator" />
              <ContextMenu.Item
                class="novaway-remote-menu__key text-text-critical-base"
                onSelect={() => {
                  const id = sessionID()
                  if (!id) return
                  void import("@/pages/layout/dialog-delete-session").then((module) =>
                    dialog.show(() => (
                      <module.DialogDeleteSession sessionID={id} title={titleLabel() ?? ""} directory={sdk.directory} />
                    )),
                  )
                }}
              >
                <Icon name="trash" size="small" />
                {language.t("session.delete.button")}
              </ContextMenu.Item>
            </Show>
            <ContextMenu.Item class="novaway-remote-menu__key" onSelect={resumeTimelineScroll}>
              <Icon name="arrow-down-to-line" size="small" />
              {language.t("session.contextMenu.returnToLatest")}
            </ContextMenu.Item>
            <Show when={collapsibleToolFoldKeys().length > 0}>
              <ContextMenu.Separator class="novaway-remote-menu__separator" />
              <ContextMenu.Item class="novaway-remote-menu__key" onSelect={collapseAllToolFolds}>
                <Icon name="arrow-up" size="small" />
                {language.t("session.contextMenu.collapseTools")}
              </ContextMenu.Item>
            </Show>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu>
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
