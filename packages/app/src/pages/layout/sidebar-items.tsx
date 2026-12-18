import type { Session } from "@novaway/sdk/v2/client"
import { useDialog } from "@novaway/ui/context/dialog"
import { DropdownMenu } from "@novaway/ui/dropdown-menu"
import { Icon } from "@novaway/ui/icon"
import { IconButton } from "@novaway/ui/icon-button"
import { A, useNavigate, useParams } from "@solidjs/router"
import { type Accessor, createMemo, createSignal, type JSX, Match, Show, Switch } from "solid-js"
import { produce } from "solid-js/store"
import { useGlobalSync } from "@/context/global-sync"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { useNotification } from "@/context/notification"
import { usePermission } from "@/context/permission"
import { messageAgentColor } from "@/utils/agent"
import { displaySessionTitle } from "@/utils/session-title"
import { sessionPermissionRequest } from "../session/composer/session-request-tree"
import { childSessionOnPath } from "./helpers"
import { DialogDeleteSession } from "./dialog-delete-session"

const NOVAWAY_PROJECT_ID = "4b0ea68d7af9a6031a7ffda7ad66e0cb83315750"

export function getProjectAvatarSource(id?: string, icon?: { color?: string; url?: string; override?: string }) {
  if (id === NOVAWAY_PROJECT_ID) return "https://novaway.ai/favicon.svg"
  if (icon?.override) return icon?.override
  if (icon?.color) return undefined
  return icon?.url
}

export type SessionItemProps = {
  session: Session
  list: Session[]
  navList?: Accessor<Session[]>
  slug: string
  mobile?: boolean
  dense?: boolean
  showTooltip?: boolean
  showChild?: boolean
  level?: number
  sidebarExpanded: Accessor<boolean>
  clearHoverProjectSoon: () => void
  prefetchSession: (session: Session, priority?: "high" | "low") => void
  archiveSession: (session: Session) => Promise<void>
  index?: number
}

