import type {
  Agent,
  BackgroundJobInfo,
  Command,
  Config,
  LspStatus,
  McpStatus,
  Message,
  Part,
  Path,
  PermissionRequest,
  PluginContributionsResponse,
  ProviderListResponse,
  QuestionRequest,
  Session,
  SessionStatus,
  SnapshotFileDiff,
  Todo,
  VcsInfo,
} from "@novaway/sdk/v2/client"
import type { Accessor } from "solid-js"
import type { SetStoreFunction, Store } from "solid-js/store"

export type ProjectMeta = {
  name?: string
  icon?: {
    override?: string
    color?: string
  }
  commands?: {
    start?: string
  }
}

export type State = {
  status: "loading" | "partial" | "complete"
  agent: Agent[]
  command: Command[]
  project: string
  projectMeta: ProjectMeta | undefined
  icon: string | undefined
  provider_ready: boolean
  provider: ProviderListResponse
  /** 项目配置自己改过供应商时，目录级列表；没有覆盖就沿用全局目录。 */
  provider_project?: ProviderListResponse
  /** 当前目录由 Runtime Host 返回的可见插件贡献；UI 插槽只消费这一份快照。 */
  plugin_contributions: PluginContributionsResponse
  config: Config
  path: Path
  sessionList: "idle" | "loading" | "ready" | "error"
  sessionListAvailable: boolean
  session: Session[]
  sessionTotal: number
  session_status: {
    [sessionID: string]: SessionStatus
  }
  session_working(id: string): boolean
  session_diff: {
    [sessionID: string]: SnapshotFileDiff[]
  }
  todo: {
    [sessionID: string]: Todo[]
  }
  permission: {
    [sessionID: string]: PermissionRequest[]
  }
  question: {
    [sessionID: string]: QuestionRequest[]
  }
  mcp_ready: boolean
  mcp: {
    [name: string]: McpStatus
  }
  lsp_ready: boolean
  lsp: LspStatus[]
  vcs: VcsInfo | undefined
  limit: number
  message: {
    [sessionID: string]: Message[]
  }
  backgroundJob: {
    [sessionID: string]: BackgroundJobInfo[]
  }
  part: {
    [messageID: string]: Part[]
  }
  /** Live text deltas are kept separate from the full part array to limit reactive invalidation. */
  part_text_accum_delta: Record<string, string>
  part_text_accum_chunks: Record<string, { baseText: string; chunks: string[]; length: number }>
}

export type VcsCache = {
  store: Store<{ value: VcsInfo | undefined }>
  setStore: SetStoreFunction<{ value: VcsInfo | undefined }>
  ready: Accessor<boolean>
}

export type MetaCache = {
  store: Store<{ value: ProjectMeta | undefined }>
  setStore: SetStoreFunction<{ value: ProjectMeta | undefined }>
  ready: Accessor<boolean>
}

export type IconCache = {
  store: Store<{ value: string | undefined }>
  setStore: SetStoreFunction<{ value: string | undefined }>
  ready: Accessor<boolean>
}

export type ChildOptions = {
  bootstrap?: boolean
}

export type DirState = {
  lastAccessAt: number
}

export type EvictPlan = {
  stores: string[]
  state: Map<string, DirState>
  pins: Set<string>
  max: number
  ttl: number
  now: number
}

export type DisposeCheck = {
  directory: string
  hasStore: boolean
  pinned: boolean
  booting: boolean
  loadingSessions: boolean
}

export type RootLoadArgs = {
  directory: string
  limit: number
  list: (query: { directory: string; roots: true; limit?: number }) => Promise<{ data?: Session[] }>
}

export type RootLoadResult = {
  data?: Session[]
  limit: number
  limited: boolean
}

export const MAX_DIR_STORES = 30
export const DIR_IDLE_TTL_MS = 20 * 60 * 1000
export const SESSION_RECENT_WINDOW = 4 * 60 * 60 * 1000
export const SESSION_RECENT_LIMIT = 50
// 每个目录在 store 里保留的根会话上限，也是侧栏「全部」列表的可见窗口。
// 曾经只有 5(+最近 4 小时的 50 条)，隔夜的任务全被裁掉、计数也对不上 —— 会话
// 记录本身很小（消息/部件缓存另由 SESSION_CACHE_LIMIT 管），放大到 200 换取
// 侧栏与计数的真实性。
export const SESSION_LIST_LIMIT = 200
