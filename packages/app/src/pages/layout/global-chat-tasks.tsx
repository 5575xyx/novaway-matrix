import { createMemo, createSignal, For, Show } from "solid-js"
import { produce } from "solid-js/store"
import { useNavigate, useParams } from "@solidjs/router"
import { TaskRow } from "@/components/session/task-row"
import { Icon } from "@novaway/ui/icon"
import { IconButton } from "@novaway/ui/icon-button"
import { TaskBucketHeader } from "./sidebar-tasks"
import { useGlobalSync } from "@/context/global-sync"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { useNotification } from "@/context/notification"
import { usePermission } from "@/context/permission"
import { base64Encode } from "@novaway/core/util/encode"
import { getFilename } from "@novaway/core/util/path"
import type { Session } from "@novaway/sdk/v2/client"
import { recentRootSessions, requestCloseFramePages, sessionStatusOf } from "./helpers"
import { displaySessionTitle } from "@/utils/session-title"

export function RecentSessions(props: {
  stores: { directory: string; child: { session: Session[] } }[]
  visits: ReadonlyMap<string, number>
  confirmArchive: (session: Session) => void
}) {
  const globalSync = useGlobalSync()
  const layout = useLayout()
  const language = useLanguage()
  const notification = useNotification()
  const permission = usePermission()
  const navigate = useNavigate()
  const params = useParams()
  const [limit, setLimit] = createSignal(10)
  const recent = createMemo(() =>
    recentRootSessions(
      props.stores.map(({ directory, child }) =>
        directory === "global-chat"
          ? { globalChat: true, session: child.session }
          : { path: { directory }, session: child.session },
      ),
      props.visits,
    ),
  )
  const sessions = createMemo(() => recent().slice(0, limit()))
  const [collapsed, setCollapsed] = createSignal(new Set<string>())
  const customGroups = createMemo(() => {
    if (layout.taskList.groupBy() !== "custom") return []
    const groups = layout.taskList.groups().map((group) => ({
      id: group.id,
      label: group.name,
      sessions: sessions().filter((session) => layout.taskList.groupOf(session.id) === group.id),
    }))
    const unassigned = sessions().filter((session) => !layout.taskList.groupOf(session.id))
    if (unassigned.length > 0 || groups.length === 0) {
      groups.push({
        id: "__unassigned__",
        label: language.t("sidebar.task.group.unassigned"),
        sessions: unassigned,
      })
    }
    return groups
  })

  const renderTask = (session: Session) => {
    const global = session.projectID === "global-chat" || session.scope === "global"
    const directory = global ? "global-chat" : session.directory
    const [store, setStore] = globalSync.child(directory, { bootstrap: false })
    const removeSession = () => {
      setStore(
        "session",
        produce((draft) => {
          const index = draft.findIndex((item) => item.id === session.id)
          if (index >= 0) draft.splice(index, 1)
        }),
      )
    }
    const archiveSession = async () => {
      if (!global) return props.confirmArchive(session)
      await globalSync.sdkForDirectory(directory).session.update({
        sessionID: session.id,
        time: { archived: Date.now() },
      })
      removeSession()
      if (params.id === session.id) navigate("/global-chat/session")
    }
    const status = () => {
      if (!global) return sessionStatusOf(globalSync, permission, notification, session)
      const type = store.session_status[session.id]?.type ?? "idle"
      if (type === "busy") return "running"
      if (type === "retry") return "failed"
      return "idle"
    }
    return (
      <TaskRow
        title={() => displaySessionTitle(session.title, language.t("workspace.header.untitled"))}
        status={status}
        updated={() => Math.max(props.visits.get(session.id) ?? 0, session.time.updated ?? session.time.created)}
        workspace={global ? language.t("sidebar.globalChat.title") : getFilename(directory)}
        reveal={global}
        selected={() => params.id === session.id}
        sessionID={session.id}
        directory={directory}
        pinned={layout.pinned.session(session.id)}
        onTogglePin={() => layout.pinned.toggleSession(session.id)}
        onRename={async (title) => {
          await globalSync.sdkForDirectory(directory).session.update({
            sessionID: session.id,
            title,
          })
          setStore(
            "session",
            produce((draft) => {
              const item = draft.find((entry) => entry.id === session.id)
              if (item) item.title = title
            }),
          )
        }}
        onArchive={() => void archiveSession()}
        onDelete={removeSession}
        group={
          layout.taskList.groupBy() === "custom"
            ? {
                items: layout.taskList.groups(),
                current: layout.taskList.groupOf(session.id),
                onMove: (groupID) => layout.taskList.assignGroup(session.id, groupID),
              }
            : undefined
        }
        onClick={() => {
          notification.session.markViewed(session.id)
          requestCloseFramePages()
          const slug = global ? "global-chat" : base64Encode(directory)
          navigate(`/${slug}/session/${session.id}`)
        }}
      />
    )
  }

  const [recentExpanded, setRecentExpanded] = createSignal(true)

  return (
    <section class="shrink-0" data-component="sidebar-recent-tasks" data-global-chat-section>
      <div class="group/recent flex h-8 items-center gap-1 rounded-md px-2">
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          aria-expanded={recentExpanded()}
          aria-label={language.t("sidebar.project.recentSessions")}
          onClick={() => setRecentExpanded((value) => !value)}
        >
          <Icon
            name={recentExpanded() ? "chevron-down" : "chevron-right"}
            size="small"
            class="shrink-0 text-foreground-subtlest"
          />
          <span class="min-w-0 truncate text-ui-caption font-medium text-foreground">
            {language.t("sidebar.project.recentSessions")}
          </span>
        </button>
        <IconButton
          icon="plus-small"
          variant="ghost"
          size="small"
          class="shrink-0 opacity-0 group-hover/recent:opacity-100 focus-visible:opacity-100"
          aria-label={language.t("sidebar.newTask")}
          title={language.t("sidebar.newTask")}
          onClick={() => navigate("/global-chat/session")}
        />
      </div>
      <Show when={recentExpanded()}>
        <div class="relative flex flex-col gap-0.5 pl-3 pt-0.5" data-component="global-chat-task-list">
          <Show when={layout.taskList.groupBy() === "custom"} fallback={<For each={sessions()}>{renderTask}</For>}>
            <For each={customGroups()}>
              {(group) => {
                const isExpanded = () => !collapsed().has(group.id)
                return (
                  <div data-component="global-chat-task-group" data-group-id={group.id}>
                    <TaskBucketHeader
                      label={group.label}
                      count={() => group.sessions.length}
                      expanded={isExpanded}
                      onToggle={() =>
                        setCollapsed((current) => {
                          const next = new Set(current)
                          if (next.has(group.id)) next.delete(group.id)
                          else next.add(group.id)
                          return next
                        })
                      }
                    />
                    <Show when={isExpanded()}>
                      <div class="relative flex flex-col gap-0.5 pl-3">
                        <For each={group.sessions}>{renderTask}</For>
                      </div>
                    </Show>
                  </div>
                )
              }}
            </For>
          </Show>
          <Show when={recent().length > limit()}>
            <button
              type="button"
              class="self-start px-2 py-1 text-ui-caption text-foreground-subtle hover:text-foreground"
              onClick={() => setLimit((value) => value + 10)}
            >
              {language.t("common.loadMore")}
            </button>
          </Show>
        </div>
      </Show>
    </section>
  )
}
