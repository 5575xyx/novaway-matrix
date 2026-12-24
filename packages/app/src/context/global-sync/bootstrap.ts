import type {
  Config,
  NovawayClient,
  Path,
  PermissionRequest,
  Project,
  ProviderAuthResponse,
  ProviderListResponse,
  QuestionRequest,
  Session,
  Todo,
} from "@novaway/sdk/v2/client"
import { showToast } from "@novaway/ui/toast"
import { getFilename } from "@novaway/core/util/path"
import { isTransientError, retry } from "@novaway/core/util/retry"
import { batch } from "solid-js"
import { reconcile, type SetStoreFunction, type Store } from "solid-js/store"
import type { State, VcsCache } from "./types"
import { captureSessionStatusSnapshot } from "./session-status-snapshot"
import { cmp, normalizeAgentList, normalizeProviderList, projectProviderOverride } from "./utils"
import { formatServerError } from "@/utils/server-errors"
import { QueryClient, queryOptions } from "@tanstack/solid-query"
import { loadLspQuery, loadMcpQuery } from "../global-sync"

type GlobalStore = {
  ready: boolean
  path: Path
  project: Project[]
  session_todo: {
    [sessionID: string]: Todo[]
  }
  provider: ProviderListResponse
  provider_auth: ProviderAuthResponse
  config: Config
  reload: undefined | "pending" | "complete"
}

function errors(list: PromiseSettledResult<unknown>[]) {
  return list.filter((item): item is PromiseRejectedResult => item.status === "rejected").map((item) => item.reason)
}

const requestDeadline = (ms = 15_000) => ({ signal: AbortSignal.timeout(ms) })

function runAll(list: Array<() => Promise<unknown>>) {
  return Promise.allSettled(list.map((item) => item()))
}

function showErrors(input: {
  errors: unknown[]
  title: string
  translate: (key: string, vars?: Record<string, string | number>) => string
  formatMoreCount: (count: number) => string
}) {
  if (input.errors.length === 0) return
  const message = formatServerError(input.errors[0], input.translate)
  const more = input.errors.length > 1 ? input.formatMoreCount(input.errors.length - 1) : ""
  showToast({
    variant: "error",
    title: input.title,
    description: message + more,
  })
}

export const loadGlobalConfigQuery = (sdk: NovawayClient) =>
  queryOptions({
    queryKey: ["config"],
    queryFn: () => retry(() => sdk.global.config.get(requestDeadline()).then((x) => x.data!)),
  })

export const loadProjectsQuery = (sdk: NovawayClient) =>
  queryOptions({
    queryKey: ["project"],
    queryFn: () =>
      retry(() =>
        sdk.project.list(undefined, requestDeadline()).then((x) => {
          return (x.data ?? [])
            .filter((p) => !!p?.id)
            .filter((p) => !!p.worktree && !p.worktree.includes("NovaWay-test"))
            .slice()
            .sort((a, b) => cmp(a.id, b.id))
        }),
      ),
  })

export async function bootstrapGlobal(input: {
  globalSDK: NovawayClient
  setGlobalStore: SetStoreFunction<GlobalStore>
  queryClient: QueryClient
}) {
  const critical = {
    全局配置: () => input.queryClient.fetchQuery(loadGlobalConfigQuery(input.globalSDK)),
    路径: () => input.queryClient.fetchQuery(loadPathQuery(null, input.globalSDK)),
    项目列表: () =>
      input.queryClient
        .fetchQuery(loadProjectsQuery(input.globalSDK))
        // 按 id 复用已有对象：整体替换数组会让侧栏的项目分组连同任务列表全部重建
        // （每次设置自动保存都会触发一次 bootstrap，表现为任务列表持续闪烁）。
        .then((data) => input.setGlobalStore("project", reconcile(data, { key: "id" }))),
  }
  const results = await runAll(Object.values(critical))
  return Object.keys(critical).filter((_, index) => results[index].status === "rejected")
}

function groupBySession<T extends { id: string; sessionID: string }>(input: T[]) {
  return input.reduce<Record<string, T[]>>((acc, item) => {
    if (!item?.id || !item.sessionID) return acc
    const list = acc[item.sessionID]
    if (list) list.push(item)
    if (!list) acc[item.sessionID] = [item]
    return acc
  }, {})
}

function projectID(directory: string, projects: Project[]) {
  return projects.find((project) => project.worktree === directory || project.sandboxes?.includes(directory))?.id
}

function mergeSession(setStore: SetStoreFunction<State>, session: Session) {
  setStore("session", (list) => {
    const next = list.slice()
    const idx = next.findIndex((item) => item.id >= session.id)
    if (idx === -1) return [...next, session]
    if (next[idx]?.id === session.id) {
      next[idx] = session
      return next
    }
    next.splice(idx, 0, session)
    return next
  })
}

