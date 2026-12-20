import { chatTabGroup } from "@/pages/session/chat-pane-layout"
import { CHAT_SESSION_DRAG } from "@/pages/session/chat-drop"
import { type Session } from "@novaway/sdk/v2/client"
import { createMemo, createSignal, For, Index, onMount, onCleanup, Show, type JSX, type Accessor } from "solid-js"
import { produce } from "solid-js/store"
import { useNavigate, useParams } from "@solidjs/router"
import { Button } from "@novaway/ui/button"
import { Icon } from "@novaway/ui/icon"
import { ContextMenu } from "@novaway/ui/context-menu"
import { useDialog } from "@novaway/ui/context/dialog"
import { useGlobalSync } from "@/context/global-sync"
import { useGlobalSDK } from "@/context/global-sdk"
import { usePlatform } from "@/context/platform"
import { useLanguage } from "@/context/language"
import { useLayout, type LocalProject, type TaskRecency, type TaskSortBy } from "@/context/layout"
import { usePermission } from "@/context/permission"
import { useNotification } from "@/context/notification"
import { base64Encode } from "@novaway/core/util/encode"
import { displaySessionTitle } from "@/utils/session-title"
import { pathKey } from "@/utils/path-key"
import { decode64 } from "@/utils/base64"
import { roots, sessionStatusOf, sortedRootSessionsFrom, withinRecency, requestCloseFramePages } from "./helpers"
import { TaskRow } from "@/components/session/task-row"
import { DialogDeleteSession } from "@/pages/layout/dialog-delete-session"
import { createSidebarChildIndex } from "./sidebar-child-index"

export type TaskFilter = "all" | "running" | "waiting" | "failed" | "pinned" | "archived"

export type TaskFilterBarId = TaskFilter | "projects"

const filterPaths: Record<TaskFilterBarId, string> = {
  all: "M2 3h4v4H2zM10 3h4v4h-4zM2 10h4v4H2zM10 10h4v4h-4z",
  running: "M8 2a6 6 0 1 1-5.2 3M6.5 5.5l4 2.5-4 2.5z",
  waiting: "M3.5 2h9m-9 12h9M5 2v2c0 2 3 3 3 4s-3 2-3 4v2m6-12v2c0 2-3 3-3 4s3 2 3 4v2",
  failed: "M8 2a6 6 0 1 0 0 12A6 6 0 1 0 8 2M8 5v4m0 2v.1",
  pinned: "M9 2l5 5m-6-4-2 4-3 1 5 5 1-3 4-2M5.5 10.5 2 14",
  archived: "M2 3h12v3H2zM3 6v7h10V6M6.5 9h3",
  projects: "M2 4h5l1.5 2H14v7H2z",
}

// Compare identities, not IDs: a replacement session object must still reach the row.
const sameItems = <T,>(previous: readonly T[], next: readonly T[]) =>
  previous.length === next.length && previous.every((item, index) => item === next[index])

function useProjectDirectories(project: () => LocalProject) {
  return createMemo(
    () => {
      const seen = new Set<string>()
      const result: string[] = []
      const item = project()
      for (const dir of [item.worktree, ...(item.sandboxes ?? [])]) {
        if (!dir) continue
        const key = pathKey(dir)
        if (seen.has(key)) continue
        seen.add(key)
        result.push(dir)
      }
      return result
    },
    [],
    { equals: sameItems },
  )
}

type ProjectTaskListOptions = {
  project: LocalProject
  filter: () => TaskFilter
  archived: () => Session[] | undefined
  sortNow: Accessor<number>
  labelMatches: (id: string) => boolean
  pinned?: () => Record<string, number>
  sort?: Accessor<TaskSortBy>
  recency?: Accessor<TaskRecency>
}

