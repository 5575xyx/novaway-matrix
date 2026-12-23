import { useDialog } from "@novaway/ui/context/dialog"
import { Dialog } from "@novaway/ui/dialog"
import { FileIcon } from "@novaway/ui/file-icon"
import { Icon } from "@novaway/ui/icon"
import { Keybind } from "@novaway/ui/keybind"
import { List } from "@novaway/ui/list"
import { base64Encode } from "@novaway/core/util/encode"
import { getDirectory, getFilename } from "@novaway/core/util/path"
import { useNavigate } from "@solidjs/router"
import { createEffect, createMemo, createSignal, Match, onCleanup, Show, Switch } from "solid-js"
import { formatKeybind, useCommand, type CommandOption } from "@/context/command"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { useLayout } from "@/context/layout"
import { useFile } from "@/context/file"
import { useLanguage } from "@/context/language"
import { useSessionLayout } from "@/pages/session/session-layout"
import { createSessionTabs } from "@/pages/session/helpers"
import { sortedRootSessionsFrom } from "@/pages/layout/helpers"
import { displaySessionTitle } from "@/utils/session-title"
import { decode64 } from "@/utils/base64"
import { getRelativeTime } from "@/utils/time"

type EntryType = "command" | "file" | "session"

type Entry = {
  id: string
  type: EntryType
  title: string
  description?: string
  keybind?: string
  category: string
  option?: CommandOption
  path?: string
  directory?: string
  sessionID?: string
  archived?: number
  updated?: number
}

type DialogSelectFileMode = "all" | "files" | "global"

const ENTRY_LIMIT = 5
const COMMAND_ICONS: Record<string, "plus" | "folder" | "settings-gear" | "autopilot" | "terminal"> = {
  "session.new": "plus",
  "project.open": "folder",
  "model.choose": "autopilot",
  "settings.open": "settings-gear",
  "terminal.toggle": "terminal",
}
const COMMON_COMMAND_IDS = [
  "session.new",
  "workspace.new",
  "session.previous",
  "session.next",
  "terminal.toggle",
  "review.toggle",
] as const

const uniqueEntries = (items: Entry[]) => {
  const seen = new Set<string>()
  const out: Entry[] = []
  for (const item of items) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    out.push(item)
  }
  return out
}

const createCommandEntry = (option: CommandOption, category: string): Entry => ({
  id: "command:" + option.id,
  type: "command",
  title: option.title,
  description: option.description,
  keybind: option.keybind,
  category,
  option,
})

const createFileEntry = (path: string, category: string): Entry => ({
  id: "file:" + path,
  type: "file",
  title: path,
  category,
  path,
})

const createSessionEntry = (
  input: {
    directory: string
    id: string
    title: string
    description: string
    archived?: number
    updated?: number
  },
  category: string,
): Entry => ({
  id: `session:${input.directory}:${input.id}`,
  type: "session",
  title: input.title,
  description: input.description,
  category,
  directory: input.directory,
  sessionID: input.id,
  archived: input.archived,
  updated: input.updated,
})

function createCommandEntries(props: {
  global: () => boolean
  filesOnly: () => boolean
  command: ReturnType<typeof useCommand>
  language: ReturnType<typeof useLanguage>
}) {
  const allowed = createMemo(() => {
    if (props.filesOnly()) return []
    return props.command.options.filter(
      (option) =>
        !option.disabled && !option.hidden && !option.id.startsWith("suggested.") && option.id !== "file.open",
    )
  })

  const list = createMemo(() => {
    const category = props.language.t("palette.group.commands")
    return allowed().map((option) => createCommandEntry(option, category))
  })

  const picks = createMemo(() => {
    const all = allowed()
    const ids = props.global() ? ["session.new", "project.open", "model.choose", "settings.open"] : COMMON_COMMAND_IDS
    const order = new Map<string, number>(ids.map((id, index) => [id, index]))
    const picked = all.filter((option) => order.has(option.id))
    const base = picked.length ? picked : all.slice(0, ENTRY_LIMIT)
    const sorted = picked.length ? [...base].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)) : base
    const category = props.language.t("palette.group.commands")
    return sorted.map((option) => createCommandEntry(option, category))
  })

  return { allowed, list, picks }
}

