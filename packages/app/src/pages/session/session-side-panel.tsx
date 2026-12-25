import { PaneDropPreview } from "./pane-drop-preview"
import "./panel-tools.css"
import { useTerminal } from "@/context/terminal"
import { bindTabStrip } from "./tab-strip"
import { measureChatPanes } from "./chat-pane-layout"
import { dockPaneTab, splitAxis, updatePaneLayout, type PaneNode, type PaneResize, type SplitEdge } from "./pane-layout"
import { mergeToolPanes, orientToolSplit, splitToolPane, toolPaneLeaves, toolTabGroup } from "./tool-pane-layout"
import { openPaneContextMenu } from "./pane-context-menu"
import { PreviewPanel } from "@/pages/session/preview-panel"
import { SuperAgentPanel } from "@/pages/session/super-agent-panel"
import {
  For,
  lazy,
  mapArray,
  on,
  onCleanup,
  onMount,
  Show,
  Suspense,
  createEffect,
  createMemo,
  createSignal,
  type JSX,
} from "solid-js"
import { createStore } from "solid-js/store"
import { Icon } from "@novaway/ui/icon"
import { IconButton } from "@novaway/ui/icon-button"
import { showToast } from "@novaway/ui/toast"
import { ResizeHandle } from "@novaway/ui/resize-handle"
import { createFrameCoalescer } from "@novaway/ui/util/frame-coalesce"
import { ContextMenu } from "@novaway/ui/context-menu"
import { DropdownMenu } from "@novaway/ui/dropdown-menu"
import type { SnapshotFileDiff, VcsFileDiff } from "@novaway/sdk/v2"
import { writeClipboard } from "@novaway/ui/util/clipboard"
import { useDialog } from "@novaway/ui/context/dialog"
import { decodeFilePath, stripFileProtocol } from "@/context/file/path"
import { droppedPathsFromDataTransfer } from "@/pages/session/drop-to-open"

import { FileVisual } from "@/components/session"
import { useFile, type SelectedLineRange } from "@/context/file"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { pathKey } from "@/utils/path-key"
import {
  SIDE_PANE_TREE_MAX_WIDTH,
  DEFAULT_SIDE_PANE_TREE_WIDTH,
  SIDE_PANE_TREE_MIN_WIDTH,
  useLayout,
  type SidePaneSessionTab,
  type SidePaneSplitAxis,
  type SidePaneGroup,
  type SidePaneTab,
} from "@/context/layout"
import { createSessionTabs, resolveFileHostCleanup, type Sizing } from "@/pages/session/helpers"
import { createDraftScope } from "@/pages/session/editor-memory"
import { forgetTextHistory } from "@/pages/session/text-history"
import { useSideChat } from "@/pages/session/use-side-chat"
import { setSessionHandoff } from "@/pages/session/handoff"
import { beginFollow, hijackLiveFollow, liveFollowState, setLiveFollowState } from "@/pages/session/live-follow"
import { useSettings } from "@/context/settings"
import { OfficeDraft, type OfficeActivity } from "./office-canvas"
import { useSessionLayout } from "@/pages/session/session-layout"
import { drainQueuedOpenFiles, queuedOpenFiles } from "@/pages/layout/open-files"
import { isOfficePreviewPath } from "@/pages/session/office-preview-utils"
import {
  isAndroidEmulatorPanelReady,
  subscribeAndroidEmulatorStatus,
  type AndroidEmulatorStatusSnapshot,
} from "@/pages/session/android-emulator-status-event"

const SidePaneSessionPanel = lazy(() =>
  import("@/pages/session/side-pane-session").then((module) => ({ default: module.SidePaneSessionPanel })),
)
const SidePaneBackgroundOutput = lazy(() =>
  import("@/pages/session/side-pane-background").then((module) => ({ default: module.SidePaneBackgroundOutput })),
)
const OperationsWorkbenchPanel = lazy(() =>
  import("@/pages/pulse/operations-workbench-panel").then((module) => ({
    default: module.OperationsWorkbenchPanel,
  })),
)
const TerminalPanel = lazy(() =>
  import("@/pages/session/terminal-panel").then((module) => ({ default: module.TerminalPanel })),
)
const AndroidEmulatorPanel = lazy(() =>
  import("@/pages/session/android-emulator-panel").then((module) => ({ default: module.AndroidEmulatorPanel })),
)
const FileTabContent = lazy(() =>
  import("@/pages/session/file-tabs").then((module) => ({ default: module.FileTabContent })),
)
const WorkspaceFileTree = lazy(() =>
  import("@/pages/layout/workspace-file-tree").then((module) => ({ default: module.WorkspaceFileTree })),
)
const GitSourceControlPanel = lazy(() =>
  import("@/pages/session/git-source-control").then((module) => ({ default: module.GitSourceControlPanel })),
)

const sidePaneTabs: Array<{
  id: SidePaneTab
  icon: "folder" | "tree-structure" | "browser" | "terminal" | "review" | "task" | "branch" | "smartphone"
  labelKey: string
}> = [
  // 工作区文本文件与 Office 文件分开承载：Office 编辑器不带工作区文件树。
  { id: "preview", icon: "tree-structure", labelKey: "sidebar.tree.workspaceFiles" },
  { id: "office", icon: "tree-structure", labelKey: "sidePane.tab.office" },
  { id: "browser", icon: "browser", labelKey: "sidePane.tab.browser" },
  { id: "terminal", icon: "terminal", labelKey: "sidePane.tab.terminal" },
  { id: "review", icon: "review", labelKey: "sidePane.tab.review" },
  { id: "super-agent", icon: "task", labelKey: "sidePane.tab.superAgent" },
  { id: "android-emulator", icon: "smartphone", labelKey: "sidePane.tab.androidEmulator" },
  { id: "operations-workbench", icon: "browser", labelKey: "sidePane.tab.operationsWorkbench" },
]

// Office is a file host, not a separate creation tool. Super-Agent stays available for existing
// tabs, but is not offered as a launcher entry.
const launcherTabs = sidePaneTabs.filter((item) => item.id !== "office" && item.id !== "super-agent")
const sidePaneTabMeta = (tab: string) => sidePaneTabs.find((item) => item.id === tab) ?? sidePaneTabs[0]
const workspaceOnlyTabs = new Set<SidePaneTab>([
  "preview",
  "office",
  "terminal",
  "review",
  "super-agent",
  "operations-workbench",
])

/**
 * 动态标签（会话）的图标与标题。
 *
 * 内置标签读静态表；动态标签的标题来自它自己的元数据（`SidePaneSessionTab.title`），
 * 子代理显示子代理名、侧边对话显示"侧边对话 N"、后台任务显示任务名。图标也按 kind 分：
 * 子代理用 `task`（与工具行同一个图标，视觉上串得起来），侧边对话用 `speech-bubble`，
 * 后台任务输出用 `terminal`（大多是后台命令的输出流）。
 */
const SESSION_TAB_FALLBACK_KEY = {
  subagent: "sidePane.subagent",
  sideChat: "sidePane.sideChat",
  background: "sidePane.background.title",
} as const

function sessionTabPresentation(
  tab: SidePaneSessionTab,
  t: ReturnType<typeof useLanguage>["t"],
): { icon: "task" | "speech-bubble" | "terminal"; label: string } {
  return {
    icon: tab.kind === "subagent" ? "task" : tab.kind === "sideChat" ? "speech-bubble" : "terminal",
    label: tab.title || t(SESSION_TAB_FALLBACK_KEY[tab.kind]),
  }
}