export function useProjectTaskList(props: ProjectTaskListOptions) {
  const globalSync = useGlobalSync()
  const desktop = usePlatform().platform === "desktop"
  const permission = usePermission()
  const notification = useNotification()
  const directories = useProjectDirectories(() => props.project)
  const stores = createMemo(() => directories().map((dir) => globalSync.child(dir, { bootstrap: false })[0]))
  const archived = createMemo(() => props.filter() === "archived")
  const sorted = createMemo(
    () => {
      if (archived()) return []
      const order = props.sort?.() ?? "recent"
      // Only recent ordering changes with the clock. Filter and status changes should not re-sort.
      return sortedRootSessionsFrom(stores(), order === "recent" ? props.sortNow() : 0, props.pinned?.(), order)
    },
    [],
    { equals: sameItems },
  )
  const sessions = createMemo(
    () => {
      const filter = props.filter()
      if (filter === "archived")
        return (props.archived() ?? []).filter((s) => s.time?.archived != null && props.labelMatches(s.id))
      const recency = props.recency?.() ?? "all"
      const now = recency === "all" ? 0 : props.sortNow()
      return sorted().filter((session) => {
        if (!props.labelMatches(session.id) || !withinRecency(session, recency, now)) return false
        if (filter === "all") return true
        if (filter === "pinned") return !!props.pinned?.()[session.id]
        return sessionStatusOf(globalSync, permission, notification, session) === filter
      })
    },
    [],
    { equals: sameItems },
  )
  const childrenByParent = createSidebarChildIndex(
    sessions,
    (dir) => globalSync.child(dir, { bootstrap: false })[0].session,
    desktop ? directories : undefined,
  )
  // Share a single observer across all buckets in the project list. Hidden/off-screen
  // roots do not spend the idle request budget looking up their children.
  const observed = new Map<Element, { session: Session; visible: boolean; queued: boolean }>()
  let observer: IntersectionObserver | undefined
  const observeChildren = (element: Element, session: Session) => {
    if (!desktop || session.time.archived != null || typeof IntersectionObserver === "undefined") return
    observer ??= new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const row = observed.get(entry.target)
        if (!row) continue
        row.visible = entry.isIntersecting
        if (!row.visible || row.queued) continue
        row.queued = true
        void globalSync.background
          .run(async () => {
            if (!row.visible || observed.get(entry.target) !== row) return
            await globalSync.session.loadChildren(row.session)
          })
          .catch(() => undefined)
          .finally(() => {
            row.queued = false
          })
      }
    })
    observed.set(element, { session, visible: false, queued: false })
    observer.observe(element)
    onCleanup(() => {
      observer?.unobserve(element)
      observed.delete(element)
    })
  }
  onCleanup(() => observer?.disconnect())
  const listStates = createMemo(() => stores().map((store) => store.sessionList))
  const retry = () => {
    directories().forEach((dir, index) => {
      if (listStates()[index] === "error") void globalSync.project.loadSessions(dir)
    })
  }
  return { sessions, childrenByParent, observeChildren, listStates, retry }
}

export type TaskCounts = Record<TaskFilter, number>

// Count root sessions with the same time window and status rules as the task list.
export function useTaskCounts(props: {
  projects: () => LocalProject[]
  /** `useArchivedSessions` 的产物：directory → 已归档会话列表。 */
  archived: () => Record<string, Session[] | undefined>
  sortNow: Accessor<number>
  labelMatches: (id: string) => boolean
  pinned?: () => Record<string, number>
  /** 与下方列表同口径的时间窗；不传就按"全部"数。 */
  recency?: Accessor<TaskRecency>
}): Accessor<TaskCounts> {
  const globalSync = useGlobalSync()
  const permission = usePermission()
  const notification = useNotification()

  return createMemo<TaskCounts>(() => {
    const counts: TaskCounts = { all: 0, running: 0, waiting: 0, failed: 0, pinned: 0, archived: 0 }
    const recency = props.recency?.() ?? "all"
    const now = recency === "all" ? 0 : props.sortNow()
    for (const project of props.projects()) {
      const dirs: string[] = []
      const seen = new Set<string>()
      for (const dir of [project.worktree, ...(project.sandboxes ?? [])]) {
        const key = pathKey(dir)
        if (seen.has(key)) continue
        seen.add(key)
        dirs.push(dir)
      }
      const counted = new Set<string>()
      for (const dir of dirs) {
        const [store] = globalSync.child(dir, { bootstrap: false })
        for (const session of roots(store)) {
          if (counted.has(session.id)) continue
          counted.add(session.id)
          if (!props.labelMatches(session.id) || !withinRecency(session, recency, now)) continue
          counts.all += 1
          if (props.pinned?.()[session.id]) counts.pinned += 1
          const status = sessionStatusOf(globalSync, permission, notification, session)
          if (status === "waiting") counts.waiting += 1
          else if (status === "running" || status === "failed") counts[status] += 1
        }
      }
      // 归档数与下方各项目的归档列表同口径：只数**当前项目目录**里的归档。
      // 曾经直接累加整个归档记录，把已删除工作区/别的项目残留的目录也算进去，
      // 表现为顶部分段有数字、项目下面却显示「没有匹配的任务」。
      for (const dir of dirs) {
        counts.archived += (props.archived()[dir] ?? []).filter(
          (session) => session.time?.archived != null && props.labelMatches(session.id),
        ).length
      }
    }
    return counts
  })
}