function warmSessions(input: {
  ids: string[]
  store: Store<State>
  setStore: SetStoreFunction<State>
  sdk: NovawayClient
}) {
  const known = new Set(input.store.session.map((item) => item.id))
  const ids = [...new Set(input.ids)].filter((id) => !!id && !known.has(id))
  if (ids.length === 0) return Promise.resolve()
  return ids.reduce<Promise<void>>(
    (previous, sessionID) =>
      previous.then(async () => {
        const session = (await retry(() => input.sdk.session.get({ sessionID }))).data
        if (session?.id) mergeSession(input.setStore, session)
      }),
    Promise.resolve(),
  )
}

export async function loadSessionActivity(input: {
  sdk: NovawayClient
  store: Store<State>
  setStore: SetStoreFunction<State>
}) {
  const guard = captureSessionStatusSnapshot(input.setStore)
  try {
    const status = await retry(() =>
      input.sdk.session.status(undefined, { signal: AbortSignal.timeout(15_000) }).then((x) => x.data ?? {}),
    )
    input.setStore("session_status", reconcile(guard.merge(input.store.session_status, status)))
  } finally {
    guard.dispose()
  }
  const permissions = await retry(() => input.sdk.permission.list().then((x) => x.data ?? []))
  const grouped = groupBySession(permissions.filter((p): p is PermissionRequest => !!p?.id && !!p.sessionID))
  batch(() => {
    for (const id of Object.keys(input.store.permission)) {
      if (!grouped[id]) input.setStore("permission", id, [])
    }
    for (const [id, items] of Object.entries(grouped)) {
      input.setStore(
        "permission",
        id,
        reconcile(
          items.sort((a, b) => cmp(a.id, b.id)),
          { key: "id" },
        ),
      )
    }
  })
  await warmSessions({ ...input, ids: Object.keys(grouped) })
}

export const loadPluginContributionsQuery = (directory: string, sdk: NovawayClient) =>
  queryOptions({
    queryKey: [directory, "plugin-contributions"],
    queryFn: () => retry(() => sdk.plugin.contributions().then((x) => x.data ?? [])),
  })

function interruptedRequest(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined
  return !!cause && typeof cause === "object" && "status" in cause && cause.status === 499
}

const retryRead = (error: unknown) => interruptedRequest(error) || isTransientError(error)

export function loadOptionalCommands(sdk: NovawayClient) {
  const list = async () => {
    const response = await sdk.command.list(undefined, requestDeadline())
    if (!Array.isArray(response.data)) throw new Error("Missing workspace command list")
    return response.data.filter((command) => typeof command?.name === "string" && command.name.length > 0)
  }
  return retry(list, {
    attempts: 2,
    retryIf: retryRead,
  }).catch((error: unknown) => {
    console.warn("Failed to load workspace slash commands", error)
    return undefined
  })
}

export const loadProvidersQuery = (directory: string | null, sdk: NovawayClient) =>
  queryOptions({
    queryKey: [directory, "providers"],
    queryFn: () =>
      retry(() => sdk.provider.list(undefined, requestDeadline(45_000)).then((x) => normalizeProviderList(x.data!)), {
        retryIf: retryRead,
      }),
  })

export const loadAgentsQuery = (directory: string | null, sdk: NovawayClient) =>
  queryOptions({
    queryKey: [directory, "agents"],
    queryFn: () => retry(() => sdk.app.agents(undefined, requestDeadline()).then((x) => normalizeAgentList(x.data))),
  })

export const loadPathQuery = (directory: string | null, sdk: NovawayClient) =>
  queryOptions<Path>({
    queryKey: [directory, "path"],
    queryFn: () => retry(() => sdk.path.get(undefined, requestDeadline()).then((x) => x.data!)),
  })