export function SessionSidePanel(props: {
  workspaceAvailable: boolean
  canReview: () => boolean
  diffs: () => (SnapshotFileDiff | VcsFileDiff)[]
  diffsReady: () => boolean
  empty: () => string
  hasReview: () => boolean
  reviewCount: () => number
  reviewPanel: () => JSX.Element
  activeDiff?: string
  focusReviewDiff: (path: string) => void
  reviewSnap: boolean
  size: Sizing
  reservedWidth?: () => number
}) {
  const layout = useLayout()
  const file = useFile()
  const language = useLanguage()
  const platform = usePlatform()
  const sdk = useSDK()
  const sync = useSync()
  const dialog = useDialog()
  const paneLoading = () => (
    <div class="nw-loading-lines" role="status" aria-label={language.t("common.loading")}>
      <i />
      <i />
      <i />
    </div>
  )
  const { params, sessionKey, tabs } = useSessionLayout()
  const settings = useSettings()
  const [officeActivity, setOfficeActivity] = createSignal<OfficeActivity>()
  const drafts = new Map<string, string>()
  const resetOffice = () => {
    drafts.clear()
    setOfficeActivity(undefined)
  }
  const panelOwner = createMemo(() => params.id && (layout.chatCompanion.focused() ?? params.id))
  createEffect(on(panelOwner, resetOffice))
  // The host records a task's parent and directory before the worker starts.
  // Follow only descendants in this workspace, including the coordinator's own workers.
  const taskParents = new Map<string, string | null>()
  createEffect(
    on(
      () => sdk.directory,
      () => taskParents.clear(),
    ),
  )
  const belongsToOfficePanel = (sessionID: string) => {
    const owner = panelOwner()
    if (!owner) return false
    const visited = new Set<string>()
    for (let id: string | undefined = sessionID; id && !visited.has(id); ) {
      if (id === owner) return true
      visited.add(id)
      const known = taskParents.get(id)
      if (known === null) return false
      // A remounted side panel may have missed agent.started. Only trust a
      // synchronized parent when the child is in the current workspace.
      const session = sync.session.get(id)
      if (session && pathKey(session.directory) !== pathKey(sdk.directory)) return false
      id = known ?? session?.parentID
    }
    return false
  }
  onCleanup(
    sdk.event.on("agent.started", (event) => {
      const data = event.properties
      taskParents.set(data.sessionID, data.worktree ? null : data.parentSessionID)
    }),
  )
  const [androidEmulatorReady, setAndroidEmulatorReady] = createSignal(false)
  const [androidEmulatorStatusLoaded, setAndroidEmulatorStatusLoaded] = createSignal(false)
  const updateAndroidEmulatorReadiness = (status: AndroidEmulatorStatusSnapshot) => {
    setAndroidEmulatorReady(isAndroidEmulatorPanelReady(status))
    setAndroidEmulatorStatusLoaded(true)
  }
  onMount(() => {
    const unsubscribe = subscribeAndroidEmulatorStatus(updateAndroidEmulatorReadiness)
    const getStatus = window.api?.androidEmulatorStatus
    if (!getStatus) {
      setAndroidEmulatorStatusLoaded(true)
      return onCleanup(unsubscribe)
    }
    void getStatus()
      .then(updateAndroidEmulatorReadiness)
      .catch(() => setAndroidEmulatorStatusLoaded(true))
    onCleanup(unsubscribe)
  })
  createEffect(() => {
    if (!androidEmulatorStatusLoaded() || androidEmulatorReady()) return
    if (layout.sidePane.tabs().includes("android-emulator")) layout.sidePane.remove("android-emulator")
  })

  let officeKeepAlive: Promise<typeof import("@/pages/session/office-editor-keepalive")> | undefined
  const loadOfficeKeepAlive = () => {
    if (officeKeepAlive) return officeKeepAlive
    officeKeepAlive = import("@/pages/session/office-editor-keepalive").catch((error) => {
      officeKeepAlive = undefined
      throw error
    })
    return officeKeepAlive
  }

  /**
   * 切到另一条任务时，如果右侧正停着上一条任务的辅助对话，把那个标签收起来
   * （辅助对话属于某条主线，切走了就不该继续挂在眼前）。
   * 只收辅助对话标签本身：预览/终端/审查是用户自己开的工具面板，不能连坐 ——
   * 之前直接 close() 整个面板，会把正开着的预览一起带走。
   */
  createEffect(
    on(
      () => params.id,
      (id) => {
        const active = layout.sidePane.activeSessionTab()
        if (!active || active.kind !== "sideChat") return
        // Route params can settle one render after the session layout. Do not close a
        // freshly-created side chat while either side of the parent relationship is
        // still empty; compare only once both identities are available.
        if (!id || !active.parentID || id === active.parentID) return
        layout.sidePane.closeSession(active.id)
      },
    ),
  )

  // TODO(status-panel): 原移动端任务列表折叠逻辑已随任务面板一并移除，待 Status Panel 接入后重接

  const normalizeTab = (tab: string) => {
    if (!tab.startsWith("file://")) return tab
    return file.tab(tab)
  }

  const tabState = createSessionTabs({
    tabs,
    pathFromTab: file.pathFromTab,
    normalizeTab,
    review: () => false,
    hasReview: props.canReview,
  })
  const openedTabs = tabState.openedTabs
  const activeFileTab = tabState.activeFileTab
  const filePathOfTab = (tab: string) => file.pathFromTab(tab)
  const isOfficeFileTab = (tab: string) => isOfficePreviewPath(filePathOfTab(tab))
  const workspaceFileTabs = createMemo(() => openedTabs().filter((tab) => !isOfficeFileTab(tab)))
  const officeFileTabs = createMemo(() => openedTabs().filter((tab) => isOfficeFileTab(tab)))
  const activeFileInHost = (candidates: string[]) => {
    const splitTab = layout.sidePane.secondary()?.tab
    const active = activeFileTab()
    if (active && active !== splitTab && candidates.includes(active)) return active
    return candidates.findLast((tab) => tab !== splitTab)
  }
  const activeWorkspaceFileTab = createMemo(() => activeFileInHost(workspaceFileTabs()))
  const activeOfficeFileTab = createMemo(() => activeFileInHost(officeFileTabs()))
  const hostForFileTab = (tab: string) => (isOfficeFileTab(tab) ? "office" : "preview")

  // Office 编辑器保活：切标签只摘挂 DOM，不重建。这里按「还开着的标签」回收缓存 ——
  // 只有真正关闭（×、关闭其它、命令关闭）的标签才释放编辑器；面板卸载时整目录释放。
  createEffect(() => {
    const open = new Set<string>()
    for (const item of tabs().all()) {
      const target = file.pathFromTab(item)
      if (target && isOfficePreviewPath(target)) open.add(target)
    }
    if (open.size === 0 && !officeKeepAlive) return
    const directory = sdk.directory
    let current = true
    onCleanup(() => {
      current = false
    })
    void loadOfficeKeepAlive()
      .then((module) => {
        if (current) module.reconcileOfficeEditors(directory, open)
      })
      .catch(() => undefined)
  })
  onCleanup(() => {
    if (!officeKeepAlive) return
    const directory = sdk.directory
    void officeKeepAlive.then((module) => module.disposeOfficeEditorsForDirectory(directory)).catch(() => undefined)
  })
  /** 顶层只显示宿主标签，具体文件标签放在下面一行。 */
  const builtinStripTabs = createMemo(() =>
    layout.sidePane
      .tabs()
      .filter(
        (item) =>
          (props.workspaceAvailable || !workspaceOnlyTabs.has(item)) &&
          (item !== "android-emulator" || androidEmulatorReady()),
      ),
  )
  /**
   * 打开本地文件进右侧面板预览:桌面端拉起系统资源管理器(多选),
   * 选完逐个开文件标签;网页端(或原生对话框失败时)回落到内置的文件选择弹窗。
   * 桌面端支持项目目录外的文件(本地读写通道,当纯文件阅读器用);
   * 网页端没有本地通道,项目外文件读了也只会得到服务端越界报错,提前过滤并提示。
   */
  const openFileTab = (tab: string, group?: SidePaneGroup) => {
    void tabs().open(tab)
    tabs().setActive(tab)
    layout.sidePane.add(hostForFileTab(tab), group)
  }

  const followOffice = () =>
    props.workspaceAvailable && !!panelOwner() && !layout.chatFocus() && settings.general.liveFileFollow()
  const revealOffice = () => {
    if (liveFollowState().hijacked) return false
    setLiveFollowState(beginFollow(liveFollowState(), layout.sidePane.opened()))
    layout.sidePane.add("office")
    return true
  }
  onCleanup(
    sdk.event.on("message.part.delta", (event) => {
      const data = event.properties
      if (!belongsToOfficePanel(data.sessionID) || data.field !== "officeDraft" || !followOffice()) return
      const raw = ((drafts.get(data.partID) ?? "") + data.delta).slice(0, 131072)
      drafts.set(data.partID, raw)
      if (officeActivity()?.id !== data.partID && !revealOffice()) return
      setOfficeActivity({ id: data.partID, status: "AI 正在起草", raw })
    }),
  )
  onCleanup(
    sdk.event.on("message.part.updated", (event) => {
      const part = event.properties.part
      if (
        part.type !== "tool" ||
        !belongsToOfficePanel(part.sessionID) ||
        !["office_document_create", "office_document_edit", "office_pptx_edit"].includes(part.tool)
      )
        return
      const state = part.state
      if (state.status !== "pending") drafts.delete(part.id)
      if (!followOffice()) return
      if (state.status === "pending" || state.status === "running") {
        if (officeActivity()?.id !== part.id && !revealOffice()) return
        const create = part.tool === "office_document_create"
        setOfficeActivity({
          id: part.id,
          status: create ? (state.status === "pending" ? "AI 正在起草" : "准备创建文件") : "AI 正在修改文件",
          input: create ? state.input : { filePath: state.input.filePath },
        })
        return
      }
      if (officeActivity()?.id === part.id) setOfficeActivity(undefined)
      if (state.status !== "completed" || typeof state.input.filePath !== "string") return
      const path = file.normalize(state.input.filePath)
      if (!path || !isOfficePreviewPath(path)) return
      const target = file.tab(path)
      if (!revealOffice()) {
        const key = panelOwner()
        showToast({
          title: "Office 文件已更新",
          description: path,
          actions: [
            {
              label: "打开",
              onClick: () => {
                if (key === panelOwner()) {
                  openFileTab(target)
                }
              },
            },
          ],
        })
        return
      }
      const current = liveFollowState()
      setLiveFollowState({ ...current, wasOpen: true, tabs: current.tabs.filter((item) => item !== target) })
      openFileTab(target)
    }),
  )
  onCleanup(
    sdk.event.on("session.status", (event) => {
      if (event.properties.sessionID === panelOwner() && event.properties.status.type === "idle") resetOffice()
    }),
  )
  createEffect(() => {
    if (!followOffice()) resetOffice()
  })

  const openNewFile = (group?: SidePaneGroup) => {
    const generation = layout.sidePane.generation()
    void import("@/components/dialog-new-file").then((x) => {
      if (generation !== layout.sidePane.generation()) return
      void dialog.show(() => (
        <x.DialogNewFile
          onCreate={(created) => {
            if (generation !== layout.sidePane.generation()) return
            const tab = file.tab(created)
            openFileTab(tab, group)
          }}
          onOpenExternal={(paths) => {
            if (generation === layout.sidePane.generation()) openPaths(paths, group)
          }}
        />
      ))
    })
  }

  /** 文件树拖出的是工作区相对路径；标签与项目边界都按绝对路径判断，这里先补齐。 */
  const toAbsolutePath = (path: string) => {
    if (!path || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("/") || path.startsWith("\\\\")) return path
    const separator = sdk.directory.includes("\\") ? "\\" : "/"
    return `${sdk.directory.replace(/[\\/]+$/, "")}${separator}${path}`
  }

  const openPaths = (input: string[], group?: SidePaneGroup) => {
    const paths = input.map(toAbsolutePath)
    let accepted = paths
    if (!platform.readLocalFileText) {
      const root = sdk.directory.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
      accepted = paths.filter((path) => {
        const normalized = path.replace(/\\/g, "/").toLowerCase()
        return normalized === root || normalized.startsWith(`${root}/`)
      })
      if (accepted.length < paths.length) {
        showToast({
          title: "部分文件不在当前项目目录内,无法预览",
          description: `网页端仅支持当前项目内的文件,已跳过 ${paths.length - accepted.length} 个。`,
        })
      }
    }
    for (const path of accepted) {
      openFileTab(file.tab(path), group)
    }
    if (accepted.length > 0) layout.sidePane.open()
  }

  /**
   * 拖文件到右栏即打开：文件树拖出的是 `file:相对路径`（text/plain）
   * 与 `file://URL`（text/uri-list）；系统拖入的是真实文件对象（dataTransfer.files）。
   * 解析收敛成路径数组的逻辑在 drop-to-open.ts（纯函数，可单测），这里只负责解码
   * （`file://` 路径是 URL 编码的，要 decode 回普通路径）与交给 openPaths 打开。
   * 项目内路径直接开标签，项目外路径桌面端走本地读取通道，网页端由 openPaths 过滤并提示。
   * 用原生 DOM 事件（不是 solid-dnd 的合成 DragEvent，那个没有 dataTransfer）。
   */
  const previewDragOver = (event: globalThis.DragEvent) => {
    if (!event.dataTransfer) return
    // 只对「能开成文件」的拖拽给出可放下反馈，其余保持默认。
    const types = Array.from(event.dataTransfer.types)
    const actionable = types.includes("Files") || types.includes("text/plain") || types.includes("text/uri-list")
    if (!actionable) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy"
  }

  const previewDrop = (event: globalThis.DragEvent) => {
    // 落在预览区就只归预览处理：否则 document 上的输入区 drop 监听会再收一次，
    // 同一个文件既开标签又变成输入框附件。
    event.stopPropagation()
    const paths = droppedPathsFromDataTransfer(event.dataTransfer)
      .map((path) => stripFileProtocol(decodeFilePath(path)))
      .filter(Boolean)
    if (paths.length === 0) return
    event.preventDefault()
    openPaths(paths)
  }

  /**
   * 从系统打开的文档（Finder / 资源管理器 / 命令行带文件启动）：布局层已经
   * 把路径排进队列并导航到文件所在项目，这里在任务页挂载后（或新文件进来时）
   * 把它们开成右侧文件标签。队列是响应式的，所以已经停在任务页时也能立刻收到。
   */
  createEffect(() => {
    if (queuedOpenFiles().length === 0) return
    const paths = drainQueuedOpenFiles()
    if (paths.length > 0) openPaths(paths)
  })

  const openFilesFromPicker = openNewFile
  /** 最后一个编辑器关闭时，只收起没有其他内容的宿主；展开的文件树不是空态。 */
  let fileHostCleanupGeneration = 0
  createEffect(
    on(
      () => openedTabs().length,
      (count, previous) => {
        const generation = ++fileHostCleanupGeneration
        onCleanup(() => {
          fileHostCleanupGeneration++
        })
        queueMicrotask(() => {
          if (generation !== fileHostCleanupGeneration || openedTabs().length !== count) return
          const active = layout.sidePane.activeTab()
          if (active === "office" && officeActivity()) return
          const decision = resolveFileHostCleanup({
            count,
            previous,
            opened: layout.sidePane.opened(),
            activeTab: active,
            workspaceFileCount: workspaceFileTabs().length,
            officeFileCount: officeFileTabs().length,
            hasBrowserTab: layout.sidePane.tabs().includes("browser"),
            treeOpen: layout.sidePane.tree(),
          })
          if (decision === "none") return
          if (decision === "switch-browser") {
            if (active === "office") layout.sidePane.remove(active)
            layout.sidePane.setActive("browser")
            return
          }
          if (active) layout.sidePane.remove(active)
        })
      },
    ),
  )

  const [store, setStore] = createStore({
    activeSidePaneDraggable: undefined as string | undefined,
  })
  const [fileTreeView, setFileTreeView] = createSignal<"files" | "git">("files")

  // 收起工作区文件树后，下次打开回到默认的文件视图，而不是保留 Git 子视图。
  createEffect(() => {
    if (!layout.sidePane.tree()) setFileTreeView("files")
  })

  createEffect(() => {
    if (!file.ready()) return

    setSessionHandoff(sessionKey(), {
      files: tabs()
        .all()
        .reduce<Record<string, SelectedLineRange | null>>((acc, tab) => {
          const path = file.pathFromTab(tab)
          if (!path) return acc

          const selected = file.selectedLines(path)
          acc[path] =
            selected && typeof selected === "object" && "start" in selected && "end" in selected
              ? (selected as SelectedLineRange)
              : null

          return acc
        }, {}),
    })
  })

  const tab = layout.sidePane.activeTab
  const secondary = layout.sidePane.secondary
  const legacy = () => !!secondary() && !layout.sidePane.tabs().includes(secondary()!.tab)
  const tools = layout.sidePane.tools
  const groups = createMemo(() => toolPaneLeaves(tools().root))
  const split = createMemo(() => tools().root.kind === "split")
  const [size, setSize] = createSignal({ width: 0, height: 0 })
  const [resize, setResize] = createStore<{ tools?: PaneResize; secondary?: number }>({})
  const geometry = createMemo(() => {
    const root = resize.tools ? updatePaneLayout(tools(), resize.tools).root : tools().root
    return measureChatPanes(root, size().width, size().height, true)
  })
  const bounds = (group: SidePaneGroup) => geometry().groups[group]
  const visiblePaneIds = createMemo(() => {
    const ids = legacy() ? [tab(), secondary()?.tab] : groups().map((id) => tools().groups[id].active)
    return [...new Set(ids.filter((id): id is string => !!id))].sort()
  })

  createEffect(() => {
    if (!open() || !visiblePaneIds().includes("office")) return
    const tab = activeOfficeFileTab()
    const path = tab && filePathOfTab(tab)
    if (!path) return
    let cancelled = false
    onCleanup(() => {
      cancelled = true
    })
    void import("@/pages/session/office-editor-host")
      .then((module) => {
        if (!cancelled) return module.preloadOfficeEditorFor(path)
      })
      .catch(() => undefined)
  })

  const retainedToolIds = ["browser", "terminal", "preview", "office"]
  const [retainedTools, setRetainedTools] = createSignal<string[]>([])
  createEffect(() => {
    const exposed = visiblePaneIds().filter((id) => retainedToolIds.includes(id))
    const opened = builtinStripTabs()
    setRetainedTools((previous) => {
      const next = [...new Set([...previous, ...exposed])].filter((id) => opened.includes(id))
      return next.length === previous.length && next.every((id, index) => id === previous[index]) ? previous : next
    })
  })
  const mountedPaneIds = createMemo(() => [...new Set([...visiblePaneIds(), ...retainedTools()])].sort())

  // 工作区文件与 Office 各自保留最后一个活动文件，切换顶层宿主时恢复对应标签。
  createEffect(() => {
    const host = tab()
    const candidate =
      host === "office" ? activeOfficeFileTab() : host === "preview" ? activeWorkspaceFileTab() : undefined
    if ((host === "office" || host === "preview") && candidate && activeFileTab() !== candidate) {
      tabs().setActive(candidate)
    }
  })
  const sessionTabOf = (id: string | null) => (id ? layout.sidePane.dynamicTabs()[id] : undefined)

  const renderSessionTab = (session: SidePaneSessionTab) => (
    <Suspense fallback={paneLoading()}>
      {session.kind === "background" ? (
        <SidePaneBackgroundOutput tab={session} />
      ) : (
        <SidePaneSessionPanel tab={session} visible={visiblePaneIds().includes(session.id)} />
      )}
    </Suspense>
  )

  const treeVisible = createMemo(() => visiblePaneIds().includes("preview") && layout.sidePane.tree())
  const showingGit = () => fileTreeView() === "git"
  const filesVisible = () => treeVisible() && !showingGit()
  const [treeRequested, setTreeRequested] = createSignal(filesVisible())
  createEffect(() => {
    if (filesVisible()) setTreeRequested(true)
  })

  /** 文件树独立于编辑区挂载；切换文件、显示空态或改变编辑器分屏都不替换它。 */
  const previewWidth = createMemo(() => {
    const group = toolTabGroup(tools(), "preview")
    const width = group && !legacy() ? bounds(group)?.width : size().width
    return width || layout.sidePane.width()
  })
  const overlayTree = createMemo(() => previewWidth() < 500 && !!activeWorkspaceFileTab())
  const editorMinWidth = () => (layout.sidePane.treeWidth() === DEFAULT_SIDE_PANE_TREE_WIDTH ? 350 : 280)
  let treePanel: HTMLDivElement | undefined
  createEffect(
    on(
      activeWorkspaceFileTab,
      (next, previous) => {
        if (next && next !== previous && treeVisible() && overlayTree() && open()) layout.sidePane.setTree(false)
      },
      { defer: true },
    ),
  )
  const fileTreePane = () => (
    <>
      <Show when={treeVisible() && overlayTree()}>
        <button
          type="button"
          class="absolute inset-0 z-20 bg-black/10"
          aria-label={language.t("common.close")}
          onClick={() => layout.sidePane.setTree(false)}
        />
      </Show>
      <div
        ref={treePanel}
        data-component="side-pane-file-tree"
        data-overlay={overlayTree()}
        aria-hidden={!treeVisible()}
        inert={!treeVisible()}
        class="relative flex min-h-0 shrink-0 overflow-hidden border-border transition-[width,opacity,transform,border-width] duration-300 ease-out motion-reduce:transition-none"
        classList={{
          "translate-x-0 opacity-100 border-r": treeVisible(),
          "-translate-x-3 opacity-0 border-r-0": !treeVisible(),
        }}
        style={{
          width: `${treeVisible() ? layout.sidePane.treeWidth() : 0}px`,
          "max-width": overlayTree()
            ? "min(90%, max(180px, 100% - 44px))"
            : activeWorkspaceFileTab()
              ? `min(70%, max(${SIDE_PANE_TREE_MIN_WIDTH}px, 100% - ${editorMinWidth()}px))`
              : "70%",
        }}
      >
        <div class="relative flex h-full min-h-0 w-full min-w-0 flex-col">
          {/* Keep the tree measurable so switching views doesn't reset its virtual scroll window. */}
          <div class="flex min-h-0 flex-1 flex-col" classList={{ invisible: showingGit() }} inert={showingGit()}>
            <Show when={treeRequested()} fallback={<div class="flex-1" />}>
              <Suspense fallback={paneLoading()}>
                <WorkspaceFileTree
                  directory={sdk.directory}
                  sessionKey={sessionKey}
                  onOpenGit={() => setFileTreeView("git")}
                  active={filesVisible}
                />
              </Suspense>
            </Show>
          </div>
          <Show when={showingGit() && treeVisible()}>
            <div class="absolute inset-0 flex flex-col">
              <Suspense fallback={paneLoading()}>
                <GitSourceControlPanel onOpenFile={props.focusReviewDiff} onBack={() => setFileTreeView("files")} />
              </Suspense>
            </div>
          </Show>
          <Show when={treeVisible() && !overlayTree()}>
            <ResizeHandle
              direction="horizontal"
              edge="end"
              size={treePanel?.offsetWidth ?? layout.sidePane.treeWidth()}
              min={SIDE_PANE_TREE_MIN_WIDTH}
              max={SIDE_PANE_TREE_MAX_WIDTH}
              onResize={(next) => layout.sidePane.resizeTree(next)}
              onPreviewSize={layout.sidePane.previewTreeWidth}
            />
          </Show>
        </div>
      </div>
    </>
  )

  const emptyPane = () => (
    <Show
      when={treeVisible()}
      fallback={
        <SidePaneEmptyState
          workspaceAvailable={props.workspaceAvailable}
          androidEmulatorReady={androidEmulatorReady()}
          onOpenFiles={openFilesFromPicker}
          onToggleTree={() => {
            layout.sidePane.setTree(true)
            layout.sidePane.add("preview")
            layout.sidePane.open()
          }}
        />
      }
    >
      <ContextMenu>
        <ContextMenu.Trigger as="div" class="flex h-full min-h-0 flex-1 items-center justify-center px-6 text-center">
          <div class="flex max-w-sm flex-col gap-2">
            <div class="text-ui-xl font-semibold text-foreground">{language.t("sidePane.preview.emptyTitle")}</div>
            <div class="text-ui-sm leading-5 text-foreground-subtle">
              {language.t("sidePane.preview.emptyDescription")}
            </div>
            <Show when={tabs().lastClosed()}>
              {(entry) => (
                <button class="nw-panel-action truncate" title={file.pathFromTab(entry().tab)} onClick={reopenFile}>
                  {language.t("sidePane.reopenFile")} · {file.pathFromTab(entry().tab)?.split(/[\\/]/).pop()}
                </button>
              )}
            </Show>
          </div>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content class="novaway-remote-menu z-[200]">
            <div class="novaway-remote-menu__label">{language.t("session.contextMenu.panel")}</div>
            <Show when={props.workspaceAvailable}>
              <ContextMenu.Item class="novaway-remote-menu__key" onSelect={openFilesFromPicker}>
                <Icon name="folder" size="small" />
                {language.t("sidePane.newFile")}
              </ContextMenu.Item>
            </Show>
            <ContextMenu.Item
              class="novaway-remote-menu__key"
              onSelect={() => {
                layout.sidePane.add("preview")
                layout.sidePane.setTree(true)
                layout.sidePane.open()
              }}
            >
              <Icon name="browser" size="small" />
              {language.t("sidePane.tab.preview")}
            </ContextMenu.Item>
            <ContextMenu.Separator class="novaway-remote-menu__separator" />
            <ContextMenu.Item class="novaway-remote-menu__key" onSelect={() => layout.sidePane.close()}>
              <Icon name="close-small" size="small" />
              {language.t("sidePane.collapse")}
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu>
    </Show>
  )

  /** 一个窗格的内容：文件、内置面板、会话标签共用同一条渲染路径。 */
  const renderPane = (id: string | null | undefined): JSX.Element => {
    if (!id) return emptyPane()
    if (file.pathFromTab(id)) {
      return (
        <div class="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* 文件资源挂起时仅替换编辑器内容，文件树和文件标签仍然显示。 */}
          <Suspense fallback={paneLoading()}>
            <Show when={sdk.directory || "global"} keyed>
              {(_directory) => <FileTabContent tab={id} onBrowse={(path) => openFileTab(file.tab(path))} />}
            </Show>
          </Suspense>
        </div>
      )
    }
    if (id === "browser") {
      return (
        <Suspense fallback={paneLoading()}>
          <PreviewPanel files={{ count: () => openedTabs().length, open: () => layout.sidePane.add("preview") }} />
        </Suspense>
      )
    }
    if (id === "terminal")
      return (
        <Show when={layout.sidePane.opened()}>
          <Suspense fallback={paneLoading()}>
            <TerminalPanel variant="pane" active={open() && visiblePaneIds().includes("terminal")} />
          </Suspense>
        </Show>
      )
    if (id === "review") return props.reviewPanel()
    if (id === "super-agent") return <SuperAgentPanel />
    if (id === "operations-workbench") return <OperationsWorkbenchPanel />
    if (id === "android-emulator")
      return (
        <Suspense fallback={paneLoading()}>
          <AndroidEmulatorPanel active={layout.sidePane.opened() && visiblePaneIds().includes("android-emulator")} />
        </Suspense>
      )
    const session = sessionTabOf(id)
    if (session) return renderSessionTab(session)
    return emptyPane()
  }

  // 关掉文件标签后，如果分屏里正放着它，分屏也一起收掉（不留一扇空窗格）。
  createEffect(() => {
    const pane = secondary()
    if (!pane) return
    if (!file.pathFromTab(pane.tab)) return
    if (tabs().all().includes(pane.tab)) return
    layout.sidePane.closeSecondary()
  })

  // ⌘⌥→ / ⌘⌥↓ / ⌘⌥W 注册成了命令（见 use-session-commands 的 viewCmds），
  // 快捷键由命令系统统一分发，用户也能在设置里改。

  // 关闭时宽度归 0（而不是卸载面板）：「常驻 + 过渡宽度」，
  // 这样展开/收起才有真正的动画，而且宽度是布局量，不会像 transform 那样在动画期间
  // 移动元素边界、破坏「面板之间恒为 4px」的几何契约。
  const open = () => layout.sidePane.opened() && !layout.chatFocus()

  let paneBody: HTMLDivElement | undefined
  const strips = new Map<SidePaneGroup, HTMLDivElement>()
  const [splitDrop, setSplitDrop] = createSignal<{
    group: SidePaneGroup
    edge: SplitEdge | "center"
    box: ReturnType<typeof bounds>
    title: string | undefined
    createsGroup: boolean
  }>()
  const [dropTab, setDropTab] = createSignal<{ group: SidePaneGroup; tab?: string; index: number }>()
  let pendingDrag: { tab: string; pointer: number; x: number; y: number; element: HTMLElement } | undefined
  const startTabDrag = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || !(event.target instanceof Element)) return
    if (event.target.closest("[data-tool-tab-close]")) return
    const element = event.target.closest<HTMLElement>("[data-tool-tab]")
    const tab = element?.dataset.toolTab
    if (!tab || !element || ![...strips.values()].some((strip) => strip.contains(element))) return
    pendingDrag = { tab, pointer: event.pointerId, x: event.clientX, y: event.clientY, element }
  }
  const splitTool = (id: string, target: SidePaneGroup, edge: SplitEdge) => {
    const panes = tools()
    const box = bounds(target)
    if (legacy() || !box) return
    const horizontal = splitAxis(edge) === "right"
    const fitsLocally = horizontal ? box.width >= 480 : box.height >= 320
    // A narrow leaf can borrow space from its siblings in a single-axis layout.
    if (!fitsLocally && panes.root.kind !== "split") return
    const next = splitToolPane(
      panes,
      id,
      target,
      edge,
      fitsLocally ? undefined : horizontal ? size().width : size().height,
    )
    return next === panes ? undefined : next
  }
  const moveTool = (id: string, group: SidePaneGroup, index: number) => {
    layout.sidePane.updateTools((panes) => {
      const from = toolTabGroup(panes, id)
      return from ? updatePaneLayout(panes, { type: "move", tab: id, from, to: group, index }) : panes
    })
  }
  const trackTabDrag = (event: PointerEvent) => {
    const pending = pendingDrag
    if (!pending || pending.pointer !== event.pointerId) return
    if (!store.activeSidePaneDraggable) {
      if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < 8) return
      pending.element.setPointerCapture(event.pointerId)
      setStore("activeSidePaneDraggable", pending.tab)
    }
    const strip = [...strips].find((entry) => {
      const box = entry[1].getBoundingClientRect()
      return (
        event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top && event.clientY < box.bottom
      )
    })
    if (strip) {
      const buttons = [...strip[1].querySelectorAll<HTMLElement>("[data-tool-tab]")].filter(
        (button) => button.dataset.toolTab !== pending.tab,
      )
      const index = buttons.findIndex((button) => {
        const box = button.getBoundingClientRect()
        return event.clientX < box.left + box.width / 2
      })
      setDropTab({ group: strip[0], tab: buttons[index]?.dataset.toolTab, index: index < 0 ? buttons.length : index })
      setSplitDrop(undefined)
      return
    }
    setDropTab(undefined)
    setSplitDrop(undefined)
    const body = paneBody?.getBoundingClientRect()
    if (!body) return
    const x = event.clientX - body.left
    const y = event.clientY - body.top
    const group = groups().find((id) => {
      const box = bounds(id)
      return x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height
    })
    if (!group) return
    const box = bounds(group)
    const candidates = [
      { edge: "below", distance: box.y + box.height - y, span: box.height },
      { edge: "right", distance: box.x + box.width - x, span: box.width },
      { edge: "above", distance: y - box.y, span: box.height },
      { edge: "left", distance: x - box.x, span: box.width },
    ] as const
    const eligible = candidates.filter((candidate) => candidate.distance <= Math.min(80, candidate.span / 4))
    const session = layout.sidePane.dynamicTabs()[pending.tab]
    const title = session
      ? sessionTabPresentation(session, language.t).label
      : language.t(sidePaneTabMeta(pending.tab).labelKey)
    for (const candidate of eligible.sort((a, b) => a.distance - b.distance)) {
      const next = splitTool(pending.tab, group, candidate.edge)
      const destination = next && toolTabGroup(next, pending.tab)
      if (!next || !destination) continue
      const box = measureChatPanes(next.root, size().width, size().height, true).groups[destination]
      setSplitDrop({
        group,
        edge: candidate.edge,
        box,
        title,
        createsGroup: toolPaneLeaves(next.root).length > groups().length,
      })
      return
    }
    if (!eligible.length && !legacy() && dockPaneTab(tools(), pending.tab, group))
      setSplitDrop({ group, edge: "center", box, title, createsGroup: false })
  }
  const cancelTabDrag = () => {
    pendingDrag = undefined
    setDropTab(undefined)
    setSplitDrop(undefined)
    setStore("activeSidePaneDraggable", undefined)
  }
  const releaseTabDrag = (event: PointerEvent) => {
    if (pendingDrag?.pointer !== event.pointerId) return
    if (!store.activeSidePaneDraggable) {
      cancelTabDrag()
      return
    }
    trackTabDrag(event)
    const split = splitDrop()
    const id = pendingDrag.tab
    const target = dropTab()
    cancelTabDrag()
    if (split) {
      const edge = split.edge
      layout.sidePane.updateTools((panes) => {
        if (edge !== "center") return splitTool(id, split.group, edge) ?? panes
        const action = dockPaneTab(panes, id, split.group)
        return action ? updatePaneLayout(panes, action) : panes
      })
      return
    }
    if (!target) return
    if (!legacy()) {
      moveTool(id, target.group, target.index)
      return
    }
    const current = layout.sidePane.tabs()
    const from = current.indexOf(id)
    const items = current.filter((tab) => tab !== id)
    const to = target.tab ? items.indexOf(target.tab) : items.length
    if (from >= 0 && to >= 0) layout.sidePane.move(from, to)
  }

  const interruptTabDrag = (event: PointerEvent) => {
    if (event.pointerId === pendingDrag?.pointer) cancelTabDrag()
  }
  const escapeTabDrag = (event: KeyboardEvent) => {
    if (event.key === "Escape") cancelTabDrag()
  }
  onMount(() => {
    const observer = new ResizeObserver(([entry]) =>
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height }),
    )
    if (paneBody) observer.observe(paneBody)
    onCleanup(() => observer.disconnect())
    window.addEventListener("pointerdown", startTabDrag, true)
    window.addEventListener("pointermove", trackTabDrag, true)
    window.addEventListener("pointerup", releaseTabDrag, true)
    window.addEventListener("pointercancel", interruptTabDrag, true)
    window.addEventListener("lostpointercapture", interruptTabDrag, true)
    window.addEventListener("blur", cancelTabDrag)
    window.addEventListener("keydown", escapeTabDrag, true)
    onCleanup(() => {
      window.removeEventListener("pointerdown", startTabDrag, true)
      window.removeEventListener("pointermove", trackTabDrag, true)
      window.removeEventListener("pointerup", releaseTabDrag, true)
      window.removeEventListener("pointercancel", interruptTabDrag, true)
      window.removeEventListener("lostpointercapture", interruptTabDrag, true)
      window.removeEventListener("blur", cancelTabDrag)
      window.removeEventListener("keydown", escapeTabDrag, true)
    })
  })

  const renderToolStrip = (group: SidePaneGroup) => {
    const items = () =>
      legacy()
        ? builtinStripTabs()
        : (tools().groups[group]?.tabs ?? []).filter((id) => builtinStripTabs().includes(id))
    return (
      <div
        ref={(element) => {
          strips.set(group, element)
          onCleanup(() => {
            if (strips.get(group) === element) strips.delete(group)
          })
        }}
        class="flex h-9 min-w-0 flex-1 items-center gap-0.5"
        data-tool-group={group}
        onPointerDown={() => layout.sidePane.focus(group)}
        onFocusIn={() => layout.sidePane.focus(group)}
      >
        <div
          ref={bindTabStrip}
          data-slot="tool-strip"
          class="flex min-w-0 items-center gap-0.5 overflow-x-auto no-scrollbar"
        >
          <For each={items()}>
            {(id) => (
              <SidePaneTabTrigger
                tab={id}
                workspaceAvailable={props.workspaceAvailable}
                active={legacy() ? tab() === id : tools().groups[group]?.active === id}
                canSplit={(axis) => !!splitTool(id, group, axis)}
                onSplit={(axis) => layout.sidePane.updateTools((panes) => splitTool(id, group, axis) ?? panes)}
                dragging={store.activeSidePaneDraggable === id}
                insertBefore={dropTab()?.group === group && dropTab()?.tab === id}
                canReorder={(step) =>
                  !legacy() && items().indexOf(id) + step >= 0 && items().indexOf(id) + step < items().length
                }
                onReorder={(step) => {
                  const neighbor = items()[items().indexOf(id) + step]
                  const index = tools().groups[group].tabs.indexOf(neighbor)
                  if (index >= 0) moveTool(id, group, index)
                }}
                moveTargets={legacy() ? [] : groups().filter((target) => target !== group)}
                onMove={(target) => moveTool(id, target, tools().groups[target].tabs.length)}
              />
            )}
          </For>
        </div>
        <Show when={dropTab()?.group === group && !dropTab()?.tab}>
          <span aria-hidden="true" class="h-5 w-0.5 shrink-0 bg-interactive-hover" />
        </Show>
        <SidePaneAddTabMenu
          empty={items().length === 0 && visiblePaneIds().length === 0}
          group={group}
          onCreateFile={() => openNewFile(group)}
          workspaceAvailable={props.workspaceAvailable}
          androidEmulatorReady={androidEmulatorReady()}
        />
      </div>
    )
  }

  const selectFileTab = (fileTab: string) => {
    if (secondary()?.tab === fileTab) {
      layout.sidePane.focus("secondary")
      return
    }
    tabs().setActive(fileTab)
    const host = hostForFileTab(fileTab)
    if (secondary()?.tab === host) return
    if (layout.sidePane.tabs().includes(host)) layout.sidePane.setActive(host)
    else layout.sidePane.add(host)
  }
  const reopenFile = () => {
    const restored = tabs().reopen()
    if (restored) selectFileTab(restored)
  }
  const renderFileTab = (fileTab: string) => (
    <SidePaneFileTabTrigger
      onReopen={tabs().lastClosed() ? reopenFile : undefined}
      tab={fileTab}
      active={activeFileTab() === fileTab || secondary()?.tab === fileTab}
      onSelect={() => selectFileTab(fileTab)}
      onClose={() => {
        void (async () => {
          const directory = sdk.directory
          const generation = layout.sidePane.generation()
          const closed = file.pathFromTab(fileTab)
          if (closed && isOfficePreviewPath(closed)) {
            if (
              !(await (
                await import("@/pages/session/office-editor-session")
              ).confirmOfficeEditorClose(closed, directory))
            )
              return
          }
          if (directory !== sdk.directory || generation !== layout.sidePane.generation()) return
          if (closed) forgetTextHistory(createDraftScope(directory).key(closed))
          tabs().close(fileTab)
        })()
      }}
      onOpenRight={() => layout.sidePane.openSecondary(fileTab, "right")}
      onOpenBelow={() => layout.sidePane.openSecondary(fileTab, "below")}
      onCloseOthers={() => {
        void (async () => {
          const directory = sdk.directory
          const generation = layout.sidePane.generation()
          const others = openedTabs().filter((other) => other !== fileTab)
          for (const other of others) {
            const otherPath = file.pathFromTab(other)
            if (otherPath && isOfficePreviewPath(otherPath)) {
              if (
                !(await (
                  await import("@/pages/session/office-editor-session")
                ).confirmOfficeEditorClose(otherPath, directory))
              )
                return
            }
          }
          if (directory !== sdk.directory || generation !== layout.sidePane.generation()) return
          const drafts = createDraftScope(directory)
          for (const other of others) {
            const closed = file.pathFromTab(other)
            if (closed) forgetTextHistory(drafts.key(closed))
            tabs().close(other)
          }
        })()
      }}
    />
  )

  const renderTool = (id: string) => {
    const visible = () => visiblePaneIds().includes(id)
    const isSecondary = () => secondary()?.tab === id && tab() !== id
    const group = () => (legacy() ? (isSecondary() ? "secondary" : "primary") : toolTabGroup(tools(), id))
    // A single host fills the body via flex. Feeding its measured pixels back
    // into the editor would cause a second layout on every divider movement.
    const box = () => (split() && !legacy() && group() ? bounds(group()!) : undefined)
    const fileHost = id === "preview" || id === "office"
    const fileTabs = id === "preview" ? workspaceFileTabs : officeFileTabs
    const activeFile = id === "preview" ? activeWorkspaceFileTab : activeOfficeFileTab
    // Return only the selected DOM. Keep at most two small text editors detached
    // so switching back preserves their CodeMirror view without retaining large files.
    const recent = createMemo((previous: string[]) => {
      if (id !== "preview") return []
      const active = activeFile()
      if (!active) return []
      const candidates = [active]
      for (const tab of previous) {
        if (tab === active || !fileTabs().includes(tab) || tab === secondary()?.tab) continue
        const path = filePathOfTab(tab)
        if (!path || !/\.(?:txt|tsx?|jsx?|json|css|py|go|rs|ya?ml|xml|java|c|cpp|h|sql|sh)$/i.test(path)) continue
        const content = file.get(path)?.content
        if (content?.type !== "text" || content.content.length > 128 * 1024) continue
        candidates.push(tab)
        if (candidates.length === 3) break
      }
      return candidates
    }, [])
    const editors = createMemo(mapArray(recent, renderPane))
    const ratio = () => resize.secondary ?? secondary()?.ratio
    return (
      <div
        class="side-pane-content min-h-0 min-w-0 flex flex-col"
        data-pane-tab={id}
        data-pane-slot={visible() ? group() : undefined}
        onPointerDown={() => layout.sidePane.focus(group() ?? "primary")}
        onFocusIn={() => layout.sidePane.focus(group() ?? "primary")}
        inert={!visible()}
        style={{
          display: visible() ? undefined : "none",
          order: isSecondary() ? 2 : 0,
          ...(box()
            ? {
                position: "absolute",
                left: `${box()!.x}px`,
                top: `${box()!.y + (box()!.y > 0 ? 36 : 0)}px`,
                width: `${box()!.width}px`,
                height: `${Math.max(0, box()!.height - (box()!.y > 0 ? 36 : 0))}px`,
              }
            : {}),
          flex: `${ratio() === undefined ? 1 : isSecondary() ? ratio() : 1 - (ratio() ?? 0.5)} 1 0%`,
        }}
      >
        <Show when={fileHost} fallback={renderPane(id)}>
          <div
            class="relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return
              if (id !== "preview" || !overlayTree() || !treeVisible()) return
              event.stopPropagation()
              layout.sidePane.setTree(false)
            }}
          >
            <Show when={id === "preview" && props.workspaceAvailable}>{fileTreePane()}</Show>
            <div class="flex min-h-0 min-w-0 flex-1 flex-col">
              <Show when={fileTabs().length > 0}>
                <div class="flex items-center shrink-0 border-b border-border">
                  <div
                    ref={bindTabStrip}
                    data-slot="file-strip"
                    class="flex h-9 min-w-0 flex-1 items-center gap-0.5 overflow-x-auto no-scrollbar px-1.5"
                  >
                    <For each={fileTabs()}>{renderFileTab}</For>
                  </div>
                  <Show when={fileTabs().length > 1}>
                    <label data-slot="file-switch" title={language.t("sidePane.switchFile")}>
                      <Icon name="chevron-down" size="small" />
                      <select
                        aria-label={language.t("sidePane.switchFile")}
                        value={activeFile()}
                        onChange={(event) => selectFileTab(event.currentTarget.value)}
                      >
                        <For each={fileTabs()}>
                          {(item) => <option value={item}>{file.pathFromTab(item) ?? item}</option>}
                        </For>
                      </select>
                    </label>
                  </Show>
                </div>
              </Show>
              <Show when={id === "office" && officeActivity()}>
                {(activity) => <OfficeDraft activity={activity()} />}
              </Show>
              <Show when={activeFile()} keyed fallback={id === "office" && officeActivity() ? null : emptyPane()}>
                {(tab) => (id === "preview" ? editors()[0] : renderPane(tab))}
              </Show>
            </div>
          </div>
        </Show>
      </div>
    )
  }

  return (
    <aside
      id="side-pane"
      aria-label={language.t("session.panel.reviewAndFiles")}
      aria-hidden={!open()}
      inert={!open()}
      // 用户碰面板（点标签/拖宽度/在预览里选字）= 接管：实时跟随立刻让位，
      // 不再自动切换文件，这一轮结束时也不会替用户把面板收起来（见 live-follow.ts）。
      onPointerDown={() => hijackLiveFollow()}
      class="relative shrink-0 h-full flex flex-col rounded-[var(--workspace-panel-radius)] rounded-tl-none border border-border bg-background overflow-hidden"
      classList={{
        // 边框宽度也要过渡：收起时 border-width 归 0，只过渡 width 的话 1px 边框会瞬移。
        "transition-[width,border-width] will-change-[width] motion-reduce:transition-none": true,
      }}
      style={{
        width: open() ? `min(${layout.sidePane.width()}px, 60vw)` : "0px",
        // 收起时连边框一起删掉：只把颜色设透明的话 1px 边框还在，
        // 面板「宽度 0」实测会剩 2px（左右边框），动画收不到底、还会留一条竖线。
        "border-width": open() ? undefined : "0px",
        "transition-duration": "var(--transition-panel-ms, 320ms)",
        "transition-timing-function": "var(--transition-panel-ease, cubic-bezier(0.22, 1, 0.36, 1))",
        "--side-pane-drag-width": `${layout.sidePane.maxWidth()}px`,
      }}
      data-component="side-pane-frame"
      data-open={open() ? "true" : "false"}
    >
      <ResizeHandle
        direction="horizontal"
        edge="start"
        size={layout.sidePane.width()}
        min={320}
        max={layout.sidePane.maxWidth()}
        tabIndex={0}
        role="separator"
        aria-orientation="vertical"
        aria-label={language.t("sidePane.resize")}
        title={language.t("sidePane.resize")}
        aria-valuemin={Math.min(320, layout.sidePane.maxWidth())}
        aria-valuemax={layout.sidePane.maxWidth()}
        aria-valuenow={Math.min(layout.sidePane.width(), layout.sidePane.maxWidth())}
        onDblClick={() => layout.sidePane.resetWidth()}
        onKeyDown={(event) => {
          if (event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return
          if (!["ArrowLeft", "ArrowRight", "Home", "End", "Enter"].includes(event.key)) return
          event.preventDefault()
          event.stopPropagation()
          if (event.key === "Enter") return layout.sidePane.resetWidth()
          const step = event.shiftKey ? 64 : 16
          const max = layout.sidePane.maxWidth()
          const next = layout.sidePane.width() + (event.key === "ArrowLeft" ? step : -step)
          const width = event.key === "Home" ? 320 : event.key === "End" ? max : next
          layout.sidePane.resize(Math.min(max, Math.max(320, width)))
        }}
        onResize={(next) => layout.sidePane.resize(next)}
        onPreviewSize={layout.sidePane.previewWidth}
      />
      <Show when={open()}>
        <div
          data-component="side-pane-titlebar"
          class="relative flex h-11 shrink-0 min-w-0 items-center border-b border-border"
          onPointerDown={() => hijackLiveFollow()}
        >
          <Show when={!legacy()} fallback={<div class="flex min-w-0 flex-1 px-1.5">{renderToolStrip("primary")}</div>}>
            <For each={groups().filter((group) => bounds(group).y === 0)}>
              {(group) => (
                <div
                  class="absolute flex min-w-0 overflow-hidden px-1.5"
                  classList={{ "border-l border-border": bounds(group).x > 0 }}
                  style={{
                    left: `${Math.max(0, bounds(group).x - (bounds(group).x ? 2 : 0))}px`,
                    width: split()
                      ? `max(0px, min(${bounds(group).width + 2}px, 100% - ${bounds(group).x}px))`
                      : "100%",
                  }}
                >
                  {renderToolStrip(group)}
                </div>
              )}
            </For>
          </Show>
        </div>
      </Show>
      <div
        ref={paneBody}
        data-slot="side-pane-body"
        class="side-pane-body relative flex min-h-0 flex-1 overflow-hidden"
        data-action="side-pane-drop-target"
        onDragOver={previewDragOver}
        onDrop={previewDrop}
      >
        <Show when={visiblePaneIds().length > 0} fallback={emptyPane()}>
          <div
            class="flex min-h-0 min-w-0 flex-1 overflow-hidden"
            classList={{ "flex-col": secondary()?.axis === "below" }}
          >
            {/* Keep browsing contexts, PTYs and file editors in independent insertion slots.
                Opening or moving another tab must not remount a live tool host. */}
            <Show when={mountedPaneIds().includes("browser")}>{renderTool("browser")}</Show>
            <Show when={mountedPaneIds().includes("terminal")}>{renderTool("terminal")}</Show>
            <Show when={mountedPaneIds().includes("preview")}>{renderTool("preview")}</Show>
            <Show when={mountedPaneIds().includes("office")}>{renderTool("office")}</Show>
            <For each={mountedPaneIds().filter((id) => !retainedToolIds.includes(id))}>{renderTool}</For>
            <Show when={!legacy()}>
              <For each={groups().filter((group) => bounds(group).y > 0)}>
                {(group) => (
                  <div
                    class="absolute z-10 flex h-9 min-w-0 items-center border-b border-border bg-background px-1.5"
                    style={{
                      left: `${bounds(group).x}px`,
                      top: `${bounds(group).y}px`,
                      width: `${bounds(group).width}px`,
                    }}
                  >
                    {renderToolStrip(group)}
                  </div>
                )}
              </For>
              <For each={geometry().dividers.map((divider) => divider.path.join("/"))}>
                {(key) => {
                  const divider = () => geometry().dividers.find((divider) => divider.path.join("/") === key)!
                  const branch = (root: PaneNode) =>
                    divider().path.reduce((node, part) => (node.kind === "split" ? node[part] : node), root)
                  const merge = () => layout.sidePane.updateTools((panes) => mergeToolPanes(panes, branch(panes.root)))
                  return (
                    <div
                      class="absolute z-10 flex pointer-events-none"
                      classList={{ "flex-col": divider().direction === "below" }}
                      style={{
                        left: `${divider().x - (divider().direction === "right" ? divider().span * divider().ratio : 0)}px`,
                        top: `${divider().y - (divider().direction === "below" ? divider().span * divider().ratio : 0)}px`,
                        width: `${divider().direction === "right" ? divider().span + 5 : divider().width}px`,
                        height: `${divider().direction === "below" ? divider().span + 5 : divider().height}px`,
                      }}
                    >
                      <div class="shrink-0" style={{ "flex-basis": `${divider().span * divider().ratio}px` }} />
                      <SidePaneDivider
                        axis={divider().direction}
                        ratio={1 - divider().ratio}
                        onPreview={(ratio) =>
                          setResize(
                            "tools",
                            ratio === undefined
                              ? undefined
                              : { type: "resize", path: divider().path, ratio: 1 - ratio },
                          )
                        }
                        onRatio={(ratio) =>
                          layout.sidePane.updateTools((panes) =>
                            updatePaneLayout(panes, { type: "resize", path: divider().path, ratio: 1 - ratio }),
                          )
                        }
                        onClose={merge}
                        onCloseOther={merge}
                        onClosePanel={() => layout.sidePane.close()}
                        onAxisChange={(axis) =>
                          layout.sidePane.updateTools((panes) => orientToolSplit(panes, branch(panes.root), axis))
                        }
                      />
                    </div>
                  )
                }}
              </For>
            </Show>
            <Show when={legacy() && secondary()}>
              {(pane) => (
                <SidePaneDivider
                  axis={pane().axis}
                  ratio={resize.secondary ?? pane().ratio}
                  onPreview={(ratio) => setResize("secondary", ratio)}
                  onRatio={(ratio) => layout.sidePane.setSecondaryRatio(ratio)}
                  onClose={() => layout.sidePane.closeSecondary()}
                  onClosePanel={() => layout.sidePane.close()}
                  onCloseOther={() => layout.sidePane.closeSecondary()}
                  onAxisChange={(axis) => layout.sidePane.openSecondary(pane().tab, axis)}
                />
              )}
            </Show>
          </div>
        </Show>
        <Show when={store.activeSidePaneDraggable}>
          <div aria-hidden="true" data-component="side-pane-drag-shield" class="absolute inset-0 z-20" />
        </Show>
        <Show when={splitDrop()}>
          {(drop) => (
            <PaneDropPreview
              area="side-pane"
              edge={drop().edge}
              box={drop().box}
              title={drop().title}
              createsGroup={drop().createsGroup}
            />
          )}
        </Show>
      </div>
    </aside>
  )
}