const mountForFocus = new WeakMap<Element, (focused: boolean) => void>()

export function focusAdjacentTask(scroll: HTMLElement, target: Element, direction: 1 | -1) {
  const selector = 'button[data-slot="task-title"]'
  if (!target.matches(selector)) return false
  // Include placeholders so a distant selected block cannot cause navigation to skip rows.
  const stops = scroll.querySelectorAll<HTMLElement>(selector + ', [data-slot="task-block"][data-placeholder]')
  const next = stops[Array.from(stops).findIndex((item) => item === target) + direction]
  if (!next) return false
  const mount = mountForFocus.get(next)
  mount?.(true)
  const titles = mount && next.querySelectorAll<HTMLButtonElement>(selector)
  const button = titles ? titles[direction === 1 ? 0 : titles.length - 1] : next
  if (!button) {
    mount?.(false)
    return false
  }
  button.focus({ preventScroll: true })
  button.scrollIntoView({ block: "nearest" })
  return true
}

// The project groups share one scrollport. Keep the block's space while its rows are offscreen.
function TaskWindow(props: { rows: Session[]; active?: string; children: (row: Session) => JSX.Element }) {
  const updates = new WeakMap<Element, (visible: boolean) => void>()
  let observer: IntersectionObserver | undefined
  onCleanup(() => observer?.disconnect())
  const positions = createMemo(() => {
    const map = new Map<string, number>()
    if (props.rows.length > 48) props.rows.forEach((row, i) => map.set(row.id, Math.floor(i / 12)))
    return map
  })
  const activeBlock = createMemo(() => (props.active ? positions().get(props.active) : undefined))
  const blocks = createMemo<Session[][]>((previous) => {
    const rows = props.rows
    return Array.from({ length: Math.ceil(rows.length / 12) }, (_, i) => {
      const prior = previous?.[i]
      const start = i * 12
      if (prior?.length === Math.min(12, rows.length - start) && prior.every((row, j) => row === rows[start + j]))
        return prior
      return rows.slice(start, start + 12)
    })
  })
  return (
    <Show
      when={props.rows.length > 48 && typeof IntersectionObserver !== "undefined"}
      fallback={<For each={props.rows}>{props.children}</For>}
    >
      <Index each={blocks()}>
        {(rows, index) => {
          let block!: HTMLDivElement
          const [visible, setVisible] = createSignal(index === 0)
          const [focused, setFocused] = createSignal(false)
          const [dragging, setDragging] = createSignal(false)
          const mounted = () => visible() || focused() || dragging() || activeBlock() === index
          onMount(() => {
            mountForFocus.set(block, setFocused)
            updates.set(block, setVisible)
            observer ??= new IntersectionObserver(
              (entries) => {
                for (const entry of entries) updates.get(entry.target)?.(entry.isIntersecting)
              },
              { root: block.closest('[data-slot="sidebar-task-scroll"]'), rootMargin: "240px 0px" },
            )
            observer.observe(block)
            onCleanup(() => {
              observer?.unobserve(block)
              updates.delete(block)
              mountForFocus.delete(block)
            })
          })
          return (
            <div
              ref={block}
              data-slot="task-block"
              data-placeholder={mounted() ? undefined : ""}
              class="flex flex-col gap-0.5 shrink-0"
              style={{
                height: `calc((var(--task-height, 34px) + 2px) * ${rows().length} + var(--spacing, 4px) * ${(rows().length - 1) / 2})`,
              }}
              onFocusIn={() => setFocused(true)}
              onFocusOut={(event) => {
                if (event.relatedTarget instanceof Node && block.contains(event.relatedTarget)) return
                setFocused(false)
              }}
              onDragStart={() => setDragging(true)}
              onDragEnd={() => setDragging(false)}
            >
              <Show when={mounted()}>
                <For each={rows()}>{props.children}</For>
              </Show>
            </div>
          )
        }}
      </Index>
    </Show>
  )
}

