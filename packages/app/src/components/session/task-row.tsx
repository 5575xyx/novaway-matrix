import { Icon } from "@novaway/ui/icon"
import { IconButton } from "@novaway/ui/icon-button"
import { DropdownMenu } from "@novaway/ui/dropdown-menu"
import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  For,
  Match,
  Show,
  Switch,
  type Accessor,
  type JSX,
} from "solid-js"
import { useLanguage } from "@/context/language"
import { useDialog } from "@novaway/ui/context/dialog"
import { DialogDeleteSession } from "@/pages/layout/dialog-delete-session"
import { formatRelativeTime } from "@/utils/relative-time"
import { syncTaskWindows } from "@/pages/layout/task-window-sync"
import { Portal } from "solid-js/web"

export type TaskStatus = "running" | "waiting" | "failed" | "idle"

export type TaskRowProps = {
  onDragStart?: (event: DragEvent) => void
  title: Accessor<string>
  preview?: Accessor<string | undefined>
  status: Accessor<TaskStatus>
  /** 会话完成后产生的未读通知；点击任务行后由调用方清除。 */
  unread?: Accessor<boolean>
  delivery?: Accessor<string | undefined>
  branch?: Accessor<string | undefined>
  updated?: Accessor<number | undefined>
  additions?: Accessor<number>
  deletions?: Accessor<number>
  waitingBadge?: Accessor<boolean>
  selected?: Accessor<boolean>
  reveal?: boolean
  workspace?: string
  modeColor?: Accessor<string | undefined>
  onClick: () => void
  /** 重命名：写回后调用方负责刷新本地 store。 */
  onRename?: (title: string) => Promise<void> | void
  onArchive?: () => void
  onDelete?: () => void
  /** 删除确认框要按 id + directory 定位会话。 */
  sessionID?: string
  directory?: string
  /** 树形层级：0 = 项目下的根会话，1+ = 子会话。只影响缩进。 */
  level?: number
  /** 有子会话时显示展开/折叠箭头。 */
  expander?: { expanded: boolean; toggle: () => void }
  /** 已置顶（行首显示一个图钉）。 */
  label?: { name: string; color: string }
  pinned?: boolean
  onTogglePin?: () => void
  /**
   * 「移动到组」子菜单，只在「视图 → 分组方式 = 自定义」下由调用方传入。
   * `onMove(null)` = 退回未分组。
   */
  group?: {
    items: Array<{ id: string; name: string }>
    current?: string
    onMove: (groupId: string | null) => void
  }
}

const STATUS_DOT_CLASS: Record<TaskStatus, string> = {
  running: "bg-[var(--icon-interactive-base)] novaway-breathe-dot",
  waiting: "bg-surface-warning-base",
  failed: "bg-surface-critical-base",
  idle: "bg-border-hover",
}

// Track each scrollport separately. Remounting the same virtual row must not undo manual scrolling.
const revealed = new WeakMap<HTMLElement, string>()