/**
 * 分屏分割线：横向分屏时是竖线、上下分屏时是横线。
 * 拖动按容器矩形换算比例（右/下窗格占多少），双击收起分屏。
 */
function SidePaneDivider(props: {
  axis: SidePaneSplitAxis
  ratio: number
  onPreview: (ratio: number | undefined) => void
  onRatio: (ratio: number) => void
  onClose: () => void
  onClosePanel: () => void
  onCloseOther: () => void
  onAxisChange: (axis: SidePaneSplitAxis) => void
}) {
  const language = useLanguage()
  const [dragging, setDragging] = createSignal(false)
  let el: HTMLDivElement | undefined
  let endDrag: (() => void) | undefined
  onCleanup(() => endDrag?.())

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary) return
    const handle = el
    const host = handle?.parentElement
    if (!handle || !host || endDrag) return
    const vertical = props.axis === "below"
    const span = vertical ? host.clientHeight - handle.offsetHeight : host.clientWidth - handle.offsetWidth
    if (span <= 0) return
    event.preventDefault()
    const pointer = event.pointerId
    const origin = vertical ? event.clientY : event.clientX
    const initial = props.ratio
    handle.setPointerCapture(pointer)
    setDragging(true)
    const applyRatio = createFrameCoalescer<number>(props.onPreview)
    const ratioAt = (next: PointerEvent) => {
      const position = vertical ? next.clientY : next.clientX
      return Math.min(0.85, Math.max(0.15, initial - (position - origin) / span))
    }
    const move = (next: PointerEvent) => {
      if (next.pointerId !== pointer) return
      applyRatio.push(ratioAt(next))
    }
    const stop = () => {
      endDrag = undefined
      applyRatio.cancel()
      props.onPreview(undefined)
      window.removeEventListener("blur", stop)
      window.removeEventListener("keydown", escape, true)
      handle.removeEventListener("pointermove", move)
      handle.removeEventListener("pointerup", up)
      handle.removeEventListener("pointercancel", cancel)
      handle.removeEventListener("lostpointercapture", cancel)
      if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer)
      setDragging(false)
    }
    const up = (next: PointerEvent) => {
      if (next.pointerId !== pointer) return
      const ratio = ratioAt(next)
      if (ratio !== initial) props.onRatio(ratio)
      stop()
    }
    const cancel = (next: PointerEvent) => {
      if (next.pointerId !== pointer) return
      stop()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      stop()
    }
    endDrag = stop
    window.addEventListener("blur", stop)
    window.addEventListener("keydown", escape, true)
    handle.addEventListener("pointermove", move)
    handle.addEventListener("pointerup", up)
    handle.addEventListener("pointercancel", cancel)
    handle.addEventListener("lostpointercapture", cancel)
  }

  return (
    <ContextMenu>
      <ContextMenu.Trigger
        as="div"
        ref={el}
        role="separator"
        tabIndex={0}
        aria-valuemin={15}
        aria-valuemax={85}
        aria-valuenow={Math.round(props.ratio * 100)}
        data-component="side-pane-split-divider"
        aria-orientation={props.axis === "below" ? "horizontal" : "vertical"}
        title={language.t("sidePane.split.resize")}
        class="group relative z-10 order-1 shrink-0 touch-none select-none pointer-events-auto"
        classList={{
          "w-[5px] cursor-col-resize": props.axis === "right",
          "h-[5px] cursor-row-resize": props.axis === "below",
          "bg-surface-interactive-weak-hover": dragging(),
        }}
        onPointerDown={onPointerDown}
        onKeyDown={(event: KeyboardEvent) => {
          const grow = props.axis === "below" ? "ArrowUp" : "ArrowLeft"
          const shrink = props.axis === "below" ? "ArrowDown" : "ArrowRight"
          if (event.key !== grow && event.key !== shrink) return
          event.preventDefault()
          props.onRatio(props.ratio + (event.key === grow ? 0.05 : -0.05))
        }}
        onDblClick={props.onClose}
      >
        <div
          class="absolute bg-border transition-colors group-hover:bg-border-interactive-base"
          classList={{
            "left-1/2 top-0 h-full w-px -translate-x-1/2": props.axis === "right",
            "left-0 top-1/2 h-px w-full -translate-y-1/2": props.axis === "below",
          }}
        />
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content class="novaway-remote-menu z-[200]">
          <div class="novaway-remote-menu__label">{language.t("session.contextMenu.panel")}</div>
          <ContextMenu.Item class="novaway-remote-menu__key" onSelect={props.onClose}>
            <Icon name="close-small" size="small" />
            {language.t("session.contextMenu.closeSplit")}
          </ContextMenu.Item>
          <ContextMenu.Item class="novaway-remote-menu__key" onSelect={props.onClosePanel}>
            <Icon name="close-small" size="small" />
            {language.t("session.contextMenu.closePanel")}
          </ContextMenu.Item>
          <ContextMenu.Item class="novaway-remote-menu__key" onSelect={props.onCloseOther}>
            <Icon name="layout-right-partial" size="small" />
            {language.t("session.contextMenu.closeOtherPane")}
          </ContextMenu.Item>
          <ContextMenu.Separator class="novaway-remote-menu__separator" />
          <ContextMenu.Item
            class="novaway-remote-menu__key"
            onSelect={() => props.onAxisChange(props.axis === "right" ? "below" : "right")}
          >
            <Icon name={props.axis === "right" ? "layout-bottom-partial" : "layout-right-partial"} size="small" />
            {props.axis === "right"
              ? language.t("session.contextMenu.splitBelow")
              : language.t("session.contextMenu.splitRight")}
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu>
  )
}