export function ProjectTaskList(props: {
  model: ReturnType<typeof useProjectTaskList>
  sidebarExpanded: () => boolean
  prefetchSession: (session: Session, priority?: "high" | "low") => void
  batch: {
    active: () => boolean
    selected: (id: string) => boolean
    setSelected: (sessions: Session[], selected: boolean) => void
  }
  editLabel: (sessions: Session[]) => void
  confirmArchive: (session: Session) => void
  restore: (session: Session) => void
  refreshArchived: () => void
  refreshTasks: () => void
  resetFilter: () => void
  filter: () => TaskFilter
  childCollapsed: (sessionID: string) => boolean
  toggleChildren: (sessionID: string) => void
  bucketSessions?: Accessor<Session[]>
  /**
   * 「按日期 / 自定义」分组时由调用方给的一段头。
   *
   * 计数与"空桶不渲染"都放在组件内部做：这一段的数据本来就是这里算出来的，
   * 让外面再算一遍等于把同一份筛选跑两次，还会和列表口径对不上。
   */
  bucket?: { label: string; expanded: () => boolean; onToggle: () => void }
}) {
  const globalSync = useGlobalSync()
  const globalSDK = useGlobalSDK()
  const permission = usePermission()
  const notification = useNotification()
  const language = useLanguage()
  const dialog = useDialog()
  const layout = useLayout()
  const params = useParams()
  const navigate = useNavigate()
  const selectedRoute = createMemo(() => {
    if (!params.id || !params.dir) return undefined
    const directory = decode64(params.dir)
    if (!directory) return undefined
    return { id: params.id, directory: pathKey(directory) }
  })

  const selectedTask = createMemo(() => {
    const route = selectedRoute()
    const pane = layout.chatCompanion.layout()
    if (!route || !pane || !chatTabGroup(pane, route.id)) return route
    const focused = layout.chatCompanion.focused()
    return focused ? { id: focused, directory: route.directory } : route
  })

  const { sessions: allSessions, childrenByParent, listStates, retry } = props.model
  const sessions = () => props.bucketSessions?.() ?? allSessions()
  const taskRows = createMemo(
    () => {
      const children = childrenByParent()
      if (!children.size) return sessions()
      const rows: Session[] = []
      for (const session of sessions()) {
        rows.push(session)
        const kids = children.get(session.id)
        if (kids?.length && !props.childCollapsed(session.id)) {
          for (const kid of kids) rows.push(kid)
        }
      }
      return rows
    },
    [],
    { equals: sameItems },
  )
  const allSelected = () => sessions().every((session) => props.batch.selected(session.id))
  const loading = () =>
    props.filter() !== "archived" && listStates().some((state) => state === "idle" || state === "loading")
  const failed = () => props.filter() !== "archived" && listStates().includes("error")
  const hasChildren = createMemo(() => childrenByParent().size > 0)
  const setAllChildrenCollapsed = (collapsed: boolean) => {
    const children = childrenByParent()
    for (const session of sessions()) {
      if ((children.get(session.id)?.length ?? 0) > 0 && props.childCollapsed(session.id) !== collapsed) {
        props.toggleChildren(session.id)
      }
    }
  }

  // 任务行的三项操作（重命名 / 归档 / 删除）都写回 globalSync 的会话列表。
  // 直接用会话自己的 directory：任务行可能来自 worktree 的 sandbox，不是项目根。
  const renameSession = async (session: Session, title: string) => {
    await globalSDK.client.session.update({ sessionID: session.id, title, directory: session.directory })
    const [, setSessionStore] = globalSync.child(session.directory)
    setSessionStore(
      "session",
      produce((draft) => {
        for (const item of draft) {
          if (item.id === session.id) {
            item.title = title
            break
          }
        }
      }),
    )
  }

  const rowFor = (session: Session, level: number) => {
    const status = createMemo(() => sessionStatusOf(globalSync, permission, notification, session))
    const sessionDirectory = pathKey(session.directory)
    const [child] = globalSync.child(session.directory, { bootstrap: false })
    const canSplit = () =>
      selectedRoute()?.directory === sessionDirectory && selectedRoute()?.id !== session.id && !session.time.archived
    const kids = () => childrenByParent().get(session.id) ?? []
    return (
      <ContextMenu>
        <ContextMenu.Trigger as="div" class="contents">
          <TaskRow
            preview={() => {
              const latest = child.message[session.id]?.findLast((message) => message.role === "user")
              if (!latest) return
              const part = child.part[latest.id]?.find(
                (item) => item.type === "text" && !item.synthetic && !item.ignored,
              )
              return part?.type === "text" ? part.text.slice(0, 240).trim() : undefined
            }}
            delivery={() => notification.session.delivery(session.directory, session.id)}
            onDragStart={
              canSplit()
                ? (event) => {
                    if (!event.dataTransfer) return
                    event.dataTransfer.effectAllowed = "copy"
                    event.dataTransfer.setData(
                      CHAT_SESSION_DRAG,
                      new URLSearchParams({ id: session.id, directory: sessionDirectory }).toString(),
                    )
                  }
                : undefined
            }
            title={() => displaySessionTitle(session.title, language.t("workspace.header.untitled"))}
            status={status}
            unread={() => notification.session.unseenCount(session.id) > 0}
            branch={() => child.vcs?.branch}
            updated={() => session.time?.updated}
            additions={() => session.summary?.additions ?? 0}
            deletions={() => session.summary?.deletions ?? 0}
            waitingBadge={() => status() === "waiting"}
            level={level}
            selected={() => {
              const selected = selectedTask()
              return selected?.id === session.id && selected.directory === sessionDirectory
            }}
            modeColor={() =>
              layout.mode.all().find((mode) => mode.id === layout.mode.projectMode(session.directory))?.color
            }
            onClick={() => {
              notification.session.markViewed(session.id)
              // 数据库 / 设置等整帧页面开着时，点任务应当先退出去。
              requestCloseFramePages()
              // 辅助对话 / 子代理会话：点侧栏的树节点应在右侧面板里打开，
              // 而不是整页跳到那条会话（那样会把主线从眼前挪走）。
              const tab = Object.values(layout.sidePane.dynamicTabs()).find((item) => item.sessionID === session.id)
              if (tab) {
                layout.sidePane.openSession(tab)
                return
              }
              navigate(`/${base64Encode(session.directory)}/session/${session.id}`)
            }}
            sessionID={session.id}
            directory={session.directory}
            label={layout.taskList.label(session.id)}
            pinned={layout.pinned.session(session.id)}
            onTogglePin={() => layout.pinned.toggleSession(session.id)}
            expander={
              kids().length > 0
                ? {
                    expanded: !props.childCollapsed(session.id),
                    toggle: () => props.toggleChildren(session.id),
                  }
                : undefined
            }
            onRename={(title) => renameSession(session, title)}
            onArchive={props.filter() !== "archived" ? () => props.confirmArchive(session) : undefined}
            // 「移动到组」只在自定义分组模式下给，且只给根任务：子会话跟着父行走，
            // 单独给它归类既不会改变渲染结果，只会让人以为归类丢了。
            group={
              level === 1 && layout.taskList.groupBy() === "custom"
                ? {
                    items: layout.taskList.groups(),
                    current: layout.taskList.groupOf(session.id),
                    onMove: (groupId) => layout.taskList.assignGroup(session.id, groupId),
                  }
                : undefined
            }
            onDelete={props.refreshArchived}
          />
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content class="novaway-remote-menu z-[200]">
            <div class="novaway-remote-menu__label">{language.t("session.contextMenu.task")}</div>
            <Show when={canSplit()}>
              <ContextMenu.Item
                class="novaway-remote-menu__key"
                onSelect={() => layout.chatCompanion.set(session.id, "below")}
              >
                <Icon name="layout-right" size="small" />
                {language.t("session.split.open")}
              </ContextMenu.Item>
            </Show>
            <ContextMenu.Item
              class="novaway-remote-menu__key"
              onSelect={() => {
                notification.session.markViewed(session.id)
                requestCloseFramePages()
                const tab = Object.values(layout.sidePane.dynamicTabs()).find((item) => item.sessionID === session.id)
                if (tab) {
                  layout.sidePane.openSession(tab)
                  return
                }
                navigate(`/${base64Encode(session.directory)}/session/${session.id}`)
              }}
            >
              <Icon name="play" size="small" />
              {language.t("common.open")}
            </ContextMenu.Item>
            <ContextMenu.Item class="novaway-remote-menu__key" onSelect={() => layout.pinned.toggleSession(session.id)}>
              <Icon name="pin" size="small" />
              {language.t(
                layout.pinned.session(session.id) ? "session.contextMenu.unpinTask" : "session.contextMenu.pinTask",
              )}
            </ContextMenu.Item>
            <Show when={level === 1}>
              <ContextMenu.Item class="novaway-remote-menu__key" onSelect={() => props.editLabel([session])}>
                <Icon name="sliders" size="small" />
                {language.t("session.label.edit")}
              </ContextMenu.Item>
            </Show>
            <Show when={props.filter() === "archived"}>
              <ContextMenu.Item class="novaway-remote-menu__key" onSelect={() => props.restore(session)}>
                <Icon name="lu-undo" size="small" />
                {language.t("session.archive.restore")}
              </ContextMenu.Item>
            </Show>
            <Show when={props.filter() !== "archived"}>
              <ContextMenu.Item class="novaway-remote-menu__key" onSelect={() => props.confirmArchive(session)}>
                <Icon name="archive" size="small" />
                {language.t("common.archive")}
              </ContextMenu.Item>
            </Show>
            <ContextMenu.Separator class="novaway-remote-menu__separator" />
            <ContextMenu.Item
              class="novaway-remote-menu__key text-text-critical-base"
              onSelect={() =>
                dialog.show(() => (
                  <DialogDeleteSession
                    sessionID={session.id}
                    title={displaySessionTitle(session.title, language.t("workspace.header.untitled"))}
                    directory={session.directory}
                    onDeleted={props.refreshArchived}
                  />
                ))
              }
            >
              <Icon name="trash" size="small" />
              {language.t("session.delete.button")}
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu>
    )
  }

  return (
    <ContextMenu>
      <ContextMenu.Trigger as="div" class="contents" data-task-list-context-trigger>
        <>
          <Show when={loading() && sessions().length === 0}>
            <div class="nw-loading-lines" role="status" aria-label={language.t("common.loading")}>
              <i />
              <i />
              <i />
            </div>
          </Show>
          <Show when={props.filter() !== "all" && !props.bucket && sessions().length === 0 && !loading() && !failed()}>
            <div class="nw-panel-state">
              <span>{language.t("sidebar.filter.empty")}</span>
              <button type="button" class="nw-panel-action" onClick={props.resetFilter}>
                {language.t("sidebar.filter.all")}
              </button>
            </div>
          </Show>
          <Show when={failed() && !props.bucket}>
            <button type="button" class="nw-panel-action" onClick={retry}>
              {language.t("sidebar.sessions.retry")}
            </button>
          </Show>
          <Show when={sessions().length > 0}>
            <Show when={props.bucket}>
              {(bucket) => (
                <TaskBucketHeader
                  label={bucket().label}
                  count={() => sessions().length}
                  expanded={bucket().expanded}
                  onToggle={bucket().onToggle}
                />
              )}
            </Show>
            {/*
          树形层级：项目行是这一组的根，任务缩进一级挂在它下面；任务自己的子会话
          （子智能体会话）再缩进一级。三者之间用一条竖向导引线绑住 —— 只靠缩进
          在浅色/深色下都不够清楚，而且任务行与项目行同宽时会读成一排平铺条目。

          `level` 的语义因此是「相对项目根的深度」：`1` = 直接挂在项目下的任务，
          `2` = 任务的子会话（见 TaskRow 的 padding-left 计算）。
        */}
            <Show when={!props.bucket || props.bucket.expanded()}>
              <Show when={props.batch.active()}>
                <Button
                  size="small"
                  variant="ghost"
                  class="ml-2 self-start"
                  onClick={() => props.batch.setSelected(sessions(), !allSelected())}
                >
                  {language.t(allSelected() ? "session.batch.clear" : "session.batch.all")}
                </Button>
              </Show>
              <div class="relative flex flex-col gap-0.5 pt-0.5" data-component="task-tree">
                <span
                  aria-hidden="true"
                  class="pointer-events-none absolute top-0 bottom-1 left-[15px] w-px bg-border"
                />
                <TaskWindow rows={taskRows()} active={selectedTask()?.id}>
                  {(session) =>
                    session.parentID ? (
                      rowFor(session, 2)
                    ) : (
                      <div class="flex items-center" ref={(element) => props.model.observeChildren(element, session)}>
                        <Show when={props.batch.active()}>
                          <input
                            type="checkbox"
                            class="relative ml-2 shrink-0"
                            aria-label={language.t("session.batch.selectOne", { name: session.title })}
                            checked={props.batch.selected(session.id)}
                            onChange={(event) => props.batch.setSelected([session], event.currentTarget.checked)}
                          />
                        </Show>
                        <div class="min-w-0 flex-1">{rowFor(session, 1)}</div>
                      </div>
                    )
                  }
                </TaskWindow>
              </div>
            </Show>
          </Show>
        </>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content class="novaway-remote-menu z-[200]">
          <div class="novaway-remote-menu__label">{language.t("session.contextMenu.taskList")}</div>
          <ContextMenu.Item class="novaway-remote-menu__key" onSelect={props.refreshTasks}>
            <Icon name="refresh" size="small" />
            {language.t("session.contextMenu.refreshTasks")}
          </ContextMenu.Item>
          <Show when={failed()}>
            <ContextMenu.Item class="novaway-remote-menu__key" onSelect={retry}>
              <Icon name="lu-rotate-cw" size="small" />
              {language.t("sidebar.sessions.retry")}
            </ContextMenu.Item>
          </Show>
          <Show when={hasChildren()}>
            <ContextMenu.Separator class="novaway-remote-menu__separator" />
            <ContextMenu.Item class="novaway-remote-menu__key" onSelect={() => setAllChildrenCollapsed(true)}>
              <Icon name="arrow-up" size="small" />
              {language.t("session.contextMenu.collapseTaskTree")}
            </ContextMenu.Item>
            <ContextMenu.Item class="novaway-remote-menu__key" onSelect={() => setAllChildrenCollapsed(false)}>
              <Icon name="chevron-down" size="small" />
              {language.t("session.contextMenu.expandTaskTree")}
            </ContextMenu.Item>
          </Show>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu>
  )
}

