import { createAdaptivePoll } from "@/utils/adaptive-poll"
import { useSessionIdentity } from "@/context/session-identity"
import { useNavigate, useParams } from "@solidjs/router"
import type { Config } from "@novaway/sdk/v2/client"
import { base64Encode } from "@novaway/core/util/encode"
import { getFilename } from "@novaway/core/util/path"
import { useFilteredList } from "@novaway/ui/hooks"
import { useSpring } from "@novaway/ui/motion-spring"
import {
  createEffect,
  on,
  Component,
  For,
  Show,
  onCleanup,
  untrack,
  createMemo,
  createSignal,
  createResource,
  lazy,
  Suspense,
  type JSX,
} from "solid-js"
import { createStore, unwrap } from "solid-js/store"
import { useLocal } from "@/context/local"
import { selectionFromLines, type SelectedLineRange, useFile } from "@/context/file"
import { SessionContextUsage } from "@/components/session-context-usage"
import {
  ContentPart,
  DEFAULT_PROMPT,
  isPromptEqual,
  Prompt,
  usePrompt,
  ImageAttachmentPart,
  AgentPart,
  FileAttachmentPart,
} from "@/context/prompt"
import { useLayout } from "@/context/layout"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { useGlobalSync } from "@/context/global-sync"
import { readVoiceSettingsStorage } from "./voice-settings-storage"
import { useComments } from "@/context/comments"
import { showToast } from "@novaway/ui/toast"
import { Button } from "@novaway/ui/button"
import { DockShellForm, DockTray } from "@novaway/ui/dock-surface"
import { AppIcon } from "@/components/app-icon"
import { Icon, type IconProps } from "@novaway/ui/icon"
import { FileIcon } from "@novaway/ui/file-icon"
import { ImagePreview } from "@novaway/ui/image-preview"
import { ProviderIcon } from "@novaway/ui/provider-icon"
import { modelIconId } from "@/utils/provider-icon"
import { Tooltip, TooltipKeybind } from "@novaway/ui/tooltip"
import { Popover } from "@novaway/ui/popover"
import { HoverCard } from "@novaway/ui/hover-card"
import { IconButton } from "@novaway/ui/icon-button"
import { Switch } from "@novaway/ui/switch"
import { PermissionModeSelect } from "@/components/permission-mode-select"
import { TeamModeSelect } from "@/components/team-mode-select"
import { SessionModeSelect } from "@/components/session-mode-select"
import {
  closePromptAddSubmenu,
  openPromptAddSubmenu,
  TEAM_PAGE_COMMAND,
  type PromptAddSubmenu,
} from "./prompt-input/add-menu.logic"
import { SessionBackgroundTrigger } from "@/components/session-background-trigger"
import { useDialog } from "@novaway/ui/context/dialog"
import { ModelSelectorPopover } from "@/components/dialog-select-model"
import { ThinkingEffortPopover } from "@/components/thinking-effort-popover"
import { useProviders } from "@/hooks/use-providers"
import { useCommand } from "@/context/command"
import { Persist, persisted } from "@/utils/persist"
import { usePermission } from "@/context/permission"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { useModels } from "@/context/models"
import { useSessionLayout } from "@/pages/session/session-layout"
import { createSessionTabs } from "@/pages/session/helpers"
import { createTextFragment, getCursorPosition, setCursorPosition, setRangeEdge } from "./prompt-input/editor-dom"
import { OPEN_MATERIALS_EVENT } from "@/pages/materials-space-events"
import { createPromptAttachments } from "./prompt-input/attachments"
import { ACCEPTED_FILE_TYPES } from "./prompt-input/files"
import {
  canNavigateHistoryAtCursor,
  navigatePromptHistory,
  prependHistoryEntry,
  type PromptHistoryComment,
  type PromptHistoryEntry,
  type PromptHistoryStoredEntry,
  promptLength,
} from "./prompt-input/history"
import { createPromptSubmit, type FollowupDraft } from "./prompt-input/submit"
import {
  type GoalRuntime,
  goalResumeStarted,
  goalResumeFailed,
  latestRecoverableGoal,
  goalNeedsRecovery,
  GOAL_RESUME_START_TIMEOUT_MS,
  GOAL_RESUME_STATUS_RETRY_MS,
  goalResumeStatusUnavailable,
  shouldRetryGoalResume,
} from "./prompt-input/goal-resume"
import { goalReview, goalStepLabel, goalSteps, type GoalRunDetail } from "./prompt-input/goal-review"
import { goalDiagnostics } from "./prompt-input/goal-diagnostics"
import {
  PromptPopover,
  slashCategories,
  slashCommand,
  type AtOption,
  type SlashCommand,
  type SlashGroup,
  type SlashItem,
} from "./prompt-input/slash-popover"
import { PromptContextItems } from "./prompt-input/context-items"
import { PromptImageAttachments } from "./prompt-input/image-attachments"
import { PromptDragOverlay } from "./prompt-input/drag-overlay"
import { promptPlaceholder } from "./prompt-input/placeholder"
import { extensionEnabled } from "@/components/extension-config"
import { useQueries } from "@tanstack/solid-query"
import { agentDisplayName } from "@/utils/agent"
import { pathKey } from "@/utils/path-key"
import { useOfficeAgent } from "@/pages/session/office-agent-context"
import { officePptTemplateAccent } from "@/pages/session/office-ppt-template-colors"
import { officePptTemplateName } from "@/pages/session/office-ppt-template-names"
import { ProjectSwitcherChip } from "@/components/project-switcher"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGitSnapshot } from "@/pages/session/git-panel"
import { installedOfficeAgent } from "@/pages/session/office-agent-installed"
import { DEFAULT_AGENT } from "@/context/agent-permission"
import { Dialog as KobalteDialog } from "@kobalte/core/dialog"

const GitHistory = lazy(() =>
  import("@/pages/session/git-graph").then((module) => ({ default: module.GitGraphDialog })),
)
const FileTree = lazy(() => import("@/components/file-tree"))
const PromptVoiceDictation = lazy(() =>
  import("@/components/prompt-voice-dictation").then((module) => ({ default: module.PromptVoiceDictation })),
)
const DialogCreateProject = lazy(() =>
  import("@/components/dialog-create-project").then((module) => ({ default: module.DialogCreateProject })),
)
const DialogEditGoal = lazy(() =>
  import("@/components/dialog-edit-goal").then((module) => ({ default: module.DialogEditGoal })),
)

// Match the first @ in the token at the caret, including tokens with multiple @ signs.
function mentionStart(text: string, cursor: number) {
  if (!text.includes("@")) return -1
  let start = -1
  for (let i = Math.min(cursor, text.length) - 1; i >= 0; i--) {
    if (/\s/.test(text[i]!)) break
    if (text[i] === "@") start = i
  }
  return start
}

function PromptDialogLoading(props: { title: string }) {
  const language = useLanguage()
  return (
    <Dialog title={props.title}>
      <div class="p-5 text-ui-caption text-foreground-subtle">{language.t("common.loading")}</div>
    </Dialog>
  )
}

const OfficePptTemplateGallery = lazy(() =>
  import("@/components/office-ppt-template-gallery").then((module) => ({ default: module.OfficePptTemplateGallery })),
)
import { Dialog } from "@novaway/ui/dialog"

interface PromptInputProps {
  class?: string
  globalChat?: boolean
  embedded?: boolean
  ref?: (el: HTMLDivElement) => void
  autoSubmitKey?: string
  newSessionWorktree?: string
  onNewSessionWorktreeReset?: () => void
  onNewSessionWorktreeSelect?: (directory: string) => void
  edit?: { id: string; prompt: Prompt; context: FollowupDraft["context"] }
  onEditLoaded?: () => void
  shouldQueue?: () => boolean
  onQueue?: (draft: FollowupDraft) => void
  onAbort?: () => void
  onSubmit?: () => void
  /** Embedded pages can keep the newly created project conversation in their own view. */
  onSessionCreated?: (id: string) => void
}

const EXAMPLES = [
  "prompt.example.1",
  "prompt.example.2",
  "prompt.example.3",
  "prompt.example.4",
  "prompt.example.5",
  "prompt.example.6",
  "prompt.example.7",
  "prompt.example.8",
  "prompt.example.9",
  "prompt.example.10",
  "prompt.example.11",
  "prompt.example.12",
  "prompt.example.13",
  "prompt.example.14",
  "prompt.example.15",
  "prompt.example.16",
  "prompt.example.17",
  "prompt.example.18",
  "prompt.example.19",
  "prompt.example.20",
  "prompt.example.21",
  "prompt.example.22",
  "prompt.example.23",
  "prompt.example.24",
  "prompt.example.25",
] as const

/**
 * 「+」菜单里的一行（图标 + 名称 + 一句说明 + 右侧键位/选中态）。
 * 菜单现在有 8 条，不抽出来就是把同一段标记复制八遍。
 */
function AddMenuItem(props: {
  action?: string
  icon?: IconProps["name"]
  glyph?: string
  title: string
  description?: string
  hint?: string
  active?: boolean
  submenu?: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      data-action={props.action}
      class="add-menu-row"
      data-selected={props.active || undefined}
      onClick={() => props.onSelect()}
    >
      <span class="grid size-5 shrink-0 place-items-center text-13-medium text-foreground-subtle">
        <Show when={props.glyph} fallback={<Icon name={props.icon ?? "plus-small"} size="small" />}>
          {props.glyph}
        </Show>
      </span>
      <span class="min-w-0 flex-1">
        <span class="block text-13-medium text-foreground">{props.title}</span>
        <Show when={props.description}>
          <span class="block text-11-regular text-foreground-subtle">{props.description}</span>
        </Show>
      </span>
      <Show when={props.hint}>
        <span class="max-w-28 shrink-0 truncate text-11-regular text-foreground-subtlest" title={props.hint}>
          {props.hint}
        </span>
      </Show>
      <Show when={props.submenu}>
        <Icon name="chevron-right" size="small" />
      </Show>
      <Show when={props.active}>
        <Icon name="check" size="small" class="text-icon-interactive-base" />
      </Show>
    </button>
  )
}

function AddMenuGroup(props: { label: string; children?: JSX.Element }) {
  return (
    <div role="group" aria-label={props.label} class="mt-1 flex flex-col border-t border-border-weak-base pt-1">
      {props.children}
    </div>
  )
}

const hiddenSlashCommandIDs = new Set([
  "file.open",
  "mcp.toggle",
  "model.choose",
  "session.share",
  "session.unshare",
  "terminal.toggle",
])