/** 顶层标签条里的文件标签:图标 + 文件名 + 关闭按钮,点击激活该文件的预览。
 *  右键菜单:在右侧打开 / 在下方打开 / 关闭 / 关闭其他文件标签。 */
function SidePaneFileTabTrigger(props: {
  tab: string
  active: boolean
  onSelect: () => void
  onClose: () => void
  onOpenRight: () => void
  onOpenBelow: () => void
  onCloseOthers: () => void
  onReopen?: () => void
}) {
  const language = useLanguage()
  const file = useFile()
  const platform = usePlatform()
  const sdk = useSDK()
  const terminal = useTerminal()
  const layout = useLayout()
  const path = () => file.pathFromTab(props.tab)
  const absolutePath = () => {
    const value = path()
    if (!value) return
    if (file.isExternal(value)) return value
    const separator = sdk.directory.includes("\\") ? "\\" : "/"
    return `${sdk.directory.replace(/[\\/]+$/, "")}${separator}${value.replace(/[\\/]/g, separator)}`
  }
  const revealInExplorer = () => {
    const absolute = absolutePath()
    if (!absolute) return
    if (platform.showItemInFolder) {
      void platform.showItemInFolder(absolute).catch(() => {})
      return
    }
    if (platform.openPath) {
      void platform.openPath(absolute).catch(() => {})
      return
    }
    void sdk.client.pty.create({ command: "explorer", args: [absolute], title: "reveal" }).catch(() => {})
  }
  const itemClass = "novaway-remote-menu__key"

  return (
    <ContextMenu>
      <div
        data-component="side-pane-file-tab"
        data-active={props.active ? "true" : "false"}
        data-path={path()}
        onMouseDown={(event) => {
          if (event.button === 1) event.preventDefault()
        }}
        onAuxClick={(event) => {
          if (event.button !== 1) return
          event.preventDefault()
          props.onClose()
        }}
        class="flex max-w-[9.5rem] shrink-0 items-center gap-0.5 rounded-md"
        classList={{ "bg-surface": props.active }}
      >
        <ContextMenu.Trigger class="flex min-w-0 flex-1">
          <button
            type="button"
            class="flex h-7 w-full min-w-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-ui-xs text-foreground transition-colors"
            onClick={props.onSelect}
            aria-current={props.active ? "page" : undefined}
            title={path() ?? props.tab}
          >
            <Show
              when={path()}
              fallback={
                <>
                  <Icon name="tree-structure" size="small" class="shrink-0" />
                  <span class="min-w-0 truncate">{props.tab}</span>
                </>
              }
            >
              {(p) => <FileVisual path={p()} />}
            </Show>
          </button>
        </ContextMenu.Trigger>
        <IconButton
          icon="close-small"
          variant="ghost"
          size="small"
          class="h-5 w-5"
          aria-label={language.t("common.closeTab")}
          onClick={(event) => {
            event.stopPropagation()
            props.onClose()
          }}
        />
      </div>
      <ContextMenu.Portal>
        <ContextMenu.Content class="novaway-remote-menu z-[200]">
          <ContextMenu.Item class={itemClass} onSelect={props.onOpenRight}>
            <Icon name="layout-right-partial" size="small" />
            {language.t("sidePane.tab.openRight")}
          </ContextMenu.Item>
          <ContextMenu.Item class={itemClass} onSelect={props.onOpenBelow}>
            <Icon name="layout-bottom-partial" size="small" />
            {language.t("sidePane.tab.openBelow")}
          </ContextMenu.Item>
          <ContextMenu.Separator class="h-px bg-border my-1" />
          <ContextMenu.Item class={itemClass} onSelect={props.onClose}>
            <Icon name="close-small" size="small" />
            {language.t("common.closeTab")}
          </ContextMenu.Item>
          <ContextMenu.Item class={itemClass} onSelect={props.onCloseOthers}>
            <Icon name="close-small" size="small" />
            {language.t("sidePane.tab.closeOthers")}
          </ContextMenu.Item>
          <Show when={props.onReopen}>
            <ContextMenu.Item class={itemClass} onSelect={() => props.onReopen?.()}>
              {language.t("sidePane.reopenFile")}
            </ContextMenu.Item>
          </Show>
          <Show when={path()}>
            <ContextMenu.Separator class="novaway-remote-menu__separator" />
            <ContextMenu.Item class={itemClass} onSelect={revealInExplorer}>
              <Icon name="folder" size="small" />
              {language.t("session.filePreview.revealInExplorer")}
            </ContextMenu.Item>
            <ContextMenu.Item
              class={itemClass}
              onSelect={() => {
                const absolute = absolutePath()
                if (absolute) void writeClipboard(absolute)
              }}
            >
              <Icon name="copy" size="small" />
              {language.t("session.filePreview.copyAbsolutePath")}
            </ContextMenu.Item>
            <ContextMenu.Item
              class={itemClass}
              onSelect={() => {
                const absolute = absolutePath()
                if (!absolute) return
                const workspace = terminal.bind()
                const cwd = absolute.replace(/[^\\/]+$/, "")
                void workspace.new(cwd).then((id) => {
                  if (terminal.bind() !== workspace) return
                  if (id) return layout.sidePane.add("terminal")
                  showToast({ title: language.t("terminal.connectError.title"), description: workspace.createError() })
                })
              }}
            >
              <Icon name="terminal" size="small" />
              {language.t("sidebar.tree.openTerminal")}
            </ContextMenu.Item>
          </Show>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu>
  )
}