/**
 * 「按日期 / 自定义」分组的分组头：与项目分组头保持同一套节奏
 * （箭头控折叠、名字占满、右侧圆角计数），换分组方式时视觉不会跳。
 */
export function TaskBucketHeader(props: {
  label: string
  count: () => number
  expanded: () => boolean
  onToggle: () => void
}) {
  const language = useLanguage()

  return (
    <ContextMenu>
      <ContextMenu.Trigger as="div" class="contents">
        <button
          type="button"
          class="mt-1 flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-hover"
          aria-expanded={props.expanded()}
          aria-label={props.label}
          onClick={() => props.onToggle()}
        >
          <Icon name={props.expanded() ? "chevron-down" : "chevron-right"} size="small" class="shrink-0" />
          <span class="text-ui-caption text-foreground font-medium truncate min-w-0">{props.label}</span>
          <Show when={props.count() > 0}>
            <span class="ml-auto shrink-0 rounded-full bg-surface px-1.5 py-0.5 text-ui-xs font-medium leading-none text-foreground-subtle tabular-nums">
              {props.count()}
            </span>
          </Show>
        </button>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content class="novaway-remote-menu z-[200]">
          <div class="novaway-remote-menu__label">{props.label}</div>
          <ContextMenu.Item class="novaway-remote-menu__key" onSelect={props.onToggle}>
            <Icon name={props.expanded() ? "chevron-right" : "chevron-down"} size="small" />
            {language.t(props.expanded() ? "session.contextMenu.collapseGroup" : "session.contextMenu.expandGroup")}
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu>
  )
}

