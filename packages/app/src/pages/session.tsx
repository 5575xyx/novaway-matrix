import { PaneDropPreview } from "./session/pane-drop-preview"
import { dockPaneTab, splitAxis, updatePaneLayout, type PaneResize, type SplitEdge } from "./session/pane-layout"
import { chatGroups, chatTabGroup, hasOpenChatTabs, measureChatPanes, openSplitChat } from "./session/chat-pane-layout"
import { CHAT_SESSION_DRAG, chatDropCandidates } from "./session/chat-drop"
import { pathKey } from "@/utils/path-key"
import { ChatCompanion, ChatGroupStrip } from "./session/chat-companion"
import { captureSessionStatusSnapshot } from "@/context/global-sync/session-status-snapshot"
import { OfficeAgentProvider } from "./session/office-agent-context"
import { createFrameCoalescer } from "@novaway/ui/util/frame-coalesce"
import { measureSessionScroll } from "./session/session-scroll-state"
import type { Project, UserMessage } from "@novaway/sdk/v2"
import { useDialog } from "@novaway/ui/context/dialog"
import { createQuery, skipToken, useMutation, useQueryClient } from "@tanstack/solid-query"
import {
  batch,
  onCleanup,
  Show,
  createMemo,
  createEffect,
  createComputed,
  on,
  onMount,
  untrack,
  createResource,
  createSignal,
  For,
  lazy,
  Suspense,
} from "solid-js"
import { makeEventListener } from "@solid-primitives/event-listener"
import { createMediaQuery } from "@solid-primitives/media"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { useLocal } from "@/context/local"
import { selectionFromLines, useFile, type FileSelection, type SelectedLineRange } from "@/context/file"
import { createStore } from "solid-js/store"
import { Select } from "@novaway/ui/select"
import { Tabs } from "@novaway/ui/tabs"
import { createAutoScroll } from "@novaway/ui/hooks"
import { previewSelectedLines } from "@novaway/ui/pierre/selection-bridge"
import { Button } from "@novaway/ui/button"
import { Dialog } from "@novaway/ui/dialog"
import { FileIcon } from "@novaway/ui/file-icon"
import { showToast } from "@novaway/ui/toast"
import { checksum } from "@novaway/core/util/encode"
import { useLocation, useNavigate, useSearchParams } from "@solidjs/router"
import { NewSessionView } from "@/components/session"
import { WorkspaceTitlebar } from "@/components/session/workspace-titlebar"
import { WorkspaceHeader } from "@/components/session/workspace-header"
import { useComments } from "@/context/comments"
import { getSessionPrefetch, SESSION_PREFETCH_TTL } from "@/context/global-sync/session-prefetch"
import { useGlobalSync } from "@/context/global-sync"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { usePlatform } from "@/context/platform"
import { browserEmbeddedEnabled } from "@/utils/browser-preferences"
import { usePrompt } from "@/context/prompt"
import { usePreview } from "@/context/preview"
import { useSDK } from "@/context/sdk"
import { useSettings } from "@/context/settings"
import { useSync } from "@/context/sync"
import { useTerminal } from "@/context/terminal"
import { type FollowupDraft, sendFollowupDraft } from "@/components/prompt-input/submit"
import { createSessionComposerState, SessionComposerRegion } from "@/pages/session/composer"
import {
  createOpenReviewFile,
  createSessionTabs,
  createSizing,
  focusTerminalById,
  shouldFocusTerminalOnKeyDown,
} from "@/pages/session/helpers"
import { requestPreviewOpenMode } from "@/pages/session/editor-memory"
import { isOfficePreviewPath } from "@/pages/session/office-preview-utils"
import { MessageTimeline } from "@/pages/session/message-timeline"
import { revertPreview } from "@/pages/session/revert-preview"
import { type DiffStyle, SessionReviewTab, type SessionReviewTabProps } from "@/pages/session/review-tab"
import { useSessionLayout } from "@/pages/session/session-layout"
import { TurnNavigator } from "@/pages/session/turn-navigator"
import { sessionAutoSubmitKey } from "@/pages/session/auto-submit"
import { dispatchFollowup, shouldQueueFollowup } from "@/pages/session/session-followup"
import { syncSessionModel } from "@/pages/session/session-model-helpers"
import { SessionSidePanel } from "@/pages/session/session-side-panel"
import {
  SessionStatusPanel,
  visibleStatusSections,
  type StatusPanelSection,
} from "@/pages/session/status-panel/status-panel"
import { useGitSection } from "@/pages/session/status-panel/git-section"
import { useTodoSection } from "@/pages/session/status-panel/todo-section"
import { useBackgroundSection } from "@/pages/session/status-panel/background-section"
import { useAgentsSection } from "@/pages/session/status-panel/agents-section"
import { useDocumentReviewSection } from "@/pages/session/status-panel/document-review-section"
import { usePlanApprovalSection } from "@/pages/session/status-panel/plan-approval-section"
import { useHooksSection } from "@/pages/session/status-panel/hooks-section"
import { useTempFilesSection } from "@/pages/session/status-panel/temp-files-section"
import { revealConversationMatch } from "@/pages/session/conversation-match"
import { ConversationSearch, createSavedTurns } from "@/pages/session/conversation-search"
import { useSessionCommands } from "@/pages/session/use-session-commands"
import { useSessionHashScroll } from "@/pages/session/use-session-hash-scroll"
import { Identifier } from "@/utils/id"
import { diffs as list } from "@/utils/diffs"
import { resolveWorkspacePath, shouldAutoOpenHtml } from "@/utils/preview-sources"
import { isLocalPreviewUrl, normalizePreviewUrl } from "@/utils/preview-url"
import { Persist, persisted } from "@/utils/persist"
import { extractPromptFromParts } from "@/utils/prompt"
import { same } from "@/utils/same"
import { formatServerError } from "@/utils/server-errors"
import { replayAnimation } from "@/utils/mount-transition"
import { isSessionFresh } from "@/pages/session/fresh-session"
import { markLiveWrite } from "@/pages/session/live-write"
import {
  beginFollow,
  endFollow,
  followTab,
  hasFollowableContent,
  hijackLiveFollow,
  isLiveWritePath,
  liveFollowState,
  setLiveFollowState,
  takeSidebar,
} from "@/pages/session/live-follow"
import { SessionDiffProvider, type SessionDiffStyle } from "@/context/session-diff"
import { scopeSummaryDiffs } from "./session/message-timeline.summary-diffs"
import { collectTurnWrittenPaths } from "./session/written-files"
import { turnOwners } from "./session/message-timeline.data"
import { PluginViewHost } from "@/components/plugin-view-host"

type PluginSlotItem = {
  pluginID: string
  localName: string
  title?: string
  action?: unknown
}

type PluginSlot = "session.panel" | "composer.action" | "statusbar.item" | "home.card" | "notification.item"

function PluginSurfaceSlots(props: { directory: string; slot: PluginSlot; class?: string }) {
  const globalSync = useGlobalSync()
  const prompt = usePrompt()
  const [store] = globalSync.child(props.directory, { bootstrap: false })
  const items = createMemo(() =>
    store.plugin_contributions.filter(
      (item) => item.kind === "surface" && item.slot === props.slot && item.status === "active" && item.title,
    ),
  )
  const renderOf = (value: unknown) => {
    if (typeof value !== "object" || value === null) return undefined
    const item = value as Record<string, unknown>
    if (item.type === "iframe" && typeof item.url === "string") return { type: "iframe" as const, url: item.url }
    if (item.type === "builtin" && typeof item.component === "string") {
      return { type: "builtin" as const, component: item.component }
    }
    return undefined
  }
  const actionOf = (item: PluginSlotItem) => {
    if (typeof item.action !== "object" || item.action === null) return undefined
    const action = item.action as Record<string, unknown>
    if (action.type === "url" && typeof action.url === "string") return { type: "url" as const, url: action.url }
    if (action.type === "command" && typeof action.command === "string") {
      return { type: "command" as const, command: action.command }
    }
    if (action.type === "view" && typeof action.viewId === "string") {
      return { type: "view" as const, viewId: action.viewId, render: renderOf(action.render) }
    }
    return undefined
  }
  const activate = (item: { pluginID: string }, command: string) => {
    const declared = store.plugin_contributions.some(
      (candidate) =>
        candidate.kind === "command" &&
        candidate.pluginID === item.pluginID &&
        (candidate.status === "active" || candidate.status === "installed") &&
        (candidate.localName === command || candidate.name === command),
    )
    if (!declared) return
    const text = `/${command} `
    prompt.set([{ type: "text", content: text, start: 0, end: text.length }], text.length)
    window.dispatchEvent(new CustomEvent("novaway:focus-prompt"))
  }

  return (
    <Show when={items().length > 0}>
      <div class={props.class} data-plugin-slot={props.slot}>
        <For each={items()}>
          {(item) => {
            const action = actionOf(item)
            const render = () => (action?.type === "view" ? action.render : undefined)
            return (
              <Show
                when={action?.type === "view" && render()}
                fallback={
                  <button
                    type="button"
                    class="flex min-h-8 items-center rounded-md border border-border px-2 text-12-medium text-foreground hover:bg-hover"
                    onClick={() => {
                      if (!action) return
                      if (action.type === "command") activate(item, action.command)
                      else if (action.type === "url") {
                        try {
                          const url = new URL(action.url, window.location.href)
                          if (url.protocol === "http:" || url.protocol === "https:")
                            window.open(url.href, "_blank", "noopener,noreferrer")
                        } catch {}
                      }
                    }}
                  >
                    {item.title}
                  </button>
                }
              >
                <div class="min-h-20 overflow-hidden rounded-md border border-border">
                  <PluginViewHost
                    pluginID={item.pluginID}
                    viewID={action?.type === "view" ? action.viewId : item.localName}
                    render={render()}
                    data={{ pluginID: item.pluginID, contribution: item.localName, slot: props.slot }}
                    onAction={(message) => activate(item, message.command)}
                  />
                </div>
              </Show>
            )
          }}
        </For>
      </div>
    </Show>
  )
}

const TerminalPanel = lazy(() =>
  import("@/pages/session/terminal-panel").then((module) => ({ default: module.TerminalPanel })),
)

const emptyUserMessages: UserMessage[] = []

type FollowupItem = FollowupDraft & { id: string }
type FollowupEdit = Pick<FollowupItem, "id" | "prompt" | "context">
const emptyFollowups: FollowupItem[] = []

// 首次进入会话页、消息数据未到时就地占位。宽度取自 message-timeline 的真实内容容器,数据到位时才不会横向跳动。
const MessageTimelineSkeleton = () => (
  <div data-component="message-timeline-skeleton" class="h-full w-full min-w-0 overflow-hidden">
    <div class="min-w-0 w-full md:max-w-200 2xl:max-w-[1000px] md:mx-auto flex flex-col gap-5 px-4 pt-4">
      <div class="ml-auto h-9 w-1/2 rounded-[6px] bg-panel animate-pulse" />
      <div class="flex w-3/4 flex-col gap-2">
        <div class="h-3 w-full rounded-[4px] bg-panel animate-pulse" />
        <div class="h-3 w-4/5 rounded-[4px] bg-panel animate-pulse" />
      </div>
    </div>
  </div>
)

type ChangeMode = "git" | "branch" | "turn"
type VcsMode = "git" | "branch"

type SessionHistoryWindowInput = {
  sessionID: () => string | undefined
  loaded: () => number
  visibleUserMessages: () => UserMessage[]
  historyMore: () => boolean
  historyLoading: () => boolean
  loadMore: (sessionID: string) => Promise<void>
  userScrolled: () => boolean
}

function createSessionHistoryLoader(input: SessionHistoryWindowInput) {
  const historyScrollThreshold = 200
  let shiftFrame: number | undefined

  const [state, setState] = createStore({
    shift: false,
  })

  const userMessages = createMemo(() => input.visibleUserMessages(), emptyUserMessages, {
    equals: same,
  })

  const cancelShiftReset = () => {
    if (shiftFrame === undefined) return
    cancelAnimationFrame(shiftFrame)
    shiftFrame = undefined
  }

  const scheduleShiftReset = () => {
    cancelShiftReset()
    shiftFrame = requestAnimationFrame(() => {
      shiftFrame = undefined
      setState("shift", false)
    })
  }

  const fetchOlderMessages = async () => {
    const id = input.sessionID()
    if (!id) return
    if (!input.historyMore() || input.historyLoading()) return

    // TODO(session-timeline): switch this to core cursor-based part pagination when that API lands.
    const beforeVisible = input.visibleUserMessages().length
    let loaded = input.loaded()
    let growth = 0

    cancelShiftReset()
    setState("shift", true)

    while (true) {
      await input.loadMore(id)
      if (input.sessionID() !== id) return

      const nextLoaded = input.loaded()
      const raw = nextLoaded - loaded
      loaded = nextLoaded
      growth = input.visibleUserMessages().length - beforeVisible

      if (growth > 0) break
      if (raw <= 0) break
      if (!input.historyMore()) break
    }

    if (growth > 0) {
      scheduleShiftReset()
      return
    }

    setState("shift", false)
  }

  const loadAndReveal = () => fetchOlderMessages()

  const onScrollerScroll = (offset: number) => {
    if (!input.userScrolled() || offset >= historyScrollThreshold) return

    void fetchOlderMessages()
  }

  createEffect(
    on(
      input.sessionID,
      () => {
        cancelShiftReset()
        setState({ shift: false })
      },
      { defer: true },
    ),
  )

  onCleanup(cancelShiftReset)

  return {
    userMessages,
    shift: () => state.shift,
    loadAndReveal,
    onScrollerScroll,
  }
}