function createFileEntries(props: {
  file: ReturnType<typeof useFile>
  tabs: () => ReturnType<ReturnType<typeof useLayout>["tabs"]>
  language: ReturnType<typeof useLanguage>
}) {
  const tabState = createSessionTabs({
    tabs: props.tabs,
    pathFromTab: props.file.pathFromTab,
    normalizeTab: (tab) => (tab.startsWith("file://") ? props.file.tab(tab) : tab),
  })
  const recent = createMemo(() => {
    const all = tabState.openedTabs()
    const active = tabState.activeFileTab()
    const order = active ? [active, ...all.filter((item) => item !== active)] : all
    const seen = new Set<string>()
    const category = props.language.t("palette.group.files")
    const items: Entry[] = []

    for (const item of order) {
      const path = props.file.pathFromTab(item)
      if (!path) continue
      if (seen.has(path)) continue
      seen.add(path)
      items.push(createFileEntry(path, category))
    }

    // 已经关掉、但最近打开过的文件：File › Open Recent 的那一份。
    for (const path of props.file.recent()) {
      if (items.length >= ENTRY_LIMIT * 2) break
      if (seen.has(path)) continue
      seen.add(path)
      items.push(createFileEntry(path, category))
    }

    return items.slice(0, ENTRY_LIMIT * 2)
  })

  const root = createMemo(() => {
    const category = props.language.t("palette.group.files")
    const nodes = props.file.tree.children("")
    const paths = nodes
      .filter((node) => node.type === "file")
      .map((node) => node.path)
      .sort((a, b) => a.localeCompare(b))
    return paths.slice(0, ENTRY_LIMIT).map((path) => createFileEntry(path, category))
  })

  return { recent, root }
}