export function TaskFilterBar(props: {
  filter: TaskFilterBarId
  onChange: (id: TaskFilterBarId) => void
  variant?: "text" | "underline"
  tabs?: Array<{ id: TaskFilterBarId; labelKey: string }>
  /** 每段后面的数量（分组头与筛选器都显示条数）。 */
  counts?: Accessor<TaskCounts>
}) {
  const language = useLanguage()
  const variant = props.variant ?? "text"
  const defaults: Array<{ id: TaskFilter; labelKey: string }> = [
    { id: "all", labelKey: "sidebar.filter.all" },
    { id: "running", labelKey: "sidebar.filter.running" },
    { id: "waiting", labelKey: "sidebar.filter.waiting" },
    { id: "failed", labelKey: "sidebar.filter.failed" },
    { id: "pinned", labelKey: "sidebar.filter.pinned" },
    { id: "archived", labelKey: "sidebar.filter.archived" },
  ]
  const tabs = props.tabs ?? defaults
  const countOf = (id: TaskFilterBarId) => {
    if (id === "projects") return 0
    return props.counts?.()[id] ?? 0
  }

  return (
    <div
      role="tablist"
      aria-label={language.t("sidebar.view.tasks")}
      data-component={variant === "text" ? "sidebar-task-filters" : undefined}
      onKeyDown={(event) => {
        if (event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
        const index = buttons.findIndex((button) => button === event.target)
        if (index < 0) return
        const step = variant === "text" ? 2 : 1
        const next = {
          Home: 0,
          End: buttons.length - 1,
          ArrowLeft: (index + buttons.length - 1) % buttons.length,
          ArrowRight: (index + 1) % buttons.length,
          ArrowUp: (index + buttons.length - step) % buttons.length,
          ArrowDown: (index + step) % buttons.length,
        }[event.key]
        if (next === undefined) return
        event.preventDefault()
        event.stopPropagation()
        buttons[next].focus()
        if (next !== index) buttons[next].click()
      }}
      classList={{
        "flex items-center px-3 gap-4 border-b border-border text-ui-caption": variant === "underline",
      }}
    >
      <For each={tabs}>
        {(tab) => (
          <button
            type="button"
            role="tab"
            data-filter={tab.id}
            title={language.t(tab.labelKey)}
            tabIndex={props.filter === tab.id ? 0 : -1}
            aria-selected={props.filter === tab.id}
            classList={{
              "transition-colors": true,
              "border-b-2 -mb-px pb-1.5": variant === "underline",
              "border-interactive-base text-foreground font-medium": variant === "underline" && props.filter === tab.id,
              "border-transparent text-foreground-subtle hover:text-foreground":
                variant === "underline" && props.filter !== tab.id,
              "text-foreground font-medium": variant === "text" && props.filter === tab.id,
              "text-foreground-subtle hover:text-foreground": variant === "text" && props.filter !== tab.id,
            }}
            onClick={() => props.onChange(tab.id)}
          >
            <Show when={variant === "text"}>
              <svg
                aria-hidden="true"
                width="15"
                height="15"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.3"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d={filterPaths[tab.id]} />
              </svg>
            </Show>
            <span class="truncate">{language.t(tab.labelKey)}</span>
            {/* 数量：0 不显示，免得一排 "全部 0 运行中 0" 变成噪音。 */}
            <Show when={countOf(tab.id) > 0}>
              <span
                classList={{
                  "ml-1 tabular-nums shrink-0": true,
                  "text-foreground": variant === "text" && props.filter === tab.id,
                  "text-foreground-subtlest": !(variant === "text" && props.filter === tab.id),
                }}
              >
                {countOf(tab.id)}
              </span>
            </Show>
          </button>
        )}
      </For>
    </div>
  )
}

export function useArchivedSessions(projects: () => LocalProject[]) {
  const globalSDK = useGlobalSDK()
  const [archived, setArchived] = createSignal<Record<string, Session[]>>({})
  const globalSync = useGlobalSync()
  const requests = new Map<string, Promise<void>>()
  const failedPages = new Map<string, number | undefined>()
  const [pending, setPending] = createSignal(0)
  const [failures, setFailures] = createSignal<Record<string, boolean>>({})
  const [cursors, setCursors] = createSignal<Record<string, number | undefined>>({})
  const directoriesForProjects = () => [
    ...new Set(projects().flatMap((project) => [project.worktree, ...(project.sandboxes ?? [])])),
  ]
  let version = 0
  let disposed = false
  let queued: AbortController | undefined
  const lifetime = new AbortController()
  onCleanup(() => {
    disposed = true
    queued?.abort()
    lifetime.abort()
    version++
  })

  const load = (priority: "foreground" | "background" | "more" = "foreground") => {
    queued?.abort()
    queued = undefined
    const current = ++version
    const directories = directoriesForProjects()
    const retry = priority === "more" && directories.some((dir) => failedPages.has(dir))
    const run = (directory: string) => {
      const pending = requests.get(directory)
      if (pending) return pending
      if (retry && !failedPages.has(directory)) return
      const cursor = retry ? failedPages.get(directory) : priority === "more" ? cursors()[directory] : undefined
      if (priority === "more" && !cursor && !failures()[directory]) return
      setPending((count) => count + 1)
      const request = globalSDK.client.experimental.session
        .list({ directory, archived: true, roots: true, limit: 500, cursor }, { throwOnError: true, signal: lifetime.signal })
        .then((result) => {
          if (disposed) return
          const next = Number(result.response.headers.get("x-next-cursor"))
          setCursors((prev) => ({ ...prev, [directory]: next > 0 && (!cursor || next < cursor) ? next : undefined }))
          failedPages.delete(directory)
          setFailures((prev) => ({ ...prev, [directory]: false }))
          setArchived((value) => {
            const rows = cursor ? [...(value[directory] ?? []), ...result.data] : result.data
            return { ...value, [directory]: [...new Map(rows.map((row) => [row.id, row])).values()] }
          })
        })
        .catch(() => {
          if (disposed) return
          failedPages.set(directory, cursor)
          setFailures((prev) => ({ ...prev, [directory]: true }))
        })
        .finally(() => {
          requests.delete(directory)
          if (!disposed) setPending((count) => count - 1)
        })
      requests.set(directory, request)
      return request
    }
    if (priority === "background") {
      queued = new AbortController()
      for (const directory of directories) {
        void globalSync.background.run(() => (current === version ? run(directory) : undefined), 5, queued.signal)
      }
    } else {
      // Explicit selection never waits for the idle budget; publish each result
      // as it arrives instead of waiting for the slowest workspace.
      void directories.reduce<Promise<unknown>>(
        (previous, directory) => previous.then(() => (current === version ? run(directory) : undefined)),
        Promise.resolve(),
      )
    }
  }

  return {
    archived,
    load,
    loadingArchives: () => pending() > 0,
    moreArchives: () => directoriesForProjects().some((dir) => !!cursors()[dir]),
    archiveError: () => directoriesForProjects().some((dir) => failures()[dir]),
  }
}