export default function Page(props: { embedded?: boolean; reviewTurn?: (messageID: string, files: string[]) => void } = {}) {
  const globalSync = useGlobalSync()
  const globalSDK = useGlobalSDK()
  const layout = useLayout()
  const local = useLocal()
  const file = useFile()
  const sync = useSync()
  const queryClient = useQueryClient()
  const dialog = useDialog()
  const language = useLanguage()
  const sdk = useSDK()
  const settings = useSettings()
  const preview = usePreview()
  const prompt = usePrompt()
  const comments = useComments()
  const terminal = useTerminal()
  const platform = usePlatform()
  const [searchParams, setSearchParams] = useSearchParams<{
    prompt?: string
    submit?: string
    officeRole?: string
    officeUseCase?: string
    officeAudience?: string
    officePages?: string
    officeMaterial?: string
  }>()
  const location = useLocation()
  const navigate = useNavigate()
  const { params, sessionKey, tabs, view } = useSessionLayout()
  const chatPanes = layout.chatCompanion.layout
  if (!props.embedded)
    createEffect(
      on(
        () => [params.id, layout.chatCompanion.workspaceKey(), layout.chatCompanion.ready()],
        () => {
          if (params.id) layout.chatCompanion.visit(params.id)
        },
      ),
    )
  createEffect(() => {
    const current = chatPanes()
    if (props.embedded || !params.id || !layout.chatCompanion.ready() || !current) return
    if (hasOpenChatTabs(current)) return
    navigate(`/${params.dir}/session`, { replace: true })
  })
  const groups = createMemo(() => {
    const current = chatPanes()
    return !props.embedded && params.id && current ? chatGroups(current) : []
  })
  const activeChat = (group: string | undefined) => (group ? chatPanes()?.groups[group]?.active : undefined)
  // Keep the route-backed composer mounted even when its group is no longer first in the tree.
  const routeGroup = createMemo(() => {
    const current = chatPanes()
    if (!groups().length || !current || !params.id) return groups()[0]
    return chatTabGroup(current, params.id) ?? groups()[0]
  })
  const routeViewVisible = () => props.embedded || !groups().length || activeChat(routeGroup()) === params.id
  const ownsChatFocus = () => {
    const focused = layout.chatCompanion.focused()
    return routeViewVisible() && ((!groups().length && !props.embedded) || focused === params.id)
  }
  const [chatArea, setChatArea] = createSignal<HTMLDivElement>()
  const [chatSize, setChatSize] = createSignal({ width: 0, height: 0 })
  const [titlebar, setTitlebar] = createSignal<HTMLDivElement>()
  const [tabOffset, setTabOffset] = createSignal(0)
  createResizeObserver(chatArea, (rect) => setChatSize({ width: rect.width, height: rect.height }))
  createResizeObserver(titlebar, () => {
    const bar = titlebar()
    const area = chatArea()
    if (!bar || !area) return
    const barRect = bar.getBoundingClientRect()
    const areaRect = area.getBoundingClientRect()
    setTabOffset(areaRect.left - barRect.left)
  })
  const [chatResize, setChatResize] = createSignal<PaneResize>()
  const geometry = createMemo(() => {
    const panes = chatPanes()
    if (props.embedded || !groups().length || panes?.root.kind !== "split" || !chatSize().width) return
    const preview = chatResize()
    const root = preview ? updatePaneLayout(panes, preview).root : panes.root
    return measureChatPanes(root, chatSize().width, chatSize().height)
  })
  const paneStyle = (id?: string) => {
    const box = id ? geometry()?.groups[id] : undefined
    return box
      ? { left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px` }
      : undefined
  }
  const topChatGroups = createMemo(() => groups().filter((id) => geometry()?.groups[id]?.y === 0))
  const [chatDrop, setChatDrop] = createSignal<{
    group: string
    direction: SplitEdge | "center"
    title: string | undefined
    createsGroup: boolean
    redistributeSpan?: number
    box: { x: number; y: number; width: number; height: number }
  }>()
  let draggedChat: string | undefined
  const readDraggedChat = (transfer: DataTransfer | null) => {
    const source = new URLSearchParams(transfer?.getData(CHAT_SESSION_DRAG))
    const id = source.get("id")
    if (id && source.get("directory") === pathKey(sdk.directory) && sync.session.get(id)) return id
  }
  const dropTarget = (event: DragEvent, id: string | undefined) => {
    const current = chatPanes()
    if (!id || !current || !event.dataTransfer?.types.includes(CHAT_SESSION_DRAG)) return
    const pane = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-chat-group-body]") : null
    const group = pane?.dataset.chatGroupBody
    if (!pane || !group || !groups().includes(group)) return
    const rect = pane.getBoundingClientRect()
    const size = chatSize()
    const candidates = chatDropCandidates(rect, event.clientX, event.clientY)
    const title = sync.session.get(id)?.title
    for (const candidate of candidates) {
      const direction = candidate.edge
      const redistributeSpan = candidate.fitsLocally
        ? undefined
        : splitAxis(direction) === "right"
          ? size.width
          : size.height
      const next = openSplitChat(current, id, direction, group, redistributeSpan)
      if (next === current) continue
      const destination = chatTabGroup(next, id)
      if (!destination) continue
      const box = measureChatPanes(next.root, size.width, size.height).groups[destination]
      return { group, direction, box, redistributeSpan, title, createsGroup: chatGroups(next).length > groups().length }
    }
    if (
      candidates.length ||
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      return
    if (!dockPaneTab(current, id, group, true)) return
    const box = measureChatPanes(current.root, size.width, size.height).groups[group]
    return { group, direction: "center" as const, box, title, createsGroup: false }
  }
  const menuChatSplit = (id: string, group: string, direction: SplitEdge) => {
    const current = chatPanes()
    if (!current) return
    const box =
      geometry()?.groups[group] ?? (current.root.kind === "group" && current.root.id === group ? chatSize() : undefined)
    if (!box?.width || !box.height) return
    const horizontal = splitAxis(direction) === "right"
    const local = horizontal ? box.width >= 640 : box.height >= 360
    const span = local ? undefined : horizontal ? chatSize().width : chatSize().height
    if (openSplitChat(current, id, direction, group, span) === current) return
    return () => layout.chatCompanion.set(id, direction, group, span)
  }
  const onChatDragOver = (event: DragEvent) => {
    const target = dropTarget(event, draggedChat)
    setChatDrop(target)
    if (!target) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy"
  }
  const onChatDrop = (event: DragEvent) => {
    setChatDrop(undefined)
    draggedChat = undefined
    const id = readDraggedChat(event.dataTransfer)
    if (!id) return
    const target = dropTarget(event, id)
    if (!target) return
    event.preventDefault()
    event.stopPropagation()
    if (target.direction === "center") {
      const current = chatPanes()
      const action = current && dockPaneTab(current, id, target.group, true)
      if (action) layout.chatCompanion.update(action)
      return
    }
    layout.chatCompanion.set(id, target.direction, target.group, target.redistributeSpan)
  }
  onMount(() => {
    if (props.embedded) return
    // Drag payloads are readable during dragstart/drop, but hidden during native dragover.
    makeEventListener(window, "dragstart", (event) => {
      draggedChat = readDraggedChat(event.dataTransfer)
    })
    makeEventListener(window, "dragend", () => {
      draggedChat = undefined
      setChatDrop(undefined)
    })
  })
  const [autoSubmitKey, setAutoSubmitKey] = createSignal<string>()

  createEffect(() => {
    if (!prompt.ready()) return
    untrack(() => {
      if (params.id) return
      const text = searchParams.prompt
      if (!text) {
        setAutoSubmitKey(undefined)
        return
      }
      prompt.set([{ type: "text", content: text, start: 0, end: text.length }], text.length)
      setAutoSubmitKey(sessionAutoSubmitKey(text, searchParams.submit))
      setSearchParams({
        ...searchParams,
        prompt: undefined,
        submit: undefined,
        officeRole: undefined,
        officeUseCase: undefined,
        officeAudience: undefined,
        officePages: undefined,
        officeMaterial: undefined,
      })
    })
  })

  const [ui, setUi] = createStore({
    pendingMessage: undefined as string | undefined,
    timelineTitle: false,
    reviewSnap: false,
    scroll: {
      overflow: false,
      bottom: true,
      jump: false,
    },
  })

  const composer = createSessionComposerState()

  const workspaceKey = createMemo(() => params.dir ?? "")
  const workspaceTabs = createMemo(() => layout.tabs(workspaceKey))

  createEffect(
    on(
      () => params.id,
      (id, prev) => {
        if (!id) return
        if (prev) return

        const pending = layout.handoff.tabs()
        if (!pending) return
        if (Date.now() - pending.at > 60_000) {
          layout.handoff.clearTabs()
          return
        }

        if (pending.id !== id) return
        layout.handoff.clearTabs()
        if (pending.dir !== (params.dir ?? "")) return

        const from = workspaceTabs().tabs()
        if (from.all.length === 0 && !from.active) return

        const current = tabs().tabs()
        if (current.all.length > 0 || current.active) return

        const all = normalizeTabs(from.all)
        const active = from.active ? normalizeTab(from.active) : undefined
        tabs().setAll(all)
        tabs().setActive(active && all.includes(active) ? active : all[0])

        workspaceTabs().setAll([])
        workspaceTabs().setActive(undefined)
      },
      { defer: true },
    ),
  )

  const isDesktop = createMediaQuery("(min-width: 768px)")
  const sidePaneOpen = () => isDesktop() && layout.sidePane.opened() && !layout.chatFocus()
  const panelOwner = createMemo(() => params.id && (layout.chatCompanion.focused() ?? params.id))
  const size = createSizing()

  function normalizeTab(tab: string) {
    if (!tab.startsWith("file://")) return tab
    return file.tab(tab)
  }

  function normalizeTabs(list: string[]) {
    const seen = new Set<string>()
    const next: string[] = []
    for (const item of list) {
      const value = normalizeTab(item)
      if (seen.has(value)) continue
      seen.add(value)
      next.push(value)
    }
    return next
  }

  const openReviewPanel = () => {
    layout.sidePane.add("review")
  }

  const info = createMemo(
    on(
      () => params.id,
      (id) => (id ? untrack(() => sync.session.get(id)) : undefined),
    ),
  )
  const globalChatOnly = () => sdk.directory === "global-chat" && (!params.id || info()?.scope !== "project")
  const isChildSession = createMemo(() => !!info()?.parentID)
  const canReview = createMemo(() => !!sync.project)
  const reviewTab = createMemo(() => isDesktop())
  const tabState = createSessionTabs({
    tabs,
    pathFromTab: file.pathFromTab,
    normalizeTab,
    review: reviewTab,
    hasReview: canReview,
  })
  const activeTab = tabState.activeTab
  const activeFileTab = tabState.activeFileTab
  const desktopReviewOpen = createMemo(
    () => isDesktop() && view().reviewPanel.opened() && (activeFileTab() !== undefined || activeTab() === "context"),
  )
  const sidePaneShows = (id: string) =>
    isDesktop() &&
    layout.sidePane.opened() &&
    (layout.sidePane.activeTab() === id || layout.sidePane.secondary()?.tab === id)
  const sidePaneShowsReview = createMemo(() => sidePaneShows("review"))
  const paneShowsTerminal = createMemo(() => sidePaneShows("terminal"))
  const paneOwnsTerminal = createMemo(
    () => isDesktop() && layout.sidePane.opened() && layout.sidePane.tabs().includes("terminal"),
  )
  const [terminalRequested, setTerminalRequested] = createSignal(view().terminal.opened() || paneShowsTerminal())
  createEffect(() => {
    if (view().terminal.opened() || paneShowsTerminal()) setTerminalRequested(true)
  })
  const sidePaneShowsPreview = createMemo(() => sidePaneShows("preview"))
  const officeReservedWidth = createMemo(() => 0)
  const centered = createMemo(() => isDesktop() && !desktopReviewOpen())
  const revertMessageID = createMemo(() => info()?.revert?.messageID)
  const messages = createMemo(() => (params.id ? (sync.data.message[params.id] ?? []) : []))
  const savedTurns = createMemo(
    on([() => sdk.directory, () => params.id], ([directory, id]) => (id ? createSavedTurns(directory, id) : undefined)),
  )
  const messagesReady = createMemo(() => {
    const id = params.id
    if (!id) return true
    return sync.data.message[id] !== undefined
  })
  // 骨架屏只在"这个会话的数据从未到过"时出现一次。sync 的 message[id] 会被 dropSessionCaches
  // 反复删掉再拉回(列表清理、预取淘汰、LRU 淘汰共多个调用方),直接拿 messagesReady() 当开关
  // 会让骨架屏反复顶掉消息时间线,表现为每隔几秒闪一下。这里用只进不出的记录兜住:到过就永久为真。
  const [hydrated, setHydrated] = createSignal(new Set<string>())
  createEffect(() => {
    const id = params.id
    if (!id || sync.data.message[id] === undefined) return
    setHydrated((prev) => (prev.has(id) ? prev : new Set(prev).add(id)))
  })
  const timelineReady = createMemo(() => {
    const id = params.id
    if (!id) return true
    // 刚由我们创建的会话必然是空的，直接渲染时间线，不要先闪一帧骨架屏。
    if (isSessionFresh(id)) return true
    return hydrated().has(id)
  })
  createEffect(() => {
    const directory = sdk.directory
    const id = params.id
    if (timelineReady()) onCleanup(globalSync.markSessionViewVisible(directory, id))
  })
  // 向 sync 登记"用户正在看这个会话",事件驱动的会话列表裁剪(见 event-reducer)就不会清掉它的消息缓存。
  // 否则每来一次 session.updated 心跳,消息区就整体清空再拉回一次,表现为每隔几秒闪一下。
  createEffect(
    on(
      () => params.id,
      (id, prev) => {
        if (prev) globalSync.session.unpin(prev)
        if (id) globalSync.session.pin(id)
      },
    ),
  )
  onCleanup(() => {
    const id = params.id
    if (id) globalSync.session.unpin(id)
  })
  const historyMore = createMemo(() => {
    const id = params.id
    if (!id) return false
    return sync.session.history.more(id)
  })
  const historyLoading = createMemo(() => {
    const id = params.id
    if (!id) return false
    return sync.session.history.loading(id)
  })
  const userMessages = createMemo(
    () => messages().filter((m) => m.role === "user") as UserMessage[],
    emptyUserMessages,
    { equals: same },
  )
  const visibleUserMessages = createMemo(
    () => {
      const revert = revertMessageID()
      if (!revert) return userMessages()
      return userMessages().filter((m) => m.id < revert)
    },
    emptyUserMessages,
    {
      equals: same,
    },
  )
  const lastUserMessage = createMemo(() => visibleUserMessages().at(-1))

  createEffect(() => {
    const tab = activeFileTab()
    if (!tab) return

    const path = file.pathFromTab(tab)
    if (path) void file.load(path)
  })

  createEffect(
    on(
      () => lastUserMessage()?.id,
      () => {
        const msg = lastUserMessage()
        if (!msg) return
        syncSessionModel(local, msg)
      },
    ),
  )

  createEffect(
    on(
      () => ({ dir: params.dir, id: params.id }),
      (next, prev) => {
        if (!prev) return
        if (next.dir === prev.dir && next.id === prev.id) return
        if (prev.id && !next.id) local.session.reset()
      },
      { defer: true },
    ),
  )

  const [store, setStore] = createStore({
    messageId: undefined as string | undefined,
    mobileTab: "session" as "session" | "changes",
    changes: "git" as ChangeMode,
    reviewMessageID: undefined as string | undefined,
    reviewSessionID: undefined as string | undefined,
    newSessionWorktree: "main",
    deferRender: false,
  })

  // 各区块都接入面板；model 为 null 时该区块整体不进 sections，全部为空则面板不挂载。
  // 团队卡片与后台任务卡片都基于子会话。先把团队成员会话交给后台任务卡片去重，
  // 否则同一个 worker 会在右侧出现两遍（团队代理 + 后台任务）。
  const agents = useAgentsSection(() => params.id ?? "")
  const backgroundSection = useBackgroundSection(() => params.id ?? "", agents.memberSessionIDs)
  const documentReviewSection = useDocumentReviewSection(() => params.id ?? "")
  const planApprovalSection = usePlanApprovalSection(() => params.id ?? "")
  const hooksSection = useHooksSection(() => params.id ?? "")
  const tempFilesSection = useTempFilesSection(() => params.id ?? "")
  const gitSection = useGitSection()
  const todoSection = useTodoSection()
  const statusRunning = createMemo(() => {
    const id = params.id ?? ""
    return !!id && sync.data.session_working(id)
  })
  // 「记忆与进化」不再进状态面板：它是**全局**能力，跟当前会话无关，
  // 常驻在右上角既占位置又和"这次任务的状态"混在一起（用户反馈）。
  // 完整入口仍在 设置 → 记忆与进化。
  const statusSections = createMemo(() =>
    globalChatOnly()
      ? []
      : visibleStatusSections(
          [
            hooksSection(),
            documentReviewSection(),
            planApprovalSection(),
            agents.section(),
            backgroundSection(),
            tempFilesSection(),
            gitSection(),
            todoSection(),
          ].filter((section): section is StatusPanelSection => section !== null),
          statusRunning(),
        ),
  )

  const [followup, setFollowup] = persisted(
    Persist.workspace(sdk.directory, "followup", ["followup.v1"]),
    createStore<{
      items: Record<string, FollowupItem[] | undefined>
      failed: Record<string, string | undefined>
      paused: Record<string, boolean | undefined>
      edit: Record<string, FollowupEdit | undefined>
    }>({
      items: {},
      failed: {},
      paused: {},
      edit: {},
    }),
  )

  createComputed((prev) => {
    const key = sessionKey()
    if (key !== prev) {
      setStore("deferRender", true)
      requestAnimationFrame(() => {
        setTimeout(() => setStore("deferRender", false), 0)
      })
    }
    return key
  }, sessionKey())

  let reviewFrame: number | undefined
  let refreshFrame: number | undefined
  let refreshTimer: number | undefined
  let todoFrame: number | undefined
  let todoTimer: number | undefined
  let diffFrame: number | undefined
  let diffTimer: number | undefined

  createComputed((prev) => {
    const open = desktopReviewOpen()
    if (prev === undefined || prev === open) return open

    if (reviewFrame !== undefined) cancelAnimationFrame(reviewFrame)
    setUi("reviewSnap", true)
    reviewFrame = requestAnimationFrame(() => {
      reviewFrame = undefined
      setUi("reviewSnap", false)
    })
    return open
  }, desktopReviewOpen())

  const scoped = createMemo(() => {
    const parts = (id: string) => sync.data.part[id] ?? []
    return scopeSummaryDiffs(messages(), parts, turnOwners(userMessages(), parts), sdk.directory)
  })
  const changesFor = (message?: UserMessage) =>
    message ? list(scoped()(message.id, message.summary?.diffs)) : []
  const turnDiffs = createMemo(() => changesFor(lastUserMessage()))

  // 本会话新写的 HTML 文件自动载入预览。diff 只在一轮结束时刷新一次，不会边写边抢焦点；
  // 同一文件本会话只打开一次，用户手动改了地址也不会被拉回来
  const autoOpenedHtml = new Set<string>()
  const enteredAt = createMemo(() => {
    sessionKey()
    return Date.now()
  })
  createEffect(
    on(
      () => turnDiffs(),
      (next) => {
        if (!ownsChatFocus() || (lastUserMessage()?.time.created ?? 0) < enteredAt()) return
        const current = normalizePreviewUrl(preview.url())
        for (const diff of next) {
          const file = diff.file
          if (!file || !shouldAutoOpenHtml(file)) continue

          const url = normalizePreviewUrl(resolveWorkspacePath(file, sdk.directory))
          if (!url || autoOpenedHtml.has(url)) continue

          autoOpenedHtml.add(url)
          if (!browserEmbeddedEnabled(globalSync.data.config)) {
            platform.openLink(url)
            continue
          }
          if (url === current || !preview.setUrl(url)) continue

          layout.sidePane.add("browser")
          showToast({
            title: language.t("preview.autoOpenedFile"),
            description: file.split(/[\\/]/).pop() ?? file,
          })
        }
      },
    ),
  )
  // 模型用 browser_* 验证页面时会广播 browser.navigated：本地目标（file:// / 回环地址）
  // 同步到右栏「浏览器」标签，验证过程用户能直接看到；外部站点不抢标签。
  onMount(() => {
    const unsub = globalSDK.event.listen((event) => {
      if (event.name !== sdk.directory) return
      const payload = event.details as { type?: string; properties?: { sessionID?: string; url?: string } }
      if (payload.type !== "browser.navigated") return
      if (!ownsChatFocus()) return
      if (!browserEmbeddedEnabled(globalSync.data.config)) return
      if (payload.properties?.sessionID !== params.id) return
      const url = payload.properties?.url
      if (!url) return
      const normalized = normalizePreviewUrl(url)
      if (!normalized || !isLocalPreviewUrl(normalized)) return
      if (normalized === normalizePreviewUrl(preview.url())) return
      if (!preview.setUrl(normalized)) return
      layout.sidePane.add("browser")
    })
    onCleanup(unsub)
  })
  const nogit = createMemo(() => !!sync.project && sync.project.vcs !== "git")
  const changesOptions = createMemo<ChangeMode[]>(() => {
    const list: ChangeMode[] = []
    if (sync.project?.vcs === "git") list.push("git")
    if (
      sync.project?.vcs === "git" &&
      sync.data.vcs?.branch &&
      sync.data.vcs?.default_branch &&
      sync.data.vcs.branch !== sync.data.vcs.default_branch
    ) {
      list.push("branch")
    }
    list.push("turn")
    return list
  })
  const mobileChanges = createMemo(() => !isDesktop() && store.mobileTab === "changes")
  const wantsReview = createMemo(
    () =>
      !globalChatOnly() &&
      (isDesktop()
        ? sidePaneShowsReview() || (desktopReviewOpen() && activeTab() === "review")
        : store.mobileTab === "changes"),
  )
  /**
   * vcs 改动的取数条件。
   *
   * 比 `wantsReview` 宽一档：**预览面板也要**。文件预览要对"有改动的文件"显示前后对照，
   * 那份改动就来自这个查询；只看 `wantsReview` 的话，用户在预览标签里
   * （审查标签没打开）永远拿不到 diff，对照功能等于没生效。
   */
  const wantsVcsDiff = createMemo(() => wantsReview() || sidePaneShowsPreview())
  const vcsMode = createMemo<VcsMode | undefined>(() => {
    if (store.changes === "git" || store.changes === "branch") return store.changes
  })
  const vcsKey = createMemo(
    () => ["session-vcs", sdk.directory, sync.data.vcs?.branch ?? "", sync.data.vcs?.default_branch ?? ""] as const,
  )
  const vcsQuery = createQuery(() => {
    const mode = vcsMode()
    const enabled = wantsVcsDiff() && sync.project?.vcs === "git"

    return {
      queryKey: [...vcsKey(), mode] as const,
      enabled,
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: 60 * 1000,
      queryFn: mode
        ? () =>
            sdk.client.vcs
              .diff({ mode })
              .then((result) => list(result.data))
              .catch((error) => {
                console.debug("[session-review] failed to load vcs diff", { mode, error })
                return []
              })
        : skipToken,
    }
  })
  const refreshVcs = () => void queryClient.invalidateQueries({ queryKey: vcsKey() })
  // The right panel is mounted by the route, even when the selected conversation is embedded.
  const panelChanges = createMemo(() => {
    const id = panelOwner()
    if (!id || id === params.id || props.embedded) return { users: visibleUserMessages(), changesFor }
    const history = sync.data.message[id] ?? []
    const users = history.filter((message): message is UserMessage => message.role === "user")
    const parts = (key: string) => sync.data.part[key] ?? []
    const filter = scopeSummaryDiffs(history, parts, turnOwners(users, parts), sdk.directory)
    return { users, changesFor: (message: UserMessage) => list(filter(message.id, message.summary?.diffs)) }
  })
  const reviewTurn = (messageID: string, files: string[]) => {
    setStore({ changes: "turn", reviewMessageID: messageID, reviewSessionID: panelOwner() })
    view().review.setOpen(files)
    if (isDesktop()) openReviewPanel()
    else setStore("mobileTab", "changes")
  }
  const reviewDiffs = () => {
    if (store.changes === "git" || store.changes === "branch")
      // avoids suspense
      return vcsQuery.isFetched ? (vcsQuery.data ?? []) : []
    const panel = panelChanges()
    const selected = store.reviewSessionID === panelOwner()
      ? panel.users.find((message) => message.id === store.reviewMessageID)
      : undefined
    const message = selected ?? panel.users.at(-1)
    return message ? panel.changesFor(message) : []
  }
  const reviewCount = () => reviewDiffs().length
  const hasReview = () => reviewCount() > 0
  const reviewReady = () => {
    if (store.changes === "git" || store.changes === "branch") return !vcsQuery.isPending
    return true
  }

  /**
   * 本会话里每个文件最后一次的改动（快照 diff）。
   *
   * 从后往前扫，同一个文件以最后一轮为准；没有补丁的条目（二进制 / 被裁掉的超长补丁）
   * 直接跳过，那种条目渲染出来是个空面板。
   */
  const sessionTurnDiffs = createMemo(() => {
    const seen = new Set<string>()
    const out: ReturnType<typeof list> = []
    const panel = panelChanges()
    const messages = panel.users
    for (let i = messages.length - 1; i >= 0; i--) {
      for (const diff of panel.changesFor(messages[i])) {
        const file = diff.file ?? ""
        if (!file || seen.has(file)) continue
        if (typeof diff.patch !== "string" || diff.patch.length === 0) continue
        seen.add(file)
        out.push(diff)
      }
    }
    return out
  })

  /**
   * 文件预览里该显示哪一份改动。
   *
   * 优先用**会话快照**里的改动：快照保存了改动前后的完整内容，删除行是真的能标红。
   * 只在会话没碰过这个文件时，才退回工作区的 vcs 改动。
   *
   * 反过来的话，"本轮新建/未跟踪的文件"在 git 里根本没有旧版本（`git diff` 给的是
   * "从空文件新增"），预览面板会整片变绿 —— 明明这一轮删掉了几十行也看不出来。
   */
  const fileDiffFor = (path: string) => {
    const hit = sessionTurnDiffs().find((item) => (item.file ?? "") === path)
    if (hit) return hit
    return reviewDiffs().find((item) => (item.file ?? "") === path)
  }

  const newSessionWorktree = createMemo(() => store.newSessionWorktree)

  const setActiveMessage = (message: UserMessage | undefined) => {
    messageMark = scrollMark
    setStore("messageId", message?.id)
  }

  const anchor = (id: string) => `message-${id}`

  const cursor = () => {
    const root = scroller
    if (!root) return store.messageId

    const box = root.getBoundingClientRect()
    const line = box.top + 100
    const list = [...root.querySelectorAll<HTMLElement>("[data-message-id]")]
      .map((el) => {
        const id = el.dataset.messageId
        if (!id) return

        const rect = el.getBoundingClientRect()
        return { id, top: rect.top, bottom: rect.bottom }
      })
      .filter((item): item is { id: string; top: number; bottom: number } => !!item)

    const shown = list.filter((item) => item.bottom > box.top && item.top < box.bottom)
    const hit = shown.find((item) => item.top <= line && item.bottom >= line)
    if (hit) return hit.id

    const near = [...shown].sort((a, b) => {
      const da = Math.abs(a.top - line)
      const db = Math.abs(b.top - line)
      if (da !== db) return da - db
      return a.top - b.top
    })[0]
    if (near) return near.id

    return list.filter((item) => item.top <= line).at(-1)?.id ?? list[0]?.id ?? store.messageId
  }

  function navigateMessageByOffset(offset: number) {
    const msgs = visibleUserMessages()
    if (msgs.length === 0) return

    const current = store.messageId && messageMark === scrollMark ? store.messageId : cursor()
    const base = current ? msgs.findIndex((m) => m.id === current) : msgs.length
    const currentIndex = base === -1 ? msgs.length : base
    const targetIndex = currentIndex + offset
    if (targetIndex < 0 || targetIndex > msgs.length) return

    if (targetIndex === msgs.length) {
      resumeScroll()
      return
    }

    autoScroll.pause()
    scrollToMessage(msgs[targetIndex], "auto")
  }

  function upsert(next: Project) {
    const list = globalSync.data.project
    sync.set("project", next.id)
    const idx = list.findIndex((item) => item.id === next.id)
    if (idx >= 0) {
      globalSync.set(
        "project",
        list.map((item, i) => (i === idx ? { ...item, ...next } : item)),
      )
      return
    }
    const at = list.findIndex((item) => item.id > next.id)
    if (at >= 0) {
      globalSync.set("project", [...list.slice(0, at), next, ...list.slice(at)])
      return
    }
    globalSync.set("project", [...list, next])
  }

  const gitMutation = useMutation(() => ({
    mutationFn: () => sdk.client.project.initGit(),
    onSuccess: (x) => {
      if (!x.data) return
      upsert(x.data)
    },
    onError: (err) => {
      showToast({
        variant: "error",
        title: language.t("common.requestFailed"),
        description: formatServerError(err, language.t),
      })
    },
  }))

  function initGit() {
    if (gitMutation.isPending) return
    gitMutation.mutate()
  }

  let inputRef!: HTMLDivElement
  let promptDock: HTMLDivElement | undefined
  let dockHeight = 0
  let scroller: HTMLDivElement | undefined
  // 条区(TurnNavigator)需要响应式地拿到滚动容器:挂在 2077 那层,不经过 MessageTimeline 的 props。
  const [scrollerEl, setScrollerEl] = createSignal<HTMLDivElement>()
  let content: HTMLDivElement | undefined
  let revealMessage = (_id: string) => {}
  let scrollMark = 0
  let messageMark = 0

  // —— 新建任务 / 切换会话的过渡 ——
  // 这两处原来都是硬切：切会话时骨架屏顶掉时间线再被换回来（看着"闪两下"），
  // 新建任务时居中的输入框直接消失、底部输入框下一帧就位。
  // 下面这套把它们接起来：内容区淡入 + 输入框从「原来居中的位置」滑到底部。
  let contentStageRef: HTMLDivElement | undefined
  let composerHostRef: HTMLDivElement | undefined
  // 落位动画的运行态。只用于挂 `data-*`（调试与 e2e 观察），动画本身由 WAAPI 驱动。
  const [composerDropFrom, setComposerDropFrom] = createSignal<number | null>(null)
  // 文件预览里变更对照的排布方式（上下 / 左右）。跟着会话页走，和"审查"标签里的选择独立。
  const [fileDiffStyle, setFileDiffStyle] = createSignal<SessionDiffStyle>("split")
  /**
   * 已经播过落位动画的会话 id。**每个会话只播一次**。
   *
   * 这里是 WAAPI 而不是 CSS animation，是被"移了两次"逼出来的：
   * CSS 动画会在「元素被重新插入 DOM」「祖先 display 变化」「自定义属性被重写」
   * 等情况下**从头重启**，而触发这些的往往是框架内部的插入/重排 —— 我们无法在
   * 容器这一层可靠地阻止它，于是同一段落位动效会跑两遍。
   * WAAPI 的动画对象寿命由我们自己掌握，上述任何一种都不会让它重来，
   * 再叠一个「每个会话只播一次」的闸门，就彻底不会重复了。
   */
  let composerDroppedFor: string | undefined
  let composerDropAnimation: Animation | undefined
  // 过渡时长与面板统一。
  const transitionMs = () =>
    typeof window === "undefined"
      ? 1000
      : Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--transition-panel-ms")) || 1000

  /** 内容区（时间线 / 新建任务空态）重新入场。切会话时重放。 */
  const enterStage = () => replayAnimation(contentStageRef, "session-stage-enter")

  const clearComposerDrop = () => {
    composerDropAnimation?.cancel()
    composerDropAnimation = undefined
    setComposerDropFrom(null)
  }

  /**
   * 底部输入框从"会话帧的垂直中点"滑到它的最终位置。
   *
   * 起点不记录提交那一刻的元素坐标，而是现算：新建任务页的输入框本来就居中在会话帧里，
   * 所以「帧中心 − 输入框中心」正好是它需要走的距离。这样窗口尺寸、状态面板开合都不影响
   * 准确性，也不用去猜提交时机（提交后"导航"与 `onSubmit` 回调的先后顺序在这里拿不准）。
   */
  const playComposerDrop = (attempt = 0) => {
    const host = composerHostRef
    const id = params.id
    if (!host || !id) return
    if (composerDroppedFor === id) return

    const box = host.getBoundingClientRect()
    // 刚挂载的那几帧拿不到高度（外层还在布局），退几帧再算；超过 6 帧就放弃，
    // 宁可不动也不要抖一下。
    if (box.height <= 0) {
      if (attempt < 6) requestAnimationFrame(() => playComposerDrop(attempt + 1))
      return
    }

    const frame = host.closest("[data-component='conv-frame']")
    const frameRect = frame?.getBoundingClientRect()
    const from = frameRect ? frameRect.top + frameRect.height / 2 - (box.top + box.height / 2) : -box.height - 120

    composerDroppedFor = id
    if (Math.abs(from) < 24) return

    composerDropAnimation?.cancel()
    const animation = host.animate(
      [
        { transform: `translateY(${from}px)`, opacity: 0.2 },
        { transform: "translateY(0)", opacity: 1 },
      ],
      { duration: transitionMs(), easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    )
    composerDropAnimation = animation
    setComposerDropFrom(from)
    void animation.finished
      .catch(() => undefined)
      .then(() => {
        if (composerDropAnimation === animation) clearComposerDrop()
      })
  }

  // 切会话：重放内容区入场，把"骨架屏 → 时间线"的切换裹进同一段淡入里。
  // 首次挂载也播一次：项目切换会整棵会话树重建（DirectoryLayout 按目录 keyed），
  // 没有这段淡入时旧内容直接"闪断"成新内容；240ms 的交叉淡入把硬切换读成一次过渡。
  createEffect(on(sessionKey, () => enterStage()))

  // 新建任务：从空态直接进会话时，让底部输入框滑下来。已有的会话之间切换不做这个动作
  // （那时输入框本来就在底部，再滑一次是噪音）。
  let hadSession = !!params.id
  createEffect(
    on(
      () => params.id,
      (id) => {
        if (!id) {
          hadSession = false
          composerDroppedFor = undefined
          clearComposerDrop()
          return
        }
        if (hadSession) return
        hadSession = true
        playComposerDrop()
      },
      { defer: true },
    ),
  )

  onCleanup(clearComposerDrop)

  // Read only in event handlers. Wheel input should not invalidate reactive consumers.
  let lastGesture = 0
  const scrollGestureWindowMs = 250

  const markScrollGesture = (target?: EventTarget | null) => {
    const root = scroller
    if (!root) return

    const el = target instanceof Element ? target : undefined
    const nested = el?.closest("[data-scrollable]")
    if (nested && nested !== root) return

    lastGesture = Date.now()
  }

  const [recoveryAttempt, setRecoveryAttempt] = createSignal(0)
  const [recoveryResult, setRecoveryResult] = createSignal<{
    directory: string
    id: string
    version: number
    attempt: number
    success: boolean
  }>()
  const [outputRecovery, setOutputRecovery] = createSignal<{
    request: NonNullable<ReturnType<typeof recoveryResult>>
    success: boolean
  }>()
  const recoveryState = createMemo(() => {
    if (!params.id) return
    const connection = globalSDK.event.connection()
    if (connection === "reconnecting") return "reconnecting"
    const version = globalSDK.event.reconnectVersion()
    if (connection !== "online" || version === 0) return
    const result = recoveryResult()
    if (
      result?.id !== params.id ||
      result.directory !== sdk.directory ||
      result.version !== version ||
      result.attempt !== recoveryAttempt()
    )
      return "reconciling"
    if (!result.success) return "failed"
    if (sync.data.session_working(result.id)) return
    const output = outputRecovery()
    if (output?.request !== result) return "restoring"
    if (!output.success) return "outputFailed"
  })

  createEffect(
    on(
      () =>
        [
          sdk.directory,
          params.id,
          globalSDK.event.connection(),
          globalSDK.event.reconnectVersion(),
          recoveryAttempt(),
        ] as const,
      ([directory, id, connection, version, attempt]) => {
        if (!id || connection !== "online" || version === 0) return
        const controller = new AbortController()
        onCleanup(() => controller.abort())
        const current = () =>
          !controller.signal.aborted &&
          sdk.directory === directory &&
          params.id === id &&
          globalSDK.event.connection() === "online" &&
          globalSDK.event.reconnectVersion() === version
        const [, setChild] = globalSync.child(directory, { bootstrap: false })
        const guard = captureSessionStatusSnapshot(setChild)
        onCleanup(guard.dispose)
        void sdk.client.session
          .status(undefined, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) })
          .then((response) => {
            if (!current()) return
            if (!guard.changed(id) && !response.data) throw new Error("Missing session status snapshot")
            if (!guard.changed(id)) setChild("session_status", id, response.data?.[id] ?? { type: "idle" })
            setRecoveryResult({ directory, id, version, attempt, success: true })
          })
          .catch(() => {
            if (current()) setRecoveryResult({ directory, id, version, attempt, success: guard.changed(id) })
          })
          .finally(guard.dispose)
      },
    ),
  )

  createEffect(
    on(
      () =>
        [
          recoveryResult(),
          recoveryAttempt(),
          sdk.directory,
          params.id,
          globalSDK.event.connection(),
          globalSDK.event.reconnectVersion(),
          sync.data.session_working(params.id ?? ""),
        ] as const,
      ([request, attempt, directory, id, connection, version, working]) => {
        if (
          !request?.success ||
          request.attempt !== attempt ||
          request.directory !== directory ||
          request.id !== id ||
          request.version !== version ||
          connection !== "online" ||
          working ||
          outputRecovery()?.request === request
        )
          return
        const controller = new AbortController()
        onCleanup(() => controller.abort())
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)])
        void sync.session
          .recoverOutput(request.id, signal)
          .then(
            async (success) => success || (!signal.aborted && (await sync.session.recoverOutput(request.id, signal))),
          )
          .catch(() => false)
          .then((success) => {
            if (!controller.signal.aborted) setOutputRecovery({ request, success })
          })
      },
    ),
  )

  const hasScrollGesture = () => Date.now() - lastGesture < scrollGestureWindowMs

  createResource(
    () => [sdk.directory, params.id] as const,
    ([directory, id]) => {
      if (refreshFrame !== undefined) cancelAnimationFrame(refreshFrame)
      if (refreshTimer !== undefined) window.clearTimeout(refreshTimer)
      refreshFrame = undefined
      refreshTimer = undefined
      if (!id) return

      const cached = untrack(() => sync.data.message[id] !== undefined)
      const stale = !cached
        ? false
        : (() => {
            const info = getSessionPrefetch(directory, id)
            if (!info) return true
            return Date.now() - info.at > SESSION_PREFETCH_TTL
          })()

      refreshFrame = requestAnimationFrame(() => {
        refreshFrame = undefined
        refreshTimer = window.setTimeout(() => {
          refreshTimer = undefined
          if (params.id !== id) return
          untrack(() => {
            if (stale) void sync.session.sync(id, { force: true })
          })
        }, 0)
      })

      return sync.session.sync(id)
    },
  )

  // The first snapshot can already be busy or awaiting approval. Do not wait for a status change.
  createEffect(
    on(
      () => {
        const id = params.id
        return [
          sdk.directory,
          id,
          id ? (sync.data.session_status[id]?.type ?? "idle") : "idle",
          id ? composer.blocked() : false,
        ] as const
      },
      ([dir, id, status, blocked]) => {
        if (todoFrame !== undefined) cancelAnimationFrame(todoFrame)
        if (todoTimer !== undefined) window.clearTimeout(todoTimer)
        todoFrame = undefined
        todoTimer = undefined
        if (!id) return
        if (status === "idle" && !blocked) return
        const cached = untrack(() => sync.data.todo[id] !== undefined || globalSync.data.session_todo[id] !== undefined)

        todoFrame = requestAnimationFrame(() => {
          todoFrame = undefined
          todoTimer = window.setTimeout(() => {
            todoTimer = undefined
            if (sdk.directory !== dir || params.id !== id) return
            untrack(() => {
              void sync.session.todo(id, cached ? { force: true } : undefined)
            })
          }, 0)
        })
      },
    ),
  )

  createEffect(
    on(
      () => visibleUserMessages().at(-1)?.id,
      (lastId, prevLastId) => {
        if (lastId && prevLastId && lastId > prevLastId) {
          setStore("messageId", undefined)
        }
      },
      { defer: true },
    ),
  )

  /**
   * 实时跟随写盘（设置 → 通用 → 实时跟随文件写入）。
   *
   * 会话运行中，模型每写一个文件就把右栏切到该文件的预览：内容按打字机节奏长出来
   * （live-write 打点 + file-tabs 的 createPacedContent），这一轮结束由下面的
   * idle effect 统一收尾。用户一碰面板就接管（见 live-follow 的注释），
   * 自动逻辑不再抢焦点、也不会替用户收面板。
   *
   * 切换目标做 250ms 合并：模型常常连写十几个文件，逐个切标签会闪成走马灯；
   * 合并后只跟最后落盘的那个，观感是"跟着最新产物走"。
   */
  let followTimer: ReturnType<typeof setTimeout> | undefined
  let followPending: { tab: string; path: string; token: number } | undefined
  let followToken = 0
  const cancelFollow = () => {
    followToken++
    if (followTimer) clearTimeout(followTimer)
    followTimer = undefined
    followPending = undefined
  }
  /**
   * 结束跟随窗口并把它顺手改过的布局还回去（收掉自动打开的标签/面板、展开左栏）。
   * 状态机是纯函数，边界（用户接管、面板原本开着）都在 live-follow 里判好。
   */
  const finishFollow = (options?: { layoutOnly?: boolean }) => {
    const result = endFollow(liveFollowState())
    setLiveFollowState(result.state)
    // 页面正在卸载时只还布局：标签属于即将销毁的会话，这时再去关容易和
    // 下一个任务的标签交接（handoff）打架。
    if (!options?.layoutOnly) {
      for (const tab of result.close) tabs().close(tab)
      if (result.closePane) layout.sidePane.close()
    }
    // 左栏是工作区级的：不管是不是卸载，都得还回去。
    if (result.restoreSidebar) layout.sidebar.setExpanded(true)
  }
  const switchFollow = (tab: string) => {
    setLiveFollowState(beginFollow(liveFollowState(), layout.sidePane.opened()))
    // Editable deliverables stay open after the turn, including multi-file Office tasks.
    if (isOfficePreviewPath(file.pathFromTab(tab))) {
      const state = liveFollowState()
      if (state.hijacked) return
      setLiveFollowState({ ...state, wasOpen: true })
      void tabs().open(tab)
      tabs().setActive(tab)
      layout.sidePane.add("office")
      return
    }
    const step = followTab(liveFollowState(), tab)
    setLiveFollowState(step.state)
    if (step.state.hijacked) return
    // 右栏一开，左边再挂着任务栏，聊天区就只剩中间一条缝了。跟随期间先把左栏收起来
    // （只收一次，用户自己拉回来就不再动），这一轮结束后再还回去。
    const side = takeSidebar(liveFollowState(), isDesktop() && layout.sidebar.expanded())
    setLiveFollowState(side.state)
    if (side.collapse) layout.sidebar.setExpanded(false)
    void tabs().open(tab)
    tabs().setActive(tab)
    layout.sidePane.add("preview")
    // 上一个自动标签在这一刻才关：先切走再关，避免中途把用户眼前的内容清空。
    for (const stale of step.close) tabs().close(stale)
  }
  const followWrite = (normalized: string) => {
    if (layout.chatFocus() || !settings.general.liveFileFollow()) return
    const owner = panelOwner()
    const token = ++followToken
    followPending = { tab: file.tab(normalized), path: normalized, token }
    if (followTimer) clearTimeout(followTimer)
    followTimer = setTimeout(() => {
      followTimer = undefined
      const target = followPending
      if (!target || target.token !== followToken) return
      if (layout.chatFocus()) return
      if (owner !== panelOwner() || !owner || !sync.data.session_working(owner)) return
      // 先读一次盘内容再决定是否打开：空文件、缺失文件或没有可视化预览的二进制
      // 打开也只是空白/占位标签，不该打断用户当前看的内容。
      void untrack(() => file.load(target.path, { force: true, background: true })).then(() => {
        if (target.token !== followToken || owner !== panelOwner()) return
        followPending = undefined
        if (layout.chatFocus()) return
        if (!sync.data.session_working(owner)) return
        const state = untrack(() => file.get(target.path))
        if (state?.error || !hasFollowableContent(target.path, state?.content)) return
        // 面板真正打开时**再打一次**跟写标记：从写盘事件到预览挂载之间还隔着
        // 跟随防抖、面板动画与文件读取，只在 watcher 那一刻打点的话，窗口容易
        // 在预览挂载前就过期 —— 预览一挂载内容就已经是全文，打字机永远不会开始。
        markLiveWrite(target.path)
        switchFollow(target.tab)
      })
    }, 250)
  }

  createEffect(
    on(
      sessionKey,
      () => {
        setStore("messageId", undefined)
        setStore("changes", "git")
        setUi("pendingMessage", undefined)
      },
      { defer: true },
    ),
  )

  // Only the route page owns the shared panel, including when a split chat has focus.
  if (!props.embedded) {
    createEffect(
      on([panelOwner, sessionKey], ([id, key], prev) => {
        const previous = prev?.[0]
        if (!previous || (id === previous && key === prev?.[1])) return
        setStore({ reviewSessionID: undefined, reviewMessageID: undefined })
        cancelFollow()
        finishFollow({ layoutOnly: true })
        const keys = [sessionKey(), `${params.dir}/${previous}`]
        if (id) keys.push(`${params.dir}/${id}`)
        layout.sidePane.resetSession(keys, key === prev?.[1])
        preview.clear()
      }),
    )
    onCleanup(() => {
      cancelFollow()
      finishFollow({ layoutOnly: true })
    })
    // Watcher events are workspace-wide. Only a session's own writes may reveal its files.
    onCleanup(
      sdk.event.on("message.part.updated", (event) => {
        const part = event.properties.part
        if (part.sessionID !== panelOwner() || part.type !== "tool" || part.state.status !== "completed") return
        if (["office_document_create", "office_document_edit", "office_pptx_edit"].includes(part.tool)) return
        for (const path of collectTurnWrittenPaths([part], sdk.directory)) {
          const normalized = file.normalize(path)
          if (!normalized || !isLiveWritePath(normalized)) continue
          markLiveWrite(normalized)
          followWrite(normalized)
        }
      }),
    )
  }

  const stopVcs = sdk.event.listen((evt) => {
    if (evt.details.type !== "file.watcher.updated") return
    const props =
      typeof evt.details.properties === "object" && evt.details.properties
        ? (evt.details.properties as Record<string, unknown>)
        : undefined
    const rawPath = typeof props?.file === "string" ? props.file : undefined
    if (!rawPath) return
    const normalized = untrack(() => file.normalize(rawPath))
    if (!normalized || normalized.startsWith(".git/")) return
    refreshVcs()
    if (props?.event === "unlink" && followPending?.path === normalized) cancelFollow()
  })
  onCleanup(stopVcs)

  createEffect(
    on(
      () => params.dir,
      (dir) => {
        if (!dir) return
        setStore("newSessionWorktree", "main")
      },
      { defer: true },
    ),
  )

  const selectionPreview = (path: string, selection: FileSelection) => {
    const content = file.get(path)?.content?.content
    if (!content) return undefined
    return previewSelectedLines(content, { start: selection.startLine, end: selection.endLine })
  }

  const addCommentToContext = (input: {
    file: string
    selection: SelectedLineRange
    comment: string
    preview?: string
    origin?: "review" | "file"
  }) => {
    const selection = selectionFromLines(input.selection)
    const preview = input.preview ?? selectionPreview(input.file, selection)
    const saved = comments.add({
      file: input.file,
      selection: input.selection,
      comment: input.comment,
    })
    prompt.context.add({
      type: "file",
      path: input.file,
      selection,
      comment: input.comment,
      commentID: saved.id,
      commentOrigin: input.origin,
      preview,
    })
  }

  const updateCommentInContext = (input: {
    id: string
    file: string
    selection: SelectedLineRange
    comment: string
    preview?: string
  }) => {
    comments.update(input.file, input.id, input.comment)
    prompt.context.updateComment(input.file, input.id, {
      comment: input.comment,
      ...(input.preview ? { preview: input.preview } : {}),
    })
  }

  const removeCommentFromContext = (input: { id: string; file: string }) => {
    comments.remove(input.file, input.id)
    prompt.context.removeComment(input.file, input.id)
  }

  const reviewCommentActions = createMemo(() => ({
    moreLabel: language.t("common.moreOptions"),
    editLabel: language.t("common.edit"),
    deleteLabel: language.t("common.delete"),
    saveLabel: language.t("common.save"),
  }))

  const isEditableTarget = (target: EventTarget | null | undefined) => {
    if (!(target instanceof HTMLElement)) return false
    return /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(target.tagName) || target.isContentEditable
  }

  const deepActiveElement = () => {
    let current: Element | null = document.activeElement
    while (current instanceof HTMLElement && current.shadowRoot?.activeElement) {
      current = current.shadowRoot.activeElement
    }
    return current instanceof HTMLElement ? current : undefined
  }

  const handleKeyDown = (event: KeyboardEvent) => {
    if (!ownsChatFocus()) return
    const path = event.composedPath()
    const target = path.find((item): item is HTMLElement => item instanceof HTMLElement)
    if (isEditableTarget(target)) return
    const activeElement = deepActiveElement()

    const protectedTarget = path.some(
      (item) => item instanceof HTMLElement && item.closest("[data-prevent-autofocus]") !== null,
    )
    if (protectedTarget) return

    if (activeElement) {
      const isProtected = activeElement.closest("[data-prevent-autofocus]")
      const isInput = isEditableTarget(activeElement)
      if (isProtected || isInput) return
    }
    if (dialog.active) return

    if (activeElement === inputRef) {
      if (event.key === "Escape") inputRef?.blur()
      return
    }

    // Prefer the open terminal over the composer when it can take focus
    if (!layout.chatFocus() && (view().terminal.opened() || paneShowsTerminal())) {
      const id = terminal.active()
      if (id && shouldFocusTerminalOnKeyDown(event) && focusTerminalById(id)) return
    }

    // Only treat explicit scroll keys as potential "user scroll" gestures.
    if (event.key === "PageUp" || event.key === "PageDown" || event.key === "Home" || event.key === "End") {
      markScrollGesture()
      return
    }

    if (event.key.length === 1 && event.key !== "Unidentified" && !(event.ctrlKey || event.metaKey)) {
      if (composer.blocked() || isChildSession()) return
      inputRef?.focus()
    }
  }

  createEffect(() => {
    const list = changesOptions()
    if (list.includes(store.changes)) return
    const next = list[0]
    if (!next) return
    setStore("changes", next)
  })

  createEffect(
    on(
      () => settings.general.liveFileFollow(),
      (next, prev) => {
        // 运行中把开关关掉，意图是"现在就停"：不等这一轮结束，立刻收掉
        // 跟随自己打开的标签/面板。空闲时状态是 IDLE，这一步自然是空操作。
        if (props.embedded || next || prev === undefined) return
        cancelFollow()
        finishFollow()
      },
    ),
  )

  createEffect(
    on(
      () => sync.data.session_status[panelOwner() ?? ""]?.type,
      (next, prev) => {
        if (props.embedded || next !== "idle" || prev === undefined || prev === "idle") return
        refreshVcs()
        // 这一轮结束：收掉跟随期间自动打开的标签；面板是跟随替用户开的才收起
        // （用户自己开着的一律不动，见 live-follow 的三条边界）。
        // 还要取消尚未落地的合并任务：否则它会在 idle 之后打开一个没人收的标签。
        cancelFollow()
        finishFollow()
      },
    ),
  )

  const [tree, setTree] = createStore({
    reviewScroll: undefined as HTMLDivElement | undefined,
    pendingDiff: undefined as string | undefined,
    activeDiff: undefined as string | undefined,
  })

  createEffect(
    on(
      sessionKey,
      () => {
        setTree({
          reviewScroll: undefined,
          pendingDiff: undefined,
          activeDiff: undefined,
        })
      },
      { defer: true },
    ),
  )

  const focusInput = () => {
    if (isChildSession()) return
    inputRef?.focus()
  }

  // 统一回滚入口的两个触发点（左侧轮次导航条 / 命令面板选轮次对话框）都走这里：
  // 选一个轮次 = 回到那条提问发出之前，后面回复与文件改动由 revert 预览后让用户确认。
  const revertToTurn = (messageID: string) => {
    const sessionID = params.id
    if (!sessionID) return
    void revert({ sessionID, messageID })
  }

  const [reading, setReading] = createSignal<{
    id: string
    message?: string
    row?: string
    top: number
    offset: number
    bottom: boolean
  }>()
  let restoreFrame = 0
  let cancelReadingRestore: (() => void) | undefined
  createEffect(
    on(
      () => params.id,
      () => {
        cancelReadingRestore?.()
        setReading(undefined)
      },
    ),
  )
  onCleanup(() => cancelReadingRestore?.())
  const readingPosition = (id: string) => {
    const root = scroller
    if (!root) return
    const top = root.getBoundingClientRect().top
    const center = top + root.clientHeight / 2
    const row = Array.from(root.querySelectorAll<HTMLElement>("[data-message-id]")).find(
      (node) => node.getBoundingClientRect().bottom >= center,
    )
    return {
      id,
      message: row?.dataset.messageId,
      row: row?.dataset.timelineRow,
      top: root.scrollTop,
      offset: row ? row.getBoundingClientRect().top - top : root.scrollTop,
      bottom: root.scrollHeight - root.clientHeight - root.scrollTop < 4,
    }
  }
  const returnToReading = () => {
    const prior = reading()
    const root = scroller
    if (!root || !prior || params.id !== prior.id) return
    clearSearchHighlight?.()
    setReading(undefined)
    if (prior.bottom) return resumeScroll()
    const message = visibleUserMessages().find((item) => item.id === prior.message)
    if (!message) {
      root.scrollTop = prior.top
      return
    }
    autoScroll.pause()
    scrollToMessage(message, "auto")
    // Virtual rows are measured over multiple frames after loading an older page.
    // Stop adjusting immediately when the reader takes over.
    const cancel = () => {
      cancelAnimationFrame(restoreFrame)
      root.removeEventListener("wheel", cancel)
      root.removeEventListener("pointerdown", cancel)
      root.removeEventListener("keydown", cancel)
      cancelReadingRestore = undefined
    }
    cancelReadingRestore = cancel
    root.addEventListener("wheel", cancel, { passive: true })
    root.addEventListener("pointerdown", cancel)
    root.addEventListener("keydown", cancel)
    const selector =
      '[data-message-id="' + CSS.escape(message.id) + '"][data-timeline-row="' + CSS.escape(prior.row ?? "") + '"]'
    let stable = 0
    const restore = (left: number) => {
      if (params.id !== prior.id || !left) return cancel()
      const viewport = scroller ?? root
      const row = viewport.querySelector<HTMLElement>(selector)
      if (row) {
        const delta = row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - prior.offset
        if (Math.abs(delta) > 1) {
          viewport.scrollTop += delta
          stable = 0
        } else if (++stable === 8) return cancel()
      } else if (left % 6 === 0) revealMessage(message.id)
      restoreFrame = requestAnimationFrame(() => restore(left - 1))
    }
    restoreFrame = requestAnimationFrame(() => restore(36))
  }
  let clearSearchHighlight: (() => void) | undefined
  onCleanup(() => clearSearchHighlight?.())
  const findConversation = () => {
    const id = params.id
    const saved = savedTurns()
    if (!id || !saved) return
    cancelReadingRestore?.()
    const prior = readingPosition(id)
    dialog.show(() => (
      <ConversationSearch
        id={id}
        savedTurns={saved}
        messages={visibleUserMessages()}
        more={historyMore()}
        loading={historyLoading()}
        jump={(message, query, occurrence) => {
          if (params.id !== id) return
          setReading(prior)
          clearSearchHighlight?.()
          autoScroll.pause()
          scrollToMessage(message, "auto")
          if (query && scroller) clearSearchHighlight = revealConversationMatch(scroller, message.id, query, occurrence)
        }}
      />
    ))
  }

  useSessionCommands({
    findConversation,
    registrationKey: props.embedded ? `session.embedded.${params.id}` : "session",
    isFocused: ownsChatFocus,
    navigateMessageByOffset,
    setActiveMessage,
    focusInput,
    review: reviewTab,
    revertToMessage: revertToTurn,
  })

  const openReviewFile = createOpenReviewFile({
    tabForPath: file.tab,
    openTab: (tab) => {
      const target = file.pathFromTab(tab)
      batch(() => {
        hijackLiveFollow()
        if (target) requestPreviewOpenMode(sdk.directory, target, "diff")
        void tabs().open(tab)
        layout.sidePane.add(target && isOfficePreviewPath(target) ? "office" : "preview")
      })
    },
    setActive: tabs().setActive,
    loadFile: file.load,
  })

  const changesTitle = () => {
    if (!canReview()) {
      return null
    }

    const label = (option: ChangeMode) => {
      if (option === "git") return language.t("ui.sessionReview.title.git")
      if (option === "branch") return language.t("ui.sessionReview.title.branch")
      return language.t("ui.sessionReview.title.lastTurn")
    }

    return (
      <Select
        options={changesOptions()}
        current={store.changes}
        label={label}
        onSelect={(option) => option && setStore("changes", option)}
        variant="ghost"
        size="small"
        valueClass="text-14-medium"
      />
    )
  }

  const empty = (text: string) => (
    <div data-slot="review-empty">
      <div data-slot="review-empty-art" aria-hidden="true">
        <svg width="72" height="54" viewBox="0 0 72 54" fill="none" stroke="currentColor" stroke-linecap="round">
          <rect x="4.5" y="5.5" width="63" height="43" rx="6" fill="var(--background)" stroke-opacity=".46" />
          <path d="M5 15.5H67M36 16V48" opacity=".3" />
          <path d="M11 11H14M18 11H21M12 23H28M12 39H23M44 23H60M44 39H55" stroke-width="2" opacity=".6" />
          <path d="M11 31H15M20 31H28" stroke="var(--diff-removed)" stroke-width="2" />
          <path d="M43 31H49M46 28V34M54 31H61" stroke="var(--diff-added)" stroke-width="2" />
        </svg>
      </div>
      <div>{text}</div>
      <Show when={store.changes === "turn" && changesOptions().includes("git")}>
        <Button size="small" variant="ghost" icon="branch" onClick={() => setStore("changes", "git")}>
          {language.t("ui.sessionReview.title.git")}
        </Button>
      </Show>
    </div>
  )

  const createGit = (input: { emptyClass: string }) => (
    <div class={input.emptyClass}>
      <div class="flex flex-col gap-3">
        <div class="text-14-medium text-foreground">{language.t("session.review.noVcs.createGit.title")}</div>
        <div class="text-14-regular text-foreground max-w-md" style={{ "line-height": "var(--line-height-normal)" }}>
          {language.t("session.review.noVcs.createGit.description")}
        </div>
      </div>
      <Button size="large" disabled={gitMutation.isPending} onClick={initGit}>
        {gitMutation.isPending
          ? language.t("session.review.noVcs.createGit.actionLoading")
          : language.t("session.review.noVcs.createGit.action")}
      </Button>
    </div>
  )

  const reviewEmptyText = createMemo(() => {
    if (store.changes === "git") return language.t("session.review.noUncommittedChanges")
    if (store.changes === "branch") return language.t("session.review.noBranchChanges")
    return language.t("session.review.noChanges")
  })

  const reviewEmpty = (input: { loadingClass: string; emptyClass: string }) => {
    if (store.changes === "git" || store.changes === "branch") {
      if (!reviewReady()) {
        return (
          <div role="status" data-slot="review-loading" class={input.loadingClass}>
            {language.t("session.review.loadingChanges")}
          </div>
        )
      }
      return empty(reviewEmptyText())
    }

    if (store.changes === "turn") {
      if (nogit()) return createGit(input)
      return empty(reviewEmptyText())
    }

    return (
      <div class={input.emptyClass}>
        <div class="text-14-regular text-foreground-subtle max-w-56">{reviewEmptyText()}</div>
      </div>
    )
  }

  const reviewContent = (input: {
    diffStyle: DiffStyle
    onDiffStyleChange?: (style: DiffStyle) => void
    classes?: SessionReviewTabProps["classes"]
    loadingClass: string
    emptyClass: string
  }) => (
    <Show when={!store.deferRender}>
      <SessionReviewTab
        reviewScope={JSON.stringify([sdk.directory, params.id, store.changes])}
        title={changesTitle()}
        empty={reviewEmpty(input)}
        diffs={reviewDiffs}
        view={view}
        diffStyle={input.diffStyle}
        onDiffStyleChange={input.onDiffStyleChange}
        onScrollRef={(el) => setTree("reviewScroll", el)}
        focusedFile={tree.activeDiff}
        onLineComment={(comment) => addCommentToContext({ ...comment, origin: "review" })}
        onLineCommentUpdate={updateCommentInContext}
        onLineCommentDelete={removeCommentFromContext}
        lineCommentActions={reviewCommentActions()}
        commentMentions={{
          items: file.searchFilesAndDirectories,
        }}
        comments={comments.all()}
        focusedComment={comments.focus()}
        onFocusedCommentChange={comments.setFocus}
        onViewFile={openReviewFile}
        classes={input.classes}
      />
    </Show>
  )

  const reviewPanel = () => (
    <div class="flex flex-col h-full overflow-hidden bg-panel contain-strict">
      <div class="relative pt-2 flex-1 min-h-0 overflow-hidden">
        {reviewContent({
          diffStyle: layout.review.diffStyle(),
          onDiffStyleChange: layout.review.setDiffStyle,
          loadingClass: "px-6 py-4 text-foreground-subtle",
          emptyClass: "h-full pb-64 -mt-4 flex flex-col items-center justify-center text-center gap-6",
        })}
      </div>
    </div>
  )

  const reviewDiffId = (path: string) => {
    const sum = checksum(path)
    if (!sum) return
    return `session-review-diff-${sum}`
  }

  const reviewDiffTop = (path: string) => {
    const root = tree.reviewScroll
    if (!root) return

    const id = reviewDiffId(path)
    if (!id) return

    const el = document.getElementById(id)
    if (!(el instanceof HTMLElement)) return
    if (!root.contains(el)) return

    const a = el.getBoundingClientRect()
    const b = root.getBoundingClientRect()
    return a.top - b.top + root.scrollTop
  }

  const scrollToReviewDiff = (path: string) => {
    const root = tree.reviewScroll
    if (!root) return false

    const top = reviewDiffTop(path)
    if (top === undefined) return false

    view().setScroll("review", { x: root.scrollLeft, y: top })
    root.scrollTo({ top, behavior: "auto" })
    return true
  }

  const focusReviewDiff = (path: string) => {
    openReviewPanel()
    view().review.openPath(path)
    setTree({ activeDiff: path, pendingDiff: path })
  }

  createEffect(() => {
    const pending = tree.pendingDiff
    if (!pending) return
    if (!tree.reviewScroll) return
    if (!reviewReady()) return

    const attempt = (count: number) => {
      if (tree.pendingDiff !== pending) return
      if (count > 60) {
        setTree("pendingDiff", undefined)
        return
      }

      const root = tree.reviewScroll
      if (!root) {
        requestAnimationFrame(() => attempt(count + 1))
        return
      }

      if (!scrollToReviewDiff(pending)) {
        requestAnimationFrame(() => attempt(count + 1))
        return
      }

      const top = reviewDiffTop(pending)
      if (top === undefined) {
        requestAnimationFrame(() => attempt(count + 1))
        return
      }

      if (Math.abs(root.scrollTop - top) <= 1) {
        setTree("pendingDiff", undefined)
        return
      }

      requestAnimationFrame(() => attempt(count + 1))
    }

    requestAnimationFrame(() => attempt(0))
  })

  createEffect(() => {
    const id = params.id
    if (!id) return

    if (!wantsReview()) return
    if (sync.data.session_diff[id] !== undefined) return
    if (sync.status === "loading") return

    void sync.session.diff(id)
  })

  createEffect(
    on(
      () => [sessionKey(), wantsReview()] as const,
      ([key, wants]) => {
        if (diffFrame !== undefined) cancelAnimationFrame(diffFrame)
        if (diffTimer !== undefined) window.clearTimeout(diffTimer)
        diffFrame = undefined
        diffTimer = undefined
        if (!wants) return

        const id = params.id
        if (!id) return
        if (!untrack(() => sync.data.session_diff[id] !== undefined)) return

        diffFrame = requestAnimationFrame(() => {
          diffFrame = undefined
          diffTimer = window.setTimeout(() => {
            diffTimer = undefined
            if (sessionKey() !== key) return
            void sync.session.diff(id, { force: true })
          }, 0)
        })
      },
      { defer: true },
    ),
  )

  createEffect(
    on(
      () => sdk.directory,
      () => {
        const tab = activeFileTab()
        if (!tab) return
        const path = file.pathFromTab(tab)
        if (!path) return
        void file.load(path, { force: true })
      },
      { defer: true },
    ),
  )

  const autoScroll = createAutoScroll({
    working: () => true,
    // Virtua adjusts offsets when it measures rows above the viewport.
    overflowAnchor: "none",
    resizeHandledExternally: true,
  })

  let fillFrame: number | undefined

  const scrollStateMeasurement = createFrameCoalescer<HTMLDivElement>((target) => {
    const next = measureSessionScroll(target, scroller, !autoScroll.userScrolled(), autoScroll.geometry())
    if (!next) return
    if (ui.scroll.overflow === next.overflow && ui.scroll.bottom === next.bottom && ui.scroll.jump === next.jump) return
    setUi("scroll", next)
  })

  const scheduleScrollState = (el: HTMLDivElement) => {
    if (el !== scroller) return
    // While following the active reply, the bottom state is known without layout reads.
    if (!autoScroll.userScrolled()) {
      scrollStateMeasurement.cancel()
      if (!ui.scroll.bottom || ui.scroll.jump) setUi("scroll", { bottom: true, jump: false })
      return
    }
    scrollStateMeasurement.push(el)
  }

  const resumeScroll = () => {
    setStore("messageId", undefined)
    autoScroll.forceScrollToBottom()
    clearMessageHash()

    const el = scroller
    if (el) scheduleScrollState(el)
  }

  // When the user returns to the bottom, treat the active message as "latest".
  createEffect(
    on(
      autoScroll.userScrolled,
      (scrolled) => {
        if (scrolled) return
        if (scroller) scheduleScrollState(scroller)
        setStore("messageId", undefined)
        clearMessageHash()
      },
      { defer: true },
    ),
  )

  let fill = () => {}

  const setScrollRef = (el: HTMLDivElement | undefined) => {
    if (scroller !== el) scrollStateMeasurement.cancel()
    scroller = el
    setScrollerEl(el)
    autoScroll.scrollRef(el)
    if (!el) return
    scheduleScrollState(el)
    fill()
  }

  const markUserScroll = () => {
    scrollMark += 1
  }

  createResizeObserver(
    () => content,
    () => {
      const el = scroller
      if (el) scheduleScrollState(el)
      fill()
    },
  )

  const historyLoader = createSessionHistoryLoader({
    sessionID: () => params.id,
    loaded: () => messages().length,
    visibleUserMessages,
    historyMore,
    historyLoading,
    loadMore: (sessionID) => sync.session.history.loadMore(sessionID),
    userScrolled: autoScroll.userScrolled,
  })

  fill = () => {
    if (fillFrame !== undefined) return

    fillFrame = requestAnimationFrame(() => {
      fillFrame = undefined

      if (!params.id || !messagesReady()) return
      if (autoScroll.userScrolled() || historyLoading()) return

      const el = scroller
      if (!el) return
      if (el.scrollHeight > el.clientHeight + 1) return
      if (!historyMore()) return

      void historyLoader.loadAndReveal()
    })
  }

  createEffect(
    on(
      () =>
        [
          params.id,
          messagesReady(),
          historyMore(),
          historyLoading(),
          autoScroll.userScrolled(),
          visibleUserMessages().length,
        ] as const,
      ([id, ready, more, loading, scrolled]) => {
        if (!id || !ready || loading || scrolled) return
        if (!more) return
        fill()
      },
      { defer: true },
    ),
  )

  const draft = (id: string) =>
    extractPromptFromParts(sync.data.part[id] ?? [], {
      directory: sdk.directory,
      attachmentName: language.t("common.attachment"),
    })

  const line = (id: string) => {
    const text = draft(id)
      .map((part) => (part.type === "image" ? `[image:${part.filename}]` : part.content))
      .join("")
      .replace(/\s+/g, " ")
      .trim()
    if (text) return text
    return `[${language.t("common.attachment")}]`
  }

  const fail = (err: unknown) => {
    showToast({
      variant: "error",
      title: language.t("common.requestFailed"),
      description: formatServerError(err, language.t),
    })
  }

  const merge = (next: NonNullable<ReturnType<typeof info>>) =>
    sync.set("session", (list) => {
      const idx = list.findIndex((item) => item.id === next.id)
      if (idx < 0) return list
      const out = list.slice()
      out[idx] = next
      return out
    })

  const roll = (sessionID: string, next: NonNullable<ReturnType<typeof info>>["revert"]) =>
    sync.set("session", (list) => {
      const idx = list.findIndex((item) => item.id === sessionID)
      if (idx < 0) return list
      const out = list.slice()
      out[idx] = { ...out[idx], revert: next }
      return out
    })

  const busy = (sessionID: string) => sync.data.session_working(sessionID)

  const queuedFollowups = createMemo(() => {
    const id = params.id
    if (!id) return emptyFollowups
    return followup.items[id] ?? emptyFollowups
  })

  const editingFollowup = createMemo(() => {
    const id = params.id
    if (!id) return
    return followup.edit[id]
  })

  const followupMutation = useMutation(() => ({
    mutationFn: async (input: { sessionID: string; id: string; manual?: boolean }) => {
      const item = (followup.items[input.sessionID] ?? []).find((entry) => entry.id === input.id)
      if (!item) return

      setFollowup("failed", input.sessionID, undefined)
      const ok = await dispatchFollowup({
        sessionID: input.sessionID,
        id: input.id,
        storage: localStorage,
        locks: navigator.locks,
        allocate: () => Identifier.ascending("message"),
        received: async (messageID) => {
          const result = await sdk.client.session.message(
            { sessionID: input.sessionID, messageID, directory: item.sessionDirectory },
            { throwOnError: false, signal: AbortSignal.timeout(10_000) },
          )
          const info = result.data?.info
          return info?.role === "user" && info.sessionID === input.sessionID && info.id === messageID
        },
        send: async (messageID) => {
          if (input.manual && busy(input.sessionID)) await halt(input.sessionID)
          return sendFollowupDraft({
            client: sdk.client,
            sdk,
            sync,
            globalSync,
            draft: item,
            messageID,
            optimisticBusy: item.sessionDirectory === sdk.directory,
          })
        },
      })
      if (!ok) {
        setFollowup("failed", input.sessionID, input.id)
        fail(new Error(language.t("session.followupDock.uncertain")))
        return
      }

      if (input.manual) setFollowup("paused", input.sessionID, undefined)
      setFollowup("items", input.sessionID, (items) => (items ?? []).filter((entry) => entry.id !== input.id))
      if (input.manual) resumeScroll()
    },
  }))

  const [sendingBySession, setSendingBySession] = createStore<Record<string, string | undefined>>({})
  const followupBusy = (sessionID: string) => !!sendingBySession[sessionID]

  const sendingFollowup = createMemo(() => {
    const id = params.id
    if (!id) return
    if (!followupBusy(id)) return
    return sendingBySession[id]
  })

  /**
   * 运行中的提交是**排队**还是**立即引导**。
   *
   * 返回 true 时输入走排队（进 followup dock，等这一轮结束再发）；
   * 返回 false 时走 `promptAsync` 立即投递 —— 服务端的 `runLoop` 每轮都会重读会话消息，
   * 而退出条件是「最后一条 assistant 晚于最后一条 user」，所以新追加的 user 消息
   * 会让循环**继续**并把这条消息喂给模型，即"在下一个安全边界生效、不中断当前运行"
   * （即 steer 语义）。服务端的 `ensureRunning` 会让第二次 prompt **并入**
   * 正在跑的那个 loop，不会起第二个循环。
   *
   * 权限/提问挂起时（`blocked`）不算运行中：那时输入框本身不渲染，
   * 由 permission / question dock 接管。
   */
  const followupLive = createMemo(() => {
    const id = params.id
    if (!id) return false
    return busy(id) && !composer.blocked() && !isChildSession()
  })

  /** 运行中的提交是否走排队。判定抽成纯函数，见 session-followup.ts（有单测）。 */
  const queueEnabled = createMemo(() =>
    shouldQueueFollowup({ mode: settings.general.followup(), live: followupLive() }),
  )

  const followupText = (item: FollowupDraft) => {
    const text = item.prompt
      .map((part) => {
        if (part.type === "image") return `[image:${part.filename}]`
        if (part.type === "file") return `[file:${part.path}]`
        if (part.type === "agent") return `@${part.name}`
        return part.content
      })
      .join("")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => !!line)

    if (text) return text
    return `[${language.t("common.attachment")}]`
  }

  const queueFollowup = (draft: FollowupDraft) => {
    setFollowup("items", draft.sessionID, (items) => [
      ...(items ?? []),
      { id: Identifier.ascending("message"), ...draft },
    ])
    setFollowup("failed", draft.sessionID, undefined)
    setFollowup("paused", draft.sessionID, undefined)
  }

  const followupDock = createMemo(() => queuedFollowups().map((item) => ({ id: item.id, text: followupText(item) })))

  const sendFollowup = (sessionID: string, id: string, opts?: { manual?: boolean }) => {
    if (sync.session.get(sessionID)?.parentID) return Promise.resolve()
    const item = (followup.items[sessionID] ?? []).find((entry) => entry.id === id)
    if (!item) return Promise.resolve()
    if (followupBusy(sessionID)) return Promise.resolve()

    setSendingBySession(sessionID, id)
    return followupMutation
      .mutateAsync({ sessionID, id, manual: opts?.manual })
      .catch((error) => {
        setFollowup("failed", sessionID, id)
        fail(error)
      })
      .finally(() => setSendingBySession(sessionID, undefined))
  }

  const editFollowup = (id: string) => {
    const sessionID = params.id
    if (!sessionID) return
    if (followupBusy(sessionID)) return

    const item = queuedFollowups().find((entry) => entry.id === id)
    if (!item) return

    setFollowup("items", sessionID, (items) => (items ?? []).filter((entry) => entry.id !== id))
    setFollowup("failed", sessionID, (value) => (value === id ? undefined : value))
    setFollowup("edit", sessionID, {
      id: item.id,
      prompt: item.prompt,
      context: item.context,
    })
  }

  const clearFollowupEdit = () => {
    const id = params.id
    if (!id) return
    setFollowup("edit", id, undefined)
  }

  const halt = (sessionID: string) =>
    busy(sessionID) ? sdk.client.session.abort({ sessionID }).catch(() => {}) : Promise.resolve()

  // A lost response does not establish that a destructive operation failed.
  const applyRevert = async (input: { sessionID: string; messageID: string }) => {
    if (params.id !== input.sessionID) throw new Error(language.t("dialog.revert.unavailable"))
    const result = await sdk.client.session.revert(input)
    if (!result.data) throw new Error(language.t("dialog.revert.unavailable"))
    return result
  }

  const revertMutation = useMutation(() => ({
    mutationFn: async (input: { sessionID: string; messageID: string }) => {
      const prev = prompt.current().slice()
      const last = info()?.revert
      const value = draft(input.messageID)
      batch(() => {
        roll(input.sessionID, { messageID: input.messageID })
        prompt.set(value)
      })
      await halt(input.sessionID)
        .then(() => applyRevert(input))
        .then(async (result) => {
          // 服务端 revert 是 stage→commit:提交阶段会删掉回滚点及之后的消息并清空
          // session.revert。先在本地把这段消息一并裁掉 —— 不能只靠 `message.removed`
          // 事件 + 强制 sync 收敛:事件晚到、或 force sync 撞上进行中的请求被合并时,
          // 本地会残留那条被回滚掉的提问(用户反馈"重置完提问还在聊天区")。
          // 再 sync 补齐服务端的完整列表,最后 merge session 信息。
          sync.session.dropMessages(input.sessionID, (id) => id >= input.messageID)
          await sync.session.sync(input.sessionID, { force: true })
          if (result.data) merge(result.data)
          // 回滚成功后清掉这个会话的排队追问:它们是针对被回滚掉的上下文写的,
          // 留着会在回滚点之后被自动发出,答非所问。
          setFollowup("items", input.sessionID, [])
          setFollowup("failed", input.sessionID, undefined)
          setFollowup("paused", input.sessionID, undefined)
        })
        .catch((err) => {
          batch(() => {
            roll(input.sessionID, last)
            prompt.set(prev)
          })
          fail(err)
        })
    },
  }))

  const restoreMutation = useMutation(() => ({
    mutationFn: async (id: string) => {
      const sessionID = params.id
      if (!sessionID) return

      const next = userMessages().find((item) => item.id > id)
      const prev = prompt.current().slice()
      const last = info()?.revert

      batch(() => {
        roll(sessionID, next ? { messageID: next.id } : undefined)
        if (next) {
          prompt.set(draft(next.id))
          return
        }
        prompt.reset()
      })

      const task = !next
        ? halt(sessionID).then(() => sdk.client.session.unrevert({ sessionID }))
        : halt(sessionID).then(() =>
            applyRevert({
              sessionID,
              messageID: next.id,
            }),
          )

      await task
        .then(async (result) => {
          // 同 revertMutation:先在本地把回滚点之后的消息裁掉,再 sync、merge。
          if (next) sync.session.dropMessages(sessionID, (messageID) => messageID >= next.id)
          await sync.session.sync(sessionID, { force: true })
          if (result.data) merge(result.data)
        })
        .catch((err) => {
          batch(() => {
            roll(sessionID, last)
            prompt.set(prev)
          })
          fail(err)
        })
    },
  }))

  const reverting = createMemo(() => revertMutation.isPending || restoreMutation.isPending)
  const restoring = createMemo(() => (restoreMutation.isPending ? restoreMutation.variables : undefined))

  const revert = async (input: { sessionID: string; messageID: string }) => {
    if (reverting()) return
    const directory = sdk.directory
    const latest = userMessages().at(-1)?.id
    const current = () =>
      params.id === input.sessionID && sdk.directory === directory && latest === userMessages().at(-1)?.id

    let files: NonNullable<Awaited<ReturnType<typeof sdk.client.session.revertPreview>>["data"]> = []
    try {
      const previewResult = await sdk.client.session.revertPreview({
        sessionID: input.sessionID,
        messageID: input.messageID,
      })
      if (!current()) return
      if (!Array.isArray(previewResult.data)) throw new Error(language.t("dialog.revert.unavailable"))
      files = previewResult.data
    } catch (err) {
      fail(err)
      return
    }

    // preview 里的路径有两种写法：step 快照给相对目录的，patch 记录给绝对的。
    // 统一成相对当前目录并去重，确认框里才不会出现同一个文件的两种写法、
    // 也不会把一长串 `E:\...` 直接怼给用户。
    const { affected, conflicts, unknown, blocked } = revertPreview(directory, files)

    // 确认对话框：列出这次回滚会改动哪些文件。列表为空时说明白"只有对话记录会被撤销"，
    // 而不是让用户对着一个空框点确认。
    void dialog.show(() => (
      <Dialog
        title={language.t("dialog.revert.title")}
        fit
        variant="danger"
        footer={
          <>
            <span class="mr-auto text-12-regular text-foreground-subtlest">
              <Show when={affected.size > 0}>{language.t("dialog.revert.count", { count: affected.size })}</Show>
            </span>
            <Button variant="ghost" onClick={() => dialog.close()}>
              {language.t("common.cancel")}
            </Button>
            <Button
              variant="destructive"
              disabled={blocked || !current() || reverting()}
              onClick={() => {
                if (blocked || !current() || reverting()) return
                dialog.close()
                // 用户确认后才真正执行回滚
                revertMutation.mutate({ ...input })
              }}
            >
              {language.t("dialog.revert.confirm")}
            </Button>
          </>
        }
      >
        <div class="flex flex-col gap-3 p-4">
          <Show
            when={blocked}
            fallback={<p class="text-13-regular text-foreground-subtle">{language.t("dialog.revert.description")}</p>}
          >
            <p role="alert" class="text-13-regular text-critical-base">
              {language.t(unknown ? "dialog.revert.unavailable" : "dialog.revert.conflicts")}
            </p>
          </Show>
          <div class="max-h-[300px] overflow-y-auto rounded-xl border border-border bg-surface p-1">
            <Show
              when={affected.size > 0}
              fallback={
                <div class="px-3 py-6 text-center text-12-regular text-foreground-subtle">
                  {language.t("dialog.revert.noFiles")}
                </div>
              }
            >
              <ul class="flex flex-col">
                <For each={[...affected.keys()]}>
                  {(path) => (
                    <li class="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-12-regular text-foreground">
                      <FileIcon node={{ path, type: "file" }} class="size-3.5 shrink-0" />
                      <Show when={conflicts.has(path)}>
                        <span class="shrink-0 text-critical-base">{language.t("dialog.revert.conflict")}</span>
                      </Show>
                      <span class="min-w-0 truncate font-mono" title={path}>
                        {path}
                      </span>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </div>
        </div>
      </Dialog>
    ))
  }

  const restore = (id: string) => {
    if (!params.id || reverting()) return
    return restoreMutation.mutateAsync(id)
  }

  const rolled = createMemo(() => {
    const id = revertMessageID()
    if (!id) return []
    return userMessages()
      .filter((item) => item.id >= id)
      .map((item) => ({ id: item.id, text: line(item.id) }))
  })

  const actions = { revert }

  createEffect(() => {
    const sessionID = params.id
    if (!sessionID) return

    const item = queuedFollowups()[0]
    if (!item) return
    if (followupBusy(sessionID)) return
    if (followup.failed[sessionID] === item.id) return
    if (followup.paused[sessionID]) return
    if (isChildSession()) return
    if (composer.blocked()) return
    if (busy(sessionID)) return

    void sendFollowup(sessionID, item.id)
  })

  createResizeObserver(
    () => promptDock,
    ({ height }) => {
      const next = Math.ceil(height)

      if (next === dockHeight) return

      const el = scroller
      const delta = next - dockHeight
      const stick =
        el &&
        (!autoScroll.userScrolled() ||
          (!hasScrollGesture() && el.scrollHeight - el.clientHeight - el.scrollTop < 10 + Math.max(0, delta)))

      dockHeight = next

      if (stick) autoScroll.forceScrollToBottom()

      if (el) scheduleScrollState(el)
      fill()
    },
  )

  const { clearMessageHash, scrollToMessage } = useSessionHashScroll({
    sessionKey,
    sessionID: () => params.id,
    messagesReady,
    visibleUserMessages,
    historyMore,
    historyLoading,
    loadMore: (sessionID) => sync.session.history.loadMore(sessionID),
    currentMessageId: () => store.messageId,
    pendingMessage: () => ui.pendingMessage,
    setPendingMessage: (value) => setUi("pendingMessage", value),
    setActiveMessage,
    autoScroll,
    scroller: () => scroller,
    anchor,
    revealMessage: (id) => revealMessage(id),
    scheduleScrollState,
    consumePendingMessage: layout.pendingMessage.consume,
  })

  createEffect(
    on(
      () => params.id,
      (id) => {
        if (id) return
        requestAnimationFrame(() => {
          // The rail menu can already be open when the lazy session page finishes loading.
          if (document.querySelector('[data-component="popover-content"][data-expanded] [data-prevent-autofocus]')) return
          inputRef?.focus()
        })
      },
    ),
  )

  onMount(() => {
    makeEventListener(document, "keydown", handleKeyDown)
  })

  onCleanup(() => {
    if (reviewFrame !== undefined) cancelAnimationFrame(reviewFrame)
    if (refreshFrame !== undefined) cancelAnimationFrame(refreshFrame)
    if (refreshTimer !== undefined) window.clearTimeout(refreshTimer)
    if (todoFrame !== undefined) cancelAnimationFrame(todoFrame)
    if (todoTimer !== undefined) window.clearTimeout(todoTimer)
    if (diffFrame !== undefined) cancelAnimationFrame(diffFrame)
    if (diffTimer !== undefined) window.clearTimeout(diffTimer)
    scrollStateMeasurement.cancel()
    if (fillFrame !== undefined) cancelAnimationFrame(fillFrame)
  })

  const submitSuggestion = (text: string) => {
    const value = text.trim()
    if (!value) return
    prompt.set([{ type: "text", content: value, start: 0, end: value.length }], value.length)
    setAutoSubmitKey(sessionAutoSubmitKey(value, "1"))
  }

  const composerRegion = (options: {
    centered: boolean
    embedded?: boolean
    setPromptDockRef: (el: HTMLDivElement) => void
  }) => (
    <SessionComposerRegion
      state={composer}
      ready={!store.deferRender && messagesReady()}
      centered={options.centered}
      embedded={options.embedded}
      inputRef={(el) => {
        inputRef = el
      }}
      autoSubmitKey={autoSubmitKey()}
      newSessionWorktree={newSessionWorktree()}
      onNewSessionWorktreeReset={() => setStore("newSessionWorktree", "main")}
      onNewSessionWorktreeSelect={(directory) => setStore("newSessionWorktree", directory)}
      onSubmit={() => {
        comments.clear()
        resumeScroll()
      }}
      onResponseSubmit={resumeScroll}
      followup={
        params.id && !isChildSession()
          ? {
              queue: queueEnabled,
              live: followupLive,
              items: followupDock(),
              sending: sendingFollowup(),
              edit: editingFollowup(),
              onQueue: queueFollowup,
              onAbort: () => {
                const id = params.id
                if (!id) return
                setFollowup("paused", id, true)
              },
              onSend: (id) => {
                void sendFollowup(params.id!, id, { manual: true })
              },
              onMove: (id, delta) => {
                const sessionID = params.id
                if (!sessionID || followupBusy(sessionID)) return
                const items = [...queuedFollowups()]
                const index = items.findIndex((entry) => entry.id === id)
                const target = index + delta
                if (index < 0 || target < 0 || target >= items.length) return
                const [entry] = items.splice(index, 1)
                items.splice(target, 0, entry)
                setFollowup("items", sessionID, items)
              },
              onEdit: editFollowup,
              onDelete: (id) => {
                const sessionID = params.id
                if (!sessionID || followupBusy(sessionID)) return
                setFollowup("items", sessionID, (items) => (items ?? []).filter((item) => item.id !== id))
                setFollowup("failed", sessionID, (value) => (value === id ? undefined : value))
              },
              onEditLoaded: clearFollowupEdit,
            }
          : undefined
      }
      revert={
        rolled().length > 0
          ? {
              items: rolled(),
              restoring: restoring(),
              disabled: reverting(),
              onRestore: restore,
            }
          : undefined
      }
      setPromptDockRef={options.setPromptDockRef}
    />
  )

  return (
    <OfficeAgentProvider>
      {/* 文件预览要按"这个文件改了什么"来渲染，把当前会话的改动索引挂到上下文里。 */}
      <SessionDiffProvider
        value={{
          diffFor: fileDiffFor,
          scoped: (id, diffs) => scoped()(id, diffs),
          style: fileDiffStyle,
          setStyle: setFileDiffStyle,
        }}
      >
        <div
          class="relative size-full min-h-0 overflow-hidden flex flex-col gap-1"
          classList={{ "p-1": !props.embedded }}
        >
          <Show when={!props.embedded}>
            <WorkspaceTitlebar ref={setTitlebar} sidePaneAvailable={isDesktop()} sidePaneOpen={sidePaneOpen()}>
              <Show when={!geometry() && groups()[0]}>
                {(group) => <ChatGroupStrip split={menuChatSplit} group={group()} />}
              </Show>
              <Show when={geometry()}>
                <div class="pointer-events-none absolute inset-0 z-[2]">
                  <For each={topChatGroups()}>
                    {(group) => {
                      const bounds = () => geometry()?.groups[group]
                      const start = () => {
                        const x = bounds()?.x ?? 0
                        // The 1px border sits immediately before the matching pane.
                        return x > 0 ? tabOffset() + x - 1 : 0
                      }
                      return (
                        <div
                          class="pointer-events-auto absolute inset-y-0 flex min-w-0 items-center overflow-hidden border-border"
                          classList={{ "border-l": start() > 0, "pl-1": start() === 0 }}
                          style={{
                            left: `${start()}px`,
                            right: `max(0px, calc(100% - ${tabOffset() + (bounds()?.x ?? 0) + (bounds()?.width ?? 0)}px))`,
                          }}
                        >
                          <ChatGroupStrip split={menuChatSplit} group={group} />
                        </div>
                      )
                    }}
                  </For>
                </div>
              </Show>
            </WorkspaceTitlebar>
          </Show>
          <div class="flex-1 min-h-0 flex flex-col md:flex-row gap-1">
            <Show when={!isDesktop() && !!params.id}>
              <Tabs value={store.mobileTab} class="h-auto">
                <Tabs.List>
                  <Tabs.Trigger
                    value="session"
                    class="!w-1/2 !max-w-none"
                    classes={{ button: "w-full" }}
                    onClick={() => setStore("mobileTab", "session")}
                  >
                    {language.t("session.tab.session")}
                  </Tabs.Trigger>
                  <Tabs.Trigger
                    value="changes"
                    class="!w-1/2 !max-w-none !border-r-0"
                    classes={{ button: "w-full" }}
                    onClick={() => setStore("mobileTab", "changes")}
                  >
                    {hasReview()
                      ? language.t("session.review.filesChanged", { count: reviewCount() })
                      : language.t("session.review.change.other")}
                  </Tabs.Trigger>
                </Tabs.List>
              </Tabs>
            </Show>

            <div
              class="relative flex min-h-0 min-w-0 flex-1"
              ref={setChatArea}
              data-component={props.embedded ? undefined : "chat-pane-layout"}
              data-chat-axis={geometry()?.dividers[0]?.direction}
              onDragOver={onChatDragOver}
              onDragLeave={(event) => {
                if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
                  setChatDrop(undefined)
              }}
              onDrop={onChatDrop}
            >
              <div
                class="flex min-h-0 min-w-0 flex-1 flex-col"
                data-chat-slot="primary"
                classList={{ absolute: !!geometry() }}
                data-chat-group-body={routeGroup()}
                on:pointerdown={{ capture: true, handleEvent: () => layout.chatCompanion.focusGroup(routeGroup()) }}
                on:focusin={{ capture: true, handleEvent: () => layout.chatCompanion.focusGroup(routeGroup()) }}
                style={paneStyle(routeGroup())}
              >
                <Show when={routeGroup() && (geometry()?.groups[routeGroup()!]?.y ?? 0) > 0}>
                  <ChatGroupStrip split={menuChatSplit} group={routeGroup()!} />
                </Show>
                <Show
                  when={routeViewVisible()}
                  fallback={
                    <Show when={activeChat(routeGroup())} keyed>
                      {(id) => (
                        <ChatCompanion id={id} dir={params.dir}>
                          <Suspense fallback={<MessageTimelineSkeleton />}>
                            <Page embedded reviewTurn={reviewTurn} />
                          </Suspense>
                        </ChatCompanion>
                      )}
                    </Show>
                  }
                >
                  {/* Session panel */}
                  <div
                    class="@container relative flex-1 min-h-0 flex flex-col rounded-[var(--workspace-panel-radius)] border border-border bg-panel overflow-hidden"
                    classList={{ "rounded-tr-none": !props.embedded && sidePaneOpen() && !geometry() }}
                    data-component="conv-frame"
                    data-timeline-title={ui.timelineTitle ? "" : undefined}
                    data-chat-session={params.id}
                  >
                    <div data-slot="chat-shores" aria-hidden="true" />
                    <WorkspaceHeader embedded={props.embedded}>
                      <Show when={!props.embedded && !globalChatOnly()}>
                        <Suspense fallback={null}>
                          <SessionStatusPanel sections={statusSections()} />
                        </Suspense>
                      </Show>
                    </WorkspaceHeader>
                    <Show when={params.id && !mobileChanges() && recoveryState()}>
                      {(state) => (
                        <div
                          role="status"
                          data-slot="session-connection-status"
                          data-state={state()}
                          class="flex shrink-0 items-center justify-center gap-2 border-b border-border px-3 py-1 text-12-medium text-foreground-subtle"
                        >
                          {language.t(`session.connection.${state()}`)}
                          <Show when={state() === "failed" || state() === "outputFailed"}>
                            <Button
                              size="small"
                              variant="ghost"
                              onClick={() => setRecoveryAttempt((value) => value + 1)}
                            >
                              {language.t("session.connection.retry")}
                            </Button>
                          </Show>
                        </div>
                      )}
                    </Show>
                    <div class="relative flex-1 min-h-0 overflow-hidden flex flex-col md:flex-row">
                      {/* 消息列不再为状态面板留白:面板是纯悬浮浮层,
                      聊天区保持全宽 —— 主要内容是聊天,不能被右侧卡片挤压。 */}
                      <div class="flex-1 min-w-0 min-h-0 flex flex-col">
                        <PluginSurfaceSlots
                          directory={sdk.directory}
                          slot="session.panel"
                          class="flex shrink-0 flex-wrap gap-2 border-b border-border p-2"
                        />
                        <PluginSurfaceSlots
                          directory={sdk.directory}
                          slot="notification.item"
                          class="flex shrink-0 flex-wrap gap-2 px-2 pt-2"
                        />
                        <div
                          ref={(el) => {
                            contentStageRef = el
                          }}
                          class="flex-1 min-h-0 overflow-hidden"
                        >
                          <div class="h-full">
                            {/* Mobile changes view */}
                            <Show when={params.id && mobileChanges()}>
                              <div class="relative h-full overflow-hidden">
                                {reviewContent({
                                  diffStyle: "unified",
                                  classes: {
                                    root: "pb-8",
                                    header: "px-4",
                                    container: "px-4",
                                  },
                                  loadingClass: "px-4 py-4 text-foreground-subtle",
                                  emptyClass:
                                    "h-full pb-64 -mt-4 flex flex-col items-center justify-center text-center gap-6",
                                })}
                              </div>
                            </Show>

                            {/* Session view (message timeline) */}
                            <Show when={params.id && !mobileChanges()}>
                              <div class="relative h-full">
                                <Show
                                  when={timelineReady()}
                                  fallback={
                                    <Show
                                      when={
                                        params.id && globalSync.messageLoadFailed(sdk.directory, params.id)
                                          ? params.id
                                          : undefined
                                      }
                                      fallback={<MessageTimelineSkeleton />}
                                    >
                                      {(id) => (
                                        <div class="grid size-full place-items-center" role="alert">
                                          <Button
                                            variant="ghost"
                                            onClick={() =>
                                              void sync.session.sync(id(), { force: true }).catch(() => undefined)
                                            }
                                          >
                                            {language.t("session.history.retry")}
                                          </Button>
                                        </div>
                                      )}
                                    </Show>
                                  }
                                >
                                  <MessageTimeline
                                    actions={actions}
                                    savedTurns={savedTurns()}
                                    onFindConversation={findConversation}
                                    onReturnToReading={reading() ? returnToReading : undefined}
                                    onPreviewRevert={revertToTurn}
                                    onReviewTurn={props.reviewTurn ?? reviewTurn}
                                    scroll={ui.scroll}
                                    onResumeScroll={resumeScroll}
                                    setScrollRef={setScrollRef}
                                    onTimelineTitleChange={(visible) => setUi("timelineTitle", visible)}
                                    onScheduleScrollState={scheduleScrollState}
                                    onAutoScrollHandleScroll={autoScroll.handleScrollOffset}
                                    onPauseFollow={autoScroll.pause}
                                    onMarkScrollGesture={markScrollGesture}
                                    hasScrollGesture={hasScrollGesture}
                                    onUserScroll={markUserScroll}
                                    onHistoryScroll={historyLoader.onScrollerScroll}
                                    onAutoScrollInteraction={(event) => {
                                      autoScroll.handleInteraction()
                                      if (!(event.target instanceof Element)) return
                                      const control = event.target.closest(
                                        '[data-tool="bash"] [data-slot="collapsible-trigger"], [data-slot="bash-copy"] button',
                                      )
                                      if (!control) return
                                      // The output can be taller than the space below the command. Preserve the
                                      // reading position before the virtualizer measures the expanded row.
                                      requestAnimationFrame(() => {
                                        if (!control.isConnected || control.getAttribute("aria-expanded") === "false")
                                          return
                                        autoScroll.pause()
                                        control.scrollIntoView({ block: "nearest", inline: "nearest" })
                                      })
                                    }}
                                    shouldAnchorBottom={() =>
                                      !location.hash &&
                                      !store.messageId &&
                                      !ui.pendingMessage &&
                                      !autoScroll.userScrolled()
                                    }
                                    centered={centered()}
                                    setContentRef={(el) => {
                                      content = el
                                      autoScroll.contentRef(el)

                                      const root = scroller
                                      if (root) scheduleScrollState(root)
                                    }}
                                    historyShift={historyLoader.shift()}
                                    userMessages={historyLoader.userMessages()}
                                    anchor={anchor}
                                    onSuggestionSelect={submitSuggestion}
                                    setRevealMessage={(fn) => {
                                      revealMessage = fn
                                    }}
                                  />
                                </Show>
                              </div>
                            </Show>

                            {/* New session view (centered) */}
                            <Show when={!params.id}>
                              <div class="h-full">
                                <PluginSurfaceSlots
                                  directory={sdk.directory}
                                  slot="home.card"
                                  class="flex flex-wrap gap-2 p-3"
                                />
                                <NewSessionView
                                  worktree={newSessionWorktree()}
                                  centered={centered()}
                                  inputRef={(el) => {
                                    inputRef = el
                                  }}
                                  autoSubmitKey={autoSubmitKey()}
                                  onNewSessionWorktreeReset={() => setStore("newSessionWorktree", "main")}
                                  onNewSessionWorktreeSelect={(directory) => setStore("newSessionWorktree", directory)}
                                  onSubmit={() => {
                                    comments.clear()
                                    resumeScroll()
                                  }}
                                />
                              </div>
                            </Show>
                          </div>
                        </div>

                        <Show when={params.id}>
                          <div
                            ref={(el) => {
                              composerHostRef = el
                              // 元素一进 DOM 就尝试落位（此时才有真实高度）。
                              // `playComposerDrop` 自带"每个会话只播一次"的闸门，重复调用无副作用。
                              playComposerDrop()
                            }}
                            data-composer-drop={composerDropFrom() !== null ? "run" : undefined}
                            data-composer-drop-from={
                              composerDropFrom() !== null ? Math.round(composerDropFrom()!) : undefined
                            }
                          >
                            {/* 办公模式不再给会话套第二套版式：办公模式就是普通会话，
                            只改问候语和输入框占位。传 "embed" 那一层外壳已经移除。 */}
                            {composerRegion({
                              centered: centered(),
                              setPromptDockRef: (el) => {
                                promptDock = el
                              },
                            })}
                            <PluginSurfaceSlots
                              directory={sdk.directory}
                              slot="composer.action"
                              class="flex shrink-0 gap-2 px-3 pb-2"
                            />
                          </div>
                        </Show>
                      </div>

                      <Show when={!props.embedded && !globalChatOnly()}>
                        <Suspense fallback={null}>
                          <PluginSurfaceSlots
                            directory={sdk.directory}
                            slot="statusbar.item"
                            class="flex flex-wrap gap-2 p-2"
                          />
                        </Suspense>
                      </Show>

                      {/* 对话问题导航(Turn Navigator):必须挂在这一层 ——
                      这层的边界包含状态面板预留区,条区才能落进聊天列与状态卡片的空隙;
                      放进时间线里会被 overflow-hidden 祖先裁掉。 */}
                      <TurnNavigator
                        sessionID={() => params.id}
                        userMessages={historyLoader.userMessages()}
                        scrollRoot={scrollerEl}
                        hasScrollGesture={hasScrollGesture}
                        onJumpToMessage={(message, behavior) => {
                          autoScroll.pause()
                          scrollToMessage(message, behavior)
                        }}
                        onRevert={(message) => revertToTurn(message.id)}
                      />
                    </div>
                  </div>
                </Show>
              </div>

              <For each={groups().filter((group) => group !== routeGroup())}>
                {(group) => (
                  <div
                    data-chat-slot="secondary"
                    data-chat-group-body={group}
                    on:pointerdown={{ capture: true, handleEvent: () => layout.chatCompanion.focusGroup(group) }}
                    on:focusin={{ capture: true, handleEvent: () => layout.chatCompanion.focusGroup(group) }}
                    class="absolute flex min-h-0 min-w-0 flex-col overflow-hidden"
                    style={paneStyle(group)}
                  >
                    <Show when={(geometry()?.groups[group]?.y ?? 0) > 0}>
                      <ChatGroupStrip split={menuChatSplit} group={group} />
                    </Show>
                    <Show when={activeChat(group)} keyed>
                      {(id) => (
                        <ChatCompanion id={id} dir={params.dir}>
                          <Suspense fallback={<MessageTimelineSkeleton />}>
                            <Page embedded reviewTurn={reviewTurn} />
                          </Suspense>
                        </ChatCompanion>
                      )}
                    </Show>
                  </div>
                )}
              </For>
              <For each={geometry()?.dividers.map((divider) => divider.path.join("/"))}>
                {(key) => {
                  const divider = () => geometry()!.dividers.find((item) => item.path.join("/") === key)!
                  const vertical = () => divider().direction === "right"
                  let drag: { handle: HTMLElement; pointer: number; origin: number; ratio: number; span: number } | undefined
                  const applyRatio = createFrameCoalescer<number>((ratio) => {
                    setChatResize({ type: "resize", path: divider().path, ratio })
                  })
                  const stop = () => {
                    if (!drag) return
                    const active = drag
                    drag = undefined
                    window.removeEventListener("blur", stop)
                    window.removeEventListener("keydown", escape, true)
                    if (active.handle.hasPointerCapture(active.pointer)) active.handle.releasePointerCapture(active.pointer)
                    applyRatio.cancel()
                    setChatResize(undefined)
                  }
                  const escape = (event: KeyboardEvent) => {
                    if (event.key !== "Escape") return
                    event.preventDefault()
                    event.stopPropagation()
                    stop()
                  }
                  onCleanup(stop)
                  const ratioAt = (event: PointerEvent) => {
                    if (!drag || drag.pointer !== event.pointerId) return
                    const point = vertical() ? event.clientX : event.clientY
                    return drag.ratio + (point - drag.origin) / drag.span
                  }
                  const cancel = (event: PointerEvent) => {
                    if (drag?.pointer !== event.pointerId) return
                    stop()
                  }
                  return (
                    <div
                      role="separator"
                      data-component="chat-pane-divider"
                      tabIndex={0}
                      aria-label={language.t("sidePane.split.resize")}
                      aria-orientation={vertical() ? "vertical" : "horizontal"}
                      aria-valuemin={15}
                      aria-valuemax={85}
                      aria-valuenow={Math.round(divider().ratio * 100)}
                      class="absolute touch-none rounded focus-visible:outline focus-visible:outline-interactive-base"
                      classList={{ "cursor-col-resize": vertical(), "cursor-row-resize": !vertical() }}
                      style={{
                        left: `${divider().x}px`,
                        top: `${divider().y}px`,
                        width: `${divider().width}px`,
                        height: `${divider().height}px`,
                      }}
                      onPointerDown={(event) => {
                        if (event.button !== 0 || !event.isPrimary || drag || divider().span <= 0) return
                        drag = {
                          handle: event.currentTarget,
                          pointer: event.pointerId,
                          origin: vertical() ? event.clientX : event.clientY,
                          ratio: divider().ratio,
                          span: divider().span,
                        }
                        event.currentTarget.setPointerCapture(event.pointerId)
                        window.addEventListener("blur", stop)
                        window.addEventListener("keydown", escape, true)
                      }}
                      onPointerMove={(event) => {
                        const ratio = ratioAt(event)
                        if (ratio !== undefined) applyRatio.push(ratio)
                      }}
                      onPointerUp={(event) => {
                        const ratio = ratioAt(event)
                        if (ratio === undefined || !drag) return
                        const changed = ratio !== drag.ratio
                        batch(() => {
                          if (changed) layout.chatCompanion.update({ type: "resize", path: divider().path, ratio })
                          stop()
                        })
                      }}
                      onPointerCancel={cancel}
                      onLostPointerCapture={cancel}
                      onKeyDown={(event) => {
                        const increase = vertical() ? "ArrowRight" : "ArrowDown"
                        const decrease = vertical() ? "ArrowLeft" : "ArrowUp"
                        if (event.key !== increase && event.key !== decrease) return
                        event.preventDefault()
                        layout.chatCompanion.update({
                          type: "resize",
                          path: divider().path,
                          ratio: divider().ratio + (event.key === increase ? 0.05 : -0.05),
                        })
                      }}
                    />
                  )
                }}
              </For>
              <Show when={chatDrop()}>
                {(drop) => (
                  <PaneDropPreview
                    area="chat"
                    edge={drop().direction}
                    box={drop().box}
                    title={drop().title}
                    createsGroup={drop().createsGroup}
                  />
                )}
              </Show>
            </div>

            {/* 面板常驻、关闭时宽度归 0（见 SessionSidePanel 的说明）：只有常驻才能在
                  展开/收起时过渡宽度，只是条件从 opened() 换成 desktop。 */}
            <Show when={!props.embedded && isDesktop()}>
              <SessionSidePanel
                workspaceAvailable={sdk.directory !== "global-chat"}
                canReview={canReview}
                diffs={reviewDiffs}
                diffsReady={reviewReady}
                empty={reviewEmptyText}
                hasReview={hasReview}
                reviewCount={reviewCount}
                reviewPanel={reviewPanel}
                activeDiff={tree.activeDiff}
                focusReviewDiff={focusReviewDiff}
                reviewSnap={ui.reviewSnap}
                size={size}
                reservedWidth={officeReservedWidth}
              />
            </Show>
          </div>

          <Show when={!props.embedded && !globalChatOnly() && !paneOwnsTerminal() && terminalRequested()}>
            <Suspense
              fallback={
                <Show when={view().terminal.opened()}>
                  <div
                    class="flex w-full shrink-0 items-center justify-center overflow-hidden rounded-[var(--workspace-panel-radius)] border border-border bg-background text-12-regular text-foreground-subtle"
                    style={{ height: `${layout.terminal.height()}px` }}
                    role="status"
                  >
                    {language.t("common.loading")}
                  </div>
                </Show>
              }
            >
              <TerminalPanel />
            </Suspense>
          </Show>
        </div>
      </SessionDiffProvider>
    </OfficeAgentProvider>
  )
}
