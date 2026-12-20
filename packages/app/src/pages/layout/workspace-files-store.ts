import { batch, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { useQueryClient } from "@tanstack/solid-query"
import { loadPathQuery } from "@/context/global-sync/bootstrap"
import type { GitSnapshotResponses } from "@novaway/sdk/v2"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { gitSnapshotKey, readGitSnapshot } from "@/pages/session/git-snapshot-cache"
import { createAdaptivePoll } from "@/utils/adaptive-poll"

export type WorkspaceEntry = { path: string; name: string; type: "file" | "dir"; ignored?: boolean }
export type ChangeKind = "add" | "del" | "mix"

/** Watchers can report either absolute paths or paths relative to the workspace. */
export function workspaceWatchPath(root: string, file: string) {
  const path = file.replaceAll("\\", "/").replace(/\/+$/, "")
  const base = root.replaceAll("\\", "/").replace(/\/+$/, "")
  if (!file || /(^|\/)\.\.(\/|$)/.test(path)) return undefined
  if (!path.startsWith("/") && !/^[a-z]:/i.test(path)) return path.replace(/^\.\//, "")
  const windows = /^[a-z]:/i.test(base) || base.startsWith("//")
  const comparablePath = windows ? path.toLowerCase() : path
  const comparableBase = windows ? base.toLowerCase() : base
  if (comparablePath === comparableBase) return ""
  if (comparablePath.startsWith(`${comparableBase}/`)) return path.slice(base.length + 1)
}

export function searchEntries(files: string[], directories: string[], ranked?: string[]): WorkspaceEntry[] {
  const entries = new Map<string, WorkspaceEntry>()
  for (const file of files) {
    const path = file.replaceAll("\\", "/")
    entries.set(path, { path, name: path.split("/").pop() ?? path, type: "file" })
  }
  for (const directory of directories) {
    const path = directory.replaceAll("\\", "/")
    entries.set(path, { path, name: path.split("/").pop() ?? path, type: "dir" })
  }
  if (!ranked) return [...entries.values()]
  const ordered: WorkspaceEntry[] = []
  for (const item of ranked) {
    const path = item.includes("\\") ? item.replaceAll("\\", "/") : item
    const entry = entries.get(path)
    if (!entry) continue
    ordered.push(entry)
    entries.delete(path)
  }
  return [...ordered, ...entries.values()]
}

export function indexChangedSearchPaths(changedFiles: readonly string[]) {
  const files = new Set<string>()
  const directories = new Set<string>()
  for (const file of changedFiles) {
    const path = file.replaceAll("\\", "/")
    files.add(path)
    let end = path.lastIndexOf("/")
    while (end !== -1) {
      const parent = path.slice(0, end)
      if (directories.has(parent)) break
      directories.add(parent)
      end = parent.lastIndexOf("/")
    }
  }
  return { files, directories }
}

export function changedSearchEntries(entries: WorkspaceEntry[], changed: ReturnType<typeof indexChangedSearchPaths>) {
  return entries.filter((entry) => {
    const path = entry.path.replaceAll("\\", "/")
    return changed.files.has(path) || (entry.type === "dir" && changed.directories.has(path))
  })
}

export type WorkspaceSnapshot = GitSnapshotResponses[200]

type GitStatus = WorkspaceSnapshot["changes"][number]["status"]
export type DirectoryStatusCounts = Partial<Record<GitStatus, number>>

type WorkspaceChange = Pick<WorkspaceSnapshot["changes"][number], "file" | "status">

// Git snapshot paths start at the worktree, while the file API resolves against the open directory.
export function workspaceChanges<T extends { file: string }>(changes: T[], worktree: string, directory: string) {
  const prefix = worktree && workspaceWatchPath(worktree, directory)
  if (!prefix) return changes
  const windows = /^[a-z]:/i.test(worktree) || worktree.replaceAll("\\", "/").startsWith("//")
  const base = (windows ? prefix.toLowerCase() : prefix) + "/"
  return changes.flatMap((change) => {
    const file = change.file.replaceAll("\\", "/")
    if (!(windows ? file.toLowerCase() : file).startsWith(base)) return []
    const relative = file.slice(base.length)
    if (!relative || relative.split("/").includes("..")) return []
    return [{ ...change, file: relative }]
  })
}

export const sameWorkspaceChanges = (previous: readonly WorkspaceChange[], next: readonly WorkspaceChange[]) =>
  previous === next ||
  (previous.length === next.length &&
    previous.every((change, index) => change.file === next[index].file && change.status === next[index].status))

export function indexDeletedPaths(statuses: ReadonlyMap<string, GitStatus>) {
  const byDirectory = new Map<string, string[]>()
  for (const [path, status] of statuses) {
    if (status !== "deleted") continue
    const file = path.replaceAll("\\", "/")
    const directory = file.slice(0, Math.max(0, file.lastIndexOf("/")))
    const entries = byDirectory.get(directory)
    if (entries) entries.push(file)
    else byDirectory.set(directory, [file])
  }
  return byDirectory
}

const WORKSPACE_ENTRY_CACHE_LIMIT = 4096

export function createWorkspaceEntryCache() {
  const cache = new Map<string, WorkspaceEntry>()
  return (type: WorkspaceEntry["type"], path: string, name: string, ignored = false) => {
    const normalized = path.includes("\\") ? path.replaceAll("\\", "/") : path
    const key = `${type}:${ignored ? 1 : 0}:${normalized}`
    const previous = cache.get(key)
    if (previous?.name === name) return previous
    const entry: WorkspaceEntry = { path: normalized, name, type, ignored }
    cache.delete(key)
    cache.set(key, entry)
    if (cache.size > WORKSPACE_ENTRY_CACHE_LIMIT) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    return entry
  }
}

export function createDirectoryEntryMerger(deletedEntry: (path: string) => WorkspaceEntry) {
  const cache = new WeakMap<WorkspaceEntry[], { paths: readonly string[]; rows: WorkspaceEntry[] }>()
  const empty: readonly string[] = []
  return (entries: WorkspaceEntry[], paths: readonly string[] = empty) => {
    const previous = cache.get(entries)
    if (
      previous &&
      (previous.paths === paths ||
        (previous.paths.length === paths.length && previous.paths.every((path, index) => path === paths[index])))
    ) {
      return previous.rows
    }

    if (paths.length === 0) {
      const rows = [...entries].sort(
        (a, b) => (a.type === b.type ? 0 : a.type === "dir" ? -1 : 1) || a.name.localeCompare(b.name),
      )
      cache.set(entries, { paths, rows })
      return rows
    }

    const current = new Set(entries.map((entry) => entry.path.toLowerCase()))
    const deleted = paths.filter((path) => !current.has(path.toLowerCase())).map(deletedEntry)
    const rows = [...entries, ...deleted].sort((a, b) =>
      a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1,
    )
    cache.set(entries, { paths, rows })
    return rows
  }
}

export function aggregateDirectoryStatuses(changes: { file: string; status: GitStatus }[]) {
  const map = new Map<string, DirectoryStatusCounts>()
  for (const change of changes) {
    const file = (change.file.includes("\\") ? change.file.replaceAll("\\", "/") : change.file).replace(/\/+$/, "")
    for (let separator = file.indexOf("/"); separator >= 0; separator = file.indexOf("/", separator + 1)) {
      const dir = file.slice(0, separator)
      const counts = map.get(dir) ?? {}
      counts[change.status] = (counts[change.status] ?? 0) + 1
      map.set(dir, counts)
    }
  }
  return map
}

const STATUS_PRIORITY: Record<GitStatus, number> = {
  modified: 1,
  renamed: 2,
  unmerged: 3,
  deleted: 4,
  added: 5,
  untracked: 6,
}

const resolveGitStatus = (current: GitStatus | undefined, next: GitStatus): GitStatus =>
  current && STATUS_PRIORITY[current] >= STATUS_PRIORITY[next] ? current : next

const DIRECTORY_STATUS_ORDER: GitStatus[] = ["modified", "renamed", "unmerged", "deleted", "added", "untracked"]
export function directoryStatusLabel(counts: DirectoryStatusCounts, label: (status: GitStatus) => string) {
  return DIRECTORY_STATUS_ORDER.flatMap((status) => {
    const count = counts[status]
    return count ? [`${label(status)} ${count}`] : []
  }).join(", ")
}

const colorForStatus = (status: GitStatus) => ({
  color:
    status === "added" || status === "untracked"
      ? "var(--diff-added)"
      : status === "deleted"
        ? "var(--diff-removed)"
        : "var(--git-modified)",
})

/** 轮询兜底：没有原生 watcher（网页端 / 绑定加载失败）时靠它把新文件带出来。 */
const REFRESH_INTERVAL = 5000
/** watcher 事件通常成串到达（保存一次可能 add+change），合并成一帧再刷。 */
const WATCH_DEBOUNCE_MS = 120
const DIRECTORY_LIMIT = 200
const SEARCH_REQUEST_TIMEOUT_MS = 30_000
type FsFindResult = { data?: Array<{ path: string; type: "file" | "directory" }>; partial?: boolean }
const fsFindInFlight = new Map<string, Promise<FsFindResult>>()

const norm = (value: string) => value.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()

const mergeKind = (a: ChangeKind | undefined, b: ChangeKind): ChangeKind => (!a || a === b ? b : "mix")

/**
 * 工作区文件的两份视图（左侧「变更」列表 / 右侧文件树）共用的数据层：
 * 目录内容、git 快照、watcher 与轮询都收在这里，避免两块面板各自开一套轮询。
 *
 * `active` 决定这一份数据要不要在后台跑轮询：两块面板都是常驻 DOM、靠位移/宽度
 * 过渡来「隐藏」的，所以挂载 ≠ 可见。不可见时继续轮询只会白起 git 子进程和目录
 * 请求（空闲聊天时也在跑），重新可见时再补一次即可。
 */
export function createWorkspaceFiles(
  directory: () => string,
  options?: { active?: () => boolean; prewarmRoot?: boolean; changesOnly?: boolean },
) {
  const globalSync = useGlobalSync()
  const globalSDK = useGlobalSDK()
  const [openDirs, setOpenDirs] = createSignal<Record<string, WorkspaceEntry[]>>({})
  const queryClient = useQueryClient()
  const [changes, setChanges] = createSignal<WorkspaceSnapshot["changes"]>([], { equals: sameWorkspaceChanges })
  const [gitStatusAvailable, setGitStatusAvailable] = createSignal(false)
  const [rootLoaded, setRootLoaded] = createSignal(false)
  const [dirStates, setDirStates] = createSignal<Record<string, "loading" | "error">>({})
  /** 根目录失败：有缓存时只做非阻塞提示，不盖掉整棵树。 */
  const [rootError, setRootError] = createSignal<string>()
  const sdk = () => globalSync.sdkForDirectory(directory())
  const polling = () =>
    (options?.active?.() ?? true) && (typeof document === "undefined" || document.visibilityState === "visible")

  const requestFsFind = async (
    input: { path?: string; query: string; recursive?: "true" | "false"; limit: number },
    signal?: AbortSignal,
  ): Promise<FsFindResult> => {
    const fetchResult = async (signal: AbortSignal) => {
      const url = new URL("/api/fs/find", globalSDK.url)
      url.searchParams.set("directory", directory())
      if (input.path !== undefined) url.searchParams.set("path", input.path)
      url.searchParams.set("query", input.query)
      if (input.recursive !== undefined) url.searchParams.set("recursive", input.recursive)
      url.searchParams.set("limit", String(input.limit))
      const response = await globalSDK.request(url, { signal })
      if (!response.ok) throw new Error(`filesystem search failed (${response.status})`)
      return (await response.json()) as FsFindResult
    }
    // Interactive searches can be aborted without touching shared directory listings.
    if (signal) return fetchResult(signal)
    const key = [globalSDK.url, directory(), input.path ?? "", input.query, input.recursive ?? "", input.limit].join(
      "\u0000",
    )
    const pending = fsFindInFlight.get(key)
    if (pending) return pending

    // Bound the shared request itself, so a stalled fetch cannot keep all future refreshes pinned to it.
    const request = fetchResult(AbortSignal.timeout(SEARCH_REQUEST_TIMEOUT_MS)).finally(() => {
      if (fsFindInFlight.get(key) === request) fsFindInFlight.delete(key)
    })
    fsFindInFlight.set(key, request)
    return request
  }
  let requestGen = 0
  const dirRequestGen = new Map<string, symbol>()

  /**
   * `fresh` 跳过共享缓存的 TTL：watcher 的 `.git/` 事件是「刚刚发生了 git 操作」的
   * 明确信号，这时候必须拿真数据，不能复用几秒前的快照。其余轮询路径走缓存。
   */
  let gitRequest: { generation: number; promise: Promise<void> } | undefined
  let freshGitRefreshPending = false
  const refresh = (fresh = false) => {
    if (!directory()) return
    const gen = requestGen
    if (gitRequest?.generation === gen) {
      if (fresh) freshGitRefreshPending = true
      return gitRequest.promise
    }
    try {
      const root = directory()
      const promise = Promise.all([
        readGitSnapshot({
          key: gitSnapshotKey(globalSDK.url, root),
          load: () => sdk().git.snapshot(),
          maxAgeMs: fresh ? 0 : undefined,
        }),
        queryClient.ensureQueryData(loadPathQuery(root, sdk())),
      ])
        .then(([r, path]) => {
          if (gen !== requestGen) return
          setChanges(workspaceChanges(r.data?.changes ?? [], path.worktree, root))
          setGitStatusAvailable(true)
        })
        .catch(() => {
          // 不是 git 仓库时快照必然失败：变更清单保持为空即可。
          if (gen !== requestGen) return
          setChanges([])
          setGitStatusAvailable(false)
        })
        .finally(() => {
          if (gitRequest?.promise !== promise) return
          gitRequest = undefined
          if (freshGitRefreshPending && gen === requestGen) {
            freshGitRefreshPending = false
            refresh(true)
          }
        })
      gitRequest = { generation: gen, promise }
      return promise
    } catch {
      // A workspace tree must remain usable even if the optional Git client is
      // unavailable during server/client bootstrap.
      if (gen !== requestGen) return
      setChanges([])
      setGitStatusAvailable(false)
    }
  }

  // 轮询每 5s 重拉一次，如果每次都生成新条目对象，`<For>` 会按引用把整列按钮
  // 拆掉重建（下拉刷新时整列闪一下）。这里按路径复用同一份条目，轮询只更新数据、
  // 不换节点。
  const stableEntry = createWorkspaceEntryCache()

  const entriesOf = (data: { path: string; name: string; type: string; ignored?: boolean }[] | undefined) =>
    (data ?? []).map((x) => stableEntry(x.type === "directory" ? "dir" : "file", x.path, x.name, x.ignored === true))

  /** 目录行的加载/失败态：只在首次展开且还没内容时显示，轮询刷新不闪烁。 */
  const setDirState = (dir: string, state: "loading" | "error" | undefined) =>
    setDirStates((prev) => {
      if (state === undefined) {
        if (!(dir in prev)) return prev
        const next = { ...prev }
        delete next[dir]
        return next
      }
      if (prev[dir] === state) return prev
      return { ...prev, [dir]: state }
    })

  // 一次清理整个子树，包括还没返回的请求和加载失败的行。根目录始终保留。
  const pruneDirs = (matches: (path: string) => boolean) => {
    for (const path of dirRequestGen.keys()) {
      if (path && matches(path)) dirRequestGen.delete(path)
    }
    const prune = <T>(prev: Record<string, T>) => {
      const paths = Object.keys(prev).filter((path) => path && matches(path))
      if (!paths.length) return prev
      const next = { ...prev }
      for (const path of paths) delete next[path]
      return next
    }
    batch(() => {
      setDirStates(prune)
      setOpenDirs(prune)
    })
  }

  const syncDir = (dir: string) => {
    if (!directory()) return
    const gen = requestGen
    const dirGen = Symbol()
    dirRequestGen.set(dir, dirGen)
    if (dir && !openDirs()[dir] && dirStates()[dir] !== "error") setDirState(dir, "loading")
    return requestFsFind({ path: dir, query: "", recursive: "false", limit: DIRECTORY_LIMIT })
      .then((r) => {
        if (gen !== requestGen || dirGen !== dirRequestGen.get(dir)) return
        const existing = openDirs()[dir]
        // 单层读取失败时服务端可能返回空的部分结果，保留上次成功读取的目录。
        if (existing && (r.partial || !Array.isArray(r.data))) return
        const rows = r.data ?? []
        // 展开条目超过共享缓存容量时，仍按路径和类型复用当前目录的行。
        let entries = existing?.length === rows.length ? existing : existing?.slice(0, rows.length) ?? []
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i]
          const entry = existing?.[i]
          const path = row.path.includes("\\") ? row.path.replaceAll("\\", "/") : row.path
          const type = row.type === "directory" ? "dir" : "file"
          if (entry?.path === path && entry.type === type) continue
          if (entries === existing) entries = existing.slice()
          entries[i] = stableEntry(type, path, path.slice(path.lastIndexOf("/") + 1))
        }
        batch(() => {
          if (entries !== existing) {
            // 达到返回上限时，缺席的目录可能只是被截断。只从完整列表判断删除。
            if (existing && entries.length < DIRECTORY_LIMIT) {
              const present = new Set(entries.filter((entry) => entry.type === "dir").map((entry) => entry.path))
              const prefix = dir ? dir + "/" : ""
              pruneDirs((path) => {
                if (!path.startsWith(prefix)) return false
                const end = path.indexOf("/", prefix.length)
                return !present.has(end < 0 ? path : path.slice(0, end))
              })
            }
            setOpenDirs((prev) => ({ ...prev, [dir]: entries }))
          }
          if (dir) setDirState(dir, undefined)
          if (dir === "") {
            setRootError(undefined)
            setRootLoaded(true)
          }
        })
      })
      .catch((error: unknown) => {
        if (gen !== requestGen || dirGen !== dirRequestGen.get(dir)) return
        if (dir) setDirState(dir, "error")
        if (dir === "") {
          setRootError(error instanceof Error ? error.message : String(error))
          setRootLoaded(true)
        }
      })
      .finally(() => {
        if (dirRequestGen.get(dir) === dirGen) dirRequestGen.delete(dir)
      })
  }

  let rootRequest: { generation: number; promise: Promise<void> } | undefined
  const ensureRoot = () => {
    const generation = requestGen
    if (rootRequest?.generation === generation) return rootRequest.promise
    if (rootLoaded() && !rootError()) return
    const promise = syncDir("")?.finally(() => {
      if (rootRequest?.promise === promise) rootRequest = undefined
    })
    if (!promise) return
    rootRequest = { generation, promise }
    return promise
  }

  const reloadDirs = () => {
    if (!directory()) return
    if (rootRequest?.generation !== requestGen) syncDir("")
    for (const dir of Object.keys(openDirs())) if (dir) syncDir(dir)
  }

  const loadDir = (dir: string) => {
    // 已经展开过的先原样返回，避免收起/展开时闪一下空白。
    syncDir(dir)
  }

  const toggleDir = (dir: string) => {
    if (openDirs()[dir]) {
      const prefix = dir + "/"
      pruneDirs((path) => path === dir || path.startsWith(prefix))
      return
    }
    loadDir(dir)
  }

  let lastWatchAt = 0

  createEffect(() => {
    // 依赖 directory()：切项目时重建订阅，事件只处理当前项目的。
    const root = directory()
    if (!root) return
    const normalized = norm(root)
    let timer: ReturnType<typeof setTimeout> | undefined

    const dirty = new Set<string>()
    let all = false
    let git = false
    const schedule = (file: string | undefined) => {
      if (!polling()) return
      if (file === ".git" || file?.startsWith(".git/")) git = true
      else if (options?.changesOnly) return
      else if (file === undefined || file === "") all = true
      else if (!all) {
        const loaded = openDirs()
        const parent = file.slice(0, Math.max(0, file.lastIndexOf("/")))
        if (!parent || Object.hasOwn(loaded, parent) || dirRequestGen.has(parent)) dirty.add(parent)
        if (Object.hasOwn(loaded, file) || dirRequestGen.has(file)) dirty.add(file)
        if (!dirty.size) return
      }
      if (timer) return
      timer = setTimeout(() => {
        timer = undefined
        if (polling()) {
          if (git) refresh(true)
          if (all) reloadDirs()
          else {
            const loaded = openDirs()
            for (const dir of dirty) {
              if (dir === "" || Object.hasOwn(loaded, dir)) syncDir(dir)
            }
          }
        }
        dirty.clear()
        all = false
        git = false
      }, WATCH_DEBOUNCE_MS)
    }

    const unsub = globalSDK.event.listen((event) => {
      if (event.details.type !== "file.watcher.updated" || norm(event.name) !== normalized) return
      lastWatchAt = Date.now()
      const file = event.details.properties?.file
      schedule(typeof file === "string" ? workspaceWatchPath(root, file) : undefined)
    })

    onCleanup(() => {
      unsub()
      if (timer) clearTimeout(timer)
    })
  })

  // 目录内容的新鲜度同样不必按固定节拍：有 watcher 事件（刚写过盘）时 5s 一回，
  // 静置 15s 后降到 15s 一拍。面板不可见 / 窗口不可见时完全不跑，
  // 由 createAdaptivePoll 在恢复可见时补一次。
  let loadedFor: string | undefined
  let activeDirectory: string | undefined
  const refreshVisible = () => {
    const value = directory()
    if (!value || value !== activeDirectory) return
    refresh()
    if (options?.changesOnly) {
      loadedFor = value
      return
    }
    if (loadedFor === value) {
      reloadDirs()
      return
    }
    loadedFor = value
    void ensureRoot()
  }
  const poll = createAdaptivePoll(refreshVisible, {
    fast: REFRESH_INTERVAL,
    idle: 15_000,
    active: () => Date.now() - lastWatchAt < 15_000,
    visible: () => !!directory() && polling(),
    immediate: false,
  })
  onCleanup(() => poll.stop())

  let disposed = false
  onCleanup(() => {
    disposed = true
    requestGen++
    freshGitRefreshPending = false
  })
  createEffect(() => {
    // 文件树和变更列表都是常驻 DOM，但绝大多数时间不可见。不要在会话页
    // 初次挂载时就启动 git/fs 请求；等用户真正打开文件视图再加载，避免空闲
    // 状态下两个 createWorkspaceFiles 实例同时抢占主线程和后端资源。
    const value = directory()
    const visible = polling()
    // 目录切换时立即作废旧请求，即使新目录当前不可见，也不能让旧响应污染新树。
    if (value !== activeDirectory) {
      activeDirectory = value
      loadedFor = undefined
      lastWatchAt = 0
      requestGen++
      freshGitRefreshPending = false
      dirRequestGen.clear()
      setOpenDirs({})
      setDirStates({})
      setRootError(undefined)
      setRootLoaded(false)
      setChanges([])
      setGitStatusAvailable(false)
      if (value && !options?.changesOnly && options?.prewarmRoot && !visible) {
        const generation = requestGen
        void globalSync.background.run(() => {
          if (disposed || generation !== requestGen || directory() !== value || rootError()) return
          return ensureRoot()
        }, 2)
      }
    }

    if (!value || !visible || loadedFor === value) return
    refreshVisible()
  })

  const changedFiles = createMemo(() => [
    ...new Set(
      changes().map((change) => (change.file.includes("\\") ? change.file.replaceAll("\\", "/") : change.file)),
    ),
  ])

  const statusByPath = createMemo(() => {
    const map = new Map<string, GitStatus>()
    for (const change of changes()) {
      const file = (change.file.includes("\\") ? change.file.replaceAll("\\", "/") : change.file).replace(/\/+$/, "")
      map.set(file, resolveGitStatus(map.get(file), change.status))
    }
    return map
  })

  const kinds = createMemo(() => {
    const map = new Map<string, ChangeKind>()
    for (const [file, status] of statusByPath()) {
      const kind: ChangeKind =
        status === "added" || status === "untracked" ? "add" : status === "deleted" ? "del" : "mix"
      map.set(file, mergeKind(map.get(file), kind))
      const segments = file.split("/")
      while (segments.length > 1) {
        segments.pop()
        const dir = segments.join("/")
        map.set(dir, mergeKind(map.get(dir), kind))
      }
    }
    return map
  })

  const directoryStatuses = createMemo(() => aggregateDirectoryStatuses(changes()))

  const statusColor = colorForStatus
  const kindColor = (kind: ChangeKind) => ({
    color: kind === "add" ? "var(--diff-added)" : kind === "del" ? "var(--diff-removed)" : "var(--git-modified)",
  })

  const searchFiles = async (query: string, signal: AbortSignal) => {
    const value = query.trim()
    if (!value || signal.aborted) return undefined

    // The find index is optional in the web host and can be unavailable while a
    // workspace is still bootstrapping. Keep search useful by searching the
    // directories already loaded by the tree (plus Git changes) instead of
    // turning a transient index error into a blank/error state.
    const needle = value.toLowerCase()
    const localMatches = (entries: Iterable<WorkspaceEntry>) => {
      const unique = new Map<string, WorkspaceEntry>()
      for (const entry of entries) {
        const key = entry.path.toLowerCase()
        if (unique.has(key)) continue
        if (entry.name.toLowerCase().includes(needle) || key.includes(needle)) unique.set(key, entry)
      }
      return [...unique.values()]
    }
    const localFallback = async () => {
      function* cachedEntries() {
        for (const entries of Object.values(openDirs())) yield* entries
        yield* changedEntries()
      }
      const cached = localMatches(cachedEntries())
      if (cached.length > 0) return cached
      if (signal.aborted) return undefined

      // A failed initial directory request should not make search permanently
      // unusable. Retry the root listing once; this is cheap and covers the
      // common case where the index is unavailable but the filesystem API is up.
      try {
        const root = await sdk().file.list(
          { path: "" },
          { signal: AbortSignal.any([signal, AbortSignal.timeout(SEARCH_REQUEST_TIMEOUT_MS)]) },
        )
        if (signal.aborted || !root.data) return undefined
        return localMatches(entriesOf(root.data))
      } catch {
        return undefined
      }
    }

    try {
      // Use the v2 filesystem route. The legacy /find/file endpoint relies on
      // the global fuzzy index and can block while a large workspace is being
      // scanned; v2 returns one typed result set and carries the workspace
      // directory explicitly.
      const result = await requestFsFind(
        { query: value, limit: 200 },
        AbortSignal.any([signal, AbortSignal.timeout(SEARCH_REQUEST_TIMEOUT_MS)]),
      )
      if (signal.aborted) return undefined
      if (!Array.isArray(result.data)) throw new Error("filesystem search returned an invalid response")
      const entries = result.data.map((entry) => {
        const path = entry.path.includes("\\") ? entry.path.replaceAll("\\", "/") : entry.path
        return stableEntry(entry.type === "directory" ? "dir" : "file", path, path.split("/").pop() ?? path)
      })
      return { entries, partial: result.partial === true }
    } catch {
      if (signal.aborted) return undefined
      const entries = await localFallback()
      return entries ? { entries, partial: true } : undefined
    }
  }

  const changedEntries = createMemo(() =>
    changedFiles()
      .map((file) => stableEntry("file", file, file.split(/[\\/]/).pop() ?? file))
      .sort((a, b) => a.path.localeCompare(b.path)),
  )

  const deletedByDirectory = createMemo(() => indexDeletedPaths(statusByPath()))
  const mergeDirectoryEntries = createDirectoryEntryMerger((path) =>
    stableEntry("file", path, path.split("/").pop() ?? path),
  )
  const emptyEntries: WorkspaceEntry[] = []
  const entriesForDir = (dir: string) =>
    mergeDirectoryEntries(openDirs()[dir] ?? emptyEntries, deletedByDirectory().get(dir))

  return {
    openDirs,
    dirStates,
    dirState: (dir: string) => dirStates()[dir],
    rootError,
    rootLoaded,
    gitStatusAvailable,
    changedFiles,
    changedEntries,
    kinds,
    kindColor,
    statusByPath,
    directoryStatuses,
    directoryStatusLabel,
    statusColor,
    loadDir,
    toggleDir,
    collapseAll: () => pruneDirs(() => true),
    reloadDirs,
    refresh,
    rootEntries: () => entriesForDir(""),
    entriesForDir,
    searchFiles,
  }
}