/** 「+」菜单:新增右侧面板标签(浏览器/终端/审查)或打开文件、开辅助对话。 */
function SidePaneAddTabMenu(props: {
  empty: boolean
  group: SidePaneGroup
  onCreateFile: () => void
  workspaceAvailable: boolean
  androidEmulatorReady: boolean
}) {
  const layout = useLayout()
  const language = useLanguage()
  const sideChat = useSideChat()
  return (
    <DropdownMenu placement={props.empty ? "bottom-start" : "bottom-end"} gutter={4}>
      <Show
        when={props.empty}
        fallback={
          <DropdownMenu.Trigger
            as={IconButton}
            icon="plus-small"
            variant="ghost"
            size="small"
            class="shrink-0"
            aria-label={language.t("sidePane.addTab")}
          />
        }
      >
        <div
          data-slot="empty-tool-tab"
          class="flex h-7 min-w-0 flex-1 max-w-60 items-center rounded-lg bg-surface pr-1"
        >
          <DropdownMenu.Trigger
            class="flex h-full min-w-0 flex-1 items-center gap-1 px-2 text-ui-sm"
            aria-label={language.t("sidePane.addTab")}
          >
            <Icon name="plus" size="small" />
            <span class="truncate">{language.t("sidePane.newTab")}</span>
          </DropdownMenu.Trigger>
          <IconButton
            icon="close-small"
            size="small"
            variant="ghost"
            aria-label={language.t("sidePane.collapse")}
            onClick={() => layout.sidePane.close()}
          />
        </div>
      </Show>
      <DropdownMenu.Portal>
        <DropdownMenu.Content style={{ "min-width": "140px" }}>
          <Show when={props.workspaceAvailable}>
            <DropdownMenu.Item class="flex items-center gap-2" onSelect={props.onCreateFile}>
              <Icon name="plus" size="small" />
              <DropdownMenu.ItemLabel>{language.t("sidePane.newFile")}</DropdownMenu.ItemLabel>
            </DropdownMenu.Item>
            <DropdownMenu.Separator />
          </Show>
          <For
            each={launcherTabs.filter(
              (item) =>
                (props.workspaceAvailable || !workspaceOnlyTabs.has(item.id)) &&
                (item.id !== "android-emulator" || props.androidEmulatorReady),
            )}
          >
            {(item) => (
              <DropdownMenu.Item
                class="flex items-center gap-2"
                onSelect={() => {
                  // 「工作区文件」是面板宿主：从 + 号进入时直接显示工作区树，
                  // 外部文件仍从空态里的「外部文件」入口打开。
                  if (item.id === "preview") {
                    layout.sidePane.setTree(true)
                    layout.sidePane.add("preview", props.group)
                    layout.sidePane.open()
                    return
                  }
                  layout.sidePane.add(item.id, props.group)
                }}
              >
                <Icon name={item.icon} size="small" class="shrink-0 text-foreground-subtlest" />
                <DropdownMenu.ItemLabel>{language.t(item.labelKey)}</DropdownMenu.ItemLabel>
              </DropdownMenu.Item>
            )}
          </For>
          <DropdownMenu.Separator />
          <DropdownMenu.Item
            class="flex items-center gap-2"
            onSelect={() => void sideChat.open({ group: props.group })}
          >
            <Icon name="speech-bubble" size="small" class="shrink-0 text-foreground-subtlest" />
            <DropdownMenu.ItemLabel>{language.t("sidePane.sideChat.open")}</DropdownMenu.ItemLabel>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  )
}

