import {
  For,
  lazy,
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
import { WindowControls } from "@/components/window-controls"
import { ContextMenu } from "@novaway/ui/context-menu"
import { DropdownMenu } from "@novaway/ui/dropdown-menu"
import { Tabs } from "@novaway/ui/tabs"
import {
  DragDropProvider,
  DragDropSensors,
  DragOverlay,
  SortableProvider,
  closestCenter,
  createSortable,
} from "@thisbeyond/solid-dnd"
import type { DragEvent } from "@thisbeyond/solid-dnd"
import type { SnapshotFileDiff, VcsFileDiff } from "@novaway/sdk/v2"
import { getFilename } from "@novaway/core/util/path"
import { writeClipboard } from "@novaway/ui/util/clipboard"
import { ConstrainDragYAxis, getDraggableId } from "@/utils/solid-dnd"
import { useDialog } from "@novaway/ui/context/dialog"
import { decodeFilePath, stripFileProtocol } from "@/context/file/path"
import { droppedPathsFromDataTransfer } from "@/pages/session/drop-to-open"

import { FileVisual } from "@/components/session"
import { useFile, type SelectedLineRange } from "@/context/file"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { useSDK } from "@/context/sdk"
import {
  SIDE_PANE_TREE_MAX_WIDTH,
  SIDE_PANE_TREE_MIN_WIDTH,
  useLayout,
  type SidePaneSessionTab,
  type SidePaneSplitAxis,
  type SidePaneTab,
} from "@/context/layout"
import { createSessionTabs, getTabReorderIndex, resolveFileHostCleanup, type Sizing } from "@/pages/session/helpers"
import { forgetTextHistory } from "@/pages/session/text-history"
import { useSideChat } from "@/pages/session/use-side-chat"
import { setSessionHandoff } from "@/pages/session/handoff"
import { hijackLiveFollow } from "@/pages/session/live-follow"
import { useSessionLayout } from "@/pages/session/session-layout"
import { drainQueuedOpenFiles, queuedOpenFiles } from "@/pages/layout/open-files"
import { isOfficePreviewPath } from "@/pages/session/office-preview-utils"
import {
  isAndroidEmulatorPanelReady,
  subscribeAndroidEmulatorStatus,
  type AndroidEmulatorStatusSnapshot,
} from "@/pages/session/android-emulator-status-event"

const PreviewPanel = lazy(() =>
  import("@/pages/session/preview-panel").then((module) => ({ default: module.PreviewPanel })),
)
const SidePaneSessionPanel = lazy(() =>
  import("@/pages/session/side-pane-session").then((module) => ({ default: module.SidePaneSessionPanel })),
)
const SidePaneBackgroundOutput = lazy(() =>
  import("@/pages/session/side-pane-background").then((module) => ({ default: module.SidePaneBackgroundOutput })),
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
  { id: "android-emulator", icon: "smartphone", labelKey: "sidePane.tab.androidEmulator" },
]

const sidePaneTabMeta = (tab: string) => sidePaneTabs.find((item) => item.id === tab) ?? sidePaneTabs[0]
const workspaceOnlyTabs = new Set<SidePaneTab>(["preview", "office", "terminal", "review"])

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
  const dialog = useDialog()
  const paneLoading = () => (
    <div
      class="flex min-h-0 min-w-0 flex-1 items-center justify-center text-12-regular text-foreground-subtle"
      role="status"
    >
      {language.t("common.loading")}
    </div>
  )
  const { params, sessionKey, tabs } = useSessionLayout()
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

  const preloadedOfficePaths = new Set<string>()
  createEffect(() => {
    for (const tab of layout.sidePane.tabs()) {
      const path = file.pathFromTab(tab)
      if (!path || !isOfficePreviewPath(path) || preloadedOfficePaths.has(path)) continue
      preloadedOfficePaths.add(path)
      void import("@/pages/session/office-editor-host")
        .then((module) => module.preloadOfficeEditorFor(path))
        .catch(() => preloadedOfficePaths.delete(path))
    }
  })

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
  const activeWorkspaceFileTab = createMemo(() => {
    const active = activeFileTab()
    if (active && !isOfficeFileTab(active)) return active
    return workspaceFileTabs().at(-1)
  })
  const activeOfficeFileTab = createMemo(() => {
    const active = activeFileTab()
    if (active && isOfficeFileTab(active)) return active
    return officeFileTabs().at(-1)
  })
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
    void loadOfficeKeepAlive()
      .then((module) => module.reconcileOfficeEditors(sdk.directory, open))
      .catch(() => undefined)
  })
  onCleanup(() => {
    if (!officeKeepAlive) return
    void officeKeepAlive.then((module) => module.disposeOfficeEditorsForDirectory(sdk.directory)).catch(() => undefined)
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
  const openFileTab = (tab: string) => {
    void tabs().open(tab)
    tabs().setActive(tab)
    layout.sidePane.add(hostForFileTab(tab))
  }

  /** 新建一个文本类文件并直接打开：右侧面板从「看文件」变成「造文件」。 */
  const openNewFile = () => {
    void import("@/components/dialog-new-file").then((x) => {
      void dialog.show(() => (
        <x.DialogNewFile
          onCreate={(created) => {
            const tab = file.tab(created)
            openFileTab(tab)
          }}
          onOpenExternal={openPaths}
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

  const openPaths = (input: string[]) => {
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
      openFileTab(file.tab(path))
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
  createEffect(
    on(
      () => openedTabs().length,
      (count, previous) => {
        const active = layout.sidePane.activeTab()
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
          layout.sidePane.setActive("browser")
          return
        }
        layout.sidePane.remove(active!)
      },
      { defer: true },
    ),
  )

  /**
   * 关掉最后一个标签后把整个右栏收起来。
   *
   * 之前只有「文件标签关完」那一条分支，用户关掉最后一个内置标签（浏览器/终端/审查）
   * 后右栏会留一块空白面板，还得再点一次折叠按钮。这里按「标签总数从有到无」统一处理：
   * 内置标签与动态会话标签都算内容，都清空了就自动收起。
   *
   * 只在**从有到无**时触发：面板本来就是空的（用户手动点开还没选工具），
   * 不能立刻把它关掉。
   */
  let tabContentCount = layout.sidePane.tabs().length + (layout.sidePane.activeSessionTab() ? 1 : 0)
  createEffect(() => {
    const count = layout.sidePane.tabs().length + (layout.sidePane.activeSessionTab() ? 1 : 0)
    const previous = tabContentCount
    tabContentCount = count
    if (count > 0 || previous === 0) return
    if (!layout.sidePane.opened()) return
    layout.sidePane.close()
  })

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

  // 右栏当前内容标识：标签 + 具体文件/会话。内容一变就重播一次淡入动画。
  const contentKey = createMemo(() => {
    const active = layout.sidePane.activeTab() ?? ""
    if (active === "preview") return `preview:${activeWorkspaceFileTab() ?? ""}`
    if (active === "office") return `office:${activeOfficeFileTab() ?? ""}`
    return `${active}:${layout.sidePane.activeSessionTab()?.id ?? ""}`
  })

  const tab = layout.sidePane.activeTab
  const secondary = layout.sidePane.secondary
  /** 主窗格真正要渲染的标签：文件宿主展开成当前选中的对应文件。 */
  const primaryTab = () => {
    if (tab() === "preview") return activeWorkspaceFileTab()
    if (tab() === "office") return activeOfficeFileTab()
    return tab()
  }

  const activeHostFileTabs = createMemo(() => {
    if (tab() === "preview") return workspaceFileTabs()
    if (tab() === "office") return officeFileTabs()
    return []
  })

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
        <SidePaneSessionPanel tab={session} />
      )}
    </Suspense>
  )

  const treeVisible = createMemo(() => tab() === "preview" && layout.sidePane.tree())
  const showingGit = () => fileTreeView() === "git"
  const filesVisible = () => treeVisible() && !showingGit()
  const [treeRequested, setTreeRequested] = createSignal(filesVisible())
  createEffect(() => {
    if (filesVisible()) setTreeRequested(true)
  })

  /** 文件树独立于编辑区挂载；切换文件、显示空态或改变编辑器分屏都不替换它。 */
  const fileTreePane = () => (
    <div
      data-component="side-pane-file-tree"
      aria-hidden={!treeVisible()}
      inert={!treeVisible()}
      class="relative flex min-h-0 shrink-0 overflow-hidden border-border transition-[width,opacity,transform,border-width] duration-300 ease-out motion-reduce:transition-none"
      classList={{
        "translate-x-0 opacity-100 border-r": treeVisible(),
        "-translate-x-3 opacity-0 border-r-0": !treeVisible(),
      }}
      style={{ width: `${treeVisible() ? layout.sidePane.treeWidth() : 0}px` }}
    >
      <div class="relative flex h-full min-h-0 w-full min-w-0 flex-col">
        {/* Keep the tree measurable so switching views doesn't reset its virtual scroll window. */}
        <div class="flex min-h-0 flex-1 flex-col" classList={{ invisible: showingGit() }} inert={showingGit()}>
          <Show when={treeRequested()} fallback={<div class="flex-1" />}>
            <Suspense
              fallback={
                <div
                  class="flex flex-1 items-center justify-center text-12-regular text-foreground-subtle"
                  role="status"
                >
                  {language.t("common.loading")}
                </div>
              }
            >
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
        <Show when={treeVisible()}>
          <ResizeHandle
            direction="horizontal"
            edge="end"
            size={layout.sidePane.treeWidth()}
            min={SIDE_PANE_TREE_MIN_WIDTH}
            max={SIDE_PANE_TREE_MAX_WIDTH}
            onResize={(next) => layout.sidePane.resizeTree(next)}
          />
        </Show>
      </div>
    </div>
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
        <Tabs value={id} onChange={(value) => tabs().setActive(value)} class="flex min-h-0 flex-1 flex-col">
          {/* 文件资源挂起时仅替换编辑器内容，文件树和文件标签仍然显示。 */}
          <Suspense
            fallback={
              <div
                class="flex min-h-0 flex-1 items-center justify-center text-12-regular text-foreground-subtle"
                role="status"
              >
                {language.t("common.loading")}
              </div>
            }
          >
            <FileTabContent tab={id} />
          </Suspense>
        </Tabs>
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
        <Suspense fallback={paneLoading()}>
          <TerminalPanel variant="pane" />
        </Suspense>
      )
    if (id === "review") return props.reviewPanel()
    if (id === "android-emulator")
      return (
        <Suspense fallback={paneLoading()}>
          <AndroidEmulatorPanel />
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
  const open = () => layout.sidePane.opened()
  const width = () =>
    open()
      ? Math.min(layout.sidePane.width(), Math.round((typeof window === "undefined" ? 1000 : window.innerWidth) * 0.6))
      : 0

  const sidePaneDragStart = (event: unknown) => {
    const id = getDraggableId(event)
    if (!id) return
    setStore("activeSidePaneDraggable", id)
  }

  const sidePaneDragOver = (event: DragEvent) => {
    const { draggable, droppable } = event
    if (!draggable || !droppable) return

    const current = layout.sidePane.tabs()
    const from = draggable.id.toString()
    const fromIndex = current.findIndex((item) => item === from)
    const toIndex = getTabReorderIndex(current, from, droppable.id.toString())
    if (fromIndex === -1 || toIndex === undefined) return
    layout.sidePane.move(fromIndex, toIndex)
  }

  const sidePaneDragEnd = () => {
    setStore("activeSidePaneDraggable", undefined)
  }

  const renderFileTab = (fileTab: string) => (
    <SidePaneFileTabTrigger
      tab={fileTab}
      active={tab() === hostForFileTab(fileTab) && activeFileTab() === fileTab}
      onSelect={() => {
        tabs().setActive(fileTab)
        const host = hostForFileTab(fileTab)
        if (layout.sidePane.tabs().includes(host)) layout.sidePane.setActive(host)
        else layout.sidePane.add(host)
      }}
      onClose={() => {
        void (async () => {
          const closed = file.pathFromTab(fileTab)
          if (closed && isOfficePreviewPath(closed)) {
            if (!(await (await import("@/pages/session/office-editor-session")).confirmOfficeEditorClose(closed)))
              return
          }
          if (closed) forgetTextHistory(closed)
          tabs().close(fileTab)
        })()
      }}
      onOpenRight={() => layout.sidePane.openSecondary(fileTab, "right")}
      onOpenBelow={() => layout.sidePane.openSecondary(fileTab, "below")}
      onCloseOthers={() => {
        void (async () => {
          const others = openedTabs().filter((other) => other !== fileTab)
          for (const other of others) {
            const otherPath = file.pathFromTab(other)
            if (otherPath && isOfficePreviewPath(otherPath)) {
              if (!(await (await import("@/pages/session/office-editor-session")).confirmOfficeEditorClose(otherPath)))
                return
            }
          }
          for (const other of others) {
            const closed = file.pathFromTab(other)
            if (closed) forgetTextHistory(closed)
            tabs().close(other)
          }
        })()
      }}
    />
  )

  return (
    <aside
      id="side-pane"
      aria-label={language.t("session.panel.reviewAndFiles")}
      aria-hidden={!open()}
      inert={!open()}
      // 用户碰面板（点标签/拖宽度/在预览里选字）= 接管：实时跟随立刻让位，
      // 不再自动切换文件，这一轮结束时也不会替用户把面板收起来（见 live-follow.ts）。
      onPointerDown={() => hijackLiveFollow()}
      class="relative shrink-0 h-full flex flex-col rounded-[var(--workspace-panel-radius)] border border-border bg-background overflow-hidden"
      classList={{
        // 边框宽度也要过渡：收起时 border-width 归 0，只过渡 width 的话 1px 边框会瞬移。
        "transition-[width,border-width] will-change-[width] motion-reduce:transition-none": true,
      }}
      style={{
        width: `${width()}px`,
        // 收起时连边框一起删掉：只把颜色设透明的话 1px 边框还在，
        // 面板「宽度 0」实测会剩 2px（左右边框），动画收不到底、还会留一条竖线。
        "border-width": open() ? undefined : "0px",
        "transition-duration": "var(--transition-panel-ms, 320ms)",
        "transition-timing-function": "var(--transition-panel-ease, cubic-bezier(0.22, 1, 0.36, 1))",
      }}
      data-component="side-pane-frame"
      data-open={open() ? "true" : "false"}
    >
      <ResizeHandle
        direction="horizontal"
        edge="start"
        size={layout.sidePane.width()}
        min={320}
        max={typeof window === "undefined" ? 1000 : window.innerWidth * 0.6}
        onResize={(next) => layout.sidePane.resize(next)}
      />
      <div class="side-pane-body flex items-center gap-0.5 h-9 px-1.5 border-b border-border shrink-0">
        <DragDropProvider
          onDragStart={sidePaneDragStart}
          onDragOver={sidePaneDragOver}
          onDragEnd={sidePaneDragEnd}
          collisionDetector={closestCenter}
        >
          <DragDropSensors />
          <ConstrainDragYAxis />
          <div class="flex items-center gap-0.5 flex-1 min-w-0 overflow-x-auto no-scrollbar">
            <SortableProvider ids={builtinStripTabs()}>
              <For each={builtinStripTabs()}>
                {(item) => <SidePaneTabTrigger tab={item} workspaceAvailable={props.workspaceAvailable} />}
              </For>
            </SortableProvider>
          </div>
          <DragOverlay>
            <Show when={store.activeSidePaneDraggable} keyed>
              {(dragged) => (
                <div class="flex items-center gap-1 px-2 h-7 rounded-md bg-surface text-ui-xs text-foreground">
                  <Icon name={sidePaneTabMeta(dragged).icon} size="small" class="shrink-0" />
                  {language.t(sidePaneTabMeta(dragged).labelKey)}
                </div>
              )}
            </Show>
          </DragOverlay>
        </DragDropProvider>
        {/* 「+」新增面板标签:列出内置面板与辅助对话。 */}
        <SidePaneAddTabMenu
          onCreateFile={openNewFile}
          workspaceAvailable={props.workspaceAvailable}
          androidEmulatorReady={androidEmulatorReady()}
        />
        <IconButton
          icon="layout-right"
          variant="ghost"
          size="small"
          aria-label={language.t("sidePane.collapse")}
          aria-expanded={layout.sidePane.opened()}
          title={language.t("sidePane.collapse")}
          class="shrink-0"
          onClick={() => layout.sidePane.toggle()}
        />
        {/* Side Pane 展开时它是最右侧面板，窗控归它（且必须是本行最靠右的一组）。
            收起时面板宽度归 0（常驻不卸载），此时窗控必须一起撤掉：
            `aside` 的宽度是 0，子元素却仍然按内容宽度布局并溢出到窗口右侧之外，
            在 DOM 里留下一组「看不见但存在」的按钮。 */}
        <Show when={open()}>
          <WindowControls />
        </Show>
      </div>
      <div
        class="side-pane-body flex min-h-0 flex-1 overflow-hidden"
        data-action="side-pane-drop-target"
        onDragOver={previewDragOver}
        onDrop={previewDrop}
      >
        <Show when={props.workspaceAvailable}>{fileTreePane()}</Show>
        <div class="flex min-h-0 min-w-0 flex-1 flex-col">
          <Show when={activeHostFileTabs().length > 0}>
            <div class="flex h-9 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border px-1.5">
              <For each={activeHostFileTabs()}>{renderFileTab}</For>
            </div>
          </Show>
          <Show when={builtinStripTabs().length > 0} fallback={emptyPane()}>
            <div class="flex min-h-0 flex-1 overflow-hidden" classList={{ "flex-col": secondary()?.axis === "below" }}>
              {/* 只重挂内容以重播淡入；文件树和标签条都在内容键之外。 */}
              <Show when={contentKey()} keyed>
                {(_key) => (
                  <div
                    class="side-pane-content min-h-0 min-w-0 flex flex-col"
                    classList={{ "flex-1": !secondary() }}
                    style={secondary() ? { flex: `${1 - secondary()!.ratio} 1 0%` } : undefined}
                  >
                    {renderPane(primaryTab())}
                  </div>
                )}
              </Show>
              <Show when={secondary()}>
                {(pane) => (
                  <>
                    <SidePaneDivider
                      axis={pane().axis}
                      onRatio={(ratio) => layout.sidePane.setSecondaryRatio(ratio)}
                      onClose={() => layout.sidePane.closeSecondary()}
                      onClosePanel={() => layout.sidePane.close()}
                      onCloseOther={() => layout.sidePane.closeSecondary()}
                      onAxisChange={(axis) => layout.sidePane.openSecondary(pane().tab, axis)}
                    />
                    <div
                      class="side-pane-content min-h-0 min-w-0 flex flex-col"
                      style={{ flex: `${pane().ratio} 1 0%` }}
                    >
                      <Show when={pane().tab} keyed>
                        {renderPane}
                      </Show>
                    </div>
                  </>
                )}
              </Show>
            </div>
          </Show>
        </div>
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
    if (event.button !== 0) return
    const host = el?.parentElement
    if (!host) return
    event.preventDefault()
    const rect = host.getBoundingClientRect()
    setDragging(true)
    // 与分隔条手柄同一套策略：pointermove 逐次写比例会把每帧的重排堆成队列，
    // 合并到 rAF 后渲染次数跟刷新率对齐，最终比例不变。
    const applyRatio = createFrameCoalescer<number>((ratio) => props.onRatio(ratio))
    const move = (moveEvent: PointerEvent) => {
      // 次要窗格在右/下，所以分割线往左/上拖 = 次要窗格变大。
      const ratio =
        props.axis === "below"
          ? (rect.bottom - moveEvent.clientY) / rect.height
          : (rect.right - moveEvent.clientX) / rect.width
      applyRatio.push(ratio)
    }
    const up = () => {
      applyRatio.flush()
      endDrag = undefined
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      setDragging(false)
    }
    endDrag = up
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
  }

  return (
    <ContextMenu>
      <ContextMenu.Trigger
        as="div"
        ref={el}
        role="separator"
        data-component="side-pane-split-divider"
        aria-orientation={props.axis === "below" ? "horizontal" : "vertical"}
        title={language.t("sidePane.split.resize")}
        class="group relative z-10 shrink-0 touch-none select-none"
        classList={{
          "w-[5px] cursor-col-resize": props.axis === "right",
          "h-[5px] cursor-row-resize": props.axis === "below",
          "bg-surface-interactive-weak-hover": dragging(),
        }}
        onPointerDown={onPointerDown}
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
}) {
  const language = useLanguage()
  const file = useFile()
  const platform = usePlatform()
  const sdk = useSDK()
  const path = () => file.pathFromTab(props.tab)
  const absolutePath = () => {
    const value = path()
    if (!value) return
    if (file.isExternal(value)) return value
    const separator = sdk.directory.includes("\\") ? "\\" : "/"
    return `${sdk.directory.replace(/[\/]+$/, "")}${separator}${value}`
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
        data-path={path()}
        class="flex max-w-[9.5rem] shrink-0 items-center gap-0.5 rounded-md"
        classList={{ "bg-surface": props.active }}
      >
        <ContextMenu.Trigger class="flex min-w-0 flex-1">
          <button
            type="button"
            class="flex h-7 w-full min-w-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-ui-xs text-foreground transition-colors"
            onClick={props.onSelect}
          >
            <Show when={path()} fallback={<Icon name="tree-structure" size="small" class="shrink-0" />}>
              {(p) => <FileVisual active={props.active} path={p()} />}
            </Show>
            <span class="min-w-0 flex-1 truncate">{path() ? getFilename(path()) : props.tab}</span>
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
                const separator = sdk.directory.includes("\\") ? "\\" : "/"
                const directory = absolute.slice(0, absolute.lastIndexOf(separator)) || sdk.directory
                void sdk.client.pty.create({ cwd: directory, title: "terminal" }).catch(() => {})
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
  onCreateFile: () => void
  workspaceAvailable: boolean
  androidEmulatorReady: boolean
}) {
  const layout = useLayout()
  const language = useLanguage()
  const sideChat = useSideChat()
  return (
    <DropdownMenu placement="bottom-end" gutter={4}>
      <DropdownMenu.Trigger
        as={IconButton}
        icon="plus-small"
        variant="ghost"
        size="small"
        class="shrink-0"
        aria-label={language.t("sidePane.addTab")}
      />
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
            each={sidePaneTabs.filter(
              (item) =>
                item.id !== "office" &&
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
                    layout.sidePane.add("preview")
                    layout.sidePane.open()
                    return
                  }
                  layout.sidePane.add(item.id)
                  layout.sidePane.setActive(item.id)
                }}
              >
                <Icon name={item.icon} size="small" class="shrink-0 text-foreground-subtlest" />
                <DropdownMenu.ItemLabel>{language.t(item.labelKey)}</DropdownMenu.ItemLabel>
              </DropdownMenu.Item>
            )}
          </For>
          <DropdownMenu.Separator />
          <DropdownMenu.Item class="flex items-center gap-2" onSelect={() => void sideChat.open()}>
            <Icon name="speech-bubble" size="small" class="shrink-0 text-foreground-subtlest" />
            <DropdownMenu.ItemLabel>{language.t("sidePane.sideChat.open")}</DropdownMenu.ItemLabel>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  )
}

function SidePaneTabTrigger(props: { tab: SidePaneTab; workspaceAvailable: boolean }) {
  const layout = useLayout()
  const language = useLanguage()
  const sideChat = useSideChat()
  const sortable = createSortable(props.tab)
  const session = () => layout.sidePane.dynamicTabs()[props.tab]
  const meta = () =>
    session() ? { icon: sessionTabPresentation(session()!, language.t).icon } : sidePaneTabMeta(props.tab)
  const label = () =>
    session() ? sessionTabPresentation(session()!, language.t).label : language.t(sidePaneTabMeta(props.tab).labelKey)
  const disabled = () => !props.workspaceAvailable && sidePaneTabs.some((item) => item.id === props.tab)
  return (
    <div
      data-component="side-pane-tab"
      use:sortable
      class="shrink-0"
      classList={{
        "opacity-0": sortable.isActiveDraggable,
        "flex items-center gap-0.5 rounded-md": true,
        "bg-surface": layout.sidePane.activeTab() === props.tab,
      }}
    >
      <button
        disabled={disabled()}
        title={disabled() ? language.t("sidebar.globalChat.title") : undefined}
        class="flex items-center gap-1 px-2 h-7 rounded-md text-ui-xs transition-colors whitespace-nowrap text-foreground disabled:cursor-not-allowed disabled:opacity-40"
        onClick={() => layout.sidePane.setActive(props.tab)}
      >
        <Icon name={meta().icon} size="small" class="shrink-0" />
        <span class="max-w-[9rem] truncate">{label()}</span>
      </button>
      <IconButton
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
    </div>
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
          class="side-pane-launcher flex-1 min-h-0 overflow-y-auto flex items-center justify-center bg-[radial-gradient(circle_at_50%_38%,color-mix(in_srgb,var(--surface-interactive-weak)_70%,transparent),transparent_58%)]"
          classList={{ "px-5 py-10": !compact(), "px-2 py-3": compact() }}
        >
          <div
            class="side-pane-launcher-content flex w-full max-w-[20rem] flex-col gap-5"
            classList={{ "gap-2": compact() }}
          >
            <Show when={!compact()}>
              <div class="flex flex-col gap-2 text-center">
                <h2 class="text-ui-xl font-semibold text-foreground">{language.t("sidePane.empty.title")}</h2>
                <p class="text-ui-base leading-5 text-foreground-subtle">{language.t("sidePane.empty.description")}</p>
              </div>
            </Show>
            <div class="side-pane-launcher-list flex w-full flex-col gap-2">
              <Show when={props.workspaceAvailable}>
                <button
                  type="button"
                  data-component="side-pane-launcher-workspace-tree"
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
                class="side-pane-launcher-button group flex h-12 min-w-0 items-center gap-3 rounded-xl border border-border/70 bg-surface/70 px-3 text-ui-base font-medium text-foreground shadow-sm transition-[background-color,border-color,box-shadow,transform] hover:-translate-y-px hover:border-interactive-hover/45 hover:bg-surface-interactive-weak hover:shadow-md"
                onClick={props.onOpenFiles}
              >
                <Icon name="plus" size="small" class="shrink-0 text-foreground-subtlest" />
                <span class="side-pane-launcher-label min-w-0 flex-1 truncate text-left">
                  {language.t("sidePane.newFile")}
                </span>
              </button>
              <For
                each={sidePaneTabs.filter(
                  (item) =>
                    item.id !== "preview" &&
                    item.id !== "office" &&
                    (props.workspaceAvailable || !workspaceOnlyTabs.has(item.id)) &&
                    (item.id !== "android-emulator" || props.androidEmulatorReady),
                )}
              >
                {(item) => (
                  <button
                    type="button"
                    class="side-pane-launcher-button group flex h-12 min-w-0 items-center gap-3 rounded-xl border border-border/70 bg-surface/70 px-3 text-ui-base font-medium text-foreground shadow-sm transition-[background-color,border-color,box-shadow,transform] hover:-translate-y-px hover:border-interactive-hover/45 hover:bg-surface-interactive-weak hover:shadow-md"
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