export const PromptInput: Component<PromptInputProps> = (props) => {
  const sdk = useSDK()
  const routeParams = useSessionIdentity(useParams)
  const sync = useSync()
  // 只有空白的新会话仍处于全局创建态。创建后会话使用独立 cwd 和普通
  // project scope，必须恢复标准工具、附件和工作区能力。
  const workspaceFree = () => sdk.directory === "global-chat" && !routeParams.id
  const globalChat = () =>
    props.globalChat ??
    (sdk.directory === "global-chat" &&
      !!routeParams.id &&
      sync.data.session.find((item) => item.id === routeParams.id)?.scope === "global")

  const globalSync = useGlobalSync()
  const local = useLocal()
  const layout = useLayout()
  const globalSDK = useGlobalSDK()
  const git = useGitSnapshot()
  const currentProject = createMemo(() =>
    layout.projects.all().find((project) => project.worktree === sync.project?.worktree),
  )
  const [newBranch, setNewBranch] = createSignal("")
  const [worktreeCreating, setWorktreeCreating] = createSignal(false)
  const [projectMenuOpen, setProjectMenuOpen] = createSignal(false)
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = createSignal(false)
  const [branchMenuOpen, setBranchMenuOpen] = createSignal(false)
  const [branchQuery, setBranchQuery] = createSignal("")
  const filteredBranches = createMemo(() => {
    const query = branchQuery().trim().toLocaleLowerCase()
    return git.snapshot()?.branches.filter((branch) => branch.name.toLocaleLowerCase().includes(query)) ?? []
  })
  const [availableWorktrees, setAvailableWorktrees] = createSignal<string[]>([])
  const createWorkspace = async () => {
    const project = currentProject()
    if (!project || worktreeCreating()) return
    setWorktreeCreating(true)
    try {
      const created = await globalSDK.client.worktree
        .create({ directory: project.worktree })
        .then((result) => result.data)
      if (!created?.directory) return
      globalSync.child(created.directory)
      layout.projects.open(created.directory)
      navigate(`/${base64Encode(created.directory)}/session`)
    } catch (error) {
      showToast({
        title: "创建 Worktree 失败",
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setWorktreeCreating(false)
    }
  }
  const createBranch = () => {
    const name = newBranch().trim()
    if (!name || git.busy()) return
    void git.createBranch(name).then((created) => {
      if (created) setNewBranch("")
    })
  }
  const workspaces = createMemo(() => {
    const project = currentProject()
    if (!project) return []
    const confirmed = new Set(availableWorktrees())
    return [project.worktree, ...(project.sandboxes ?? []).filter((directory) => confirmed.has(directory))]
  })
  const workspaceSelection = createMemo(() => {
    if (!routeParams.id && props.onNewSessionWorktreeSelect) return props.newSessionWorktree || "main"
    return sdk.directory === currentProject()?.worktree ? "main" : sdk.directory
  })
  const refreshWorktrees = () => {
    const project = currentProject()
    if (!project || project.vcs !== "git") {
      setAvailableWorktrees([])
      return
    }
    void globalSDK.client.worktree
      .list({ directory: project.worktree })
      .then((result) => setAvailableWorktrees(result.data ?? []))
  }
  const workspaceLabel = (selection: string) => {
    if (selection === "main") return language.t("workspace.type.local")
    const workspace = workspaces().find((directory) => directory === selection)
    if (!workspace || workspace === currentProject()?.worktree) return language.t("workspace.type.local")
    return `Worktree · ${getFilename(workspace)}`
  }
  const selectWorkspace = (directory: string) => {
    if (!routeParams.id && props.onNewSessionWorktreeSelect) {
      props.onNewSessionWorktreeSelect(directory === currentProject()?.worktree ? "main" : directory)
      return
    }
    if (directory === sdk.directory) return
    layout.projects.open(directory)
    navigate(`/${base64Encode(directory)}`)
  }
  const files = useFile()
  const prompt = usePrompt()
  const comments = useComments()
  const dialog = useDialog()
  const providers = useProviders()
  const command = useCommand()
  const permission = usePermission()
  const language = useLanguage()
  const platform = usePlatform()
  const modelsCtx = useModels()
  const office = useOfficeAgent()
  const officeAgent = createMemo(() =>
    installedOfficeAgent(local.agent.list(), office.activeID(), local.agent.current()?.name),
  )
  const officeWorkbenchMode = createMemo(() => !!officeAgent() && local.agent.current()?.name === officeAgent()?.name)
  const creovaAutoAgentMode = createMemo(() => local.agent.current()?.name === DEFAULT_AGENT)
  const officeViaCreova = createMemo(() => !globalChat() && creovaAutoAgentMode() && !!officeAgent())
  const { params, tabs, view } = useSessionLayout()
  let editorRef!: HTMLDivElement
  /** 输入框外壳（编辑器 + 工具栏），用来判断 mousedown 是否落在输入区内部。 */
  let shellRef: HTMLDivElement | undefined
  let fileInputRef: HTMLInputElement | undefined
  let scrollRef!: HTMLDivElement
  let slashPopoverRef!: HTMLDivElement

  createEffect(() => {
    const focusPrompt = () => {
      const focused = layout.chatCompanion.focused()
      const companion = editorRef?.closest("[data-chat-companion]")
      if (focused && focused !== params.id) return
      if (!focused && companion) return
      requestAnimationFrame(() => editorRef?.focus())
    }
    window.addEventListener("novaway:focus-prompt", focusPrompt)
    onCleanup(() => window.removeEventListener("novaway:focus-prompt", focusPrompt))
  })

  /**
   * 办公模式下已经启用的插件（= 内置扩展）。输入框顶上只显示前三个图标 + 数量，
   * 真正的开关在弹层里，和扩展设置页写同一份 config。
   */
  const [officePluginCatalog] = createResource(officeWorkbenchMode, async (enabled) => {
    if (!enabled) return []
    return (await import("@/pages/home/office-plugins")).officePluginEntries()
  })
  const enabledOfficePlugins = createMemo(() =>
    (officePluginCatalog() ?? [])
      .map((entry) => entry.extension)
      .filter((extension) => extensionEnabled(globalSync.data.config, extension)),
  )

  const mirror = { input: false }
  const inset = 8
  const space = `${inset}px`

  const atEditorEnd = (range: Range) => {
    if (range.startContainer === editorRef) return range.startOffset === editorRef.childNodes.length
    const last = editorRef.lastChild
    return (
      last === range.startContainer && last.nodeType === Node.TEXT_NODE && range.startOffset === last.nodeValue?.length
    )
  }

  const scrollCursorIntoView = () => {
    const container = scrollRef
    const selection = window.getSelection()
    if (!container || !selection || selection.rangeCount === 0) return

    const range = selection.getRangeAt(0)
    if (!editorRef.contains(range.startContainer)) return

    if (container.scrollHeight <= container.clientHeight) return
    if (atEditorEnd(range)) {
      const bottom = container.scrollHeight - container.clientHeight
      if (container.scrollTop < bottom) container.scrollTop = bottom
      return
    }

    const rect = range.getClientRects().item(0) ?? range.getBoundingClientRect()
    if (!rect.height) return

    const containerRect = container.getBoundingClientRect()
    const top = rect.top - containerRect.top + container.scrollTop
    const bottom = rect.bottom - containerRect.top + container.scrollTop
    const padding = 12

    if (top < container.scrollTop + padding) {
      container.scrollTop = Math.max(0, top - padding)
      return
    }

    if (bottom > container.scrollTop + container.clientHeight - inset) {
      container.scrollTop = bottom - container.clientHeight + inset
    }
  }

  let cursorScrollFrame: number | undefined
  let cursorScrollFrames = 0
  const scrollTick = () => {
    cursorScrollFrame = undefined
    scrollCursorIntoView()
    if (--cursorScrollFrames > 0) cursorScrollFrame = requestAnimationFrame(scrollTick)
  }
  const queueScroll = () => {
    // Keep the existing second settle frame, but coalesce overlapping inputs/paste/focus.
    cursorScrollFrames = 2
    if (cursorScrollFrame === undefined) cursorScrollFrame = requestAnimationFrame(scrollTick)
  }
  onCleanup(() => {
    if (cursorScrollFrame !== undefined) cancelAnimationFrame(cursorScrollFrame)
  })

  const activeFileTab = createSessionTabs({
    tabs,
    pathFromTab: files.pathFromTab,
    normalizeTab: (tab) => (tab.startsWith("file://") ? files.tab(tab) : tab),
  }).activeFileTab

  const commentInReview = (path: string) => {
    const id = sessionID()
    if (!id) return false

    const diffs = sync.data.session_diff[id]
    if (!diffs) return false
    return diffs.some((diff) => diff.file === path)
  }

  const openComment = (item: { path: string; commentID?: string; commentOrigin?: "review" | "file" }) => {
    if (!item.commentID) return

    const focus = { file: item.path, id: item.commentID }
    comments.setActive(focus)

    const queueCommentFocus = (attempts = 6) => {
      const schedule = (left: number) => {
        requestAnimationFrame(() => {
          comments.setFocus({ ...focus })
          if (left <= 0) return
          requestAnimationFrame(() => {
            const current = comments.focus()
            if (!current) return
            if (current.file !== focus.file || current.id !== focus.id) return
            schedule(left - 1)
          })
        })
      }

      schedule(attempts)
    }

    const wantsReview = item.commentOrigin === "review" || (item.commentOrigin !== "file" && commentInReview(item.path))
    if (wantsReview) {
      layout.sidePane.add("review")
      tabs().setActive("review")
      queueCommentFocus()
      return
    }

    if (!view().reviewPanel.opened()) view().reviewPanel.open()
    layout.sidePane.add("preview")
    const tab = files.tab(item.path)
    void tabs().open(tab)
    tabs().setActive(tab)
    void Promise.resolve(files.load(item.path)).finally(() => queueCommentFocus())
  }

  const recent = createMemo(() => {
    const all = tabs().all()
    const active = activeFileTab()
    const order = active ? [active, ...all.filter((x) => x !== active)] : all
    const seen = new Set<string>()
    const paths: string[] = []

    for (const tab of order) {
      const path = files.pathFromTab(tab)
      if (!path) continue
      if (seen.has(path)) continue
      seen.add(path)
      paths.push(path)
    }

    return paths
  })
  const sessionID = createMemo(() => params.id)
  const info = createMemo(() => {
    const id = sessionID()
    return id ? sync.session.get(id) : undefined
  })
  const working = createMemo(() => sync.data.session_working(sessionID() ?? ""))
  const [goalSessionID, setGoalSessionID] = createSignal<string>()
  const goalDirectory = createMemo(() => pathKey(sdk.directory))
  const goalPersistence = createMemo(() => {
    const id = goalSessionID()
    if (!id) return undefined
    const key = Persist.session(goalDirectory(), id, "goal-execution")
    // Only the session key should recreate storage. Tracking reads during initialization
    // would rebuild the store on every write and replay recovery indefinitely.
    return untrack(() =>
      persisted(
        key,
        createStore<{ goalId: string; title: string; launchKey?: string; startedAt?: number }>({
          goalId: "",
          title: "",
        }),
      ),
    )
  })
  const persistedGoal = createMemo(() => goalPersistence()?.[0])
  const setPersistedGoal = (value: { goalId: string; title: string; launchKey?: string; startedAt?: number }) => {
    goalPersistence()?.[1](value)
  }
  // 目标模式计时使用这一枚时钟；普通工作状态统一由聊天区域底部显示。
  const [goalClock, setGoalClock] = createSignal<{ ms: number; at: number; until?: number; running: boolean }>()
  const [goalElapsed, setGoalElapsed] = createSignal("")
  const goalElapsedMs = createMemo(() => {
    const elapsed = goalElapsed()
    if (!elapsed) return undefined
    const [minutes, seconds] = elapsed.split(":").map(Number)
    if (!Number.isFinite(minutes) || !Number.isFinite(seconds)) return undefined
    return (minutes * 60 + seconds) * 1000
  })
  const [goalConfigOpen, setGoalConfigOpen] = createSignal(false)
  const [goalBudgetOpen, setGoalBudgetOpen] = createSignal(false)
  const [goalBudgetIndex, setGoalBudgetIndex] = createSignal(0)
  const goalBudgetValues = [20, 50, 100, 200, 500, 0]
  let goalBudgetTrigger: HTMLButtonElement | undefined
  let goalLongTaskContent: HTMLElement | undefined
  let goalIterationContent: HTMLElement | undefined
  const [store, setStore] = createStore<{
    popover: "at" | "slash" | null
    slashGroup?: SlashGroup
    historyIndex: number
    savedPrompt: PromptHistoryEntry | null
    placeholder: number
    draggingType: "image" | "@mention" | null
    mode: "normal" | "shell"
    applyingHistory: boolean
    optimizing: boolean
    /** 优化前原文，用于撤销 */
    optimizeSnapshot: string | null
    goalSaving: boolean
    goalRunning: boolean
    goalStartedAt?: number
    goalPausedAt?: number
    goalPaused: boolean
    goalCancelling: boolean
    goalResuming: boolean
    goalText?: string
    goalExecution?: { sessionID: string; goalId: string; title: string; startedAt?: number }
    goalState?: {
      stop?: GoalRuntime["stop"]
      usage?: Omit<NonNullable<GoalRuntime["usage"]>, "activeMs">
      status: string
      progress: number
      title?: string
      description?: string
      successCriteria?: string[]
      executionConfig?: {
        maxIterations?: number
        judgeModel?: string
        maxTokens?: number
        maxActiveMs?: number
        verifier?: "judge" | "agent"
        evidenceMinBytes?: number
        mode?: string
        superAgentRunId?: string
        pauseRequested?: boolean
      }
      executionMode?: string
      superAgentRunId?: string
      runStatus?: string
      steps?: ReturnType<typeof goalSteps>
      review?: ReturnType<typeof goalReview>
      supportsCriterionReview?: boolean
    }
    longTaskRun?: { id: string; status: string }
    longTaskCreating: boolean
  }>({
    popover: null,
    historyIndex: -1,
    savedPrompt: null as PromptHistoryEntry | null,
    placeholder: Math.floor(Math.random() * EXAMPLES.length),
    draggingType: null,
    mode: "normal",
    applyingHistory: false,
    optimizing: false,
    optimizeSnapshot: null,
    goalSaving: false,
    goalRunning: false,
    goalPaused: false,
    goalCancelling: false,
    goalResuming: false,
    goalExecution: undefined,
    longTaskRun: undefined,
    longTaskCreating: false,
  })
  // Prompt snapshots clone parts on every keystroke. Preserve unchanged thumbnail nodes and focus.
  const imageAttachments = createMemo<ImageAttachmentPart[]>((previous) => {
    const images = prompt.current().filter((part): part is ImageAttachmentPart => part.type === "image")
    if (!previous?.length || !images.length) return previous?.length === images.length ? previous : images
    let byId: Map<string, ImageAttachmentPart> | undefined
    const stable = images.map((part, index) => {
      if (previous[index]?.id !== part.id) byId ??= new Map(previous.map((item) => [item.id, item]))
      const prior = byId ? byId.get(part.id) : previous[index]
      return prior && prior.filename === part.filename && prior.mime === part.mime && prior.dataUrl === part.dataUrl
        ? prior
        : part
    })
    return stable.length === previous.length && stable.every((part, i) => part === previous[i]) ? previous : stable
  })

  /*
   * 电脑控制入口：只有「启用电脑控制 + 允许输入框显示按钮」时才出现。
   *
   * 配置要合并两份：`sync.data.config` 是会话实例启动时的快照，设置页改完不会
   * 立刻回灌；`globalSync.data.config` 就是设置页写的那份。逐键取值——
   * 实例里显式写过的键优先（尊重项目级覆盖），没写的回落到全局配置。
   */
  const computerExperimental = () => {
    const local = sync.data.config.experimental ?? {}
    const global = globalSync.data.config.experimental ?? {}
    return {
      computer_control: local.computer_control ?? global.computer_control,
      computer_control_composer: local.computer_control_composer ?? global.computer_control_composer,
    }
  }
  const computerControlVisible = () =>
    computerExperimental().computer_control === true && computerExperimental().computer_control_composer === true
  const [voiceStorageRevision, setVoiceStorageRevision] = createSignal(0)
  const onVoiceStorageChange = () => setVoiceStorageRevision((revision) => revision + 1)
  window.addEventListener("novaway-voice-settings", onVoiceStorageChange)
  onCleanup(() => window.removeEventListener("novaway-voice-settings", onVoiceStorageChange))
  const voiceConfig = createMemo(() => {
    voiceStorageRevision()
    return {
      ...((globalSync.data.config as Config & { voice?: Record<string, unknown> }).voice ?? {}),
      ...readVoiceSettingsStorage(),
    }
  })
  const voiceEnabled = createMemo(() => voiceConfig().enabled === true)
  const voiceInputActive = createMemo(() => voiceEnabled() && store.mode === "normal" && !store.optimizing)
  const voiceMode = createMemo<"toggle" | "hold">(() => (voiceConfig().mode === "hold" ? "hold" : "toggle"))
  const voiceLanguage = createMemo(
    () => (voiceConfig().language as string | undefined) || (language.locale().startsWith("zh") ? "zh-CN" : "en-US"),
  )
  const voiceEngine = createMemo<"browser" | "local">(() => (voiceConfig().engine === "local" ? "local" : "browser"))
  const voiceEndpoint = createMemo(() => (voiceConfig().local_endpoint as string | undefined) ?? "")
  const voiceModel = createMemo(
    () =>
      (voiceConfig().local_model as string | undefined) ||
      (voiceEndpoint().trim() ? "whisper-1" : "Xenova/whisper-tiny"),
  )
  const computerActions = () => [
    {
      icon: "eye" as const,
      label: language.t("prompt.computer.screenshot"),
      prompt: language.t("prompt.computer.screenshot.prompt"),
    },
    {
      icon: "window-cursor" as const,
      label: language.t("prompt.computer.click"),
      prompt: language.t("prompt.computer.click.prompt"),
    },
    {
      icon: "keyboard" as const,
      label: language.t("prompt.computer.type"),
      prompt: language.t("prompt.computer.type.prompt"),
    },
    {
      icon: "dot-grid" as const,
      label: language.t("prompt.computer.windows"),
      prompt: language.t("prompt.computer.windows.prompt"),
    },
  ]

  const activeGoal = createMemo(() => {
    const id = sessionID()
    if (!id || goalSessionID() !== id) return undefined
    const persisted = persistedGoal()
    const execution =
      store.goalExecution?.sessionID === id
        ? store.goalExecution
        : persisted?.goalId
          ? { ...persisted, sessionID: id }
          : undefined
    return execution
  })

  createEffect(() => {
    const id = sessionID()
    const previous = untrack(goalSessionID)
    setGoalSessionID(id)
    // A goal restored from storage may have no in-memory execution record.
    if (!previous || previous === id || untrack(() => store.goalExecution?.sessionID === id)) return
    // Goal state is session-scoped. Never let a goal from the previous route
    // suppress creation of a new goal in the current session.
    setStore({
      goalExecution: undefined,
      goalState: undefined,
      goalRunning: false,
      goalPaused: false,
      goalCancelling: false,
      goalResuming: false,
      goalStartedAt: undefined,
      goalPausedAt: undefined,
      longTaskRun: undefined,
    })
    prompt.goal.set({ goalMode: false, longTaskEnabled: false })
  })

  // Local persistence is an optimization, not the source of truth: recover a server-side active Goal after a
  // browser profile change or cleared storage. Preserve an in-flight durable launch idempotency key.
  createEffect(() => {
    const id = sessionID()
    const directory = sdk.directory
    const persisted = persistedGoal()
    if (!id || goalSessionID() !== id || activeGoal() || (!persisted?.goalId && persisted?.launchKey)) return
    let disposed = false
    void globalSync
      .sdkForDirectory(directory)
      .goal.listGoals({ sessionId: id })
      .then((response) => {
        const current = persistedGoal()
        if (disposed || activeGoal() || (!current?.goalId && current?.launchKey)) return
        const candidate = latestRecoverableGoal(
          (response.data ?? []) as Array<{
            id: string
            title: string
            status: string
            createdAt?: string | number
            updatedAt?: string | number
            executionConfig?: { mode?: string }
          }>,
        )
        if (!candidate) return
        setStore("goalExecution", { sessionID: id, goalId: candidate.id, title: candidate.title })
        setStore({
          goalRunning: candidate.status === "in_progress",
          goalPaused: candidate.status === "paused" || candidate.status === "blocked",
        })
        prompt.goal.set({ goalMode: false, longTaskEnabled: candidate.executionConfig?.mode === "durable" })
        setPersistedGoal({ goalId: candidate.id, title: candidate.title })
      })
      .catch(() => undefined)
    onCleanup(() => {
      disposed = true
    })
  })

  createEffect(() => {
    const execution = activeGoal()
    if (!execution) return
    const startedAt = execution.startedAt ?? persistedGoal()?.startedAt
    if (startedAt && store.goalStartedAt !== startedAt) setStore("goalStartedAt", startedAt)
  })

  const buttonsSpring = useSpring(() => (store.mode === "normal" ? 1 : 0), { visualDuration: 0.2, bounce: 0 })
  const motion = (value: number) => ({
    opacity: value,
    transform: `scale(${0.98 + value * 0.02})`,
    filter: `blur(${(1 - value) * 2}px)`,
    "pointer-events": value > 0.5 ? ("auto" as const) : ("none" as const),
  })
  const buttons = createMemo(() => motion(buttonsSpring()))
  const shell = createMemo(() => motion(1 - buttonsSpring()))
  const control = createMemo(() => ({ height: "28px", ...buttons() }))
  const [atScope, setAtScope] = createSignal<"rule" | "agent" | undefined>()
  // 输入框左下角的“+”菜单:附件 / 提及 / 斜杠命令收在一个入口里。
  const [addMenuOpen, setAddMenuOpen] = createSignal(false)
  const navigate = useNavigate()
  // 「+」里的计划模式和底部档位选择器读写同一个会话 permissionMode,不是第二个假开关。
  const planModeOn = createMemo(() => permission.mode(sessionID() ?? "", sdk.directory) === "plan")
  const choosePlanMode = () => {
    permission.setMode(sessionID() ?? "", sdk.directory, "plan")
  }
  const [goalSyncFailed, setGoalSyncFailed] = createSignal(false)
  const durableNotice = createMemo(() => {
    const state = store.goalState
    if (goalSyncFailed()) return language.t("prompt.goal.status.disconnected" as never)
    if (!state) return language.t("prompt.goal.status.syncing" as never)
    if (state.executionMode !== "durable") return
    const labels: Record<string, string> = {
      waiting_approval: "approval",
      waiting_input: "input",
      waiting_external: "external",
      verifying: "verifying",
      failed: "failed",
      cancelling: "cancelling",
      ready: "syncing",
    }
    const status = state.runStatus
    if (status && ["paused", "running", "planning", "needs_review"].includes(status)) return
    return language.t(("prompt.goal.status." + (labels[status ?? ""] ?? "syncing")) as never)
  })
  const [goalRevision, refreshGoal] = createSignal(0)
  const goalPollingKey = createMemo(() => {
    const execution = activeGoal()
    if (!execution) return
    return JSON.stringify([execution.sessionID, execution.goalId, goalDirectory()])
  })
  const goalLifetime = createMemo(() => {
    if (!goalPollingKey()) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    return controller.signal
  })
  createEffect(() => {
    goalPollingKey()
    setGoalClock(undefined)
    setGoalSyncFailed(false)
  })
  // Keep the clock separate from the plan snapshot. Calibrate on each poll and tick at second boundaries.
  createEffect(() => {
    const sample = goalClock()
    const started = store.goalStartedAt
    if (!goalPollingKey() || !store.goalState || (!sample && !started)) {
      setGoalElapsed("")
      return
    }
    if (goalSyncFailed() || (store.goalPaused && sample?.running)) return
    const paused = store.goalPaused || (sample && !sample.running)
    const pausedAt = store.goalPausedAt
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = () => {
      const now = Date.now()
      const end = Math.min(now, sample?.until ?? now)
      const ms = sample
        ? sample.ms + (paused ? 0 : Math.max(0, end - sample.at))
        : Math.max(0, (pausedAt ?? now) - (started ?? now))
      const seconds = Math.floor(ms / 1000)
      setGoalElapsed([Math.floor(seconds / 60), String(seconds % 60).padStart(2, "0")].join(":"))
      if (!paused && (sample?.until === undefined || now < sample.until)) timer = setTimeout(tick, 1000 - (ms % 1000))
    }
    tick()
    onCleanup(() => clearTimeout(timer))
  })
  createEffect(() => {
    goalRevision()
    if (!goalPollingKey()) return
    const execution = untrack(activeGoal)
    if (!execution) return
    const directory = untrack(() => sdk.directory)
    const client = globalSync.sdkForDirectory(directory)
    const controller = new AbortController()
    const deadline = () => AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])
    let lastGoalSnapshot: string | undefined
    const refresh = async () => {
      const response = await client.goal
        .getGoal({ sessionId: execution.sessionID, goalId: execution.goalId }, { signal: deadline() })
        .catch(() => undefined)
      if (controller.signal.aborted) return
      const goal = response?.data as
        | {
            id: string
            status: string
            progress: number
            title?: string
            description?: string
            successCriteria?: string[]
            createdAt?: string | number
            updatedAt?: string | number
            runLeaseUntil?: string | number | null
            stop?: GoalRuntime["stop"]
            activeMs?: number
            usage?: GoalRuntime["usage"]
            executionConfig?: {
              maxIterations?: number
              judgeModel?: string
              maxTokens?: number
              maxActiveMs?: number
              verifier?: "judge" | "agent"
              evidenceMinBytes?: number
              mode?: string
              superAgentRunId?: string
              pauseRequested?: boolean
            }
          }
        | undefined
      if (!goal || goal.id !== execution.goalId) {
        setGoalSyncFailed(true)
        return
      }
      const createdAt =
        typeof goal.createdAt === "number"
          ? goal.createdAt
          : typeof goal.createdAt === "string"
            ? Date.parse(goal.createdAt)
            : undefined
      if (!store.goalStartedAt && createdAt && Number.isFinite(createdAt)) setStore("goalStartedAt", createdAt)
      const updatedAt =
        typeof goal.updatedAt === "number"
          ? goal.updatedAt
          : typeof goal.updatedAt === "string"
            ? Date.parse(goal.updatedAt)
            : undefined
      const terminal = goal.status === "completed" || goal.status === "cancelled"
      if (terminal) {
        if (
          goal.status === "completed" &&
          store.goalState &&
          store.goalState.runStatus !== "needs_review" &&
          !store.goalResuming
        ) {
          showToast({ title: language.t("prompt.goal.finished"), description: goal.title ?? execution.title })
        }
        setStore("goalState", {
          status: goal.status,
          progress: goal.progress,
          title: goal.title,
          description: goal.description,
          successCriteria: goal.successCriteria,
          executionConfig: goal.executionConfig,
          executionMode: goal.executionConfig?.mode,
        })
        setStore("goalExecution", undefined)
        setPersistedGoal({ goalId: "", title: "", launchKey: undefined, startedAt: undefined })
        setStore({
          goalRunning: false,
          goalPaused: false,
          goalPausedAt: undefined,
          goalCancelling: false,
          goalResuming: false,
          goalStartedAt: undefined,
        })
        return
      }
      const sampledAt = Date.now()
      const runID = goal.executionConfig?.superAgentRunId
      const runDetail = runID
        ? await sdk
            .request(`${sdk.url}/super-agent/runs/${encodeURIComponent(runID)}`, {
              headers: { "x-novaway-directory": directory },
              signal: deadline(),
            })
            .then(async (response) => (response.ok ? ((await response.json()) as GoalRunDetail) : undefined))
            .catch(() => undefined)
        : undefined
      if (controller.signal.aborted) return
      const runStatus = runDetail?.status
      if (runID && (runDetail?.id !== runID || !runStatus)) {
        setGoalSyncFailed(true)
        return
      }
      const runLeaseUntil =
        typeof goal.runLeaseUntil === "number"
          ? goal.runLeaseUntil
          : typeof goal.runLeaseUntil === "string"
            ? Date.parse(goal.runLeaseUntil)
            : undefined
      const localSessionStatus =
        !runID && goal.status === "in_progress" && runLeaseUntil !== undefined && runLeaseUntil <= Date.now()
          ? await client.session.status(undefined, { signal: deadline() }).catch(() => undefined)
          : undefined
      if (controller.signal.aborted) return
      const localSessionIdle =
        localSessionStatus?.data !== undefined && localSessionStatus.data[execution.sessionID]?.type !== "busy"
      const needsRecovery = goalNeedsRecovery({
        goalStatus: goal.status,
        runLeaseUntil,
        sessionIdle: localSessionIdle,
        now: Date.now(),
      })
      const review =
        runID && runStatus === "needs_review"
          ? await Promise.all([
              sdk.request(`${sdk.url}/super-agent/runs/${encodeURIComponent(runID)}/evidence`, {
                headers: { "x-novaway-directory": directory },
                signal: deadline(),
              }),
              sdk.request(`${sdk.url}/super-agent/runs/${encodeURIComponent(runID)}/verifications`, {
                headers: { "x-novaway-directory": directory },
                signal: deadline(),
              }),
            ])
              .then(async ([evidenceResponse, verificationResponse]) => {
                if (!evidenceResponse.ok || !verificationResponse.ok) return undefined
                const evidence = await evidenceResponse.json()
                const results = await verificationResponse.json()
                if (!Array.isArray(evidence) || !Array.isArray(results)) return
                return goalReview(evidence, results, runDetail?.goal?.acceptanceCriteria)
              })
              .catch(() => undefined)
          : undefined
      if (controller.signal.aborted) return
      // Only supersede older polls once the full response is ready, including run details.
      setGoalSyncFailed(false)
      const activeMs = goal.usage?.activeMs ?? goal.activeMs
      const running = runStatus
        ? ["running", "planning", "ready", "verifying"].includes(runStatus)
        : goal.status === "in_progress" && !needsRecovery
      setGoalClock(
        activeMs !== undefined && Number.isFinite(activeMs)
          ? { ms: Math.max(0, activeMs), at: sampledAt, until: runID ? undefined : runLeaseUntil, running }
          : undefined,
      )
      const nextGoalState = {
        status: goal.status,
        stop: goal.stop,
        usage: goal.usage && {
          turns: goal.usage.turns,
          tokens: goal.usage.tokens,
          maxTokens: goal.usage.maxTokens,
          maxActiveMs: goal.usage.maxActiveMs,
        },
        progress: goal.progress,
        title: goal.title,
        description: goal.description,
        successCriteria: goal.successCriteria,
        executionConfig: goal.executionConfig,
        executionMode: goal.executionConfig?.mode,
        superAgentRunId: runID,
        runStatus,
        steps: goalSteps(runDetail),
        supportsCriterionReview: runDetail?.supportsCriterionReview === true,
        review,
      }
      const goalSnapshot = JSON.stringify(nextGoalState)
      if (goalSnapshot !== lastGoalSnapshot) {
        lastGoalSnapshot = goalSnapshot
        setStore("goalState", () => nextGoalState)
      }
      const nextRunStatus = runStatus ?? goal.status
      if (runID && (store.longTaskRun?.id !== runID || store.longTaskRun.status !== nextRunStatus)) {
        setStore("longTaskRun", { id: runID, status: nextRunStatus })
      }
      if (!running) {
        setStore("goalPaused", true)
        const pausedAt = needsRecovery ? runLeaseUntil : updatedAt
        if (!store.goalPausedAt) setStore("goalPausedAt", pausedAt && Number.isFinite(pausedAt) ? pausedAt : Date.now())
        return
      }
      if (store.goalPaused && !store.goalResuming) {
        setStore({ goalPaused: false, goalPausedAt: undefined })
      }
    }
    createAdaptivePoll(refresh, { fast: 1500, active: () => true })
    onCleanup(() => controller.abort())
  })
  const goalControlsDisabled = createMemo(
    () => !store.goalState || goalSyncFailed() || store.goalCancelling || store.goalResuming,
  )
  const [exportingGoal, setExportingGoal] = createSignal(false)
  const exportGoal = async () => {
    const id = store.goalState?.superAgentRunId
    if (!id || exportingGoal()) return
    const key = goalPollingKey()
    const directory = sdk.directory
    const url = sdk.url + "/super-agent/runs/" + encodeURIComponent(id)
    const signal = AbortSignal.timeout(30_000)
    setExportingGoal(true)
    const report = await goalDiagnostics(id, platform, async (suffix) => {
      const response = await sdk.request(url + suffix, { headers: { "x-novaway-directory": directory }, signal })
      if (!response.ok) throw new Error("Diagnostic request failed")
      return response.json()
    })
      .catch(() => undefined)
      .finally(() => setExportingGoal(false))
    if (key !== goalPollingKey() || id !== store.goalState?.superAgentRunId) return
    if (!report) return showToast({ title: language.t("prompt.goal.exportFailed"), variant: "error" })
    const link = document.createElement("a")
    link.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }))
    link.download = "novaway-goal-" + report.runHash + ".json"
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30_000)
  }
  const reviewGoal = async (item?: { id: string; verifierID?: string }) => {
    const runID = store.goalState?.superAgentRunId
    if (!runID || goalControlsDisabled() || store.goalState?.runStatus !== "needs_review") return
    if (
      item &&
      (!store.goalState.supportsCriterionReview ||
        !store.goalState.review?.pending.some((entry) => entry.id === item.id))
    )
      return
    const key = goalPollingKey()
    setStore("goalResuming", true)
    const result = await sdk
      .request(sdk.url + "/super-agent/runs/" + encodeURIComponent(runID) + "/verify-finish", {
        method: "POST",
        signal: AbortSignal.timeout(60_000),
        headers: { "content-type": "application/json", "x-novaway-directory": sdk.directory },
        body: JSON.stringify({
          verifierID: item?.verifierID ?? "builtin.artifact",
          acceptanceID: item?.id,
          summary: "用户从目标面板请求重新验证",
        }),
      })
      .then(async (response) => {
        if (!response.ok) return
        const data = (await response.json()) as {
          run?: GoalRunDetail
          completed?: boolean
          verifications?: { acceptanceID: string; outcome: string }[]
        }
        if (data.run?.id !== runID) return
        if (data.completed === true && data.run.status === "completed") return "completed"
        if (data.completed === false && data.run.status === "needs_review") {
          if (item && data.verifications?.some((entry) => entry.acceptanceID === item.id && entry.outcome === "pass"))
            return "criterionPassed"
          return "pending"
        }
      })
      .catch(() => undefined)
    if (key !== goalPollingKey() || runID !== store.goalState?.superAgentRunId) return
    setStore("goalResuming", false)
    refreshGoal((value) => value + 1)
    if (result) {
      showToast({
        title: language.t(
          result === "completed"
            ? "prompt.goal.reviewPassed"
            : result === "criterionPassed"
              ? "prompt.goal.criterionPassed"
              : "prompt.goal.reviewPending",
        ),
      })
    } else {
      showToast({
        title: language.t("prompt.goal.reviewFailed" as never),
        description: language.t("prompt.goal.reviewFailedDescription" as never),
        variant: "error",
      })
    }
  }
  const goalCancelDisabled = createMemo(() => {
    if (goalControlsDisabled()) return true
    if (store.goalState?.executionMode !== "durable") return false
    return ![
      "draft",
      "planning",
      "ready",
      "running",
      "waiting_input",
      "waiting_approval",
      "paused",
      "needs_review",
    ].includes(store.goalState.runStatus ?? "")
  })
  const stopGoalMode = async () => {
    const execution = activeGoal()
    if (!execution || goalCancelDisabled()) return
    const key = goalPollingKey()
    const client = globalSync.sdkForDirectory(sdk.directory)
    setStore("goalCancelling", true)
    const runID = store.goalState?.superAgentRunId
    try {
      if (runID) {
        const response = await sdk.request(`${sdk.url}/super-agent/runs/${encodeURIComponent(runID)}/cancel`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-novaway-directory": sdk.directory },
          body: JSON.stringify({}),
        })
        if (response.status !== 404) {
          if (!response.ok) throw new Error("HTTP " + response.status)
          const result = (await response.json()) as { id?: string; status?: string }
          if (result.id !== runID || result.status !== "cancelled") throw new Error("Unexpected cancellation response")
          // Linked runs already update the goal in the same transaction.
          return
        }
      }
      if (!runID) await abort(execution.sessionID).catch(() => {})
      await client.goal.updateGoal({ sessionId: execution.sessionID, goalId: execution.goalId, status: "cancelled" })
    } catch (error) {
      if (goalPollingKey() !== key) return
      showToast({
        title: language.t("prompt.goal.cancelFailed" as never),
        description: `${language.t("prompt.goal.cancelFailedDescription" as never)}${
          error instanceof Error && error.message ? ` (${error.message})` : ""
        }`,
        variant: "error",
      })
    } finally {
      if (goalPollingKey() === key) {
        setStore("goalCancelling", false)
        refreshGoal((value) => value + 1)
      }
    }
  }
  const openGoalMode = () => {
    if (globalChat()) {
      showToast({
        title: language.t("prompt.goal.unavailableTitle" as never),
        description: language.t("prompt.goal.unavailableDescription" as never),
      })
      return
    }
    if (prompt.goal.state.goalMode) {
      prompt.goal.set({ goalMode: false, longTaskEnabled: false })
    } else {
      prompt.goal.set({ goalMode: true, longTaskEnabled: false })
    }
    requestAnimationFrame(() => editorRef?.focus())
  }
  const createGoal = async (
    text: string,
    durable = false,
    targetSessionID = sessionID(),
    directory = sdk.directory,
  ) => {
    const id = targetSessionID
    const title = text.trim().split("\n")[0]?.slice(0, 120) ?? ""
    if (globalChat()) {
      showToast({
        title: language.t("prompt.goal.unavailableTitle" as never),
        description: language.t("prompt.goal.unavailableDescription" as never),
      })
      return undefined
    }
    if (!id || !title || store.goalSaving) return undefined
    setStore("goalSaving", true)
    try {
      const successCriteria = prompt.goal.state.longTaskCriteria
        .split("\n")
        .map((item) => item.trim())
        .filter(Boolean)
      if (successCriteria.length === 0) successCriteria.push(language.t("prompt.goal.defaultCriteria" as never))
      const executionConfig = {
        maxIterations: prompt.goal.state.goalMaxIterations,
        mode: durable ? "durable" : "interactive",
      }
      let createdGoal: { id?: string; status?: string } | undefined
      const launchKey =
        durable && persistedGoal()?.goalId === "" && persistedGoal()?.title === title
          ? persistedGoal()?.launchKey
          : undefined
      if (durable) {
        const requestedToolCalls = Math.floor(Number(prompt.goal.state.longTaskToolBudget))
        const toolCalls = requestedToolCalls > 0 ? Math.min(500, Math.max(1, requestedToolCalls)) : undefined
        const requestKey = launchKey ?? `${id}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`
        // Persist the key before the network request so a lost response can be
        // retried without creating a second Goal/Run.
        setPersistedGoal({ goalId: "", title, launchKey: requestKey })
        const response = await sdk.request(`${sdk.url}/session/${encodeURIComponent(id)}/goals/launch`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-novaway-directory": directory },
          body: JSON.stringify({
            idempotencyKey: requestKey,
            title,
            description: text.trim(),
            successCriteria,
            executionConfig,
            text: text.trim(),
            planningMode: "model",
            budget: toolCalls === undefined ? undefined : { toolCalls },
          }),
        })
        const result = (await response.json().catch(() => undefined)) as
          | { goal?: { id?: string }; run?: { id?: string; status?: string } }
          | undefined
        if (!response.ok) throw new Error(language.t("prompt.goal.launchFailed" as never, { status: response.status }))
        createdGoal = result?.goal
        if (!result?.run?.id) throw new Error(language.t("prompt.goal.runIdMissing" as never))
        setStore("longTaskRun", { id: result.run.id, status: result.run.status ?? "running" })
      } else {
        const created = await sdk.request(`${sdk.url}/session/${encodeURIComponent(id)}/goals`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-novaway-directory": directory },
          body: JSON.stringify({
            title,
            description: text.trim(),
            status: "in_progress",
            successCriteria,
            executionConfig,
          }),
        })
        if (!created.ok) throw new Error(language.t("prompt.goal.createFailed" as never, { status: created.status }))
        createdGoal = (await created.json()) as { id?: string } | undefined
      }
      if (!createdGoal?.id) throw new Error(language.t("prompt.goal.idMissing" as never))
      const startedAt = Date.now()
      setStore("goalExecution", { sessionID: id, goalId: createdGoal.id, title, startedAt })
      setPersistedGoal({ goalId: createdGoal.id, title, startedAt })
      const paused = createdGoal.status === "paused"
      setStore("goalState", {
        status: paused ? "paused" : "in_progress",
        progress: 0,
        stop: undefined,
        usage: undefined,
      })
      setStore({
        goalRunning: !paused,
        goalStartedAt: startedAt,
        goalPausedAt: paused ? startedAt : undefined,
        goalPaused: paused,
        goalCancelling: false,
        goalResuming: false,
        goalText: text.trim(),
      })
      prompt.goal.set({ goalMode: false })
      return { goalId: createdGoal.id, title }
    } catch (error) {
      const description = error instanceof Error ? error.message : language.t("common.requestFailed")
      showToast({ title: language.t("common.requestFailed"), description })
      return undefined
    } finally {
      setStore("goalSaving", false)
    }
  }

  const createLongTask = async (text: string) => {
    const created = await createGoal(text, true)
    return created?.goalId
  }

  /**
   * 「+」里带子级的行（工作区文件 / 插件）在鼠标悬停时向右弹出浮层，
   * 而不是把菜单内容整个换掉。浮层是 Kobalte HoverCard 的 portal，因此不受
   * popover-content 的 overflow:hidden 裁剪；父级 Popover 需要把这些节点当作内容区，
   * 否则点浮层里的搜索框/文件时会先被 outside 判定关掉。
   */
  const [addSubmenu, setAddSubmenu] = createSignal<PromptAddSubmenu | null>(null)
  const flyouts: { workspace?: HTMLElement; teamMode?: HTMLElement } = {}
  const openSubmenu = (name: PromptAddSubmenu) => {
    setAddSubmenu(openPromptAddSubmenu(name))
  }
  const closeSubmenu = (name: PromptAddSubmenu) => {
    setAddSubmenu((current) => closePromptAddSubmenu(current, name))
  }

  const [workspaceQuery, setWorkspaceQuery] = createSignal("")
  const [workspaceHits] = createResource(workspaceQuery, async (query) => {
    const value = query.trim()
    if (!value) return [] as string[]
    return (await files.searchFiles(value)).slice(0, 50)
  })
  const pickWorkspaceFile = (path: string) => {
    closeAddMenu()
    addPart({ type: "file", path, content: "@" + path, start: 0, end: 0 })
  }

  const closeAddMenu = () => {
    setAddMenuOpen(false)
    setAddSubmenu(null)
    setWorkspaceQuery("")
  }

  const openPptTemplateGallery = () => {
    void dialog.show(() => (
      <Suspense fallback={<div class="p-6 text-13-regular text-foreground-subtle">正在加载模板…</div>}>
        <OfficePptTemplateGallery
          current={office.pptTemplate()}
          onSelect={(template) => {
            office.selectPptTemplate(template)
            dialog.close()
          }}
          onCustom={() => {
            void import("@/pages/session/office-custom-template").then((module) =>
              module.openCustomPptTemplateDialog({ office, dialog }),
            )
          }}
        />
      </Suspense>
    ))
  }

  const commentCount = createMemo(() => {
    if (store.mode === "shell") return 0
    return prompt.context.items().filter((item) => !!item.comment?.trim()).length
  })
  const blank = createMemo(
    () => !prompt.current().some((part) => part.type === "image" || /\S/.test(part.content)) && commentCount() === 0,
  )
  const stopping = createMemo(() => working() && blank())
  const tip = () => {
    if (stopping()) {
      return (
        <div class="flex items-center gap-2">
          <span>{language.t("prompt.action.stop")}</span>
          <span class="text-foreground-subtle text-12-medium text-[10px]!">{language.t("common.key.esc")}</span>
        </div>
      )
    }

    if (store.optimizing) {
      return (
        <div class="flex items-center gap-2">
          <span>优化中...</span>
        </div>
      )
    }

    return (
      <div class="flex items-center gap-2">
        <span>{language.t("prompt.action.send")}</span>
        <Icon name="enter" size="small" class="text-foreground-subtle" />
      </div>
    )
  }

  const contextItems = createMemo(() => {
    const items = prompt.context.items()
    if (store.mode !== "shell") return items
    return items.filter((item) => item.type !== "file" || !item.comment?.trim())
  })

  const hasUserPrompt = createMemo(() => {
    const id = sessionID()
    if (!id) return false
    const messages = sync.data.message[id]
    if (!messages) return false
    return messages.some((m) => m.role === "user")
  })

  const [history, setHistory] = persisted(
    Persist.global("prompt-history", ["prompt-history.v1"]),
    createStore<{
      entries: PromptHistoryStoredEntry[]
    }>({
      entries: [],
    }),
  )
  const [shellHistory, setShellHistory] = persisted(
    Persist.global("prompt-history-shell", ["prompt-history-shell.v1"]),
    createStore<{
      entries: PromptHistoryStoredEntry[]
    }>({
      entries: [],
    }),
  )

  const suggest = createMemo(() => !hasUserPrompt())

  const placeholder = createMemo(() => {
    if (officeWorkbenchMode() && store.mode === "normal" && commentCount() === 0) {
      if (officeAgent()?.options?.officeCoordinator === true && language.locale().startsWith("zh"))
        return "描述要完成的工作，或添加文件并说明希望得到的结果…"
      return office.activeAction().placeholder
    }
    return promptPlaceholder({
      mode: store.mode,
      commentCount: commentCount(),
      example: suggest() ? (store.mode === "shell" ? "git status" : language.t(EXAMPLES[store.placeholder])) : "",
      suggest: suggest(),
      t: (key, params) => language.t(key as Parameters<typeof language.t>[0], params as never),
    })
  })

  const historyComments = () => {
    const byID = new Map(comments.all().map((item) => [`${item.file}\n${item.id}`, item] as const))
    return prompt.context.items().flatMap((item) => {
      if (item.type !== "file") return []
      const comment = item.comment?.trim()
      if (!comment) return []

      const selection = item.commentID ? byID.get(`${item.path}\n${item.commentID}`)?.selection : undefined
      const nextSelection =
        selection ??
        (item.selection
          ? ({
              start: item.selection.startLine,
              end: item.selection.endLine,
            } satisfies SelectedLineRange)
          : undefined)
      if (!nextSelection) return []

      return [
        {
          id: item.commentID ?? item.key,
          path: item.path,
          selection: { ...nextSelection },
          comment,
          time: item.commentID ? (byID.get(`${item.path}\n${item.commentID}`)?.time ?? Date.now()) : Date.now(),
          origin: item.commentOrigin,
          preview: item.preview,
        } satisfies PromptHistoryComment,
      ]
    })
  }

  const applyHistoryComments = (items: PromptHistoryComment[]) => {
    comments.replace(
      items.map((item) => ({
        id: item.id,
        file: item.path,
        selection: { ...item.selection },
        comment: item.comment,
        time: item.time,
      })),
    )
    prompt.context.replaceComments(
      items.map((item) => ({
        type: "file" as const,
        path: item.path,
        selection: selectionFromLines(item.selection),
        comment: item.comment,
        commentID: item.id,
        commentOrigin: item.origin,
        preview: item.preview,
      })),
    )
  }

  const applyHistoryPrompt = (entry: PromptHistoryEntry, position: "start" | "end") => {
    const p = entry.prompt
    const length = position === "start" ? 0 : promptLength(p)
    setStore("applyingHistory", true)
    applyHistoryComments(entry.comments)
    prompt.set(p, length)
    requestAnimationFrame(() => {
      editorRef.focus()
      setCursorPosition(editorRef, length)
      setStore("applyingHistory", false)
      queueScroll()
    })
  }

  const getCaretState = () => {
    const selection = window.getSelection()
    const textLength = promptLength(prompt.current())
    if (!selection || selection.rangeCount === 0) {
      return { collapsed: false, cursorPosition: 0, textLength }
    }
    const anchorNode = selection.anchorNode
    if (!anchorNode || !editorRef.contains(anchorNode)) {
      return { collapsed: false, cursorPosition: 0, textLength }
    }
    return {
      collapsed: selection.isCollapsed,
      cursorPosition: getCursorPosition(editorRef),
      textLength,
    }
  }

  const escBlur = () => platform.platform === "desktop" && platform.os === "macos"

  const pick = () => fileInputRef?.click()

  const setMode = (mode: "normal" | "shell") => {
    if (globalChat() && mode === "shell") return
    setStore("mode", mode)
    setStore("popover", null)
    requestAnimationFrame(() => editorRef?.focus())
  }

  const shellModeKey = "mod+shift+x"
  const normalModeKey = "mod+shift+e"

  let goalToggle: HTMLButtonElement | undefined
  let goalEdit: HTMLButtonElement | undefined
  const goalCommand = (args?: string) => {
    const action = args?.trim()
    if (activeGoal()) {
      if (action === "cancel") return void stopGoalMode()
      if (action === "edit") return goalEdit?.click()
      if (action === "pause" || action === "resume") {
        if (store.goalState?.runStatus !== "needs_review" && store.goalPaused === (action === "resume"))
          goalToggle?.click()
        return
      }
      if (action && action !== "status") {
        setEditorText(action)
        prompt.set(
          [{ type: "text", content: action, start: 0, end: action.length }, ...imageAttachments()],
          action.length,
        )
        showToast({ title: language.t("prompt.goal.existing" as never) })
      }
      goalToggle?.focus()
      return
    }
    if (action && ["pause", "resume", "cancel", "edit", "status"].includes(action)) {
      showToast({ title: language.t("prompt.goal.none" as never) })
      return
    }
    if (!prompt.goal.state.goalMode) openGoalMode()
    if (!action) return focusEditorEnd()
    setEditorText(action)
    prompt.set([{ type: "text", content: action, start: 0, end: action.length }, ...imageAttachments()], action.length)
    queueMicrotask(() => void handleSubmit(new Event("submit", { cancelable: true })))
  }

  command.register("prompt-input", () => [
    {
      id: "prompt.goal",
      title: language.t("prompt.goal.menuTitle" as never),
      description: language.t("prompt.goal.slash" as never),
      category: language.t("command.category.session"),
      slash: "goal",
      disabled: globalChat() || store.mode !== "normal",
      onSelect: (_, args) => goalCommand(args),
    },
    {
      id: "file.attach",
      title: language.t("prompt.action.attachFile"),
      category: language.t("command.category.file"),
      keybind: "mod+u",
      disabled: store.mode !== "normal",
      onSelect: pick,
    },
    {
      id: "prompt.mode.shell",
      title: language.t("command.prompt.mode.shell"),
      category: language.t("command.category.session"),
      keybind: shellModeKey,
      disabled: globalChat() || store.mode === "shell",
      onSelect: () => setMode("shell"),
    },
    {
      id: "prompt.mode.normal",
      title: language.t("command.prompt.mode.normal"),
      category: language.t("command.category.session"),
      keybind: normalModeKey,
      disabled: store.mode === "normal",
      onSelect: () => setMode("normal"),
    },
  ])

  const closePopover = () => {
    setStore({ popover: null, slashGroup: undefined })
    setAtScope(undefined)
  }

  const resetHistoryNavigation = (force = false) => {
    if (!force && (store.historyIndex < 0 || store.applyingHistory)) return
    setStore("historyIndex", -1)
    setStore("savedPrompt", null)
  }

  const clearEditor = () => {
    editorRef.innerHTML = ""
  }

  const setEditorText = (text: string) => {
    clearEditor()
    editorRef.textContent = text
  }

  const insertVoiceText = (text: string) => {
    const spoken = text.trim()
    if (!spoken || !editorRef) return
    const current = (editorRef.textContent ?? "").replace(/​/g, "").trimEnd()
    const separator = current && /^[㐀-鿿]/.test(spoken) && /[㐀-鿿，。！？、；：]$/.test(current) ? "" : " "
    const next = current ? `${current}${separator}${spoken}` : spoken
    setEditorText(next)
    setCursorPosition(editorRef, next.length)
    handleInput()
    restoreFocus()
  }

  const focusEditorEnd = () => {
    requestAnimationFrame(() => {
      editorRef.focus()
      const range = document.createRange()
      const selection = window.getSelection()
      range.selectNodeContents(editorRef)
      range.collapse(false)
      selection?.removeAllRanges()
      selection?.addRange(range)
    })
  }

  const currentCursor = () => {
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0 || !editorRef.contains(selection.anchorNode)) return null
    return getCursorPosition(editorRef)
  }

  const restoreFocus = () => {
    const previous = document.activeElement
    requestAnimationFrame(() => {
      if (!editorRef?.isConnected) return
      const active = document.activeElement
      if (active && active !== document.body && active !== previous && active !== editorRef) return
      if (shellRef?.querySelector('[data-action="prompt-model"][aria-expanded="true"]')) return
      const cursor = prompt.cursor() ?? promptLength(prompt.current())
      editorRef.focus()
      setCursorPosition(editorRef, cursor)
      queueScroll()
    })
  }

  const renderEditorWithCursor = (parts: Prompt) => {
    const cursor = currentCursor()
    renderEditor(parts)
    if (cursor !== null) setCursorPosition(editorRef, cursor)
  }

  createEffect(() => {
    if (params.id || !suggest() || prompt.dirty() || store.mode !== "normal") return
    if (commentCount() || officeWorkbenchMode()) return
    createAdaptivePoll(() => setStore("placeholder", (prev) => (prev + 1) % EXAMPLES.length), {
      fast: 6500,
      active: () => true,
      immediate: false,
    })
  })

  const [composing, setComposing] = createSignal(false)
  const isImeComposing = (event: KeyboardEvent) => event.isComposing || composing() || event.keyCode === 229

  const handleBlur = () => {
    prompt.flush()
    closePopover()
    setComposing(false)
  }

  const handleCompositionStart = () => {
    setComposing(true)
  }

  const handleCompositionEnd = () => {
    setComposing(false)
    requestAnimationFrame(() => {
      if (composing()) return
      reconcile(prompt.current().filter((part) => part.type !== "image"))
    })
  }

  const [globalRulesQuery, projectRulesQuery] = useQueries(() => ({
    queries: [
      {
        queryKey: ["settings", "global-rules"],
        queryFn: () => sdk.client.settings.rule.list({ scope: "global" }).then((x) => x.data ?? []),
        staleTime: Infinity,
        refetchOnWindowFocus: false,
      },
      {
        queryKey: ["settings", "project-rules", pathKey(sdk.directory)],
        queryFn: () => sdk.client.settings.rule.list({ scope: "project" }).then((x) => x.data ?? []),
        staleTime: Infinity,
        refetchOnWindowFocus: false,
      },
    ],
  }))

  const ruleList = createMemo(() =>
    Array.from(
      new Map(
        [...(globalRulesQuery.data ?? []), ...(projectRulesQuery.data ?? [])].map((rule) => [
          rule.name,
          {
            type: "rule" as const,
            name: rule.name,
            display: rule.name,
            description: typeof rule.data.description === "string" ? rule.data.description : undefined,
          },
        ]),
      ).values(),
    ).sort((a, b) => a.name.localeCompare(b.name)),
  )

  const agentList = createMemo(() =>
    sync.data.agent
      .filter((agent) => !agent.hidden && agent.mode !== "primary")
      .map(
        (agent): AtOption => ({
          type: "agent",
          name: agent.name,
          display: agentDisplayName(agent.name, agent.options),
        }),
      ),
  )
  const insertRuleMention = (name: string) => {
    const selection = window.getSelection()
    if (!selection) return false

    if (selection.rangeCount === 0 || !editorRef.contains(selection.anchorNode)) {
      editorRef.focus()
      const cursor = prompt.cursor() ?? promptLength(prompt.current())
      setCursorPosition(editorRef, cursor)
    }

    if (selection.rangeCount === 0) return false
    const range = selection.getRangeAt(0)
    if (!editorRef.contains(range.startContainer)) return false

    const cursorPosition = getCursorPosition(editorRef)
    const rawText = prompt
      .current()
      .map((p) => ("content" in p ? p.content : ""))
      .join("")
    const start = mentionStart(rawText, cursorPosition)
    const content = `@${name} `

    if (start >= 0) {
      setRangeEdge(editorRef, range, "start", start)
      setRangeEdge(editorRef, range, "end", cursorPosition)
    }

    range.deleteContents()
    const fragment = createTextFragment(content)
    const last = fragment.lastChild
    range.insertNode(fragment)
    if (last) {
      range.setStart(last, last.textContent?.length ?? 0)
      range.collapse(true)
      selection.removeAllRanges()
      selection.addRange(range)
    }

    handleInput()
    closePopover()
    return true
  }

  const handleAtSelect = (option: AtOption | undefined) => {
    if (!option) return
    if (option.type === "category") {
      setAtScope(option.category)
      queueMicrotask(() => atOnInput(""))
      return
    }
    if (option.type === "rule") {
      insertRuleMention(option.name)
      return
    }
    if (option.type === "agent") {
      addPart({ type: "agent", name: option.name, content: "@" + option.name, start: 0, end: 0 })
    } else {
      addPart({ type: "file", path: option.path, content: "@" + option.path, start: 0, end: 0 })
    }
  }

  const atKey = (x: AtOption | undefined) => {
    if (!x) return ""
    if (x.type === "category") return `category:${x.category}`
    if (x.type === "rule") return `rule:${x.name}`
    return x.type === "agent" ? `agent:${x.name}` : `file:${x.path}`
  }

  const {
    flat: atFlat,
    active: atActive,
    setActive: setAtActive,
    onInput: atOnInput,
    onKeyDown: atOnKeyDown,
  } = useFilteredList<AtOption>({
    items: async (query) => {
      if (atScope() === "rule") return ruleList()
      if (atScope() === "agent") return agentList()
      return [
        {
          type: "category" as const,
          category: "rule" as const,
          display: language.t("prompt.at.category.rules"),
          description: language.t("prompt.at.category.rules.description"),
        },
        {
          type: "category" as const,
          category: "agent" as const,
          display: language.t("prompt.at.category.agents"),
          description: language.t("prompt.at.category.agents.description"),
        },
      ].filter((item) => {
        const value = query.trim().toLocaleLowerCase()
        if (!value) return true
        return [item.display, item.description, item.category].some((part) => part.toLocaleLowerCase().includes(value))
      })
    },
    key: atKey,
    filterKeys: ["display", "description"],
    groupBy: (item) => {
      if (item.type === "category") return "category"
      if (item.type === "rule") return "rule"
      if (item.type === "agent") return "agent"
      if (item.recent) return "recent"
      return "file"
    },
    sortGroupsBy: (a, b) => {
      const rank = (category: string) => {
        if (category === "category") return 0
        if (category === "rule") return 1
        if (category === "agent") return 2
        if (category === "recent") return 3
        return 4
      }
      return rank(a.category) - rank(b.category)
    },
    onSelect: handleAtSelect,
  })

  createEffect(() => {
    if (store.popover === "slash" && !globalChat()) void globalSync.ensureCommands(sdk.directory)
  })

  const slashCommands = createMemo<SlashCommand[]>(() => {
    const builtin = command.options
      .filter(
        (opt) =>
          !opt.disabled &&
          !opt.id.startsWith("suggested.") &&
          opt.slash &&
          !hiddenSlashCommandIDs.has(opt.id) &&
          (!globalChat() || ["model.choose", "session.new"].includes(opt.id)),
      )
      .map((opt) =>
        slashCommand({
          id: opt.id,
          trigger: opt.slash!,
          title: opt.title,
          description: opt.description,
          keybind: opt.keybind,
          type: "builtin",
        }),
      )

    const custom = (globalChat() ? [] : sync.data.command).map((cmd) =>
      slashCommand({
        id: "custom." + cmd.name,
        trigger: cmd.name,
        title: cmd.name,
        description: cmd.description,
        type: "custom",
        group: cmd.source === "skill" || cmd.source === "mcp" ? cmd.source : undefined,
      }),
    )

    return [...custom, ...builtin]
  })

  const categories = createMemo(() => slashCategories(slashCommands()))
  const slashScope = createMemo(() => categories().find((item) => item.group === store.slashGroup))

  // `/compact keep the API changes` → args after the slash command name.
  const slashArgs = (trigger?: string) => {
    if (!trigger) return undefined
    const text = (prompt.current() ?? [])
      .filter((part) => part.type === "text")
      .map((part) => (part.type === "text" ? part.content : ""))
      .join("")
    const match = text.match(/^\/(\S+)(?:\s+([\s\S]*))?$/)
    if (!match || match[1] !== trigger) return undefined
    return match[2]?.trim() || undefined
  }

  const handleSlashSelect = (cmd: SlashItem | undefined) => {
    if (!cmd) return
    if (cmd.type === "category") {
      if (!slashScope()) slashChildren.clear()
      slashRoot.setActive(cmd.id)
      setStore("slashGroup", cmd.group)
      return
    }
    const args = slashArgs(cmd.trigger)
    closePopover()
    const images = imageAttachments()

    if (cmd.type === "custom") {
      const text = `/${cmd.trigger} `
      setEditorText(text)
      prompt.set([{ type: "text", content: text, start: 0, end: text.length }, ...images], text.length)
      focusEditorEnd()
      return
    }

    clearEditor()
    prompt.set([...DEFAULT_PROMPT, ...images], 0)
    command.trigger(cmd.id, "slash", args)
  }

  const slashRoot = useFilteredList<SlashItem>({
    preserveSelection: true,
    items: (query) => (query ? slashCommands() : [...categories(), ...slashCommands().filter((item) => !item.group)]),
    key: (item) => item.id,
    filterKeys: ["trigger", "title"],
    onSelect: handleSlashSelect,
  })
  const slashChildren = useFilteredList<SlashCommand>({
    preserveSelection: true,
    items: () => slashScope()?.items ?? [],
    key: (item) => item.id,
    filterKeys: ["trigger", "title"],
    onSelect: handleSlashSelect,
  })
  const slashList = () => (slashScope() ? slashChildren : slashRoot)
  const slashBack = () => {
    setStore("slashGroup", undefined)
    slashRoot.onInput(slashChildren.filter())
  }

  const createPill = (part: FileAttachmentPart | AgentPart) => {
    const pill = document.createElement("span")
    pill.textContent = part.content
    pill.setAttribute("data-type", part.type)
    if (part.type === "file") pill.setAttribute("data-path", part.path)
    if (part.type === "agent") pill.setAttribute("data-name", part.name)
    pill.setAttribute("contenteditable", "false")
    pill.style.userSelect = "text"
    pill.style.cursor = "default"
    return pill
  }

  const isNormalizedEditor = () =>
    Array.from(editorRef.childNodes).every((node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent ?? ""
        if (!text.includes("\u200B")) return true
        if (text !== "\u200B") return false

        const prev = node.previousSibling
        const next = node.nextSibling
        const prevIsBr = prev?.nodeType === Node.ELEMENT_NODE && (prev as HTMLElement).tagName === "BR"
        return !!prevIsBr && !next
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return false
      const el = node as HTMLElement
      if (el.dataset.type === "file") return true
      if (el.dataset.type === "agent") return true
      return el.tagName === "BR"
    })

  const renderEditor = (parts: Prompt) => {
    clearEditor()
    for (const part of parts) {
      if (part.type === "text") {
        editorRef.appendChild(createTextFragment(part.content))
        continue
      }
      if (part.type === "file" || part.type === "agent") {
        editorRef.appendChild(createPill(part))
      }
    }

    const last = editorRef.lastChild
    if (last?.nodeType === Node.ELEMENT_NODE && (last as HTMLElement).tagName === "BR") {
      editorRef.appendChild(document.createTextNode("\u200B"))
    }
  }

  // Auto-scroll active command into view when navigating with keyboard
  createEffect(() => {
    const activeId = slashList().active()
    if (!activeId || !slashPopoverRef) return

    requestAnimationFrame(() => {
      const element = slashPopoverRef.querySelector(`[data-slash-id="${activeId}"]`)
      element?.scrollIntoView({ block: "nearest", behavior: "smooth" })
    })
  })

  createEffect(() => {
    const activeId = atActive()
    if (!activeId || !slashPopoverRef) return

    requestAnimationFrame(() => {
      const element = slashPopoverRef.querySelector('[data-at-active="true"]')
      element?.scrollIntoView({ block: "nearest", behavior: "smooth" })
    })
  })
  const selectPopoverActive = () => {
    if (store.popover === "at") {
      const items = atFlat()
      if (items.length === 0) return
      const active = atActive()
      const item = items.find((entry) => atKey(entry) === active) ?? items[0]
      handleAtSelect(item)
      return
    }

    if (store.popover === "slash") {
      const items = slashList().flat()
      if (items.length === 0) return
      const active = slashList().active()
      const item = items.find((entry) => entry.id === active) ?? items[0]
      handleSlashSelect(item)
    }
  }

  const reconcile = (input: Prompt) => {
    if (mirror.input) {
      mirror.input = false
      if (isNormalizedEditor()) return

      renderEditorWithCursor(input)
      return
    }

    const dom = parseFromDOM()
    if (isNormalizedEditor() && isPromptEqual(input, dom)) return

    renderEditorWithCursor(input)
  }

  createEffect(
    on(
      () => prompt.current(),
      (parts) => {
        if (composing()) return
        reconcile(parts.filter((part) => part.type !== "image"))
      },
    ),
  )

  const parseFromDOM = (): Prompt => {
    const only = editorRef.firstChild
    if (only && only === editorRef.lastChild && only.nodeType === Node.TEXT_NODE) {
      const content = only.nodeValue
      if (content && !/[\r\u200B]/.test(content)) {
        return [{ type: "text", content, start: 0, end: content.length }]
      }
    }
    const parts: Prompt = []
    let position = 0
    let buffer = ""

    const flushText = () => {
      let content = buffer
      if (content.includes("\r")) content = content.replace(/\r\n?/g, "\n")
      if (content.includes("\u200B")) content = content.replace(/\u200B/g, "")
      buffer = ""
      if (!content) return
      parts.push({ type: "text", content, start: position, end: position + content.length })
      position += content.length
    }

    const pushFile = (file: HTMLElement) => {
      const content = file.textContent ?? ""
      parts.push({
        type: "file",
        path: file.dataset.path!,
        content,
        start: position,
        end: position + content.length,
      })
      position += content.length
    }

    const pushAgent = (agent: HTMLElement) => {
      const content = agent.textContent ?? ""
      parts.push({
        type: "agent",
        name: agent.dataset.name!,
        content,
        start: position,
        end: position + content.length,
      })
      position += content.length
    }

    const visit = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        buffer += node.textContent ?? ""
        return
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return

      const el = node as HTMLElement
      if (el.dataset.type === "file") {
        flushText()
        pushFile(el)
        return
      }
      if (el.dataset.type === "agent") {
        flushText()
        pushAgent(el)
        return
      }
      if (el.tagName === "BR") {
        buffer += "\n"
        return
      }

      for (const child of Array.from(el.childNodes)) {
        visit(child)
      }
    }

    const children = Array.from(editorRef.childNodes)
    children.forEach((child, index) => {
      const isBlock = child.nodeType === Node.ELEMENT_NODE && ["DIV", "P"].includes((child as HTMLElement).tagName)
      visit(child)
      if (isBlock && index < children.length - 1) {
        buffer += "\n"
      }
    })

    flushText()

    if (parts.length === 0) parts.push(...DEFAULT_PROMPT)
    return parts
  }

  const [menuHeight, setMenuHeight] = createSignal(320)
  const [expandedEditor, setExpandedEditor] = createSignal(false)
  const [versions, setVersions] = createSignal<{ parts: Prompt; text: string; time: number }[]>([])
  const draftScope = () => JSON.stringify([sdk.directory, sessionID(), store.mode])
  let snapshotTimer: number | undefined
  const rememberDraft = () => {
    if (store.mode !== "normal" || composing()) return
    const parts = prompt.current().filter((part) => part.type !== "image")
    const text = parts.map((part) => part.content).join("")
    if (!text.trim() || versions()[0]?.text === text) return
    const entry = { parts: structuredClone(unwrap(parts)), text, time: Date.now() }
    setVersions((old) => [entry, ...old.filter((item) => item.text !== text)].slice(0, 10))
  }
  const clearVersions = () => {
    window.clearTimeout(snapshotTimer)
    setVersions([])
  }
  createEffect(
    on(draftScope, () => {
      clearVersions()
      setExpandedEditor(false)
    }),
  )
  onCleanup(() => window.clearTimeout(snapshotTimer))
  const toggleEditor = () => {
    setExpandedEditor((open) => !open)
    requestAnimationFrame(() => {
      editorRef?.focus({ preventScroll: true })
      queueScroll()
    })
  }
  const showVersions = () => {
    const scope = draftScope()
    dialog.show(() => (
      <Dialog title={language.t("prompt.drafts.title")}>
        <div class="flex flex-col gap-2 px-4 pb-4" data-component="draft-history">
          <p class="text-12-regular text-foreground-subtle">{language.t("prompt.drafts.hint")}</p>
          <div class="max-h-[50vh] overflow-y-auto">
            <For each={versions()} fallback={<p class="py-4 text-13-regular">{language.t("prompt.drafts.empty")}</p>}>
              {(version) => (
                <button
                  type="button"
                  class="block w-full rounded-lg p-2 text-left hover:bg-hover"
                  onClick={() => {
                    if (draftScope() !== scope || store.optimizing) return
                    window.clearTimeout(snapshotTimer)
                    rememberDraft()
                    resetHistoryNavigation()
                    mirror.input = false
                    const length = promptLength(version.parts)
                    prompt.set([...structuredClone(version.parts), ...imageAttachments()], length)
                    dialog.close()
                    requestAnimationFrame(() => {
                      if (!editorRef?.isConnected || draftScope() !== scope) return
                      editorRef.focus()
                      setCursorPosition(editorRef, length)
                      queueScroll()
                    })
                  }}
                >
                  <span class="text-11-regular text-foreground-subtle">
                    {new Date(version.time).toLocaleTimeString()}
                  </span>
                  <span class="line-clamp-2 whitespace-pre-wrap break-all text-13-regular">{version.text}</span>
                </button>
              )}
            </For>
          </div>
          <Show when={versions().length}>
            <button
              type="button"
              class="self-end rounded-md px-2 py-1 text-12-regular hover:bg-hover"
              onClick={clearVersions}
            >
              {language.t("prompt.drafts.clear")}
            </button>
          </Show>
        </div>
      </Dialog>
    ))
  }

  const handleInput = () => {
    const rawParts = parseFromDOM()
    const images = imageAttachments()
    const selection = window.getSelection()
    const cursorPosition =
      selection?.rangeCount && atEditorEnd(selection.getRangeAt(0))
        ? promptLength(rawParts)
        : getCursorPosition(editorRef)
    const rawText =
      rawParts.length === 1 && rawParts[0]?.type === "text"
        ? rawParts[0].content
        : rawParts.map((p) => ("content" in p ? p.content : "")).join("")
    const hasNonText = rawParts.some((part) => part.type !== "text")
    const shouldReset =
      !hasNonText && images.length === 0 && !/[^\n]/.test(rawText) && !/[^\u200B]/.test(editorRef.textContent ?? "")

    window.clearTimeout(snapshotTimer)
    if (!rawText.trim() && !hasNonText) rememberDraft()
    else if (store.mode === "normal") snapshotTimer = window.setTimeout(rememberDraft, 1500)
    if (shouldReset) {
      closePopover()
      resetHistoryNavigation()
      if (prompt.dirty()) {
        mirror.input = true
        prompt.set(DEFAULT_PROMPT, 0)
      }
      if (store.optimizeSnapshot !== null) setStore("optimizeSnapshot", null)
      queueScroll()
      return
    }

    const shellMode = store.mode === "shell"

    if (!shellMode) {
      const start = mentionStart(rawText, cursorPosition)
      const slashMatch = rawText.match(/^\/(\S*)(?:[\t ]+([\s\S]*))?$/)
      // Trailing text is only accepted for a known slash command (`/compact x`),
      // so a message that merely starts with a slash path is not treated as one.
      const slashKnown = !!slashMatch && slashCommands().some((cmd) => cmd.trigger === slashMatch[1])

      if (start >= 0) {
        if (store.popover !== "at") setAtScope(undefined)
        atOnInput(rawText.slice(start + 1, cursorPosition))
        setStore("popover", "at")
      } else if (slashMatch && (slashMatch[2] === undefined || slashKnown)) {
        if (store.popover !== "slash") setStore("slashGroup", undefined)
        slashList().onInput(slashMatch[1])
        setStore("popover", "slash")
      } else {
        closePopover()
      }
    } else {
      closePopover()
    }

    resetHistoryNavigation()

    mirror.input = true
    prompt.edit([...rawParts, ...images], cursorPosition)
    queueScroll()
  }

  const addPart = (part: ContentPart) => {
    if (part.type === "image") return false

    const selection = window.getSelection()
    if (!selection) return false

    if (selection.rangeCount === 0 || !editorRef.contains(selection.anchorNode)) {
      editorRef.focus()
      const cursor = prompt.cursor() ?? promptLength(prompt.current())
      setCursorPosition(editorRef, cursor)
    }

    if (selection.rangeCount === 0) return false
    const range = selection.getRangeAt(0)
    if (!editorRef.contains(range.startContainer)) return false

    if (part.type === "file" || part.type === "agent") {
      const cursorPosition = getCursorPosition(editorRef)
      const rawText = prompt
        .current()
        .map((p) => ("content" in p ? p.content : ""))
        .join("")
      const start = mentionStart(rawText, cursorPosition)
      const pill = createPill(part)
      const gap = document.createTextNode(" ")

      if (start >= 0) {
        setRangeEdge(editorRef, range, "start", start)
        setRangeEdge(editorRef, range, "end", cursorPosition)
      }

      range.deleteContents()
      range.insertNode(gap)
      range.insertNode(pill)
      range.setStartAfter(gap)
      range.collapse(true)
      selection.removeAllRanges()
      selection.addRange(range)
    }

    if (part.type === "text") {
      const fragment = createTextFragment(part.content)
      const last = fragment.lastChild
      range.deleteContents()
      range.insertNode(fragment)
      if (last) {
        if (last.nodeType === Node.TEXT_NODE) {
          const text = last.textContent ?? ""
          if (text === "\u200B") {
            range.setStart(last, 0)
          }
          if (text !== "\u200B") {
            range.setStart(last, text.length)
          }
        }
        if (last.nodeType !== Node.TEXT_NODE) {
          const isBreak = last.nodeType === Node.ELEMENT_NODE && (last as HTMLElement).tagName === "BR"
          const next = last.nextSibling
          const emptyText = next?.nodeType === Node.TEXT_NODE && (next.textContent ?? "") === ""
          if (isBreak && (!next || emptyText)) {
            const placeholder = next && emptyText ? next : document.createTextNode("\u200B")
            if (!next) last.parentNode?.insertBefore(placeholder, null)
            placeholder.textContent = "\u200B"
            range.setStart(placeholder, 0)
          } else {
            range.setStartAfter(last)
          }
        }
      }
      range.collapse(true)
      selection.removeAllRanges()
      selection.addRange(range)
    }

    handleInput()
    closePopover()
    return true
  }

  /**
   * 从「+」菜单里插入 `@` / `/` 并打开对应的浮层。
   *
   * 不能同步做：Popover 关闭时 Kobalte 会把焦点还给 `+` 触发按钮，
   * 紧接着的 `editorRef.focus()` 会被它覆盖 —— 编辑器立刻 blur，
   * `handleBlur` 的 `closePopover()` 又把刚打开的菜单关掉，
   * 表现就是"点了提及/命令没反应"。
   *
   * 所以先关菜单，等一帧（焦点归位之后）再聚焦 + 插入，最后再补一次校验：
   * 万一焦点还是被抢走、浮层被关掉，就在不重复插入字符的前提下把它重新打开。
   */
  const insertTriggerChar = (char: "@" | "/") => {
    setAddMenuOpen(false)
    const openPopover = () => {
      if (char === "@") {
        setAtScope(undefined)
        atOnInput("")
        setStore("popover", "at")
        return
      }
      slashRoot.onInput("")
      setStore({ popover: "slash", slashGroup: undefined })
    }
    const insert = () => {
      const editor = editorRef
      if (!editor) return
      editor.focus()
      const inserted = addPart({ type: "text", content: char, start: 0, end: 0 })
      if (!inserted) {
        // 编辑器里没有可用光标（刚聚焦、选区还没落到内容上）：退化成整段追加。
        const current = prompt
          .current()
          .map((part) => ("content" in part ? part.content : ""))
          .join("")
        const next = current + char
        prompt.set([{ type: "text", content: next, start: 0, end: next.length }], next.length)
        setEditorText(next)
        focusEditorEnd()
      }
      openPopover()
    }
    requestAnimationFrame(() => {
      insert()
      // 补一帧：焦点若被 Popover 收走，blur 会把浮层关掉，这里重新聚焦并重开。
      requestAnimationFrame(() => {
        const editor = editorRef
        if (!editor) return
        if (!editor.contains(document.activeElement)) editor.focus()
        if (store.popover === null) openPopover()
      })
    })
  }

  const addToHistory = (prompt: Prompt, mode: "normal" | "shell") => {
    const currentHistory = mode === "shell" ? shellHistory : history
    const setCurrentHistory = mode === "shell" ? setShellHistory : setHistory
    const next = prependHistoryEntry(currentHistory.entries, prompt, mode === "shell" ? [] : historyComments())
    if (next === currentHistory.entries) return
    setCurrentHistory("entries", next)
  }

  createEffect(
    on(
      () => props.edit?.id,
      (id) => {
        const edit = props.edit
        if (!id || !edit) return

        for (const item of prompt.context.items()) {
          prompt.context.remove(item.key)
        }

        for (const item of edit.context) {
          if (item.type !== "file") continue
          prompt.context.add({
            type: "file",
            path: item.path,
            selection: item.selection,
            comment: item.comment,
            commentID: item.commentID,
            commentOrigin: item.commentOrigin,
            preview: item.preview,
          })
        }

        setStore("mode", "normal")
        setStore("popover", null)
        setStore("historyIndex", -1)
        setStore("savedPrompt", null)
        prompt.set(edit.prompt, promptLength(edit.prompt))
        requestAnimationFrame(() => {
          editorRef.focus()
          setCursorPosition(editorRef, promptLength(edit.prompt))
          queueScroll()
        })
        props.onEditLoaded?.()
      },
      { defer: true },
    ),
  )

  const navigateHistory = (direction: "up" | "down") => {
    const result = navigatePromptHistory({
      direction,
      entries: store.mode === "shell" ? shellHistory.entries : history.entries,
      historyIndex: store.historyIndex,
      currentPrompt: prompt.current(),
      currentComments: historyComments(),
      savedPrompt: store.savedPrompt,
    })
    if (!result.handled) return false
    setStore("historyIndex", result.historyIndex)
    setStore("savedPrompt", result.savedPrompt)
    applyHistoryPrompt(result.entry, result.cursor)
    return true
  }

  const composer = Symbol("materials-composer")
  const { addAttachments, removeAttachment, moveAttachment, clearAttachments, handlePaste } = createPromptAttachments({
    composer,
    scope: () => JSON.stringify([params.dir, sessionID()]),
    sessionID,
    directory: () => sdk.directory,
    editor: () => editorRef,
    isDialogActive: () => !!dialog.active,
    setDraggingType: (type) => setStore("draggingType", type),
    focusEditor: () => {
      editorRef.focus()
      setCursorPosition(editorRef, promptLength(prompt.current()))
    },
    addPart,
    readClipboardImage: platform.readClipboardImage,
  })

  const transformPrompt = (value: Prompt) => {
    if (store.mode !== "normal" || (!officeWorkbenchMode() && !officeViaCreova())) return value
    const launchConfig = officeViaCreova() ? office.selectedLaunchConfig() : office.launchConfig()
    return import("@/pages/session/office-agent-prompt").then((module) =>
      module.transformOfficePrompt({
        prompt: value,
        actionID: office.activeID(),
        coordinator: officeAgent()?.options?.officeCoordinator === true,
        skillName: officeAgent()?.options?.defaultSkill as string | undefined,
        quickMode: office.quickMode(),
        pptTemplate: office.pptTemplate(),
        launchConfig,
        delegated: officeViaCreova(),
      }),
    )
  }
  const accepting = createMemo(() => {
    const id = sessionID()
    if (!id) return permission.isAutoAcceptingDirectory(sdk.directory)
    return permission.isAutoAccepting(id, sdk.directory)
  })
  const autoAcceptEffective = createMemo(() => accepting())
  const autoAcceptTooltip = createMemo(() =>
    autoAcceptEffective() ? language.t("permissions.prompt.tooltip.on") : language.t("permissions.prompt.tooltip.off"),
  )

  const {
    abort,
    handleSubmit: submitPrompt,
    stopPhase,
    confirmStopped,
    disposeStopConfirmation,
  } = createPromptSubmit({
    sessionID,
    info,
    imageAttachments,
    commentCount,
    autoAccept: () => accepting(),
    permissionMode: () => permission.mode(sessionID(), sdk.directory),
    mode: () => store.mode,
    working,
    editor: () => editorRef,
    queueScroll,
    promptLength,
    addToHistory,
    resetHistoryNavigation: () => {
      resetHistoryNavigation(true)
    },
    setMode: (mode) => setStore("mode", mode),
    setPopover: (popover) => setStore("popover", popover),
    newSessionWorktree: () => props.newSessionWorktree,
    onNewSessionWorktreeReset: props.onNewSessionWorktreeReset,
    shouldQueue: props.shouldQueue,
    onQueue: props.onQueue,
    onAbort: () => {
      props.onAbort?.()
      if (store.goalCancelling || store.goalPaused || !activeGoal()) return
      // Interactive leases are paused by session.abort. Background runs have their own checkpoint endpoint.
      if (store.goalState?.superAgentRunId && ["planning", "running"].includes(store.goalState.runStatus ?? "")) {
        goalToggle?.click()
      }
    },
    onSubmit: props.onSubmit,
    transformPrompt,
    onSessionCreated: props.onSessionCreated,
    goalExecution: () => (store.goalPaused ? undefined : store.goalExecution),
    createGoal,
    goalMode: () => prompt.goal.state.goalMode,
    goalMaxIterations: () => prompt.goal.state.goalMaxIterations,
    longTask: () => ({ enabled: prompt.goal.state.longTaskEnabled }),
    createLongTask,
  })

  const pendingStop = () => stopPhase(sessionID() ?? "")
  const pendingStopLabel = () =>
    language.t(pendingStop() === "requesting" ? "prompt.action.stopRequesting" : "prompt.action.stopWaiting")
  createEffect(() => {
    const id = sessionID()
    if (!id || !pendingStop() || working()) return
    confirmStopped(id)
    if (untrack(activeGoal)) refreshGoal((revision) => revision + 1)
  })
  onCleanup(disposeStopConfirmation)

  const handleSubmit = (event: Event) => {
    return submitPrompt(event)
  }
  let submittedAutoKey: string | undefined

  createEffect(() => {
    const key = props.autoSubmitKey
    if (!key) return
    if (submittedAutoKey === key) return
    if (officeWorkbenchMode() && !office.ready()) return
    if (blank() || working() || store.optimizing) return

    submittedAutoKey = key
    queueMicrotask(() => void handleSubmit(new Event("submit", { cancelable: true })))
  })

  const interruptTask = () => {
    if (working()) {
      void abort()
      return true
    }
    if (!activeGoal() || store.goalPaused || durableNotice() || store.goalState?.runStatus === "needs_review")
      return false
    if (!goalToggle || goalToggle.disabled) return false
    goalToggle.click()
    return true
  }

  const handleKeyDown = (event: KeyboardEvent) => {
    if (
      !isImeComposing(event) &&
      store.mode === "normal" &&
      store.popover === null &&
      ((event.key === "Escape" && expandedEditor()) ||
        (event.code === "Space" && event.shiftKey && (event.ctrlKey || event.metaKey) && !event.altKey))
    ) {
      event.preventDefault()
      event.stopPropagation()
      toggleEditor()
      return
    }
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "u") {
      event.preventDefault()
      if (store.mode !== "normal") return
      pick()
      return
    }

    if (event.key === "Backspace") {
      const selection = window.getSelection()
      if (selection && selection.isCollapsed) {
        const node = selection.anchorNode
        const offset = selection.anchorOffset
        if (node && node.nodeType === Node.TEXT_NODE) {
          const text = node.textContent ?? ""
          if (/^\u200B+$/.test(text) && offset > 0) {
            const range = document.createRange()
            range.setStart(node, 0)
            range.collapse(true)
            selection.removeAllRanges()
            selection.addRange(range)
          }
        }
      }
    }

    if (!globalChat() && event.key === "!" && store.mode === "normal") {
      const cursorPosition = getCursorPosition(editorRef)
      if (cursorPosition === 0) {
        setStore("mode", "shell")
        setStore("popover", null)
        event.preventDefault()
        return
      }
    }

    if (event.key === "Escape") {
      if (store.popover) {
        if (store.popover === "slash" && slashScope()) slashBack()
        else closePopover()
        event.preventDefault()
        event.stopPropagation()
        return
      }

      if (store.mode === "shell") {
        setStore("mode", "normal")
        event.preventDefault()
        event.stopPropagation()
        return
      }

      if (!isImeComposing(event) && interruptTask()) {
        event.preventDefault()
        event.stopPropagation()
        return
      }

      if (escBlur()) {
        editorRef.blur()
        event.preventDefault()
        event.stopPropagation()
        return
      }
    }

    if (store.mode === "shell") {
      const { collapsed, cursorPosition, textLength } = getCaretState()
      if (event.key === "Backspace" && collapsed && cursorPosition === 0 && textLength === 0) {
        setStore("mode", "normal")
        event.preventDefault()
        return
      }
    }

    // Handle Shift+Enter BEFORE IME check - Shift+Enter is never used for IME input
    // and should always insert a newline regardless of composition state
    if (event.key === "Enter" && event.shiftKey) {
      addPart({ type: "text", content: "\n", start: 0, end: 0 })
      event.preventDefault()
      return
    }

    if (event.key === "Enter" && isImeComposing(event)) {
      return
    }

    const ctrl = event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey

    if (store.popover) {
      if (
        store.popover === "slash" &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !isImeComposing(event)
      ) {
        if (event.key === "ArrowLeft" && slashScope() && !slashChildren.filter()) {
          slashBack()
          event.preventDefault()
          return
        }
        if (event.key === "ArrowRight" && !slashScope()) {
          const item = slashRoot.flat().find((item) => item.id === slashRoot.active())
          if (item?.type === "category") {
            handleSlashSelect(item)
            event.preventDefault()
            return
          }
        }
      }
      if (event.key === "Tab") {
        selectPopoverActive()
        event.preventDefault()
        return
      }
      const nav = event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "Enter"
      const ctrlNav = ctrl && (event.key === "n" || event.key === "p")
      if (nav || ctrlNav) {
        if (store.popover === "at") {
          atOnKeyDown(event)
          event.preventDefault()
          return
        }
        if (store.popover === "slash") {
          slashList().onKeyDown(event)
        }
        event.preventDefault()
        return
      }
    }

    if (ctrl && event.code === "KeyG") {
      if (store.popover) {
        closePopover()
        event.preventDefault()
        return
      }
      if (!isImeComposing(event) && interruptTask()) {
        event.preventDefault()
      }
      return
    }

    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      const { collapsed, cursorPosition } = getCaretState()
      if (!collapsed) return

      const textContent = prompt
        .current()
        .map((part) => ("content" in part ? part.content : ""))
        .join("")
      const direction = event.key === "ArrowUp" ? "up" : "down"
      if (!canNavigateHistoryAtCursor(direction, textContent, cursorPosition, store.historyIndex >= 0)) return
      if (navigateHistory(direction)) {
        event.preventDefault()
      }
      return
    }

    // Note: Shift+Enter is handled earlier, before IME check
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault()
      if (event.repeat) return
      if (agentsLoading() || providersLoading() || !local.agent.current() || !local.model.current()) return
      if (stopping()) return
      void handleSubmit(event)
    }
  }

  // 智能体、供应商列表已经由目录 bootstrap 写进 sync store，这里只需要就绪状态。
  // 之前用 useQueries 订阅是为了拿 isLoading，但那份数据每次通知都会被 Solid
  // 深拷贝一遍 —— 供应商目录动辄上千个模型，切项目时会白卡几百毫秒。
  const agentsLoading = () => sync.data.agent.length === 0 && sync.data.status !== "complete"
  const providersLoading = () => agentsLoading() || !providers.ready()
  const providersShouldFadeIn = createMemo((prev) => prev ?? providersLoading())

  const [promptReady] = createResource(
    () => prompt.ready().promise,
    (p) => p,
  )

  createEffect(() => {
    if (blank() && store.optimizeSnapshot !== null && !store.optimizing) {
      setStore("optimizeSnapshot", null)
    }
  })
  const undoOptimize = () => {
    const prev = store.optimizeSnapshot
    if (!prev || store.optimizing) return
    setEditorText(prev)
    prompt.set([{ type: "text", content: prev, start: 0, end: prev.length }], prev.length)
    setStore("optimizeSnapshot", null)
    focusEditorEnd()
  }
  const optimizePrompt = async () => {
    if (store.mode !== "normal" || store.optimizing) return

    // 优先读编辑器 DOM，避免 store 未同步时按钮/逻辑误判为空
    const editorText = (editorRef?.textContent ?? "").replace(/\u200B/g, "").trim()
    const storeText = prompt
      .current()
      .map((part) => ("content" in part ? part.content : ""))
      .join("")
      .trim()
    const text = editorText || storeText
    if (!text) {
      showToast({ title: "没有可优化的内容", description: "请先输入提示词再点击优化", variant: "error" })
      return
    }

    // 仅首次优化记录原文；失败则不保留撤销点
    const isFirstOptimize = store.optimizeSnapshot === null
    if (isFirstOptimize) setStore("optimizeSnapshot", text)

    setStore("optimizing", true)

    try {
      let currentModel = local.model.current()
      if (!currentModel?.provider?.id || !currentModel.id) {
        currentModel = modelsCtx.list().find((m) => m.provider?.id && m.id)
      }
      if (!currentModel?.provider?.id || !currentModel.id) {
        showToast({ title: "未选择模型", description: "请先选择一个模型再优化提示词", variant: "error" })
        return
      }

      const systemPrompt = `你是提示词优化专家。你的任务是在完整保留用户原始意图和核心信息的前提下，对用户的提示词进行全面优化。

## 优化原则
1. **意图优先** — 始终保留用户的原始目标和核心需求，不做任何偏离
2. **结构化清晰** — 使用合理的分段、列表或层次结构组织内容
3. **精准表达** — 消除歧义和模糊表述，用精确、具体的语言替代
4. **上下文完整** — 补充必要的背景信息，确保 AI 能充分理解任务
5. **简洁有力** — 去除冗余词汇，让每句话都有明确的信息价值

## 输出规则
- 直接输出优化后的提示词，不要添加任何解释、前缀、后缀或元信息
- 不改变原文的语气风格（技术/创意/正式/随意等）
- 如果原文已经足够优秀，可以仅做微调
- 用简体中文输出优化后的提示词，保留必要的代码、命令、路径和原文引用
`

      const response = await sdk.client.chat.send({
        directory: sdk.directory,
        chatPayload: {
          message: text,
          system: systemPrompt,
          model: {
            providerID: currentModel.provider.id,
            modelID: currentModel.id,
          },
        },
      })

      // 兼容不同 SDK 包装：{ data: { text } } 或直接 { text }
      const payload = (response as { data?: { text?: string }; text?: string })?.data ?? response
      const optimizedText = (payload as { text?: string })?.text?.trim() ?? ""

      if (optimizedText) {
        setEditorText(optimizedText)
        prompt.set(
          [{ type: "text", content: optimizedText, start: 0, end: optimizedText.length }],
          optimizedText.length,
        )
        focusEditorEnd()
      } else {
        if (isFirstOptimize) setStore("optimizeSnapshot", null)
        showToast({ title: "优化失败", description: "AI 返回了空结果，请重试", variant: "error" })
      }
    } catch (err) {
      if (isFirstOptimize) setStore("optimizeSnapshot", null)
      console.error("提示词优化失败", err)
      const msg =
        err instanceof Error
          ? err.message
          : typeof err === "object" &&
              err &&
              "message" in err &&
              typeof (err as { message: unknown }).message === "string"
            ? (err as { message: string }).message
            : "请求出错，请检查模型配置或网络连接"
      // 500 时给更可操作的提示
      const hint = /500|Internal Server Error/i.test(msg)
        ? "服务端优化接口异常，请确认当前模型可用，或切换到具体模型后再试"
        : msg
      showToast({
        title: "优化失败",
        description: hint,
        variant: "error",
      })
    } finally {
      setStore("optimizing", false)
    }
  }

  return (
    <div class="relative size-full _max-h-[600px] flex flex-col gap-0">
      {(promptReady(), null)}
      <style>{`
        @keyframes optimize-spin {
          to { transform: rotate(360deg); }
        }
        .animate-optimize-spin {
          animation: optimize-spin 0.8s linear infinite;
          transform-origin: center;
        }
      `}</style>
      <PromptPopover
        popover={store.popover}
        anchor={() => editorRef}
        setSlashPopoverRef={(el) => (slashPopoverRef = el)}
        atFlat={atFlat()}
        atActive={atActive() ?? undefined}
        atKey={atKey}
        setAtActive={setAtActive}
        onAtSelect={handleAtSelect}
        slashFlat={slashList().flat()}
        slashActive={slashList().active() ?? undefined}
        setSlashActive={(id) => slashList().setActive(id)}
        categories={categories()}
        slashScope={slashScope()}
        onSlashBack={slashBack}
        onSlashSelect={handleSlashSelect}
        commandKeybind={command.keybind}
        t={(key) => language.t(key as Parameters<typeof language.t>[0])}
      />
      <Show when={officeViaCreova() && office.pptTemplateChipVisible()}>
        <div data-component="prompt-office-ppt-template-bar" class="flex min-w-0 items-center px-1 pb-2">
          <div
            role="button"
            tabIndex={0}
            data-component="prompt-office-ppt-template-chip"
            data-action="prompt-office-ppt-template-chip"
            data-ppt-accent={officePptTemplateAccent(office.pptTemplate())}
            aria-label={language.t("prompt.pptTemplate.chipLabel" as never)}
            title={officePptTemplateName(office.pptTemplate())}
            class="group/ppt flex h-8 min-w-0 max-w-[240px] shrink-0 cursor-pointer items-center gap-1.5 appearance-none rounded-[8px] border px-2.5 text-12-medium transition-colors"
            style={{
              color: officePptTemplateAccent(office.pptTemplate()),
              "border-color": `color-mix(in srgb, ${officePptTemplateAccent(office.pptTemplate())} 34%, var(--border-weak-base))`,
              "background-color": `color-mix(in srgb, ${officePptTemplateAccent(office.pptTemplate())} 9%, var(--surface-base))`,
            }}
            onClick={openPptTemplateGallery}
            onKeyDown={(event) => {
              if (event.key !== "Enter" && event.key !== " ") return
              if (event.target !== event.currentTarget) return
              event.preventDefault()
              openPptTemplateGallery()
            }}
          >
            <Icon name="layout-bottom" size="small" class="shrink-0" />
            <span class="max-w-[160px] truncate">{officePptTemplateName(office.pptTemplate())}</span>
            <span class="relative flex size-4 shrink-0 items-center justify-center">
              <Icon name="chevron-down" size="small" class="transition-opacity group-hover/ppt:opacity-0" />
              <button
                type="button"
                aria-label={language.t("prompt.pptTemplate.remove" as never)}
                class="absolute inset-0 flex size-4 items-center justify-center rounded opacity-0 transition-opacity group-hover/ppt:opacity-100 hover:text-critical-base focus-visible:opacity-100 focus-visible:outline-none"
                onClick={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  office.dismissPptTemplate()
                }}
              >
                <Icon name="close-small" size="small" />
              </button>
            </span>
          </div>
        </div>
      </Show>
      <DockShellForm
        onSubmit={handleSubmit}
        data-working={working() ? "true" : "false"}
        data-optimizing={store.optimizing ? "true" : "false"}
        // 输入壳几何：
        // `rounded-2xl border ... p-3 transition-colors`。
        // 背景刻意用透明，不用 `bg-input`（浅色主题 `--input` 是纯白 #fff）：
        // 外层 dock 是 `bg-background/80 backdrop-blur-sm`（与聊天区同一个灰底），
        // 壳子再填一层纯色，就会在浅灰页面上顶出一个明显的色块。聚焦仍靠边框色区分。
        // 主聊天输入壳是**唯一允许 rounded-2xl 的例外**，但**不用阴影/光晕**——
        // 旧版是内联 16px 圆角 + 自算 box-shadow（含 24px 投影），既非语义 token 也过重。
        classList={{
          "group/prompt-input": true,
          // 作为容器查询的锚点：顶部工具栏按钮文字按**输入框实际宽度**收放，
          // 而不是按窗口宽度（桌面端窗口很宽、输入框却很窄，sm: 断点会误判）。
          "@container": true,
          "rounded-2xl border border-input-border bg-transparent p-3 transition-colors": true,
          "hover:border-input-border-hover": !working() && !store.optimizing,
          "focus-within:border-input-border-focused": true,
          "border-interactive-base border-dashed": store.draggingType !== null,
          [props.class ?? ""]: !!props.class,
        }}
      >
        <PromptDragOverlay
          type={store.draggingType}
          label={language.t(store.draggingType === "@mention" ? "prompt.dropzone.file.label" : "prompt.dropzone.label")}
        />
        <PromptContextItems
          items={contextItems()}
          active={(item) => {
            if (item.type !== "file") return false
            const active = comments.active()
            return !!item.commentID && item.commentID === active?.id && item.path === active?.file
          }}
          openComment={openComment}
          remove={(item) => {
            if (item.type === "file" && item.commentID) comments.remove(item.path, item.commentID)
            prompt.context.remove(item.key)
          }}
          t={(key) => language.t(key as Parameters<typeof language.t>[0])}
        />
        <PromptImageAttachments
          attachments={imageAttachments()}
          onOpen={(attachment) => {
            const images = imageAttachments().filter((part) => part.mime.startsWith("image/"))
            const scope = [params.dir, sessionID()]
            const items = images.map((part) => ({ src: part.dataUrl, alt: part.filename }))
            dialog.show(() => (
              <ImagePreview
                {...items[0]}
                items={items}
                initial={images.findIndex((part) => part.id === attachment.id)}
                onAttach={(file) => {
                  if (params.dir !== scope[0] || sessionID() !== scope[1]) return
                  void addAttachments([file])
                  dialog.close()
                }}
              />
            ))
          }}
          onRemove={removeAttachment}
          onMove={moveAttachment}
          onClear={clearAttachments}
          removeLabel={language.t("prompt.attachment.remove")}
        />
        <Show when={store.mode === "normal" || store.mode === "shell"}>
          <Show when={activeGoal()}>
            {(goal) => (
              <div
                data-component="prompt-goal-running"
                class="flex items-center gap-2 border-b border-border px-3 py-2"
              >
                <Icon name="target" size="small" class="shrink-0 text-text-interactive-base" />
                <div class="min-w-0 flex-1">
                  <div class="truncate text-12-medium text-foreground">
                    {language.t("prompt.goal.title" as never, { title: goal().title })}
                  </div>
                  <div class="text-11-regular text-foreground-subtle">
                    {durableNotice() ??
                      (store.goalState?.runStatus === "needs_review"
                        ? language.t("prompt.goal.status.review" as never)
                        : store.goalPaused
                          ? language.t(
                              ({
                                interrupted: "prompt.goal.status.interrupted",
                                blocked: "prompt.goal.status.blocked",
                                error: "prompt.goal.status.error",
                                max_tokens: "prompt.goal.status.tokens",
                                max_active_ms: "prompt.goal.status.time",
                                iteration_limit: "prompt.goal.status.limit",
                              }[store.goalState?.stop?.reason ?? store.goalState?.status ?? ""] ??
                                "prompt.goal.status.paused") as never,
                            )
                          : store.goalState?.executionMode === "durable"
                            ? language.t("prompt.goal.status.longRunning" as never)
                            : language.t("prompt.goal.status.running" as never))}
                    <Show when={goalElapsed()}>
                      {(elapsed) => (
                        <span data-component="goal-elapsed" class="tabular-nums">
                          {" "}
                          · {elapsed()}
                        </span>
                      )}
                    </Show>
                    <Show when={store.goalState?.usage}>
                      {(usage) => (
                        <span data-component="goal-usage">
                          {" · "}
                          {usage().tokens.toLocaleString()} tokens
                          <Show when={usage().turns !== undefined}>
                            {" · "}
                            {usage().turns} 轮
                          </Show>
                          <Show when={usage().maxTokens !== undefined}>
                            {" · "}
                            {language.t("prompt.goal.remaining" as never, {
                              count: Math.max(0, (usage().maxTokens ?? 0) - usage().tokens).toLocaleString(),
                            })}
                          </Show>
                          <Show when={usage().maxActiveMs !== undefined}>
                            {" · "}
                            {language.t("prompt.goal.budget.time" as never, {
                              count: Math.max(
                                0,
                                Math.round(((usage().maxActiveMs ?? 0) - (goalElapsedMs() ?? 0)) / 1000),
                              ),
                            })}
                          </Show>
                        </span>
                      )}
                    </Show>
                    <Show when={store.goalPaused && store.goalState?.stop?.detail}>
                      {(detail) => (
                        <div class="line-clamp-2 break-words" title={detail()}>
                          {detail()}
                        </div>
                      )}
                    </Show>
                    <Show when={store.goalState?.review}>
                      {(review) =>
                        ` · ${language.t("prompt.goal.evidence" as never, { count: review().evidence })} · ${language.t(
                          "prompt.goal.unverified" as never,
                          { count: review().pending.length },
                        )}`
                      }
                    </Show>
                    <Show when={!store.goalState?.review && store.goalState}>
                      {(state) => ` · ${state().progress}%`}
                    </Show>
                  </div>
                  <Show when={goalSyncFailed()}>
                    <button
                      type="button"
                      class="text-12-medium text-text-interactive-base hover:underline"
                      onClick={() => refreshGoal((value) => value + 1)}
                    >
                      {language.t("session.connection.retry")}
                    </button>
                  </Show>
                  <Show when={store.goalState?.review?.pending.length}>
                    <div
                      class="max-h-24 overflow-y-auto text-11-regular break-words"
                      data-component="goal-review-pending"
                    >
                      <Show when={store.goalState?.review}>
                        {(review) => (
                          <div>
                            {language.t("prompt.goal.requiredProgress", {
                              done: review().total - review().pending.length,
                              total: review().total,
                            })}
                          </div>
                        )}
                      </Show>
                      <For each={store.goalState?.review?.pending}>
                        {(item) => (
                          <div class="flex flex-wrap items-center gap-x-2 py-0.5">
                            <span class="min-w-0 flex-1">
                              {item.text} · {item.reason || language.t("prompt.goal.noResult" as never)}
                            </span>
                            <Show when={store.goalState?.supportsCriterionReview}>
                              <button
                                type="button"
                                class="shrink-0 text-text-interactive-base hover:underline disabled:opacity-50"
                                aria-label={language.t("prompt.goal.reviewCriterion") + " · " + item.text}
                                disabled={goalControlsDisabled()}
                                onClick={() => void reviewGoal(item)}
                              >
                                {language.t("prompt.goal.reviewCriterion")}
                              </button>
                            </Show>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>
                  <Show when={store.goalState?.steps}>
                    {(steps) => (
                      <div class="truncate text-11-regular text-foreground-subtle" data-component="goal-steps">
                        {language.t("prompt.goal.steps", { done: steps().completed, total: steps().tasks.length })}
                        <Show when={!goalSyncFailed() && store.goalState?.runStatus === "running" && steps().current}>
                          {(title) => <span title={title()}> · {title()}</span>}
                        </Show>
                      </div>
                    )}
                  </Show>
                  <Show
                    when={
                      store.goalState?.steps || store.goalState?.description || store.goalState?.successCriteria?.length
                    }
                  >
                    <details class="mt-1 text-11-regular text-foreground-subtle">
                      <summary class="cursor-pointer text-text-interactive-base">
                        {language.t(store.goalState?.steps ? "prompt.goal.planDetails" : "prompt.goal.details")}
                      </summary>
                      <div class="max-h-36 overflow-y-auto whitespace-pre-wrap break-words py-1">
                        <Show when={store.goalState?.steps}>
                          {(steps) => (
                            <ol class="mb-1 list-decimal pl-5" data-component="goal-plan">
                              <For each={steps().tasks}>
                                {(task) => (
                                  <li>
                                    <span class="text-foreground">{task.title}</span>
                                    {" · "}
                                    {language.t(
                                      goalStepLabel(task.status, store.goalState?.runStatus, goalSyncFailed()),
                                    )}
                                  </li>
                                )}
                              </For>
                            </ol>
                          )}
                        </Show>
                        {store.goalState?.description}
                        <ul class="list-disc pl-4">
                          <For each={store.goalState?.successCriteria}>{(criterion) => <li>{criterion}</li>}</For>
                        </ul>
                      </div>
                    </details>
                  </Show>
                </div>
                <Show when={store.goalState?.superAgentRunId}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="small"
                    disabled={exportingGoal()}
                    onClick={() => void exportGoal()}
                  >
                    {language.t("prompt.goal.exportDiagnostics")}
                  </Button>
                </Show>
                <Show when={!durableNotice()}>
                  <Tooltip
                    placement="top"
                    value={
                      store.goalState?.runStatus === "needs_review"
                        ? language.t("prompt.goal.action.review" as never)
                        : store.goalPaused
                          ? language.t("prompt.goal.action.resume" as never)
                          : language.t("prompt.goal.action.pause" as never)
                    }
                  >
                    <Button
                      ref={goalToggle}
                      type="button"
                      variant="ghost"
                      size="small"
                      class="size-8 p-0"
                      aria-label={
                        store.goalState?.runStatus === "needs_review"
                          ? language.t("prompt.goal.action.review" as never)
                          : store.goalPaused
                            ? language.t("prompt.goal.action.resume" as never)
                            : language.t("prompt.goal.action.pause" as never)
                      }
                      disabled={goalControlsDisabled()}
                      onClick={async () => {
                        if (store.goalState?.runStatus === "needs_review") {
                          await reviewGoal()
                          return
                        }
                        const runID = store.goalState?.superAgentRunId
                        if (runID) {
                          const key = goalPollingKey()
                          const resume = store.goalState?.runStatus === "paused"
                          const action = resume ? "resume" : "pause"
                          setStore("goalResuming", true)
                          try {
                            const result = await sdk
                              .request(sdk.url + "/super-agent/runs/" + encodeURIComponent(runID) + "/" + action, {
                                method: "POST",
                                headers: { "content-type": "application/json", "x-novaway-directory": sdk.directory },
                                body: resume ? undefined : JSON.stringify({ reason: "user pause" }),
                              })
                              .then((response) => (response.ok ? response.json() : undefined))
                              .catch(() => undefined)
                            if (key !== goalPollingKey()) return
                            if (result?.id !== runID || result.status !== (resume ? "running" : "paused")) {
                              showToast({
                                title: language.t(
                                  (resume ? "prompt.goal.resumeFailed" : "prompt.goal.pauseFailed") as never,
                                ),
                                description: language.t(
                                  (resume
                                    ? "prompt.goal.resumeFailedDescription"
                                    : "prompt.goal.pauseFailedDescription") as never,
                                ),
                                variant: "error",
                              })
                              return
                            }
                            setStore("goalState", "runStatus", result.status)
                            setStore({ goalPaused: !resume, goalPausedAt: resume ? undefined : Date.now() })
                          } finally {
                            if (key === goalPollingKey()) {
                              setStore("goalResuming", false)
                              refreshGoal((revision) => revision + 1)
                            }
                          }
                          return
                        }
                        const lifetime = goalLifetime()
                        if (!lifetime || lifetime.aborted || goalControlsDisabled()) return
                        const execution = { ...goal() }
                        const deadline = () => AbortSignal.any([lifetime, AbortSignal.timeout(15_000)])
                        setStore("goalResuming", true)
                        if (!store.goalPaused) {
                          const executionConfig = store.goalState?.executionConfig ?? {
                            maxIterations: prompt.goal.state.goalMaxIterations,
                          }
                          const updated = await sdk
                            .request(
                              `${sdk.url}/session/${encodeURIComponent(execution.sessionID)}/goals/${encodeURIComponent(execution.goalId)}`,
                              {
                                method: "PATCH",
                                signal: deadline(),
                                headers: { "content-type": "application/json", "x-novaway-directory": sdk.directory },
                                body: JSON.stringify({
                                  status: "paused",
                                  executionConfig: { ...executionConfig, pauseRequested: true },
                                }),
                              },
                            )
                            .then((response) => (response.ok ? response.json() : undefined))
                            .catch(() => undefined)
                          if (lifetime.aborted) return
                          setStore("goalResuming", false)
                          refreshGoal((revision) => revision + 1)
                          if (updated?.id !== execution.goalId || updated.status !== "paused") {
                            showToast({
                              title: language.t("prompt.goal.pauseFailed" as never),
                              description: language.t("prompt.goal.pauseFailedDescription" as never),
                              variant: "error",
                            })
                            return
                          }
                          const at = Date.now()
                          if (typeof updated.activeMs === "number")
                            setGoalClock({ ms: updated.activeMs, at, running: false })
                          setStore({ goalPaused: true, goalPausedAt: at })
                          return
                        }
                        let unsubscribeResumeError: (() => void) | undefined
                        let resumeErrorObserved = false
                        try {
                          const executionConfig = store.goalState?.executionConfig ?? {
                            maxIterations: prompt.goal.state.goalMaxIterations,
                          }
                          const sessionStatus = await sdk.client.session
                            .status(undefined, { signal: deadline() })
                            .catch(() => undefined)
                          if (lifetime.aborted) return
                          // A new unrelated turn can be busy while a goal is paused. It must never count as a resume.
                          if (!sessionStatus?.data || sessionStatus.data[execution.sessionID]?.type === "busy") {
                            showToast({
                              title: language.t("prompt.goal.resumeFailed" as never),
                              description: language.t("prompt.goal.resumeFailedDescription" as never),
                              variant: "error",
                            })
                            return
                          }
                          const resumed = await sdk
                            .request(
                              `${sdk.url}/session/${encodeURIComponent(execution.sessionID)}/goals/${encodeURIComponent(execution.goalId)}`,
                              {
                                method: "PATCH",
                                signal: deadline(),
                                headers: { "content-type": "application/json", "x-novaway-directory": sdk.directory },
                                body: JSON.stringify({
                                  executionConfig: { ...executionConfig, pauseRequested: false },
                                }),
                              },
                            )
                            .then((response) => response.ok)
                            .catch(() => false)
                          if (lifetime.aborted) return
                          if (!resumed) {
                            showToast({
                              title: language.t("prompt.goal.resumeFailed" as never),
                              description: language.t("prompt.goal.resumeFailedDescription" as never),
                              variant: "error",
                            })
                            return
                          }
                          {
                            const executionConfig = store.goalState?.executionConfig
                            const resumeInteractiveGoal = () =>
                              sdk
                                .request(`${sdk.url}/session/${encodeURIComponent(execution.sessionID)}/prompt_async`, {
                                  method: "POST",
                                  signal: deadline(),
                                  headers: {
                                    "content-type": "application/json",
                                    "x-novaway-directory": sdk.directory,
                                  },
                                  body: JSON.stringify({
                                    goalResumeOnly: true,
                                    parts: [],
                                    goalExecution: {
                                      goalId: execution.goalId,
                                      maxIterations:
                                        executionConfig?.maxIterations ?? prompt.goal.state.goalMaxIterations,
                                      judgeModel: executionConfig?.judgeModel,
                                      maxTokens: executionConfig?.maxTokens,
                                      maxActiveMs: executionConfig?.maxActiveMs,
                                      verifier: executionConfig?.verifier,
                                      evidenceMinBytes: executionConfig?.evidenceMinBytes,
                                      mode: "interactive",
                                    },
                                  }),
                                })
                                .catch(() => undefined)
                            unsubscribeResumeError = sdk.event.on("session.error", (event) => {
                              if (event.properties.sessionID === execution.sessionID) resumeErrorObserved = true
                            })
                            const restarted = await resumeInteractiveGoal()
                            if (lifetime.aborted) return
                            if (!restarted?.ok) {
                              // A rejected recovery may mean another process still owns the lease; do not overwrite its status.
                              showToast({
                                title: language.t("prompt.goal.resumeFailed" as never),
                                description: language.t("prompt.goal.resumeFailedDescription" as never),
                                variant: "error",
                              })
                              return
                            }
                            const resumeStartedAt = Date.now()
                            const startDeadline = resumeStartedAt + GOAL_RESUME_START_TIMEOUT_MS
                            let started = false
                            let recoveryRetrySent = false
                            let statusConsecutiveFailures = 0
                            while (!started && !lifetime.aborted && Date.now() < startDeadline) {
                              const [status, resumedGoal] = await Promise.all([
                                sdk.client.session.status(undefined, { signal: deadline() }).catch(() => undefined),
                                sdk.client.goal
                                  .getGoal(
                                    { sessionId: execution.sessionID, goalId: execution.goalId },
                                    { signal: deadline() },
                                  )
                                  .catch(() => undefined),
                              ])
                              if (lifetime.aborted) return
                              if (!status?.data || !resumedGoal?.data) {
                                statusConsecutiveFailures += 1
                                if (goalResumeStatusUnavailable({ consecutiveFailures: statusConsecutiveFailures }))
                                  break
                                await new Promise((resolve) => setTimeout(resolve, GOAL_RESUME_STATUS_RETRY_MS))
                                continue
                              }
                              statusConsecutiveFailures = 0
                              const sessionBusy = status?.data?.[execution.sessionID]?.type === "busy"
                              const goalData = resumedGoal?.data
                              const resumedStatus =
                                goalData &&
                                typeof goalData === "object" &&
                                "status" in goalData &&
                                typeof goalData.status === "string"
                                  ? goalData.status
                                  : undefined
                              started = goalResumeStarted({ sessionBusy, goalStatus: resumedStatus })
                              if (goalResumeFailed({ sessionBusy, errorObserved: resumeErrorObserved })) break
                              if (
                                !started &&
                                shouldRetryGoalResume({
                                  sessionBusy,
                                  goalStatus: resumedStatus,
                                  elapsedMs: Date.now() - resumeStartedAt,
                                  retried: recoveryRetrySent,
                                })
                              ) {
                                recoveryRetrySent = true
                                const retry = await resumeInteractiveGoal()
                                if (!retry?.ok) break
                              }
                              if (!started)
                                await new Promise((resolve) => setTimeout(resolve, GOAL_RESUME_STATUS_RETRY_MS))
                            }
                            if (lifetime.aborted) return
                            if (!started) {
                              // The lease owner may be remote and healthy even though this session is idle here. Keep its persisted state untouched.
                              showToast({
                                title: language.t("prompt.goal.resumeFailed" as never),
                                description: language.t("prompt.goal.resumeFailedDescription" as never),
                                variant: "error",
                              })
                              return
                            }
                          }
                          const resumedAt = Date.now()
                          const pauseDuration = store.goalPausedAt ? Math.max(0, resumedAt - store.goalPausedAt) : 0
                          const startedAt = store.goalStartedAt ? store.goalStartedAt + pauseDuration : undefined
                          setStore({
                            goalPaused: false,
                            goalPausedAt: undefined,
                            goalStartedAt: startedAt,
                          })
                          if (startedAt)
                            setPersistedGoal({ goalId: execution.goalId, title: execution.title, startedAt })
                        } finally {
                          unsubscribeResumeError?.()
                          if (!lifetime.aborted) {
                            setStore("goalResuming", false)
                            refreshGoal((revision) => revision + 1)
                          }
                        }
                      }}
                    >
                      <Icon
                        name={
                          store.goalState?.runStatus === "needs_review" ? "review" : store.goalPaused ? "play" : "pause"
                        }
                        size="small"
                      />
                    </Button>
                  </Tooltip>
                </Show>
                <Tooltip placement="top" value={language.t("prompt.goal.action.edit" as never)}>
                  <Button
                    ref={goalEdit}
                    type="button"
                    variant="ghost"
                    size="small"
                    class="size-8 p-0"
                    aria-label={language.t("prompt.goal.action.edit" as never)}
                    disabled={goalControlsDisabled()}
                    onClick={() => {
                      const execution = goal()
                      dialog.show(() => (
                        <Suspense
                          fallback={<PromptDialogLoading title={language.t("prompt.goal.action.edit" as never)} />}
                        >
                          <DialogEditGoal
                            directory={sdk.directory}
                            sessionID={execution.sessionID}
                            goalID={execution.goalId}
                            title={execution.title}
                            description={store.goalState?.description ?? store.goalText ?? execution.title}
                            successCriteria={
                              store.goalState?.successCriteria ?? [language.t("prompt.goal.defaultCriteria" as never)]
                            }
                            onSave={(value) => {
                              setStore("goalExecution", { ...execution, title: value.title })
                              setStore("goalText", value.description)
                              setStore("goalState", {
                                ...(store.goalState ?? { status: "in_progress", progress: 0 }),
                                title: value.title,
                                description: value.description,
                                successCriteria: value.successCriteria,
                              })
                              setPersistedGoal({
                                goalId: execution.goalId,
                                title: value.title,
                                startedAt: store.goalStartedAt ?? execution.startedAt,
                              })
                            }}
                          />
                        </Suspense>
                      ))
                    }}
                  >
                    <Icon name="edit" size="small" />
                  </Button>
                </Tooltip>
                <Tooltip placement="top" value={language.t("prompt.goal.action.cancel" as never)}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="small"
                    class="size-8 p-0 text-critical-base"
                    aria-label={language.t("prompt.goal.action.cancel" as never)}
                    disabled={goalCancelDisabled()}
                    onClick={() => void stopGoalMode()}
                  >
                    <Icon name="trash" size="small" />
                  </Button>
                </Tooltip>
              </div>
            )}
          </Show>
          <div class="px-2 pb-1 pt-2 flex items-center gap-2 min-w-0 overflow-hidden whitespace-nowrap">
            <Show when={!globalChat()}>
              <ProjectSwitcherChip />
            </Show>
            <Show when={store.mode === "shell"}>
              <div class="flex items-center gap-1.5 min-w-0">
                <Icon name="console" />
                <span class="truncate text-13-medium text-foreground">{language.t("prompt.mode.shell")}</span>
                <div class="flex-1" />
                <Button
                  variant="ghost"
                  class="text-foreground"
                  onClick={() => {
                    setStore("mode", "normal")
                  }}
                >
                  {language.t("common.cancel")}
                </Button>
              </div>
            </Show>
            <Show when={officeWorkbenchMode()}>
              {/* 办公模式下这里原来是「当前场景」的只读标签 —— 信息量为零：
                    场景是你在首页选的，输入框里再显示一遍，什么也点不了。
                    这里改成插件入口：一眼看到启用了几种能力、
                    点一下就能像扩展设置页那样开关。 */}
              <button
                type="button"
                data-component="prompt-office-agent-control"
                data-action="prompt-office-plugins"
                title={language.t("office.plugin.picker.hint")}
                class="flex h-7 min-w-0 max-w-[260px] items-center gap-1.5 rounded-[8px] px-2 text-13-regular text-foreground transition-colors hover:bg-hover"
                style={control()}
                onClick={() => {
                  void import("@/components/office-suggested-prompts").then((x) => {
                    dialog.show(() => <x.OfficePluginPicker directory={sdk.directory} onClose={() => dialog.close()} />)
                  })
                }}
              >
                <For each={enabledOfficePlugins().slice(0, 3)}>
                  {(plugin) => <AppIcon seed={plugin.id} glyph={plugin.icon} size="mini" />}
                </For>
                <span class="truncate">
                  {enabledOfficePlugins().length > 0
                    ? language.t("office.plugin.picker.enabled", { count: enabledOfficePlugins().length })
                    : language.t("office.plugin.picker.title")}
                </span>
                <Icon name="chevron-down" size="small" class="shrink-0 text-foreground-subtle" />
              </button>
              {/* 生成前就能锁模板：以前只能在产物生成完之后、从卡片里再换一次模板重导，
                    等于「先让模型随便做一版，再挑风格」，用户根本没得选。 */}
              <Show when={office.activeID() === "ppt"}>
                <button
                  type="button"
                  data-component="prompt-office-ppt-template"
                  data-action="prompt-office-ppt-template"
                  title="选择 PPT 模板"
                  class="flex h-7 min-w-0 max-w-[220px] items-center gap-1.5 rounded-[8px] px-2 text-13-regular text-foreground transition-colors hover:bg-hover"
                  style={control()}
                  onClick={openPptTemplateGallery}
                >
                  <Icon name="layout-bottom" size="small" class="shrink-0 text-foreground-subtle" />
                  <span class="truncate">{officePptTemplateName(office.pptTemplate())}</span>
                  <Icon name="chevron-down" size="small" class="shrink-0 text-foreground-subtle" />
                </button>
              </Show>
            </Show>
            {/* 电脑控制快捷插入：与 agent 选择器并列。
                放在模式分支之外，锻造 / 办公模式下也能用。 */}
            <Show when={!globalChat() && computerControlVisible()}>
              <Popover
                gutter={6}
                triggerAs="button"
                triggerProps={
                  {
                    type: "button",
                    "data-action": "prompt-computer",
                    title: language.t("prompt.computer.hint"),
                    class:
                      "flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[8px] px-2 text-13-regular text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground",
                  } as Record<string, unknown>
                }
                trigger={
                  <>
                    <Icon name="window-cursor" size="small" class="shrink-0" />
                    {/* 窄输入框只留图标，避免文字被挤成竖排。 */}
                    <span class="hidden @min-[620px]:inline">{language.t("prompt.computer.open")}</span>
                  </>
                }
                class="w-64"
              >
                <div class="flex flex-col gap-1">
                  <span class="px-1 pb-1 text-11-regular text-foreground-subtle">
                    {language.t("prompt.computer.hint")}
                  </span>
                  <For each={computerActions()}>
                    {(item) => (
                      <button
                        type="button"
                        class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-13-regular text-foreground transition-colors hover:bg-hover"
                        onClick={() => {
                          const current = (editorRef?.textContent ?? "")
                            .split(String.fromCharCode(8203))
                            .join("")
                            .trim()
                          const next = current ? current + String.fromCharCode(10) + item.prompt : item.prompt
                          // 用 prompt.set 更新 store，触发 dirty = true，占位 div 才隐藏
                          prompt.set(
                            [{ type: "text", content: next, start: 0, end: next.length }, ...imageAttachments()],
                            next.length,
                          )
                          setEditorText(next)
                          restoreFocus()
                        }}
                      >
                        <Icon name={item.icon} size="small" class="text-foreground-subtle" />
                        <span class="min-w-0 flex-1 truncate">{item.label}</span>
                      </button>
                    )}
                  </For>
                </div>
              </Popover>
            </Show>
            <div class="flex-1 min-w-0" />
          </div>
        </Show>
        <div
          class="relative"
          ref={(el) => (shellRef = el)}
          onMouseDown={(e) => {
            const target = e.target
            if (!(target instanceof HTMLElement)) return
            /*
             * 只接管「落在输入框外壳里的按下」。
             *
             * 模型选择器等弹层被 portal 到 body，但它们的 mousedown 会经由 document 上的
             * 事件委托一路走到这里 —— 之前这里无差别 `editorRef.focus()`，焦点从弹层里被
             * 抢回编辑器，Kobalte 的 focus-outside 在 click 之前就把弹层关掉，
             * 表现就是「点了模型没反应」（标题栏那个选择器没有这段逻辑，所以是好的）。
             */
            if (!shellRef?.contains(target)) return
            if (target.closest("button, input, select, [role=button]")) return
            if (
              target.closest(
                '[data-action="prompt-add"], [data-action="prompt-attach"], [data-action="prompt-submit"], [data-action="prompt-optimize"], [data-action="prompt-optimize-undo"], [data-action="prompt-background"], [data-action="prompt-permission-mode"], [data-action="prompt-context-usage"], [data-action="prompt-model"], [data-action="prompt-thinking"], [data-action="prompt-expert"]',
              )
            ) {
              return
            }
            editorRef?.focus()
          }}
        >
          <div
            class="relative min-h-[62px] max-h-[196px] overflow-y-auto"
            ref={(el) => (scrollRef = el)}
            data-optimizing-content={store.optimizing ? "true" : "false"}
            data-editor-expanded={expandedEditor()}
            style={{
              "scroll-padding-bottom": space,
              height: expandedEditor() ? "min(46vh, 560px)" : undefined,
              "max-height": expandedEditor() ? "min(46vh, 560px)" : undefined,
            }}
          >
            <Show when={store.optimizing}>
              <div class="prompt-optimize-wave" aria-hidden="true" />
            </Show>
            <div
              data-component="prompt-input"
              data-optimizing={store.optimizing ? "true" : "false"}
              ref={(el) => {
                editorRef = el
                props.ref?.(el)
              }}
              role="textbox"
              aria-multiline="true"
              aria-label={placeholder()}
              contentEditable={!store.optimizing}
              autocapitalize={store.mode === "normal" ? "sentences" : "off"}
              autocorrect={store.mode === "normal" ? "on" : "off"}
              spellcheck={store.mode === "normal"}
              inputMode="text"
              // @ts-expect-error
              autocomplete="off"
              onInput={handleInput}
              onPaste={handlePaste}
              onCompositionStart={handleCompositionStart}
              onCompositionEnd={handleCompositionEnd}
              onBlur={handleBlur}
              onKeyDown={handleKeyDown}
              classList={{
                "select-text": true,
                "w-full pl-3 pr-2 pt-2 text-14-regular text-foreground focus:outline-none whitespace-pre-wrap text-left!": true,
                "[&_[data-type=file]]:text-syntax-property": true,
                "[&_[data-type=agent]]:text-syntax-type": true,
                "font-mono!": store.mode === "shell",
              }}
              style={{ "padding-bottom": space }}
            />
            <div
              class="absolute top-0 inset-x-0 pl-3 pr-2 pt-2 text-left text-14-regular text-foreground-subtle pointer-events-none whitespace-nowrap truncate"
              classList={{ "font-mono!": store.mode === "shell" }}
              style={{ "padding-bottom": space, display: prompt.dirty() ? "none" : undefined }}
            >
              {placeholder()}
            </div>
          </div>

          <div data-component="composer-toolbar" class="flex flex-wrap items-center gap-1 px-2 pb-2">
            <div class="order-last flex min-w-0 max-w-full items-center ms-auto">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={ACCEPTED_FILE_TYPES.join(",")}
                class="hidden"
                onChange={(e) => {
                  const list = e.currentTarget.files
                  if (list) void addAttachments(Array.from(list))
                  e.currentTarget.value = ""
                }}
              />

              <div
                data-component="composer-tools"
                class="relative z-20 flex min-w-0 flex-wrap justify-end items-center gap-1 pointer-events-auto"
              >
                <Show when={!globalChat()}>
                  <Show when={voiceInputActive()}>
                    <Suspense
                      fallback={
                        <Button type="button" variant="ghost" class="size-8 p-0" disabled aria-label="开始语音输入">
                          <Icon name="microphone" size="small" />
                        </Button>
                      }
                    >
                      <PromptVoiceDictation
                        enabled={voiceInputActive()}
                        language={voiceLanguage()}
                        mode={voiceMode()}
                        engine={voiceEngine()}
                        endpoint={voiceEndpoint()}
                        model={voiceModel()}
                        onText={insertVoiceText}
                      />
                    </Suspense>
                  </Show>
                </Show>
                <Show when={store.optimizeSnapshot !== null && !store.optimizing}>
                  <Tooltip placement="top" value="撤销优化，恢复原文">
                    <Button
                      data-action="prompt-optimize-undo"
                      type="button"
                      variant="ghost"
                      class="size-8 p-0"
                      onMouseDown={(event: MouseEvent) => {
                        event.preventDefault()
                        event.stopPropagation()
                      }}
                      onClick={(event: MouseEvent) => {
                        event.preventDefault()
                        event.stopPropagation()
                        undoOptimize()
                      }}
                      disabled={store.mode !== "normal"}
                      tabIndex={store.mode === "normal" ? undefined : -1}
                      aria-label="撤销优化"
                    >
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.5"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        class="size-4 text-interactive-base"
                      >
                        <path d="M3 7v6h6" />
                        <path d="M3 13a9 9 0 1 0 3-7.7L3 7" />
                      </svg>
                    </Button>
                  </Tooltip>
                </Show>
                <Tooltip
                  placement="top"
                  value={
                    store.optimizing
                      ? "优化中..."
                      : blank()
                        ? "先输入内容再优化提示词"
                        : store.optimizeSnapshot !== null
                          ? "再次优化提示词"
                          : "优化提示词"
                  }
                >
                  <Button
                    data-action="prompt-optimize"
                    type="button"
                    variant="ghost"
                    class="size-8 p-0"
                    onMouseDown={(event: MouseEvent) => {
                      event.preventDefault()
                      event.stopPropagation()
                    }}
                    onClick={(event: MouseEvent) => {
                      event.preventDefault()
                      event.stopPropagation()
                      void optimizePrompt()
                    }}
                    disabled={store.mode !== "normal" || store.optimizing}
                    tabIndex={store.mode === "normal" ? undefined : -1}
                    aria-label={store.optimizeSnapshot !== null ? "再次优化提示词" : "优化提示词"}
                  >
                    <Show
                      when={store.optimizing}
                      fallback={
                        <svg
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="1.5"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                          class="size-4 text-interactive-base"
                        >
                          <path d="M15 4V2M15 16V14M8 9H10M3 9H5M6 12L4 14M11 6L13.5 3.5M13.5 14.5L11 17" />
                          <path d="M9.5 5.5L15 11L13 13L7.5 7.5L9.5 5.5Z" fill="currentColor" opacity="0.3" />
                          <path d="M13 13L18 18" stroke-width="2" />
                        </svg>
                      }
                    >
                      <svg
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.5"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                        class="size-4 text-interactive-base animate-optimize-spin"
                      >
                        <path d="M15 4V2M15 16V14M8 9H10M3 9H5M6 12L4 14M11 6L13.5 3.5M13.5 14.5L11 17" opacity="0.4" />
                        <path d="M9.5 5.5L15 11L13 13L7.5 7.5L9.5 5.5Z" fill="currentColor" opacity="0.4" />
                        <path d="M13 13L18 18" stroke-width="2" />
                      </svg>
                    </Show>
                  </Button>
                </Tooltip>
                <Show when={prompt.goal.state.goalMode && !activeGoal()}>
                  <Popover
                    placement="top-start"
                    gutter={8}
                    class="w-72"
                    open={goalConfigOpen()}
                    onOpenChange={(open) => {
                      setGoalConfigOpen(open)
                      if (!open) {
                        setGoalBudgetOpen(false)
                      }
                    }}
                    outsideIgnore={() => [goalLongTaskContent, goalIterationContent]}
                    triggerAs="div"
                    triggerProps={
                      {
                        role: "button",
                        tabIndex: 0,
                        "data-action": "prompt-goal-config",
                        "aria-label": language.t("prompt.goal.label" as never),
                        "aria-expanded": goalConfigOpen(),
                        class:
                          "group/goal flex h-8 shrink-0 items-center gap-1.5 appearance-none px-2.5 text-12-medium text-icon-success-base transition-opacity hover:opacity-80",
                        onKeyDown: (event: KeyboardEvent) => {
                          if (event.key !== "Enter" && event.key !== " ") return
                          if (event.target !== event.currentTarget) return
                          event.preventDefault()
                          setGoalConfigOpen((open) => !open)
                        },
                      } as Record<string, unknown>
                    }
                    trigger={
                      <>
                        <Icon name="target" size="small" class="shrink-0 text-icon-success-base" />
                        <span>{language.t("prompt.goal.label" as never)}</span>
                        <span class="relative flex size-4 shrink-0 items-center justify-center">
                          <Icon
                            name="chevron-down"
                            size="small"
                            class="transition-opacity text-icon-success-base group-hover/goal:opacity-0"
                          />
                          <button
                            type="button"
                            aria-label={language.t("prompt.goal.remove" as never)}
                            class="absolute inset-0 flex size-4 items-center justify-center rounded opacity-0 transition-opacity group-hover/goal:opacity-100 hover:text-critical-base focus-visible:opacity-100 focus-visible:outline-none"
                            onClick={(event) => {
                              event.preventDefault()
                              event.stopPropagation()
                              setGoalConfigOpen(false)
                              if (activeGoal()) {
                                void stopGoalMode()
                              } else {
                                setStore({
                                  goalText: undefined,
                                  goalStartedAt: undefined,
                                  goalExecution: undefined,
                                })
                                prompt.goal.set({ goalMode: false, longTaskEnabled: false })
                              }
                            }}
                          >
                            <Icon
                              name="close-small"
                              size="small"
                              class="text-icon-success-base group-hover/goal:text-critical-base"
                            />
                          </button>
                        </span>
                      </>
                    }
                  >
                    <div class="flex flex-col gap-1.5 p-2">
                      <div class="px-2 pb-1 text-11-medium text-foreground-subtle">
                        {language.t("prompt.goal.label" as never)}
                      </div>
                      <HoverCard
                        placement="right-start"
                        gutter={8}
                        openDelay={160}
                        closeDelay={220}
                        contentRef={(el) => (goalIterationContent = el)}
                        trigger={
                          <button
                            type="button"
                            class={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-hover ${
                              prompt.goal.state.longTaskEnabled
                                ? "text-foreground-subtle"
                                : "bg-surface-success-weak text-icon-success-base"
                            }`}
                            data-action="prompt-goal-normal"
                            onClick={() => prompt.goal.set({ goalMode: true, longTaskEnabled: false })}
                          >
                            <Icon name="target" size="small" class="shrink-0 text-icon-success-base" />
                            <span class="min-w-0 flex-1 text-12-medium">
                              {language.t("prompt.goal.normal" as never)}
                            </span>
                            <Show when={!prompt.goal.state.longTaskEnabled}>
                              <Icon name="check" size="small" class="text-icon-success-base" />
                            </Show>
                          </button>
                        }
                      >
                        <div class="w-56 p-3">
                          <div class="mb-1 text-12-medium text-foreground">
                            {language.t("prompt.goal.normal" as never)}
                          </div>
                          <div class="mb-2 text-11-regular text-foreground-subtle">
                            {language.t("prompt.goal.iterations" as never)}
                          </div>
                          <div class="flex flex-col gap-0.5">
                            <For each={[5, 10, 15, 20, 50, 0]}>
                              {(value) => (
                                <button
                                  type="button"
                                  class={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-11-regular transition-colors hover:bg-hover ${
                                    prompt.goal.state.goalMaxIterations === value
                                      ? "bg-surface-success-weak text-icon-success-base"
                                      : "text-foreground"
                                  }`}
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    prompt.goal.set("goalMaxIterations", value)
                                  }}
                                >
                                  <span>
                                    {value === 0
                                      ? language.t("prompt.goal.unlimited" as never)
                                      : `${value} ${language.t("prompt.goal.rounds" as never)}`}
                                  </span>
                                  <Show when={prompt.goal.state.goalMaxIterations === value}>
                                    <Icon name="check-small" size="small" class="size-4 shrink-0" />
                                  </Show>
                                </button>
                              )}
                            </For>
                          </div>
                        </div>
                      </HoverCard>
                      <HoverCard
                        placement="right-start"
                        gutter={8}
                        openDelay={160}
                        closeDelay={220}
                        contentRef={(el) => (goalLongTaskContent = el)}
                        trigger={
                          <button
                            type="button"
                            class={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-hover ${
                              prompt.goal.state.longTaskEnabled
                                ? "bg-surface-success-weak text-icon-success-base"
                                : "text-foreground-subtle"
                            }`}
                            data-action="prompt-goal-long-task"
                            onClick={() => prompt.goal.set({ goalMode: true, longTaskEnabled: true })}
                          >
                            <Icon name="task" size="small" class="shrink-0" />
                            <span class="min-w-0 flex-1 text-12-medium">
                              {language.t("prompt.goal.longTask" as never)}
                            </span>
                            <Show when={prompt.goal.state.longTaskEnabled}>
                              <Icon name="check" size="small" />
                            </Show>
                          </button>
                        }
                      >
                        <div data-component="prompt-goal-long-task" class="w-72 p-3">
                          <div class="mb-2 text-12-medium text-foreground">
                            {language.t("prompt.goal.longTask" as never)}
                          </div>
                          <p class="mb-3 text-11-regular leading-4 text-foreground-subtle">
                            {language.t("prompt.goal.longTaskDescription" as never)}
                          </p>
                          <label class="block">
                            <span class="mb-1 block text-11-medium text-foreground-subtle">
                              {language.t("prompt.goal.criteriaLabel" as never)}
                            </span>
                            <textarea
                              class="h-16 w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 text-11-regular text-foreground outline-none focus:border-border-focus"
                              placeholder={language.t("prompt.goal.criteriaPlaceholder" as never)}
                              value={prompt.goal.state.longTaskCriteria}
                              onInput={(event) => prompt.goal.set("longTaskCriteria", event.currentTarget.value)}
                            />
                          </label>
                          <label class="mt-2 block">
                            <span class="mb-1 block text-11-medium text-foreground-subtle">
                              {language.t("prompt.goal.budgetLabel" as never)}
                            </span>
                            <div class="relative w-full">
                              <button
                                ref={(element) => (goalBudgetTrigger = element)}
                                type="button"
                                class="flex h-8 w-full items-center justify-between rounded-[7px] border border-border bg-background px-2.5 text-left text-11-regular text-foreground transition-colors hover:border-border-hover hover:bg-hover focus-visible:border-border-focus focus-visible:outline-none"
                                aria-haspopup="listbox"
                                aria-expanded={goalBudgetOpen()}
                                aria-controls="prompt-goal-budget-listbox"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  setGoalBudgetOpen((open) => {
                                    if (!open)
                                      setGoalBudgetIndex(
                                        Math.max(0, goalBudgetValues.indexOf(prompt.goal.state.longTaskToolBudget)),
                                      )
                                    return !open
                                  })
                                }}
                                onKeyDown={(event) => {
                                  if (event.key === "Escape") {
                                    if (!goalBudgetOpen()) return
                                    event.preventDefault()
                                    event.stopPropagation()
                                    setGoalBudgetOpen(false)
                                    requestAnimationFrame(() => goalBudgetTrigger?.focus())
                                    return
                                  }
                                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                                    event.preventDefault()
                                    event.stopPropagation()
                                    const direction = event.key === "ArrowDown" ? 1 : -1
                                    if (!goalBudgetOpen()) {
                                      setGoalBudgetIndex(
                                        Math.max(0, goalBudgetValues.indexOf(prompt.goal.state.longTaskToolBudget)),
                                      )
                                      setGoalBudgetOpen(true)
                                      return
                                    }
                                    setGoalBudgetIndex(
                                      (index) =>
                                        (index + direction + goalBudgetValues.length) % goalBudgetValues.length,
                                    )
                                    return
                                  }
                                  if (event.key === "Enter" || event.key === " ") {
                                    event.preventDefault()
                                    event.stopPropagation()
                                    if (!goalBudgetOpen()) {
                                      setGoalBudgetIndex(
                                        Math.max(0, goalBudgetValues.indexOf(prompt.goal.state.longTaskToolBudget)),
                                      )
                                      setGoalBudgetOpen(true)
                                      return
                                    }
                                    const value = goalBudgetValues[goalBudgetIndex()]
                                    if (value === undefined) return
                                    prompt.goal.set("longTaskToolBudget", value)
                                    setGoalBudgetOpen(false)
                                  }
                                }}
                              >
                                <span class="min-w-0 truncate">
                                  {prompt.goal.state.longTaskToolBudget === 0
                                    ? language.t("prompt.goal.budgetAuto" as never)
                                    : language.t("prompt.goal.budgetCalls" as never, {
                                        count: prompt.goal.state.longTaskToolBudget,
                                      })}
                                </span>
                                <Icon
                                  name="chevron-down"
                                  size="small"
                                  class="ml-2 size-4 shrink-0 text-foreground-subtle"
                                />
                              </button>
                              <Show when={goalBudgetOpen()}>
                                <div
                                  id="prompt-goal-budget-listbox"
                                  role="listbox"
                                  aria-label={language.t("prompt.goal.budgetLabel" as never)}
                                  class="absolute left-0 top-[calc(100%+4px)] z-30 w-full overflow-hidden rounded-lg border border-border bg-background p-1 shadow-lg"
                                >
                                  <For each={goalBudgetValues}>
                                    {(value, index) => (
                                      <button
                                        type="button"
                                        role="option"
                                        tabIndex={goalBudgetIndex() === index() ? 0 : -1}
                                        aria-selected={prompt.goal.state.longTaskToolBudget === value}
                                        class={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-11-regular transition-colors hover:bg-hover focus-visible:bg-hover focus-visible:outline-none ${
                                          prompt.goal.state.longTaskToolBudget === value
                                            ? "bg-surface-success-weak text-icon-success-base"
                                            : "text-foreground"
                                        }`}
                                        onFocus={() => setGoalBudgetIndex(index())}
                                        onKeyDown={(event) => {
                                          if (event.key === "Escape") {
                                            event.preventDefault()
                                            setGoalBudgetOpen(false)
                                            requestAnimationFrame(() => goalBudgetTrigger?.focus())
                                            return
                                          }
                                          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
                                          event.preventDefault()
                                          const direction = event.key === "ArrowDown" ? 1 : -1
                                          setGoalBudgetIndex(
                                            (current) =>
                                              (current + direction + goalBudgetValues.length) % goalBudgetValues.length,
                                          )
                                          requestAnimationFrame(() => {
                                            const next = document.querySelector<HTMLButtonElement>(
                                              `#prompt-goal-budget-listbox [role="option"][tabindex="0"]`,
                                            )
                                            next?.focus()
                                          })
                                        }}
                                        onClick={(event) => {
                                          event.stopPropagation()
                                          setGoalBudgetIndex(index())
                                          prompt.goal.set("longTaskToolBudget", value)
                                          setGoalBudgetOpen(false)
                                          requestAnimationFrame(() => goalBudgetTrigger?.focus())
                                        }}
                                      >
                                        <span>
                                          {value === 0
                                            ? language.t("prompt.goal.budgetAuto" as never)
                                            : language.t("prompt.goal.budgetCalls" as never, { count: value })}
                                        </span>
                                        <Show when={prompt.goal.state.longTaskToolBudget === value}>
                                          <Icon name="check-small" size="small" class="size-4 shrink-0" />
                                        </Show>
                                      </button>
                                    )}
                                  </For>
                                </div>
                              </Show>
                            </div>
                            <span class="mt-1 block text-10-regular text-foreground-subtlest">
                              {language.t("prompt.goal.budgetHint" as never)}
                            </span>
                          </label>
                        </div>
                      </HoverCard>
                    </div>
                  </Popover>
                </Show>
                <Show when={!providersLoading()}>
                  <Show when={store.mode !== "shell"}>
                    <div
                      data-component="prompt-model-control"
                      class="min-w-0"
                      style={providersShouldFadeIn() ? { animation: "fade-in 0.3s" } : undefined}
                    >
                      <Show
                        when={providers.paid().length > 0}
                        fallback={
                          <TooltipKeybind
                            placement="top"
                            gutter={4}
                            title={language.t("command.model.choose")}
                            keybind={command.keybind("model.choose")}
                          >
                            <Button
                              data-action="prompt-model"
                              type="button"
                              aria-label={language.t("dialog.model.select.title")}
                              aria-haspopup="dialog"
                              variant="ghost"
                              size="normal"
                              class="min-w-0 max-w-[320px] overflow-hidden text-13-medium text-foreground group"
                              style={{ ...control(), "border-radius": "8px" }}
                              onClick={() => {
                                void import("@/components/dialog-select-model-unpaid").then((x) => {
                                  dialog.show(() => <x.DialogSelectModelUnpaid model={local.model} />)
                                })
                              }}
                            >
                              <Show when={modelsCtx.autoMode()}>
                                <Icon
                                  name="autopilot"
                                  class="size-4 shrink-0 opacity-40 group-hover:opacity-100 transition-opacity duration-150"
                                  style={{ "will-change": "opacity", transform: "translateZ(0)" }}
                                />
                              </Show>
                              <Show when={!modelsCtx.autoMode() && local.model.current()?.provider?.id}>
                                <ProviderIcon
                                  id={modelIconId(
                                    local.model.current()?.provider?.id,
                                    local.model.current()?.provider?.name,
                                    local.model.current()?.id,
                                    local.model.current()?.name,
                                  )}
                                  colorId={modelIconId(
                                    local.model.current()?.provider?.id,
                                    local.model.current()?.provider?.name,
                                    local.model.current()?.id,
                                    local.model.current()?.name,
                                  )}
                                  brand
                                  class="size-4 shrink-0 opacity-40 group-hover:opacity-100 transition-opacity duration-150"
                                  style={{ "will-change": "opacity", transform: "translateZ(0)" }}
                                />
                              </Show>
                              <span class="min-w-0 truncate">
                                {modelsCtx.autoMode()
                                  ? language.t("workbench.auto")
                                  : (local.model.current()?.name ?? language.t("dialog.model.select.title"))}
                              </span>
                              <Icon name="chevron-down" size="small" class="shrink-0" />
                            </Button>
                          </TooltipKeybind>
                        }
                      >
                        <TooltipKeybind
                          placement="top"
                          gutter={4}
                          title={language.t("command.model.choose")}
                          keybind={command.keybind("model.choose")}
                        >
                          <ModelSelectorPopover
                            model={local.model}
                            triggerAs={Button}
                            triggerProps={{
                              variant: "ghost",
                              size: "normal",
                              style: { ...control(), "border-radius": "8px" },
                              class: "min-w-0 max-w-[320px] overflow-hidden text-13-medium text-foreground group",
                              "data-action": "prompt-model",
                            }}
                            onClose={restoreFocus}
                          >
                            <Show when={modelsCtx.autoMode()}>
                              <Icon
                                name="autopilot"
                                class="size-4 shrink-0 text-icon-interactive-base transition-opacity duration-150"
                              />
                            </Show>
                            <Show when={!modelsCtx.autoMode() && local.model.current()?.provider?.id}>
                              <ProviderIcon
                                id={modelIconId(
                                  local.model.current()?.provider?.id,
                                  local.model.current()?.provider?.name,
                                  local.model.current()?.id,
                                  local.model.current()?.name,
                                )}
                                colorId={modelIconId(
                                  local.model.current()?.provider?.id,
                                  local.model.current()?.provider?.name,
                                  local.model.current()?.id,
                                  local.model.current()?.name,
                                )}
                                brand
                                class="size-4 shrink-0 text-icon-interactive-base transition-opacity duration-150"
                              />
                            </Show>
                            <span class="min-w-0 truncate">
                              {modelsCtx.autoMode()
                                ? language.t("workbench.auto")
                                : (local.model.current()?.name ?? language.t("dialog.model.select.title"))}
                            </span>
                            <Icon name="chevron-down" size="small" class="shrink-0" />
                          </ModelSelectorPopover>
                        </TooltipKeybind>
                      </Show>
                    </div>
                    <Show when={!modelsCtx.autoMode()}>
                      <div
                        data-component="prompt-thinking-control"
                        class="shrink-0"
                        style={providersShouldFadeIn() ? { animation: "fade-in 0.3s" } : undefined}
                      >
                        <ThinkingEffortPopover
                          model={local.model}
                          triggerStyle={{ ...control(), "border-radius": "8px" }}
                          triggerClass="shrink-0 whitespace-nowrap"
                        />
                      </div>
                    </Show>
                  </Show>
                </Show>
                <Show when={pendingStop()}>
                  <span role="status" class="text-12-regular text-foreground-subtle">
                    {pendingStopLabel()}
                  </span>
                </Show>
                <Tooltip
                  placement="top"
                  inactive={(!working() && blank()) || store.optimizing || agentsLoading() || providersLoading()}
                  value={agentsLoading() || providersLoading() ? "正在加载智能体和模型..." : tip()}
                >
                  <IconButton
                    data-action="prompt-submit"
                    data-stopping={stopping() ? "true" : undefined}
                    type="submit"
                    disabled={
                      stopping()
                        ? !!pendingStop()
                        : blank() ||
                          store.optimizing ||
                          agentsLoading() ||
                          providersLoading() ||
                          !local.agent.current() ||
                          !local.model.current()
                    }
                    tabIndex={store.mode === "normal" ? undefined : -1}
                    icon={stopping() ? "stop" : store.mode === "shell" ? "arrow-undo-down" : "paper-plane"}
                    variant="primary"
                    class="size-8"
                    aria-label={
                      stopping()
                        ? pendingStop()
                          ? pendingStopLabel()
                          : language.t("prompt.action.stop")
                        : language.t("prompt.action.send")
                    }
                  />
                </Tooltip>
              </div>
            </div>

            <div data-slot="composer-options" class="min-w-0 max-w-full">
              <div
                aria-hidden={store.mode !== "normal"}
                inert={store.mode !== "normal"}
                class="flex flex-wrap items-center gap-1 pointer-events-auto"
                style={{
                  "pointer-events": buttonsSpring() > 0.5 ? "auto" : "none",
                }}
              >
                <Show when={!globalChat()}>
                  <Popover
                    open={addMenuOpen()}
                    onOpenChange={(open) => {
                      // 关闭时连同文件面板一起收起，下次打开回到菜单首层。
                      if (!open) closeAddMenu()
                      else {
                        const trigger =
                          shellRef?.querySelector('[data-action="prompt-add"]') ??
                          editorRef.closest("form")?.querySelector('[data-action="prompt-add"]')
                        setMenuHeight(
                          Math.max(
                            120,
                            (trigger?.getBoundingClientRect().top ?? editorRef.getBoundingClientRect().top) - 52,
                          ),
                        )
                        setAddMenuOpen(true)
                      }
                    }}
                    gutter={6}
                    // 子级浮层被 portal 到 body，不在 popover-content 里，得显式让父级认作“内部”。
                    outsideIgnore={() => [flyouts.workspace, flyouts.teamMode].filter(Boolean) as HTMLElement[]}
                    triggerAs="button"
                    placement="top-start"
                    triggerProps={
                      {
                        type: "button",
                        "data-action": "prompt-add",
                        disabled: store.mode !== "normal",
                        tabIndex: store.mode === "normal" ? undefined : -1,
                        style: buttons(),
                        "aria-label": "添加",
                        title: "添加",
                        class:
                          "flex size-8 items-center justify-center rounded-md text-interactive-base transition-colors hover:bg-hover disabled:pointer-events-none disabled:opacity-50",
                      } as Record<string, unknown>
                    }
                    trigger={<Icon name="plus" class="size-4.5" />}
                    class="add-menu-panel w-64"
                  >
                    <div
                      class="add-menu-scroll relative flex flex-col [&>*]:shrink-0"
                      style={{ "max-height": menuHeight() + "px" }}
                    >
                      <AddMenuItem
                        action="prompt-expand"
                        icon="expand"
                        hint="Ctrl+Shift+Space"
                        title={language.t(expandedEditor() ? "prompt.drafts.collapse" : "prompt.drafts.expand")}
                        onSelect={() => {
                          closeAddMenu()
                          toggleEditor()
                        }}
                      />
                      <AddMenuItem
                        action="prompt-history"
                        icon="lu-clock"
                        title={language.t("prompt.drafts.title")}
                        onSelect={() => {
                          closeAddMenu()
                          showVersions()
                        }}
                      />
                      <Show when={officeViaCreova()}>
                        <AddMenuItem
                          action="prompt-office-ppt-template"
                          icon="layout-bottom"
                          title="PPT制作"
                          description={officePptTemplateName(office.pptTemplate())}
                          onSelect={() => {
                            closeAddMenu()
                            office.select("ppt")
                          }}
                        />
                      </Show>
                      <AddMenuGroup label="加内容">
                        <AddMenuItem
                          action="prompt-materials"
                          icon="folder"
                          title={language.t("sidebar.library.pick")}
                          description={language.t("sidebar.library.pickHint")}
                          onSelect={() => {
                            closeAddMenu()
                            window.dispatchEvent(
                              new CustomEvent(OPEN_MATERIALS_EVENT, {
                                detail: { composer, targetDirectory: sdk.directory, targetSessionID: sessionID() },
                              }),
                            )
                          }}
                        />
                        <AddMenuItem
                          action="prompt-attach"
                          icon="link"
                          title="附件"
                          description="图片、文档或任意文件"
                          hint={command.keybind("file.attach")}
                          onSelect={() => {
                            closeAddMenu()
                            void pick()
                          }}
                        />
                        <HoverCard
                          placement="right-start"
                          gutter={12}
                          openDelay={120}
                          closeDelay={180}
                          open={addSubmenu() === "workspace"}
                          onOpenChange={(open) => (open ? openSubmenu("workspace") : closeSubmenu("workspace"))}
                          contentRef={(el) => (flyouts.workspace = el)}
                          class="add-menu-panel add-menu-flyout"
                          trigger={
                            <AddMenuItem
                              action="prompt-open-file"
                              icon="tree-structure"
                              title="工作区文件"
                              description="在项目里挑一个文件带进这一轮"
                              submenu
                              onSelect={() => openSubmenu("workspace")}
                            />
                          }
                        >
                          <div class="flex flex-col">
                            <div class="flex items-center gap-2 px-2 pb-2">
                              <span class="text-12-medium text-foreground">工作区文件</span>
                              <div class="flex-1" />
                              <span class="text-11-regular text-foreground-subtlest">
                                {workspaceQuery().trim() ? `${(workspaceHits() ?? []).length} 个匹配` : "点文件夹展开"}
                              </span>
                            </div>
                            <div class="flex items-center gap-1.5 border-y border-border px-2 py-1.5">
                              <Icon name="magnifying-glass" size="small" class="shrink-0 text-foreground-subtlest" />
                              <input
                                data-action="prompt-workspace-search"
                                value={workspaceQuery()}
                                onInput={(event) => setWorkspaceQuery(event.currentTarget.value)}
                                placeholder="搜索当前项目文件"
                                class="min-w-0 flex-1 bg-transparent text-12-regular text-foreground outline-none placeholder:text-foreground-subtlest"
                              />
                            </div>
                            <div class="add-menu-scroll max-h-[320px] min-h-[120px] p-1">
                              <Show
                                when={workspaceQuery().trim()}
                                fallback={
                                  <Suspense
                                    fallback={
                                      <div class="px-2 py-3 text-12-regular text-foreground-subtlest">
                                        {language.t("common.loading")}
                                      </div>
                                    }
                                  >
                                    <FileTree
                                      path=""
                                      onFileClick={(node) => pickWorkspaceFile(node.path)}
                                      draggable={false}
                                    />
                                  </Suspense>
                                }
                              >
                                <Show
                                  when={!workspaceHits.loading}
                                  fallback={
                                    <div class="px-2 py-3 text-12-regular text-foreground-subtlest">搜索中…</div>
                                  }
                                >
                                  <For each={workspaceHits() ?? []}>
                                    {(path) => (
                                      <button
                                        type="button"
                                        data-action="prompt-workspace-file"
                                        onClick={() => pickWorkspaceFile(path)}
                                        class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-hover"
                                      >
                                        <FileIcon node={{ path, type: "file" }} class="size-4 shrink-0" />
                                        <span class="min-w-0 flex-1 truncate text-12-regular text-foreground">
                                          {path.split(/[\\/]/).pop()}
                                        </span>
                                        <span class="max-w-[160px] shrink-0 truncate text-11-regular text-foreground-subtlest">
                                          {path.split(/[\\/]/).slice(0, -1).join("/")}
                                        </span>
                                      </button>
                                    )}
                                  </For>
                                  <Show when={(workspaceHits() ?? []).length === 0}>
                                    <div class="px-2 py-3 text-12-regular text-foreground-subtlest">没有匹配的文件</div>
                                  </Show>
                                </Show>
                              </Show>
                            </div>
                            <div class="border-t border-border px-2.5 py-1.5 text-11-regular text-foreground-subtlest">
                              点文件加入本轮上下文
                            </div>
                          </div>
                        </HoverCard>
                        <AddMenuItem
                          action="prompt-at"
                          glyph="@"
                          title="提及"
                          description="引用文件、规则或 AI 员工"
                          onSelect={() => insertTriggerChar("@")}
                        />
                        <AddMenuItem
                          action="prompt-slash"
                          glyph="/"
                          title="命令与技能"
                          description="运行命令、技能或 MCP 工具"
                          onSelect={() => insertTriggerChar("/")}
                        />
                      </AddMenuGroup>
                      <AddMenuGroup label="这一轮怎么跑">
                        <AddMenuItem
                          action="prompt-plan-mode"
                          icon="checklist"
                          title="计划模式"
                          description="只读分析，写操作会被拒绝"
                          active={planModeOn()}
                          onSelect={() => {
                            closeAddMenu()
                            choosePlanMode()
                          }}
                        />
                        <AddMenuItem
                          action="prompt-goal-mode"
                          icon="target"
                          title={language.t("prompt.goal.menuTitle" as never)}
                          description={language.t("prompt.goal.menuDescription" as never)}
                          active={prompt.goal.state.goalMode}
                          onSelect={() => {
                            closeAddMenu()
                            openGoalMode()
                          }}
                        />
                        <Show when={!globalChat()}>
                          <TeamModeSelect
                            sessionID={sessionID()}
                            inAddMenu
                            addMenuOpen={addSubmenu() === "team"}
                            onAddMenuOpenChange={(open) => (open ? openSubmenu("team") : closeSubmenu("team"))}
                            onOpenTeamPage={() => {
                              closeAddMenu()
                              command.trigger(TEAM_PAGE_COMMAND)
                            }}
                            contentRef={(element) => (flyouts.teamMode = element)}
                          />
                        </Show>
                      </AddMenuGroup>
                    </div>
                  </Popover>
                </Show>
                <Show when={!globalChat()}>
                  <div data-component="prompt-auto-accept" class="flex items-center">
                    <PermissionModeSelect sessionID={sessionID()} />
                  </div>
                </Show>
                <SessionContextUsage />
                <SessionBackgroundTrigger style={buttons()} />
              </div>
            </div>
          </div>
        </div>
      </DockShellForm>
      <Show when={!props.embedded && !globalChat()}>
        <div
          data-component="composer-context"
          class="mx-auto mt-1 flex w-full min-w-0 items-center gap-1 px-2 text-13-regular text-foreground-subtle"
        >
          <Popover
            placement="top-start"
            gutter={8}
            class="w-72 max-w-[calc(100vw-24px)]"
            open={projectMenuOpen()}
            onOpenChange={setProjectMenuOpen}
            triggerAs="button"
            triggerProps={{
              title: workspaceFree() ? language.t("command.project.open") : currentProject()?.worktree || sdk.directory,
              type: "button",
              class:
                "flex h-7 min-w-0 max-w-48 items-center gap-1.5 rounded-md px-1.5 text-foreground-subtle transition-colors hover:bg-hover",
            }}
            trigger={
              <>
                <Icon name="folder" size="small" class="shrink-0" />
                <span class="truncate">
                  {workspaceFree()
                    ? language.t("command.project.open")
                    : currentProject()?.name || getFilename(sdk.directory)}
                </span>
                <Icon name="chevron-down" size="small" class="shrink-0" />
              </>
            }
          >
            <div class="flex max-h-72 flex-col gap-1 overflow-y-auto p-1">
              <For each={layout.projects.list()}>
                {(project) => (
                  <button
                    type="button"
                    data-action="prompt-project-item"
                    title={project.worktree}
                    onClick={() => {
                      setProjectMenuOpen(false)
                      layout.sidePane.close()
                      layout.projects.open(project.worktree)
                      navigate(`/${base64Encode(project.worktree)}`)
                    }}
                    class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-12-regular text-foreground transition-colors hover:bg-hover"
                  >
                    <Icon name="folder" size="small" class="shrink-0" />
                    <div class="min-w-0 flex-1">
                      <div class="truncate">{project.name || getFilename(project.worktree)}</div>
                      <div class="line-clamp-2 break-all text-12-regular text-foreground-subtle">
                        {project.worktree}
                      </div>
                    </div>
                    <Show when={project.worktree === currentProject()?.worktree}>
                      <Icon name="check" size="small" class="shrink-0 text-icon-interactive-base" />
                    </Show>
                  </button>
                )}
              </For>
              <button
                type="button"
                data-action="prompt-project-open"
                onClick={() => {
                  setProjectMenuOpen(false)
                  command.trigger("project.open")
                }}
                class="flex items-center gap-2 rounded-md border-t border-border px-2 py-2 text-left text-12-regular text-foreground hover:bg-hover"
              >
                <Icon name="folder" size="small" class="shrink-0" />
                {language.t("command.project.open")}
              </button>
              <button
                type="button"
                data-action="prompt-project-create"
                onClick={() => {
                  setProjectMenuOpen(false)
                  dialog.show(() => (
                    <Suspense
                      fallback={
                        <PromptDialogLoading title={language.t("command.project.create.dialog.title" as never)} />
                      }
                    >
                      <DialogCreateProject
                        onCreate={(path) => {
                          layout.sidePane.close()
                          navigate(`/${base64Encode(path)}`)
                        }}
                      />
                    </Suspense>
                  ))
                }}
                class="flex items-center gap-2 rounded-md px-2 py-2 text-left text-12-regular text-foreground transition-colors hover:bg-hover"
              >
                <Icon name="plus" size="small" class="shrink-0" />
                {language.t("project.switch.create")}
              </button>
              <Show when={!workspaceFree()}>
                <button
                  type="button"
                  data-action="prompt-project-leave"
                  onClick={() => {
                    setProjectMenuOpen(false)
                    layout.sidePane.close()
                    navigate("/global-chat/session")
                  }}
                  class="flex items-center gap-2 rounded-md px-2 py-2 text-left text-12-regular text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
                >
                  <Icon name="close" size="small" class="shrink-0" />
                  不指定工作区
                </button>
              </Show>
            </div>
          </Popover>
          <Show when={!workspaceFree()}>
            <Popover
              placement="top-start"
              gutter={8}
              class="w-72 max-w-[calc(100vw-24px)]"
              open={workspaceMenuOpen()}
              onOpenChange={(open) => {
                setWorkspaceMenuOpen(open)
                if (open) refreshWorktrees()
              }}
              triggerAs="button"
              triggerProps={{
                title:
                  workspaceSelection() === "main" ? currentProject()?.worktree || sdk.directory : workspaceSelection(),
                type: "button",
                class:
                  "flex h-7 min-w-0 max-w-48 items-center gap-1.5 rounded-md px-1.5 text-foreground-subtle transition-colors hover:bg-hover",
              }}
              trigger={
                <>
                  <Icon name={workspaceSelection() === "main" ? "folder" : "branch"} size="small" />
                  <span class="truncate">{workspaceLabel(workspaceSelection())}</span>
                  <Icon name="chevron-down" size="small" />
                </>
              }
            >
              <div class="flex max-h-[min(60vh,320px)] flex-col gap-1 overflow-auto p-1">
                <div class="px-2 py-1 text-12-regular text-foreground-subtle">
                  {language.t("prompt.context.workspace")}
                </div>
                <For each={workspaces()}>
                  {(directory) => {
                    const selection = () => (directory === currentProject()?.worktree ? "main" : directory)
                    return (
                      <button
                        type="button"
                        data-action="prompt-workspace-item"
                        title={directory}
                        onClick={() => {
                          selectWorkspace(directory)
                          setWorkspaceMenuOpen(false)
                        }}
                        class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-12-regular text-foreground transition-colors hover:bg-hover"
                      >
                        <Icon name={selection() === "main" ? "folder" : "branch"} size="small" />
                        <span class="min-w-0 flex-1 truncate">{workspaceLabel(selection())}</span>
                        <Show when={workspaceSelection() === selection()}>
                          <Icon name="check" size="small" class="text-icon-interactive-base" />
                        </Show>
                      </button>
                    )
                  }}
                </For>
                <Show when={currentProject()?.vcs === "git" && !routeParams.id}>
                  <button
                    type="button"
                    data-action="prompt-workspace-create"
                    disabled={worktreeCreating()}
                    onClick={() => {
                      setWorkspaceMenuOpen(false)
                      void createWorkspace()
                    }}
                    class="flex items-center gap-2 rounded-md border-t border-border px-2 py-2 text-left text-12-regular text-foreground transition-colors hover:bg-hover disabled:opacity-50"
                  >
                    <Icon name="plus" size="small" />
                    新建隔离会话（Worktree）
                  </button>
                </Show>
              </div>
            </Popover>
            <Popover
              placement="top-start"
              gutter={8}
              class="w-72 max-w-[calc(100vw-24px)]"
              open={branchMenuOpen()}
              onOpenChange={(open) => {
                setBranchQuery("")
                setBranchMenuOpen(open)
              }}
              triggerAs="button"
              triggerProps={{
                title: git.snapshot()?.branch.branch || language.t("git.branch.switch"),
                type: "button",
                disabled: !git.snapshot() || git.busy(),
                class:
                  "flex h-7 min-w-0 max-w-48 items-center gap-1.5 rounded-md px-1.5 text-foreground-subtle transition-colors hover:bg-hover disabled:opacity-50",
              }}
              trigger={
                <>
                  <Icon name="branch" size="small" />
                  <span class="truncate">{git.snapshot()?.branch.branch ?? language.t("git.branch.switch")}</span>
                  <Icon name="chevron-down" size="small" />
                </>
              }
            >
              <div data-component="branch-picker" class="flex max-h-[min(65vh,360px)] flex-col gap-1 p-2">
                <label class="wb-search shrink-0">
                  <Icon name="magnifying-glass" size="small" />
                  <input
                    type="search"
                    value={branchQuery()}
                    onInput={(event) => setBranchQuery(event.currentTarget.value)}
                    aria-label={language.t("prompt.context.filterBranches")}
                    placeholder={language.t("prompt.context.filterBranches")}
                  />
                </label>
                <div class="flex min-h-0 flex-col gap-1 overflow-auto">
                  <For
                    each={filteredBranches()}
                    fallback={
                      <p role="status" class="p-3 text-center text-12-regular text-foreground-subtle">
                        {language.t(branchQuery().trim() ? "prompt.context.noBranches" : "git.branch.manage.empty")}
                      </p>
                    }
                  >
                    {(branch) => (
                      <button
                        type="button"
                        title={branch.name}
                        aria-current={branch.name === git.snapshot()?.branch.branch ? "true" : undefined}
                        disabled={branch.name === git.snapshot()?.branch.branch || git.busy()}
                        onClick={() => {
                          setBranchMenuOpen(false)
                          void git.checkout(branch.name)
                        }}
                        class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-12-regular text-foreground transition-colors hover:bg-hover disabled:opacity-50"
                      >
                        <Icon name="branch" size="small" />
                        <span class="min-w-0 flex-1 truncate">{branch.name}</span>
                        <Show when={branch.name === git.snapshot()?.branch.branch}>
                          <Icon name="check" size="small" class="text-icon-interactive-base" />
                        </Show>
                      </button>
                    )}
                  </For>
                </div>
                <Show when={git.snapshot()?.log?.length}>
                  <button
                    type="button"
                    data-action="prompt-git-graph"
                    class="flex shrink-0 items-center gap-2 rounded-md px-2 py-1 text-13-regular hover:bg-hover"
                    onClick={() => {
                      const commits = git.snapshot()?.log ?? []
                      setBranchMenuOpen(false)
                      dialog.show(() => <GitHistory commits={commits} />)
                    }}
                  >
                    <Icon name="branch" size="small" />
                    {language.t("git.graph.title")}
                  </button>
                </Show>
                <div class="flex shrink-0 items-center gap-1 border-t border-border pt-2">
                  <input
                    data-action="prompt-git-new-branch-input"
                    aria-label={language.t("git.branch.newPlaceholder")}
                    type="text"
                    value={newBranch()}
                    onInput={(event) => setNewBranch(event.currentTarget.value)}
                    onKeyDown={(event) => {
                      if (event.isComposing || event.keyCode === 229 || event.key !== "Enter") return
                      event.preventDefault()
                      createBranch()
                    }}
                    placeholder={language.t("git.branch.newPlaceholder")}
                    class="h-7 min-w-0 flex-1 rounded-md border border-border bg-input px-2 text-12-regular text-foreground outline-none"
                  />
                  <Button
                    data-action="prompt-git-new-branch"
                    size="small"
                    variant="secondary"
                    disabled={!newBranch().trim() || git.busy()}
                    onClick={() => {
                      createBranch()
                      if (newBranch().trim()) return
                      setBranchMenuOpen(false)
                    }}
                  >
                    {language.t("git.branch.create")}
                  </Button>
                </div>
              </div>
            </Popover>
            <SessionModeSelect sessionID={sessionID()} />
            <div class="flex-1" />
            <Show when={git.snapshot()}>
              {(snapshot) => (
                <span class="shrink-0 text-11-regular text-foreground-subtlest">
                  <Show when={Number(snapshot().branch.ahead) > 0}>
                    <span class="text-success-base">↑{Number(snapshot().branch.ahead)}</span>
                  </Show>
                  <Show when={Number(snapshot().branch.behind) > 0}>
                    <span class="ml-1 text-warning-base">↓{Number(snapshot().branch.behind)}</span>
                  </Show>
                </span>
              )}
            </Show>
          </Show>
        </div>
      </Show>
    </div>
  )
}