export function DialogSelectFile(props: { mode?: DialogSelectFileMode; onOpenFile?: (path: string) => void }) {
  const command = useCommand()
  const language = useLanguage()
  const layout = useLayout()
  const file = useFile()
  const dialog = useDialog()
  const navigate = useNavigate()
  const globalSDK = useGlobalSDK()
  const globalSync = useGlobalSync()
  const { params, tabs, view } = useSessionLayout()
  const global = () => props.mode === "global"
  const filesOnly = () => props.mode === "files"
  const state = { cleanup: undefined as (() => void) | void, committed: false }
  const [grouped, setGrouped] = createSignal(false)
  const commandEntries = createCommandEntries({ global, filesOnly, command, language })
  const fileEntries = createMemo(() => (global() ? undefined : createFileEntries({ file, tabs, language })))
  const recentTasks = createMemo(() => {
    if (!global()) return []
    const store = globalSync.child("global-chat", { bootstrap: false })[0]
    const sessions = sortedRootSessionsFrom(
      [{ globalChat: true, session: store.session }],
      Date.now(),
      layout.pinned.sessions(),
      layout.taskList.sortBy(),
    )
    const category = language.t("sidebar.project.recentSessions")
    return sessions.map((session) =>
      createSessionEntry(
        {
          directory: "global-chat",
          id: session.id,
          title: displaySessionTitle(session.title, language.t("workspace.header.untitled")),
          description: "",
          updated: session.time.updated,
        },
        category,
      ),
    )
  })

  const projectDirectory = createMemo(() => (global() ? "" : (decode64(params.dir) ?? "")))
  const project = createMemo(() => {
    const directory = projectDirectory()
    if (!directory) return
    return layout.projects.list().find((p) => p.worktree === directory || p.sandboxes?.includes(directory))
  })
  const workspaces = createMemo(() => {
    const directory = projectDirectory()
    const current = project()
    if (!current) return directory ? [directory] : []

    const dirs = [current.worktree, ...(current.sandboxes ?? [])]
    if (directory && !dirs.includes(directory)) return [...dirs, directory]
    return dirs
  })
  const homedir = createMemo(() => globalSync.data.path.home)
  const label = (directory: string) => {
    const current = project()
    const kind =
      current && directory === current.worktree
        ? language.t("workspace.type.local")
        : language.t("workspace.type.sandbox")
    const [store] = globalSync.child(directory, { bootstrap: false })
    const home = homedir()
    const path = home ? directory.replace(home, "~") : directory
    const name = store.vcs?.branch ?? getFilename(directory)
    return `${kind} : ${name || path}`
  }

  const [term, setTerm] = createSignal("")
  const [attempt, retry] = createSignal(0)
  const [paths, setPaths] = createSignal<string[]>([])
  const [matches, setMatches] = createSignal<Entry[]>([])
  const [failed, setFailed] = createSignal<string[]>([])
  const [fileError, setFileError] = createSignal(false)
  const [finding, setFinding] = createSignal(false)
  const [remaining, setRemaining] = createSignal(0)
  const searching = () => finding() || remaining() > 0
  const includeSessions = createMemo(() => !!term() && !filesOnly() && !global())

  createEffect(() => {
    const query = global() ? "" : term()
    attempt()
    setPaths([])
    setFileError(false)
    setFinding(!!query)
    if (!query) return
    const controller = new AbortController()
    const { signal } = controller
    onCleanup(() => controller.abort())
    void file
      .searchPaletteFiles(query, signal)
      .then(
        (files) => {
          if (!signal.aborted) setPaths(files)
        },
        () => {
          if (!signal.aborted) setFileError(true)
        },
      )
      .finally(() => {
        if (!signal.aborted) setFinding(false)
      })
  })

  createEffect(() => {
    attempt()
    const dirs = includeSessions() ? [...new Set(workspaces())] : []
    setFailed([])
    setMatches([])
    setRemaining(dirs.length)
    if (!dirs.length) return
    const controller = new AbortController()
    const { signal } = controller
    onCleanup(() => controller.abort())
    for (const directory of dirs) {
      void globalSDK.client.session
        .list({ directory, roots: true }, { signal, throwOnError: true })
        .then(({ data }) => {
          if (signal.aborted) return
          const category = language.t("command.category.session")
          const description = label(directory)
          const rows = data
            .filter((session) => session?.id)
            .map((session) =>
              createSessionEntry(
                {
                  id: session.id,
                  title: session.title ?? language.t("command.session.new"),
                  description,
                  directory,
                  archived: session.time?.archived,
                  updated: session.time?.updated,
                },
                category,
              ),
            )
          setMatches((prev) => uniqueEntries([...prev, ...rows]))
        })
        .catch(() => {
          if (!signal.aborted) setFailed((prev) => [...prev, directory])
        })
        .finally(() => {
          if (!signal.aborted) setRemaining((value) => value - 1)
        })
    }
  })

  const items = async (text: string) => {
    const query = text.trim()
    const files = fileEntries()
    setGrouped(!files || query.length > 0)
    if (!files) {
      if (query) return [...commandEntries.list(), ...recentTasks()]
      return [...commandEntries.picks(), ...recentTasks().slice(0, ENTRY_LIMIT)]
    }

    if (!query && filesOnly()) {
      const loaded = file.tree.state("")?.loaded
      const pending = loaded ? Promise.resolve() : file.tree.list("")
      const next = uniqueEntries([...files.recent(), ...files.root()])

      if (loaded || next.length > 0) {
        void pending
        return next
      }

      await pending
      return uniqueEntries([...files.recent(), ...files.root()])
    }

    if (!query) return [...commandEntries.picks(), ...files.recent()]

    const category = language.t("palette.group.files")
    const entries = paths().map((path) => createFileEntry(path, category))
    return filesOnly() ? entries : [...commandEntries.list(), ...matches(), ...entries]
  }

  const handleMove = (item: Entry | undefined) => {
    state.cleanup?.()
    if (!item) return
    if (item.type !== "command") return
    state.cleanup = item.option?.onHighlight?.()
  }

  const open = (path: string) => {
    const value = file.tab(path)
    void tabs().open(value)
    void file.load(path)
    if (!view().reviewPanel.opened()) view().reviewPanel.open()
    props.onOpenFile?.(path)
    tabs().setActive(value)
    // 与 openPaths（拖拽/系统/原生选择器）对齐：选完文件直接把右栏切到 preview 宿主并展开，
    // 否则文件标签虽在标签条里，内容区仍是空态，要再点一次标签才看得到。
    layout.sidePane.add("preview")
  }

  const handleSelect = (item: Entry | undefined) => {
    if (!item) return
    state.committed = true
    state.cleanup = undefined
    dialog.close()

    if (item.type === "command") {
      item.option?.onSelect?.("palette")
      return
    }

    if (item.type === "session") {
      if (!item.directory || !item.sessionID) return
      const slug = item.directory === "global-chat" ? item.directory : base64Encode(item.directory)
      navigate(`/${slug}/session/${item.sessionID}`)
      return
    }

    if (!item.path) return
    open(item.path)
  }

  onCleanup(() => {
    if (state.committed) return
    state.cleanup?.()
  })

  return (
    <Dialog class="file-palette pt-3 pb-0 !max-h-[480px]" transition>
      <Show when={term() && (searching() || fileError() || failed().length)}>
        <div
          role="status"
          data-slot="palette-status"
          class="flex flex-wrap items-center gap-2 px-4 pb-2 text-12-regular text-foreground-subtle"
        >
          <Show when={searching()}>{language.t("common.loading")}</Show>
          <Show when={fileError()}>{language.t("palette.fileError")}</Show>
          <Show when={failed().length}>
            <span title={failed().join("\n")}>
              {language.t("palette.sessionError")} ({failed().length})
            </span>
          </Show>
          <Show when={fileError() || failed().length}>
            <button
              type="button"
              class="rounded-md px-2 py-1 text-foreground hover:bg-surface-base-hover"
              onClick={() => retry((value) => value + 1)}
            >
              {language.t("run.action.retry")}
            </button>
          </Show>
        </div>
      </Show>
      <List
        onFilter={(value) => setTerm(value.trim())}
        preserveSelection
        search={{
          placeholder: global()
            ? language.t("palette.search.global")
            : filesOnly()
              ? language.t("session.header.searchFiles")
              : language.t("palette.search.placeholder"),
          autofocus: true,
          hideIcon: false,
        }}
        emptyMessage={searching() ? language.t("common.loading") : language.t("palette.empty")}
        loadingMessage={language.t("common.loading")}
        items={items}
        key={(item) => item.id}
        filterKeys={["title", "description", "category"]}
        groupBy={grouped() ? (item) => item.category : () => ""}
        onMove={handleMove}
        onSelect={handleSelect}
      >
        {(item) => (
          <Switch
            fallback={
              <div class="w-full flex items-center justify-between rounded-md pl-1">
                <div class="flex items-center gap-x-3 grow min-w-0">
                  <FileIcon node={{ path: item.path ?? "", type: "file" }} class="shrink-0 size-4" />
                  <div class="flex min-w-0 items-center text-14-regular">
                    <span class="text-foreground-subtle whitespace-nowrap overflow-hidden overflow-ellipsis truncate min-w-0">
                      {getDirectory(item.path ?? "")}
                    </span>
                    <span class="text-foreground truncate shrink-[0.25]" title={item.path}>
                      {getFilename(item.path ?? "")}
                    </span>
                  </div>
                </div>
              </div>
            }
          >
            <Match when={item.type === "command"}>
              <div class="w-full flex items-center justify-between gap-4">
                <div class="flex items-center gap-2 min-w-0">
                  <Icon
                    name={COMMAND_ICONS[item.option?.id ?? ""] ?? "keyboard"}
                    size="small"
                    class="shrink-0 text-foreground-subtle"
                  />
                  <span class="text-14-regular text-foreground truncate shrink-[0.25]" title={item.title}>
                    {item.title}
                  </span>
                  <Show when={item.description}>
                    <span class="text-14-regular text-foreground-subtle truncate">{item.description}</span>
                  </Show>
                </div>
                <Show when={item.keybind}>
                  <Keybind class="shrink-0 rounded-[4px]">{formatKeybind(item.keybind ?? "", language.t)}</Keybind>
                </Show>
              </div>
            </Match>
            <Match when={item.type === "session"}>
              <div class="w-full flex items-center justify-between rounded-md pl-1">
                <div class="flex items-center gap-x-3 grow min-w-0">
                  <Icon name="bubble-5" size="small" class="shrink-0 text-foreground-subtlest" />
                  <div class="flex items-center gap-2 min-w-0">
                    <span
                      class="text-14-regular text-foreground truncate"
                      classList={{ "opacity-70": !!item.archived }}
                    >
                      {item.title}
                    </span>
                    <Show when={item.description}>
                      <span
                        class="text-14-regular text-foreground-subtle truncate"
                        classList={{ "opacity-70": !!item.archived }}
                      >
                        {item.description}
                      </span>
                    </Show>
                  </div>
                </div>
                <Show when={item.updated}>
                  <span class="text-12-regular text-foreground-subtle whitespace-nowrap ml-2">
                    {getRelativeTime(new Date(item.updated!).toISOString(), language.t)}
                  </span>
                </Show>
              </div>
            </Match>
          </Switch>
        )}
      </List>
    </Dialog>
  )
}