function SidePaneTabTrigger(props: {
  tab: SidePaneTab
  workspaceAvailable: boolean
  canSplit: (edge: SplitEdge) => boolean
  onSplit: (edge: SplitEdge) => void
  active: boolean
  insertBefore: boolean
  dragging: boolean
  canReorder: (step: -1 | 1) => boolean
  onReorder: (step: -1 | 1) => void
  moveTargets: SidePaneGroup[]
  onMove: (target: SidePaneGroup) => void
}) {
  const layout = useLayout()
  const language = useLanguage()
  const sideChat = useSideChat()
  const session = () => layout.sidePane.dynamicTabs()[props.tab]
  const meta = () =>
    session() ? { icon: sessionTabPresentation(session()!, language.t).icon } : sidePaneTabMeta(props.tab)
  const label = (tab: string) => {
    const session = layout.sidePane.dynamicTabs()[tab]
    return session ? sessionTabPresentation(session, language.t).label : language.t(sidePaneTabMeta(tab).labelKey)
  }
  const disabled = () => !props.workspaceAvailable && sidePaneTabs.some((item) => item.id === props.tab)
  return (
    <ContextMenu>
      <ContextMenu.Trigger
        as="div"
        data-component="side-pane-tab"
        onKeyDown={openPaneContextMenu}
        data-tool-tab={props.tab}
        data-active={props.active}
        class="shrink-0 touch-none select-none"
        classList={{
          "opacity-50": props.dragging,
          "flex items-center gap-0.5 rounded-lg hover:bg-hover": true,
          "bg-surface ring-1 ring-inset ring-border": props.active,
          "shadow-[inset_2px_0_var(--border-interactive-base)]": props.insertBefore,
        }}
      >
        <button
          disabled={disabled()}
          aria-current={props.active ? "page" : undefined}
          title={disabled() ? language.t("sidebar.globalChat.title") : label(props.tab)}
          class="flex items-center gap-1 px-2 h-7 rounded-md text-ui-xs transition-colors whitespace-nowrap text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          onClick={() => layout.sidePane.setActive(props.tab)}
        >
          <Icon name={meta().icon} size="small" class="shrink-0" />
          <span class="max-w-[9rem] truncate">{label(props.tab)}</span>
        </button>
        <IconButton
          data-tool-tab-close
          icon="close-small"
          variant="ghost"
          size="small"
          class="h-5 w-5"
          aria-label={language.t("common.closeTab")}
          onClick={() => {
            const tab = session()
            // 侧边对话是"关掉即删除"；
            // 子代理的会话属于父任务，关面板只收标签、不删会话。
            if (tab?.kind === "sideChat") {
              void sideChat.close(tab)
              return
            }
            layout.sidePane.remove(props.tab)
          }}
        />
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content class="novaway-remote-menu z-[200]">
          <ContextMenu.Item disabled={!props.canReorder(-1)} onSelect={() => props.onReorder(-1)}>
            {language.t("sidePane.tab.moveEarlier")}
          </ContextMenu.Item>
          <ContextMenu.Item disabled={!props.canReorder(1)} onSelect={() => props.onReorder(1)}>
            {language.t("sidePane.tab.moveLater")}
          </ContextMenu.Item>
          <ContextMenu.Item disabled={!props.canSplit("left")} onSelect={() => props.onSplit("left")}>
            {language.t("sidePane.tab.openLeft")}
          </ContextMenu.Item>
          <ContextMenu.Item disabled={!props.canSplit("above")} onSelect={() => props.onSplit("above")}>
            {language.t("sidePane.tab.openAbove")}
          </ContextMenu.Item>
          <ContextMenu.Item disabled={!props.canSplit("right")} onSelect={() => props.onSplit("right")}>
            {language.t("sidePane.tab.openRight")}
          </ContextMenu.Item>
          <ContextMenu.Item disabled={!props.canSplit("below")} onSelect={() => props.onSplit("below")}>
            {language.t("sidePane.tab.openBelow")}
          </ContextMenu.Item>
          <For each={props.moveTargets}>
            {(target) => {
              const active = () => layout.sidePane.tools().groups[target]?.active
              return (
                <ContextMenu.Item onSelect={() => props.onMove(target)}>
                  {language.t("sidePane.tab.moveGroup")}
                  <Show when={props.moveTargets.length > 1}>
                    {` · ${toolPaneLeaves(layout.sidePane.tools().root).indexOf(target) + 1}${active() ? `: ${label(active()!)}` : ""}`}
                  </Show>
                </ContextMenu.Item>
              )
            }}
          </For>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu>
  )
}