export async function bootstrapDirectory(input: {
  directory: string
  retryOnly?: string[]
  sdk: NovawayClient
  store: Store<State>
  setStore: SetStoreFunction<State>
  vcsCache: VcsCache
  loadSessions: (directory: string) => Promise<void>
  loadActivity: (directory: string) => Promise<void>
  background: (task: () => Promise<unknown>, priority: number) => Promise<unknown>
  translate: (key: string, vars?: Record<string, string | number>) => string
  global: {
    config: Config
    loadConfig: () => Promise<Config>
    project: Project[]
  }
  queryClient: QueryClient
}) {
  const loading = input.store.status !== "complete"
  const seededProject = projectID(input.directory, input.global.project)
  if (seededProject) input.setStore("project", seededProject)
  if (Object.keys(input.store.config).length === 0 && Object.keys(input.global.config).length > 0) {
    input.setStore("config", reconcile(input.global.config, { merge: false }))
  }
  if (loading) input.setStore("status", "partial")

  return (async () => {
    // 会话列表是首页首屏数据，必须在任何后台资源之前启动。即使后续的
    // agents/MCP/LSP/插件请求很慢，左侧会话仍应先进入 child store。
    const shouldLoad = (name: string) => !input.retryOnly || input.retryOnly.includes(name)
    const sessionLoad = Promise.resolve().then(() =>
      shouldLoad("会话列表") ? input.loadSessions(input.directory) : undefined,
    )

    let configStep = "工作区配置"
    const slow = {
      智能体: () =>
        input.queryClient
          .ensureQueryData(loadAgentsQuery(input.directory, input.sdk))
          .then((data) => input.setStore("agent", data)),
      插件: () =>
        input.queryClient
          .ensureQueryData(loadPluginContributionsQuery(input.directory, input.sdk))
          .then((data) => input.setStore("plugin_contributions", data)),
      工作区配置: async () => {
        const result = await retry(() => input.sdk.config.get(), { retryIf: retryRead })
        const config = result.data ?? {}
        input.setStore("config", reconcile(config, { merge: false }))
        // The global config may still be loading when the workspace first opens.
        const global = await input.global.loadConfig().catch(() => input.global.config)
        if (!projectProviderOverride(config, global)) {
          if (input.store.provider_project) input.setStore("provider_project", undefined)
          return
        }
        configStep = "项目模型目录"
        const data = await input.queryClient.fetchQuery(loadProvidersQuery(input.directory, input.sdk))
        input.setStore("provider_project", data)
      },
      会话状态与权限: () => input.loadActivity(input.directory),
      ...(seededProject
        ? {}
        : {
            项目信息: () => retry(() => input.sdk.project.current()).then((x) => input.setStore("project", x.data!.id)),
          }),
      工作区路径: () =>
        input.queryClient.ensureQueryData(loadPathQuery(input.directory, input.sdk)).then((data) => {
          const next = projectID(data.directory ?? input.directory, input.global.project)
          if (next) input.setStore("project", next)
        }),
      版本控制: () =>
        retry(() =>
          input.sdk.vcs.get().then((x) => {
            const next = x.data ?? input.store.vcs
            input.setStore("vcs", next)
            if (next) input.vcsCache.setStore("value", next)
          }),
        ),
      待确认问题: () =>
        retry(() =>
          input.sdk.question.list().then((x) => {
            const ids = (x.data ?? []).map((question) => question?.sessionID).filter((id): id is string => !!id)
            const grouped = groupBySession((x.data ?? []).filter((q): q is QuestionRequest => !!q?.id && !!q.sessionID))
            return warmSessions({ ids, store: input.store, setStore: input.setStore, sdk: input.sdk }).then(() =>
              batch(() => {
                for (const sessionID of Object.keys(input.store.question)) {
                  if (grouped[sessionID]) continue
                  input.setStore("question", sessionID, [])
                }
                for (const [sessionID, questions] of Object.entries(grouped)) {
                  input.setStore(
                    "question",
                    sessionID,
                    reconcile(
                      questions.filter((q) => !!q?.id).sort((a, b) => cmp(a.id, b.id)),
                      { key: "id" },
                    ),
                  )
                }
              }),
            )
          }),
        ),
      "MCP 服务": () => input.queryClient.fetchQuery(loadMcpQuery(input.directory, input.sdk)),
      语言服务: () => input.queryClient.fetchQuery(loadLspQuery(input.directory, input.sdk)),
    }

    const tasks = Object.entries(slow).filter(
      ([name]) => shouldLoad(name) || (name === "工作区配置" && shouldLoad("项目模型目录")),
    )
    const [slowResults, sessionResult] = await Promise.all([
      runAll(
        tasks.map(
          ([, task]) =>
            () =>
              input.background(task, 0),
        ),
      ),
      sessionLoad.then<PromiseSettledResult<unknown>, PromiseSettledResult<unknown>>(
        () => ({ status: "fulfilled", value: undefined }),
        (reason) => ({ status: "rejected", reason }),
      ),
    ])
    const slowErrs = errors([...slowResults, sessionResult])
    if (slowErrs.length > 0) {
      console.error("Failed to finish bootstrap instance", slowErrs[0])

      const project = getFilename(input.directory)
      showToast({
        variant: "error",
        title: input.translate("toast.project.reloadFailed.title", { project }),
        description: interruptedRequest(slowErrs[0])
          ? "加载请求被中断（499），自动重试后仍未完成。可点击左上角重新加载。"
          : formatServerError(slowErrs[0], input.translate),
      })
    }

    if (loading) input.setStore("status", "complete")
    const failed = tasks.flatMap(([name], index) => {
      if (slowResults[index].status !== "rejected") return []
      return [name === "工作区配置" ? configStep : name]
    })
    if (input.store.sessionList === "error" || sessionResult.status === "rejected") failed.unshift("会话列表")
    return failed
  })()
}