export const TaskRow = (props: TaskRowProps): JSX.Element => {
  const language = useLanguage()
  const dialog = useDialog()
  const t = language.t
  const now = () => Date.now()
  const selected = createMemo(() => props.selected?.() ?? false)
  let row!: HTMLDivElement
  createEffect(() => {
    const id = props.sessionID
    if (props.reveal === false || !selected() || !id) return
    const scroll = row.closest<HTMLElement>('[data-slot="sidebar-task-scroll"]')
    if (!scroll || revealed.get(scroll) === id) return
    const frame = requestAnimationFrame(() => {
      if (revealed.get(scroll) === id || !row.isConnected || !scroll.clientHeight) return
      revealed.set(scroll, id)
      const bounds = scroll.getBoundingClientRect()
      const item = row.getBoundingClientRect()
      const delta = item.top < bounds.top ? item.top - bounds.top : Math.max(0, item.bottom - bounds.bottom)
      if (delta) {
        scroll.scrollTop += delta
        syncTaskWindows(scroll)
      }
    })
    onCleanup(() => cancelAnimationFrame(frame))
  })

  // 行内重命名：对齐侧栏会话项的交互（点菜单「重命名」后标题就地变输入框），
  // 不做弹窗——任务行的标题本来就短，就地编辑更快。
  const [editing, setEditing] = createSignal(false)
  const [draft, setDraft] = createSignal("")
  const [saving, setSaving] = createSignal(false)
  let inputRef: HTMLInputElement | undefined

  const openTitleEditor = () => {
    if (!props.onRename) return
    setDraft(props.title())
    setEditing(true)
    requestAnimationFrame(() => {
      inputRef?.focus()
      inputRef?.select()
    })
  }

  const cancelEditing = () => {
    setEditing(false)
    setDraft("")
  }

  const saveTitle = async () => {
    if (saving()) return
    const next = draft().trim()
    if (!next || next === props.title()) {
      cancelEditing()
      return
    }
    setSaving(true)
    try {
      await props.onRename?.(next)
      setEditing(false)
    } catch {
      // 失败时留在编辑态，用户可以改名重试
    }
    setSaving(false)
  }

  const hasMenu = () => !!(props.group || props.onRename || props.onArchive || props.onDelete)
  const [preview, setPreview] = createSignal<{ left: number; top: number }>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const dismiss = () => {
    clearTimeout(timer)
    setPreview(undefined)
  }
  onCleanup(() => clearTimeout(timer))
  const inspect = () => {
    if (!props.preview || editing()) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (!row.isConnected || editing()) return
      const box = row.getBoundingClientRect()
      setPreview({
        left: Math.max(8, Math.min(box.right + 10, window.innerWidth - 332)),
        top: Math.max(8, Math.min(box.top, window.innerHeight - 208)),
      })
    }, 450)
  }
  createEffect(() => {
    if (!preview()) return
    window.addEventListener("scroll", dismiss, true)
    window.addEventListener("resize", dismiss)
    window.addEventListener("keydown", dismiss, true)
    window.addEventListener("pointerdown", dismiss, true)
    onCleanup(() => {
      window.removeEventListener("scroll", dismiss, true)
      window.removeEventListener("resize", dismiss)
      window.removeEventListener("keydown", dismiss, true)
      window.removeEventListener("pointerdown", dismiss, true)
    })
  })

  return (
    <div
      ref={row}
      data-component="task-row"
      data-session-id={props.sessionID}
      aria-current={selected() ? "true" : undefined}
      draggable={!editing() && !!props.onDragStart}
      onDragStart={props.onDragStart}
      data-level={props.level ?? 0}
      classList={{
        "group/task row relative flex h-9 items-center gap-2 px-2 rounded-md cursor-default transition-colors hover:bg-hover": true,
        "before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-0.5 before:rounded-full before:bg-[var(--task-row-color,var(--border-hover))]":
          selected(),
      }}
      style={{
        // 按层级缩进（`level` 是相对项目根的深度，见 sidebar-tasks 的注释）。
        // 用行内的 padding 而不是外层包 div：行本身的 hover 底色要跟着缩进后的宽度走，
        // 包一层会让 hover 区域退回到项目全宽。
        "padding-left": `${8 + (props.level ?? 0) * 16}px`,
        ...(selected() ? { "--task-row-color": props.modeColor?.() ?? "var(--nw-ink)" } : {}),
      }}
      onClick={(event) => {
        if (editing()) return
        // 3 点菜单是行内的另一个交互目标，点它不应该顺带打开会话。
        // 放在行上判断而不是给 Trigger 加 onClick：Kobalte 的 Trigger 自己要用
        // click/pointerdown 开菜单，覆盖它的处理器会让菜单根本打不开。
        if ((event.target as Element | null)?.closest("[data-row-action]")) return
        // A recent shortcut and the project row may represent the same conversation.
        // Keep the clicked copy in view instead of jumping to the other section.
        const scroll = row.closest<HTMLElement>('[data-slot="sidebar-task-scroll"]')
        if (scroll && props.sessionID) revealed.set(scroll, props.sessionID)
        props.onClick()
      }}
    >
      <Show when={props.expander}>
        {(expander) => (
          <button
            type="button"
            data-row-action
            class="grid size-4 shrink-0 place-items-center rounded text-foreground-subtlest transition-colors hover:bg-hover hover:text-foreground"
            aria-expanded={expander().expanded}
            aria-label={expander().expanded ? t("sidebar.project.collapse") : t("sidebar.project.expand")}
            onClick={(event) => {
              event.stopPropagation()
              expander().toggle()
            }}
          >
            <Icon name={expander().expanded ? "chevron-down" : "chevron-right"} size="small" />
          </button>
        )}
      </Show>
      <Show when={props.label}>
        {(label) => (
          <span
            data-slot="task-label"
            title={label().name}
            class="max-w-[28%] truncate rounded px-1 text-11-medium text-foreground"
            style={{
              "border-left": "3px solid " + label().color,
              background: "color-mix(in srgb, " + label().color + " 14%, transparent)",
            }}
          >
            {label().name}
          </span>
        )}
      </Show>
      <Show when={props.pinned}>
        <Icon name="pin" size="small" class="shrink-0 text-foreground-subtlest" />
      </Show>
      <span class="grid size-4 shrink-0 place-items-center">
        <Switch>
          <Match when={props.status() === "idle" && props.delivery?.()}>
            {(label) => (
              <span
                data-task-status="delivery"
                role="img"
                title={label()}
                aria-label={label()}
                class={
                  props.unread?.()
                    ? "size-2 rounded-full bg-icon-interactive-base"
                    : "size-1.5 rounded-full bg-border-hover"
                }
              />
            )}
          </Match>
          <Match when={props.unread?.()}>
            <span
              data-task-status="unread"
              class="size-1.5 rounded-full bg-icon-interactive-base"
              aria-label={t("notification.session.responseReady.title")}
            />
          </Match>
          <Match when={props.status() === "running"}>
            <span data-task-status="running" aria-label={t("sidebar.filter.running")}>
              <Icon name="lu-loader" size="small" class="animate-spin text-foreground-subtlest" />
            </span>
          </Match>
          <Match when={true}>
            <span
              data-task-status={props.status()}
              class={`size-1.5 rounded-full ${STATUS_DOT_CLASS[props.status()]}`}
            />
          </Match>
        </Switch>
      </span>
      <Show
        when={editing()}
        fallback={
          <>
            <button
              type="button"
              data-slot="task-title"
              aria-current={selected() ? "page" : undefined}
              title={props.preview ? undefined : props.title()}
              aria-label={props.workspace ? props.title() : undefined}
              onMouseEnter={inspect}
              onMouseLeave={dismiss}
              onFocus={(event) => event.currentTarget.matches(":focus-visible") && inspect()}
              onBlur={dismiss}
              onPointerDown={dismiss}
              class="text-start text-ui-caption text-foreground truncate flex-1 min-w-0"
            >
              <Show when={props.workspace} fallback={props.title()}>
                <span class="block truncate">{props.title()}</span>
                <span data-slot="task-workspace" title={props.directory} class="block truncate text-foreground-subtle">
                  {props.workspace}
                </span>
              </Show>
            </button>
            <Show when={preview()}>
              {(position) => (
                <Portal>
                  <div
                    role="tooltip"
                    data-slot="task-preview"
                    style={{ left: position().left + "px", top: position().top + "px" }}
                  >
                    <strong class="line-clamp-2">{props.title()}</strong>
                    <div data-slot="task-preview-path" class="truncate text-foreground-subtle">
                      <bdi dir="ltr">{props.directory}</bdi>
                    </div>
                    <Show when={props.preview?.() || props.delivery?.()}>
                      {(text) => <p class="line-clamp-3">{text()}</p>}
                    </Show>
                    <div data-slot="task-preview-meta" class="flex gap-2 text-foreground-subtle">
                      <span class="truncate">{props.branch?.()}</span>
                      <Show when={props.additions?.() || props.deletions?.()}>
                        <span class="shrink-0 tabular-nums">
                          <span class="text-[var(--diff-added)]">+{props.additions?.() ?? 0}</span>{" "}
                          <span class="text-[var(--diff-removed)]">−{props.deletions?.() ?? 0}</span>
                        </span>
                      </Show>
                      <span class="ml-auto shrink-0">{formatRelativeTime(props.updated?.(), now(), t)}</span>
                    </div>
                  </div>
                </Portal>
              )}
            </Show>
          </>
        }
      >
        <input
          ref={inputRef}
          value={draft()}
          class="flex-1 min-w-0 h-6 rounded border border-border bg-background px-1 text-ui-caption text-foreground outline-none focus:border-border-hover"
          aria-label={t("common.rename")}
          onClick={(event) => event.stopPropagation()}
          onInput={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            // 中文输入法组字期间的回车不算确认，否则会打断候选词上屏。
            if (event.isComposing) return
            if (event.key === "Enter") {
              event.preventDefault()
              void saveTitle()
            }
            if (event.key === "Escape") {
              event.preventDefault()
              cancelEditing()
            }
          }}
          onBlur={() => void saveTitle()}
        />
      </Show>
      <Show when={props.waitingBadge?.()}>
        <span class="text-ui-xs px-1 rounded border border-warning-base text-warning-base shrink-0">
          {t("taskCenter.waiting")}
        </span>
      </Show>
      <Show when={props.branch?.()}>
        <span
          data-slot="task-branch"
          title={props.branch?.()}
          class="text-ui-xs text-foreground-subtle shrink-0 max-w-[120px] truncate flex items-center gap-1"
        >
          <Icon name="branch" size="small" />
          <span class="truncate">{props.branch?.()}</span>
        </span>
      </Show>
      <Show when={props.updated?.()}>
        <span data-slot="task-updated" class="text-ui-xs text-foreground-subtle shrink-0">
          {formatRelativeTime(props.updated?.(), now(), t)}
        </span>
      </Show>
      <Show when={(props.additions?.() ?? 0) + (props.deletions?.() ?? 0) > 0}>
        <span
          data-slot="task-changes"
          title={`+${props.additions?.() ?? 0} −${props.deletions?.() ?? 0}`}
          class="text-ui-xs tabular-nums shrink-0"
        >
          <span class="text-[var(--diff-added)]">+{props.additions?.() ?? 0}</span>
          <span class="text-[var(--diff-removed)]">-{props.deletions?.() ?? 0}</span>
        </span>
      </Show>

      {/* 3 点菜单（重命名 / 归档 / 删除）。常驻但压到 60% 不透明度，
          hover 或菜单打开时提亮 —— 用户明确要求每行右边要有这三个点，
          所以不做成"只有 hover 才出现"（那样等于没有入口）。 */}
      <Show when={hasMenu() && !editing()}>
        <div data-row-action class="contents">
          <DropdownMenu gutter={4} placement="bottom-end">
            <DropdownMenu.Trigger
              as={IconButton}
              icon="dot-grid"
              variant="ghost"
              size="small"
              class="shrink-0 text-foreground-subtlest opacity-60 transition-opacity hover:opacity-100 group-hover/task:opacity-100 data-[expanded]:opacity-100"
              aria-label={t("common.moreOptions")}
            />
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                style={{ "min-width": "160px", "max-height": "min(70vh, 420px)", overflow: "auto" }}
              >
                <Show when={props.onTogglePin}>
                  <DropdownMenu.Item onSelect={() => props.onTogglePin?.()}>
                    <DropdownMenu.ItemLabel>{t(props.pinned ? "common.unpin" : "common.pin")}</DropdownMenu.ItemLabel>
                  </DropdownMenu.Item>
                </Show>
                <Show when={props.group}>
                  {(group) => (
                    <>
                      <div class="px-2 pt-1.5 pb-1 text-11-regular text-foreground-subtlest">
                        {t("sidebar.task.group.move")}
                      </div>
                      <For each={group().items}>
                        {(item) => (
                          <DropdownMenu.Item onSelect={() => group().onMove(item.id)}>
                            <DropdownMenu.ItemLabel>{item.name}</DropdownMenu.ItemLabel>
                            <Show when={group().current === item.id}>
                              <Icon name="check-small" size="small" class="ml-auto text-foreground-subtlest" />
                            </Show>
                          </DropdownMenu.Item>
                        )}
                      </For>
                      <DropdownMenu.Item onSelect={() => group().onMove(null)}>
                        <DropdownMenu.ItemLabel>{t("sidebar.task.group.unassigned")}</DropdownMenu.ItemLabel>
                        <Show when={!group().current}>
                          <Icon name="check-small" size="small" class="ml-auto text-foreground-subtlest" />
                        </Show>
                      </DropdownMenu.Item>
                      <DropdownMenu.Separator />
                    </>
                  )}
                </Show>
                <Show when={props.onRename}>
                  <DropdownMenu.Item onSelect={openTitleEditor}>
                    <DropdownMenu.ItemLabel>{t("common.rename")}</DropdownMenu.ItemLabel>
                  </DropdownMenu.Item>
                </Show>
                <Show when={props.onArchive}>
                  <DropdownMenu.Item onSelect={() => props.onArchive?.()}>
                    <DropdownMenu.ItemLabel>{t("common.archive")}</DropdownMenu.ItemLabel>
                  </DropdownMenu.Item>
                </Show>
                <Show when={props.onDelete}>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item
                    onSelect={() =>
                      dialog.show(() => (
                        <DialogDeleteSession
                          sessionID={props.sessionID ?? ""}
                          title={props.title()}
                          directory={props.directory ?? ""}
                          onDeleted={props.onDelete}
                        />
                      ))
                    }
                  >
                    <DropdownMenu.ItemLabel>{t("common.delete")}</DropdownMenu.ItemLabel>
                  </DropdownMenu.Item>
                </Show>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu>
        </div>
      </Show>
    </div>
  )
}