// 空态入口。规格：空间够时排成卡片网格（图标在上、标签居中、5.5rem 高），
// 空间不够时回落成 h-12 的横排行。
//
// 阈值放在 index.css 里（容器查询），取 340px 而不是 480px：
// side pane 默认固定 360px ——
// 沿用 480 会让默认宽度永远看不到卡片网格，也就是这次要修的问题本身。
function SidePaneEmptyState(props: {
  workspaceAvailable: boolean
  androidEmulatorReady: boolean
  onOpenFiles: () => void
  onToggleTree: () => void
}) {
  const layout = useLayout()
  const language = useLanguage()
  const sideChat = useSideChat()
  // 文件树并排时留给空态的宽度往往不到 200px，大标题会竖排；收起文案，只留可点的入口。
  const compact = () => layout.sidePane.tree()
  return (
    <ContextMenu>
      <ContextMenu.Trigger as="div" class="contents">
        <div
          data-component="side-pane-empty"
          class="side-pane-launcher flex-1 min-h-0 overflow-y-auto flex items-center justify-center"
          classList={{ "px-5 py-10": !compact(), "px-2 py-3": compact() }}
        >
          <div
            class="side-pane-launcher-content flex w-full max-w-[20rem] flex-col gap-5"
            classList={{ "gap-2": compact() }}
          >
            <Show when={!compact()}>
              <div data-slot="launcher-heading" class="flex flex-col gap-1 px-3">
                <svg
                  aria-hidden="true"
                  viewBox="0 0 48 34"
                  width="48"
                  height="34"
                  fill="none"
                  stroke="currentColor"
                  stroke-linecap="round"
                >
                  <rect x="1" y="1" width="46" height="32" rx="5" opacity=".5" />
                  <path d="M1 9h46M27 9v24M6 5h2m3 0h2" opacity=".5" />
                  <path d="M7 15h13m-13 5h10m-10 5h7" opacity=".35" />
                  <rect x="27" y="9" width="20" height="24" rx="3" fill="currentColor" fill-opacity=".09" />
                  <g stroke-width="1.4" stroke-linejoin="round">
                    <path data-preview="default" d="M33 21h8m-4-4v8" />
                    <path data-preview="tree" d="M32 15h5m-4 0v11h4m-4-6h4m2 0h3m-3 6h3" />
                    <path data-preview="file" d="M32 14h6l4 4v10H32zM38 14v4h4m-7 4h4m-4 3h3" />
                    <path data-preview="browser" d="M31 15h12v12H31zM31 19h12m-9-2h.1" />
                    <path data-preview="terminal" d="m32 17 4 4-4 4m6 0h4" />
                    <path data-preview="review" d="M32 17h4m-2-2v4m4-2h4m-10 8h4m2 0h4" />
                    <path data-preview="super-agent" d="M35 14h4v4h-4zM37 18v3m-4 3v-3h8v3m-10 0h4v4h-4zm8 0h4v4h-4z" />
                    <path data-preview="chat" d="M31 16h12v9h-6l-4 3v-3h-2zM34 20h6" />
                    <path data-preview="android-emulator" d="M33 14h8v14h-8zM36 25h2" />
                  </g>
                </svg>
                <h2 class="text-ui-lg font-semibold text-foreground">{language.t("sidePane.empty.title")}</h2>
                <p class="text-13-regular leading-5 text-foreground-subtle">
                  {language.t("sidePane.empty.description")}
                </p>
              </div>
            </Show>
            <div class="side-pane-launcher-list flex w-full flex-col gap-2">
              <Show when={props.workspaceAvailable}>
                <button
                  type="button"
                  data-component="side-pane-launcher-workspace-tree"
                  data-launcher="tree"
                  class="side-pane-launcher-button group flex h-12 min-w-0 items-center gap-3 rounded-xl border border-border/70 bg-surface/70 px-3 text-ui-base font-medium text-foreground shadow-sm transition-[background-color,border-color,box-shadow,transform] hover:-translate-y-px hover:border-interactive-hover/45 hover:bg-surface-interactive-weak hover:shadow-md"
                  onClick={props.onToggleTree}
                >
                  <Icon name="tree-structure" size="small" class="shrink-0 text-icon-interactive-base" />
                  <span class="side-pane-launcher-label min-w-0 flex-1 truncate text-left">
                    {language.t("sidebar.tree.workspaceFiles")}
                  </span>
                </button>
              </Show>
              <button
                type="button"
                data-component="side-pane-launcher-external-files"
                data-launcher="file"
                class="side-pane-launcher-button group flex h-12 min-w-0 items-center gap-3 rounded-xl border border-border/70 bg-surface/70 px-3 text-ui-base font-medium text-foreground shadow-sm transition-[background-color,border-color,box-shadow,transform] hover:-translate-y-px hover:border-interactive-hover/45 hover:bg-surface-interactive-weak hover:shadow-md"
                onClick={props.onOpenFiles}
              >
                <Icon name="plus" size="small" class="shrink-0 text-foreground-subtlest" />
                <span class="side-pane-launcher-label min-w-0 flex-1 truncate text-left">
                  {language.t("sidePane.newFile")}
                </span>
              </button>
              <For
                each={launcherTabs.filter(
                  (item) =>
                    item.id !== "preview" &&
                    (props.workspaceAvailable || !workspaceOnlyTabs.has(item.id)) &&
                    (item.id !== "android-emulator" || props.androidEmulatorReady),
                )}
              >
                {(item) => (
                  <button
                    type="button"
                    class="side-pane-launcher-button group flex h-12 min-w-0 items-center gap-3 rounded-xl border border-border/70 bg-surface/70 px-3 text-ui-base font-medium text-foreground shadow-sm transition-[background-color,border-color,box-shadow,transform] hover:-translate-y-px hover:border-interactive-hover/45 hover:bg-surface-interactive-weak hover:shadow-md"
                    data-launcher={item.id}
                    onClick={() => layout.sidePane.add(item.id)}
                  >
                    <Icon name={item.icon} size="small" class="shrink-0 text-foreground-subtlest" />
                    <span class="side-pane-launcher-label min-w-0 flex-1 truncate text-left">
                      {language.t(item.labelKey)}
                    </span>
                  </button>
                )}
              </For>
              {/* 侧边对话：不打断主线的并行小对话。
              放在内置入口之后 —— 它是"额外开一条线"，不是面板的常规用法。 */}
              <button
                type="button"
                data-component="side-pane-launcher-side-chat"
                data-launcher="chat"
                class="side-pane-launcher-button flex h-12 min-w-0 items-center gap-3 rounded-xl border border-dashed border-border px-3 text-ui-base font-medium text-foreground transition-colors hover:border-border-hover hover:bg-hover"
                onClick={() => void sideChat.open()}
              >
                <Icon name="speech-bubble" size="small" class="shrink-0 text-foreground-subtlest" />
                <span class="side-pane-launcher-label min-w-0 flex-1 truncate text-left">
                  {language.t("sidePane.sideChat.open")}
                </span>
              </button>
            </div>
          </div>
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content class="novaway-remote-menu z-[200]">
          <div class="novaway-remote-menu__label">{language.t("session.contextMenu.panel")}</div>
          <Show when={props.workspaceAvailable}>
            <ContextMenu.Item class="novaway-remote-menu__key" onSelect={props.onOpenFiles}>
              <Icon name="plus" size="small" />
              {language.t("sidePane.newFile")}
            </ContextMenu.Item>
            <ContextMenu.Item class="novaway-remote-menu__key" onSelect={props.onToggleTree}>
              <Icon name="tree-structure" size="small" />
              {language.t("sidebar.tree.workspaceFiles")}
            </ContextMenu.Item>
          </Show>
          <ContextMenu.Separator class="novaway-remote-menu__separator" />
          <ContextMenu.Item class="novaway-remote-menu__key" onSelect={() => layout.sidePane.close()}>
            <Icon name="close-small" size="small" />
            {language.t("sidePane.collapse")}
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu>
  )
}