export const SessionItem = (props: SessionItemProps): JSX.Element => {
  const params = useParams()
  const navigate = useNavigate()
  const layout = useLayout()
  const language = useLanguage()
  const notification = useNotification()
  const permission = usePermission()
  const globalSync = useGlobalSync()
  const globalSDK = useGlobalSDK()
  const dialog = useDialog()
  const unseenCount = createMemo(() => notification.session.unseenCount(props.session.id))
  const hasError = createMemo(() => notification.session.unseenHasError(props.session.id))
  const [sessionStore, setSessionStore] = globalSync.child(props.session.directory)
  const hasPermissions = createMemo(() => {
    return !!sessionPermissionRequest(sessionStore.session, sessionStore.permission, props.session.id, (item) => {
      return !permission.autoResponds(item, props.session.directory)
    })
  })
  const isWorking = createMemo(() => {
    if (hasPermissions()) return false
    return sessionStore.session_working(props.session.id)
  })
  const selected = createMemo(() => params.id === props.session.id)

  const tint = createMemo(() => messageAgentColor(sessionStore.message[props.session.id], sessionStore.agent))
  const tooltip = createMemo(() => props.showTooltip ?? (props.mobile || !props.sidebarExpanded()))
  const currentChild = createMemo(() => {
    if (!props.showChild) return
    return childSessionOnPath(sessionStore.session, props.session.id, params.id)
  })

  const [editing, setEditing] = createSignal(false)
  const [draft, setDraft] = createSignal("")
  const [saving, setSaving] = createSignal(false)
  let inputRef: HTMLInputElement | undefined

  const titleText = () => displaySessionTitle(props.session.title, language.t("workspace.header.untitled"))

  const completionTime = createMemo(() => {
    const updated = props.session.time?.updated
    if (!updated) return ""
    const date = new Date(updated)
    const now = new Date()
    const hours = date.getHours().toString().padStart(2, "0")
    const minutes = date.getMinutes().toString().padStart(2, "0")
    const seconds = date.getSeconds().toString().padStart(2, "0")
    const time = `${hours}:${minutes}:${seconds}`
    const dayMs = 86400000
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    const diff = todayStart - new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
    if (diff < 0) return time
    if (diff < dayMs) return time
    if (diff < dayMs * 2) return `昨天 ${time}`
    if (diff < dayMs * 3) return `前天 ${time}`
    const month = (date.getMonth() + 1).toString().padStart(2, "0")
    const day = date.getDate().toString().padStart(2, "0")
    if (date.getFullYear() === now.getFullYear()) return `${month}-${day} ${time}`
    return `${date.getFullYear()}-${month}-${day} ${time}`
  })

  const openTitleEditor = () => {
    setDraft(titleText() ?? "")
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
    if (!next || next === titleText()) {
      cancelEditing()
      return
    }
    setSaving(true)
    try {
      await globalSDK.client.session.update({ sessionID: props.session.id, title: next })
      setSessionStore(
        "session",
        produce((draft) => {
          for (const item of draft) {
            if (item.id === props.session.id) {
              item.title = next
              break
            }
          }
        }),
      )
      setEditing(false)
    } catch {
      // ignore
    }
    setSaving(false)
  }

  const warm = (span: number, priority: "high" | "low") => {
    const nav = props.navList?.()
    const list = nav?.some((item) => item.id === props.session.id && item.directory === props.session.directory)
      ? nav
      : props.list

    props.prefetchSession(props.session, priority)

    const idx = list.findIndex((item) => item.id === props.session.id && item.directory === props.session.directory)
    if (idx === -1) return

    for (let step = 1; step <= span; step++) {
      const next = list[idx + step]
      if (next) props.prefetchSession(next, step === 1 ? "high" : priority)

      const prev = list[idx - step]
      if (prev) props.prefetchSession(prev, step === 1 ? "high" : priority)
    }
  }

  return (
    <>
      <div
        data-session-id={props.session.id}
        classList={{
          "group/session relative w-full flex flex-col rounded-lg border-solid transition-colors hover:bg-hover py-2": true,
          "border-2 border-interactive-selected": selected(),
          "border border-border": !selected(),
          "before:absolute before:left-0 before:top-1 before:bottom-1 before:w-0.5 before:rounded-full before:bg-[var(--novaway-mode-color,var(--border-hover))]":
            selected(),
        }}
      >
        <A
          href={`/${props.slug}/session/${props.session.id}`}
          class="flex flex-col gap-0.5 min-w-0 w-full text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-interactive-base rounded-lg ps-2 pe-9"
          onPointerDown={() => warm(2, "high")}
          onFocus={() => warm(2, "high")}
          onClick={() => {
            if (layout.sidebar.opened()) return
            props.clearHoverProjectSoon()
          }}
        >
          <div class="flex items-center gap-2">
            <Show when={props.index !== undefined}>
              <span class="shrink-0 text-11-regular text-foreground-subtle w-4 text-right">
                {(props.index ?? 0) + 1}.
              </span>
            </Show>
            <Show when={isWorking() || hasPermissions() || hasError() || unseenCount() > 0}>
              <div
                class="shrink-0 size-6 flex items-center justify-center"
                style={{ color: tint() ?? "var(--icon-interactive-base)" }}
              >
                <Switch>
                  <Match when={isWorking()}>
                    <Icon
                      name="lu-loader"
                      size="small"
                      class="animate-spin text-foreground-subtlest"
                      aria-label={language.t("sidebar.filter.running")}
                    />
                  </Match>
                  <Match when={hasPermissions()}>
                    <div class="size-1.5 rounded-full bg-surface-warning-base" />
                  </Match>
                  <Match when={hasError()}>
                    <div class="size-1.5 rounded-full bg-surface-critical-base" />
                  </Match>
                  <Match when={unseenCount() > 0}>
                    <div
                      class="size-1.5 rounded-full bg-icon-interactive-base"
                      aria-label={language.t("notification.session.responseReady.title")}
                    />
                  </Match>
                </Switch>
              </div>
            </Show>
            <Show
              when={editing()}
              fallback={
                <span title={titleText()} class="text-13-medium text-foreground min-w-0 flex-1 truncate">
                  {titleText()}
                </span>
              }
            >
              <input
                ref={(el) => {
                  inputRef = el
                }}
                type="text"
                value={draft()}
                disabled={saving()}
                placeholder="Enter 保存"
                class="text-14-medium text-foreground min-w-0 flex-1 rounded-[6px] px-1 -ml-1 border border-interactive-base outline-none bg-background placeholder:text-foreground-subtle"
                onInput={(event) => setDraft(event.currentTarget.value)}
                onKeyDown={(event) => {
                  event.stopPropagation()
                  if (event.key === "Enter") {
                    event.preventDefault()
                    void saveTitle()
                    return
                  }
                  if (event.key === "Escape") {
                    event.preventDefault()
                    cancelEditing()
                  }
                }}
                onBlur={cancelEditing}
              />
            </Show>
          </div>
          <Show when={completionTime()}>
            <span class="text-11-regular text-foreground-subtle pl-6">任务完成 · {completionTime()}</span>
          </Show>
          <Show when={sessionStore.vcs?.branch}>
            <span class="text-ui-xs text-foreground-subtle shrink-0 max-w-[120px] truncate">
              ⎇ {sessionStore.vcs?.branch}
            </span>
          </Show>
          <Show
            when={props.session.summary && (props.session.summary.additions > 0 || props.session.summary.deletions > 0)}
          >
            <span class="text-ui-xs tabular-nums shrink-0">
              <span class="text-[var(--diff-added)]">+{props.session.summary?.additions ?? 0}</span>
              <span class="text-[var(--diff-removed)]">-{props.session.summary?.deletions ?? 0}</span>
            </span>
          </Show>
        </A>
        <Show when={!props.level}>
          <div class="absolute top-1 right-1 z-10">
            <DropdownMenu gutter={4} placement="bottom-start">
              <DropdownMenu.Trigger
                as={IconButton}
                icon="dot-grid"
                variant="ghost"
                class="size-7 rounded-md transition-opacity group-hover/session:opacity-100 group-focus-within/session:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100"
                classList={{ "opacity-0": !selected() }}
                aria-label={language.t("common.moreOptions")}
              />
              <DropdownMenu.Portal>
                <DropdownMenu.Content style={{ "min-width": "104px" }}>
                  <DropdownMenu.Item onSelect={openTitleEditor}>
                    <DropdownMenu.ItemLabel>{language.t("common.rename")}</DropdownMenu.ItemLabel>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item onSelect={() => void props.archiveSession(props.session)}>
                    <DropdownMenu.ItemLabel>{language.t("common.archive")}</DropdownMenu.ItemLabel>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item
                    onSelect={() =>
                      dialog.show(() => (
                        <DialogDeleteSession
                          sessionID={props.session.id}
                          title={titleText() ?? ""}
                          directory={props.session.directory}
                        />
                      ))
                    }
                  >
                    <DropdownMenu.ItemLabel>{language.t("common.delete")}</DropdownMenu.ItemLabel>
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu>
          </div>
        </Show>
      </div>
      <Show when={currentChild()} keyed>
        {(child) => (
          <div class="w-full" style={{ "padding-left": `${((props.level ?? 0) + 1) * 16}px` }}>
            <SessionItem {...props} session={child} level={(props.level ?? 0) + 1} />
          </div>
        )}
      </Show>
    </>
  )
}
