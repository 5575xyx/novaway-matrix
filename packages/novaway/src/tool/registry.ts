import { PlanEnterTool, PlanExitTool } from "./plan"
import { GoalTool } from "./goal"
import { Service as WorkflowService, defaultLayer as WorkflowDefaultLayer } from "@/workflow/workflow"
import { defaultLayer as WorkflowPolicyLayer } from "@/workflow/policy"
import { Session } from "@/session/session"
import { QuestionTool } from "./question"
import { PowerShellTool, ShellTool } from "./shell"
import { Shell } from "@/shell/shell"
import { EditTool } from "./edit"
import { GlobTool } from "./glob"
import { GrepTool } from "./grep"
import { ReadTool } from "./read"
import { TaskTool } from "./task"
import { MonitorTool } from "./monitor"
import { SubscribeTool } from "./subscribe"
import { CwdTool } from "./cwd"
import { WorktreeEnterTool, WorktreeExitTool } from "./worktree"
import { TaskStatusTool } from "./task_status"
import { TodoWriteTool, TodoEditTool } from "./todo"
import { WebFetchTool } from "./webfetch"
import { WriteTool } from "./write"
import { InvalidTool } from "./invalid"
import { SkillTool } from "./skill"
import { KnowledgeTool } from "./knowledge"
import { DatabaseDescribeTool, DatabaseListTool, DatabaseQueryTool, DatabaseTablesTool } from "./database"
import { KnowledgeManageTool } from "./knowledge-manage"
import { RulesManageTool } from "./rules-manage"
import { EvolutionManageTool } from "./evolution-manage"
import { GitTool } from "./git"
import { KnowledgeOcrTool } from "./knowledge-ocr"
import { MemoryEmbeddingSetupTool } from "./memory-setup"
import { InstallationDoctorTool } from "./installation-doctor"
import { McpSetupTool } from "./mcp-setup"
import { ListMcpResourcesTool, ReadMcpResourceTool } from "./mcp-resources"
import { SkillInstallTool } from "./skill-install"
import { SkillPythonTool } from "./skill-python"
import { PluginInstallTool } from "./plugin-install"
import { ProviderSetupTool } from "./provider-setup"
import { LspSetupTool } from "./lsp-setup"
import { OfficeSetupTool } from "./office-setup"
import { OfficePptxEditTool, OfficePptxReadTool } from "./office-pptx"
import { OfficeDocumentCreateTool, OfficeDocumentEditTool, OfficeDocumentExportTool, OfficeDocumentReadTool } from "./office-doc"
import { TempFilesTool } from "./temp_files"
import { VerifyTool } from "./verify"
import { ReviewDocumentTool } from "./review"
import {
  ComputerClickTool,
  ComputerFocusTool,
  ComputerKeyTool,
  ComputerMoveTool,
  ComputerScreenshotTool,
  ComputerSnapshotTool,
  ComputerStatusTool,
  ComputerScrollTool,
  ComputerTypeTool,
  ComputerWaitForWindowTool,
  ComputerWindowsTool,
} from "./computer"
import { ComputerTaskTool } from "./computer-task"
import { MemoryTool } from "./memory"
import { GenerateImageTool } from "./generate_image"
import { GenerateVideoTool } from "./generate_video"
import { GenerateNarrationTool, TTS_PROVIDERS } from "./generate_narration"
import {
  BrowserAccessibilityTool,
  BrowserClickTool,
  BrowserCloseTool,
  BrowserConsoleTool,
  BrowserCookieImportTool,
  BrowserFillTool,
  BrowserNavigateTool,
  BrowserNetworkTool,
  BrowserPressTool,
  BrowserScreenshotTool,
  BrowserSnapshotTool,
  BrowserStatusTool,
  BrowserTabSwitchTool,
  BrowserTabsTool,
} from "./browser"
import { BrowserService } from "@/browser/browser"
import {
  WebviewClickAtTool,
  WebviewClickTool,
  WebviewFillTool,
  WebviewNavigateTool,
  WebviewPressTool,
  WebviewScreenshotTool,
  WebviewScriptTool,
  WebviewSnapshotTool,
  WebviewStatusTool,
} from "./webview"
import { PlatformWebview } from "@/platform-webview"
import { PdfCreateTool } from "./pdf"
import { Database as DatabaseModule } from "@/database"
import * as Tool from "./tool"
import { Config } from "@/config/config"
import { ConfigMemory } from "@/config/memory"
import { ConfigArena } from "@/config/arena"
import { ConfigComputer } from "@/config/computer"
import { ConfigProvider } from "@/config/provider"
import { ProtocolRegistry } from "@novaway/llm/protocols"
import { type ToolContext as PluginToolContext, type ToolDefinition } from "@novaway/plugin"
import type { JSONSchema7, JSONSchema7Definition } from "@ai-sdk/provider"
import { Schema } from "effect"
import z from "zod"
import { Plugin } from "../plugin"
import { Provider } from "@/provider/provider"
import { ProviderID, type ModelID } from "../provider/schema"
import { WebSearchTool } from "./websearch"
import { RepoCloneTool } from "./repo_clone"
import { RepoOverviewTool } from "./repo_overview"
import * as Log from "@novaway/core/util/log"
import { LspTool } from "./lsp"
import * as Truncate from "./truncate"
import { ApplyPatchTool } from "./apply_patch"
import { NotebookEditTool } from "./notebook_edit"
import { SleepTool } from "./sleep"
import { CronCreateTool, CronDeleteTool, CronListTool } from "./cron"
import { Service as CronService, defaultLayer as CronDefaultLayer } from "@/cron/service"
import { WorkflowTool } from "./workflow"
import { CreateWorkflowTool } from "./workflow-script"
import { WorkflowRunTool } from "./workflow-run"
import { ResumeWorkflowTool } from "./workflow-resume"
import { ListSavedWorkflowsTool, SaveWorkflowTool } from "./workflow-save"
import { OrchestratorTool } from "./orchestrator"
import { ArenaTool } from "./arena"
import { OrchestratorService, defaultLayer as OrchestratorDefaultLayer } from "@/orchestrator/orchestrator"
import { Glob } from "@novaway/core/util/glob"
import path from "path"
import { pathToFileURL } from "url"
import { Effect, Layer, Context, Option } from "effect"
import { FetchHttpClient, HttpClient } from "effect/unstable/http"
import { ChildProcessSpawner } from "effect/unstable/process/ChildProcessSpawner"
import { CrossSpawnSpawner } from "@novaway/core/cross-spawn-spawner"
import { AppProcess } from "@novaway/core/process"
import { Ripgrep } from "../file/ripgrep"
import { Format } from "../format"
import { InstanceState } from "@/effect/instance-state"
import { Question } from "../question"
import { Todo } from "../session/todo"
import { LSP } from "@/lsp/lsp"
import { MCP } from "@/mcp"
import type { SessionID } from "@/session/schema"
import {
  Service as ActivationService,
  defaultLayer as ActivationLayer,
  type Interface as ActivationInterface,
} from "./activation"
import { ReadState } from "./read-state"
import { Instruction } from "../session/instruction"
import { AppFileSystem } from "@novaway/core/filesystem"
import { Bus } from "../bus"
import { Agent } from "../agent/agent"
import {
  canUseTask,
  describeDispatchTarget,
  searchDispatchTargets,
  workbenchDispatchCatalog,
} from "../agent/workbench-capability"
import { Git } from "@/git"
import { Evolution } from "@/evolution/service"
import { Skill } from "../skill"
import { Permission } from "@/permission"
import { Reference } from "@/reference/reference"
import { BackgroundJob } from "@/background/job"
import { SessionStatus } from "@/session/status"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { ClientCapabilities } from "@/effect/client-capabilities"
import { EffectBridge } from "@/effect/bridge"
import { PluginRuntimeService } from "@/plugin/runtime/service"
import { PluginToolRuntime } from "@/plugin/runtime/tool"
import { Auth } from "@/auth"
import { Goal } from "@/session/goal"
import { PlanApproval } from "@/session/plan-approval"
import { DocumentReview } from "@/session/document-review"
import { Service as HookService, defaultLayer as HookLayer } from "@/hook/service"
import { Service as TeamServiceInterface, defaultLayer as TeamLayer } from "@/team/team"
import { Service as AgentTaskListServiceInterface, defaultLayer as AgentTaskListLayer } from "@/team/task-list"
import { Service as AgentMailboxServiceInterface, defaultLayer as AgentMailboxLayer } from "@/team/mailbox"
import { SessionUsage } from "@/session/usage"
import {
  AgentListTool,
  AgentMessageTool,
  TaskClaimTool,
  TaskCreateTool,
  TaskGetTool,
  TaskListTool,
  TaskStopTool,
  TaskUpdateTool,
  TaskWaitTool,
  TeamCreateTool,
  TeamDeleteTool,
  TeamListTool,
} from "./task-tools"
import { TeamRunStatusTool, TeamRunTool } from "./team-run"
import * as TeamSwitch from "@/team/switch"
import { Global } from "@novaway/core/global"
import * as ExtensionLoader from "@/extension/loader"
import { contributions as extensionContributions, type Loaded as ExtensionLoaded } from "@/extension/schema"

const log = Log.create({ service: "tool.registry" })
const NL = String.fromCharCode(10)

const READ_ONLY_SHELL =
  /^\s*(ls|cat|head|tail|grep|rg|find|pwd|echo|wc|stat|file|which|type|git (status|diff|log|show|branch|rev-parse)|npm (ls|view)|bun (pm ls|--version))(?=$|[\s;&|])/i
// PowerShell 只读 cmdlet：Windows 默认 shell 下 plan/只读模式不该为它们弹权限。
// 操作符（管道、重定向、子表达式）仍由 shellSafe 的字符检查排除。
const READ_ONLY_PS =
  /^\s*(get-childitem|get-content|get-item|get-itemproperty|get-location|get-command|get-help|get-module|get-process|get-service|get-variable|test-path|select-string|measure-object|resolve-path|dir|where)(?=$|[\s;&|])/i

function shellSafe(args: unknown) {
  const command =
    typeof (args as { command?: unknown })?.command === "string" ? (args as { command: string }).command : ""
  if (!command.trim()) return false
  return !/[;&|><`$]/.test(command) && (READ_ONLY_SHELL.test(command) || READ_ONLY_PS.test(command))
}

/**
 * Default capability metadata for built-in tools. Orchestration reads this to
 * decide concurrency and result budgets; individual tools may override it.
 */
export const CAPABILITIES: Record<string, Tool.Capabilities> = {
  // 无效调用占位：不执行任何东西，调度层可以并发、可以重跑。
  invalid: { readOnly: true, concurrencySafe: true, idempotent: true },
  // 清临时文件是可重入的（删不存在的东西等于已经完成）。
  cleanup_temp_files: { concurrencySafe: false, destructive: true, idempotent: true },
  // 验证命令会重新跑测试/lint：不是只读，也不保证幂等（可能写缓存、起服务）。
  run_verification: { concurrencySafe: false },
  // 文档评审会阻塞等待用户：同一时刻只能有一份在等，重跑等价（不会改文件）。
  review_document: { concurrencySafe: false, idempotent: true, interrupt: "block", workspace: false },
  // 计划模式的状态切换：重跑结果相同。
  plan: { concurrencySafe: false, idempotent: true },
  // 工作流引擎会派生会话，重跑会重复派发。
  workflow: { concurrencySafe: false },
  // 动态工作流：一次调用会派生多个子会话并跑一段时间，不能并发，也不碰工作区锁
  // （锁要落在真正写文件的子代理身上，否则派发器持锁等子代理，子代理等锁）。
  create_workflow: { concurrencySafe: false, workspace: false, interrupt: "cancel" },
  resume_workflow_run: { concurrencySafe: false, workspace: false, interrupt: "cancel" },
  save_workflow: { concurrencySafe: false, workspace: true },
  list_saved_workflows: { concurrencySafe: true, workspace: false, readOnly: true },
  // 只有 stop 会改变东西（请求停止一次 run），get / list 是只读的。
  workflow_run: {
    concurrencySafe: true,
    workspace: false,
    readOnly: (args: unknown) => (args as { action?: string } | undefined)?.action !== "stop",
  },
  // 电脑操作与人共用一个桌面：既非只读也不幂等（点击可能下单）。
  computer_screenshot: { readOnly: true, concurrencySafe: false, idempotent: true },
  computer_status: { readOnly: true, concurrencySafe: false, idempotent: true },
  computer_windows: { readOnly: true, concurrencySafe: false, idempotent: true },
  computer_wait_for_window: { readOnly: true, concurrencySafe: false, idempotent: true },
  computer_move: { concurrencySafe: false },
  computer_click: { concurrencySafe: false, destructive: true },
  computer_type: { concurrencySafe: false, destructive: true },
  computer_key: { concurrencySafe: false, destructive: true },
  computer_scroll: { concurrencySafe: false },
  computer_focus: { concurrencySafe: false },
  // 浏览器：读页面快照/控制台/网络可以并行，点击/输入/导航会改变外部状态。
  // 「打开 → 看结构 → 截图」三件套不延迟加载：它们是最常见的验证路径，藏起来模型
  // 就会跑去加载同名的外部技能（自己 spawn 一个可见 Chrome 盖住用户桌面）。
  browser_snapshot: { readOnly: true, concurrencySafe: false, idempotent: true },
  browser_status: { readOnly: true, concurrencySafe: false, idempotent: true },
  browser_tabs: { readOnly: true, concurrencySafe: false, idempotent: true },
  browser_tab_switch: { concurrencySafe: false, idempotent: true, deferLoading: true },
  browser_console: { readOnly: true, concurrencySafe: false, idempotent: true, deferLoading: true },
  browser_network: { readOnly: true, concurrencySafe: false, idempotent: true, deferLoading: true },
  browser_accessibility: { readOnly: true, concurrencySafe: false, idempotent: true, deferLoading: true },
  browser_cookie_import: { concurrencySafe: false, destructive: true, deferLoading: true },
  browser_screenshot: { readOnly: true, concurrencySafe: false, idempotent: true },
  browser_navigate: { concurrencySafe: false },
  browser_open: { concurrencySafe: false },
  browser_click: { concurrencySafe: false, destructive: true, deferLoading: true },
  browser_fill: { concurrencySafe: false, destructive: true, deferLoading: true },
  browser_press: { concurrencySafe: false, destructive: true, deferLoading: true },
  browser_close: { concurrencySafe: false, idempotent: true },
  // 内嵌浏览器（运营工作台里那块已登录的平台页面）：读页面安全，其余会真实改变平台状态。
  webview_status: { readOnly: true, concurrencySafe: false, idempotent: true },
  webview_snapshot: { readOnly: true, concurrencySafe: false, idempotent: true },
  webview_screenshot: { readOnly: true, concurrencySafe: false, idempotent: true },
  webview_click: { concurrencySafe: false, destructive: true },
  // 坐标点击：给 closed shadow root（小红书发布按钮）这类点不到的元素用。
  webview_click_at: { concurrencySafe: false, destructive: true },
  webview_fill: { concurrencySafe: false, destructive: true },
  webview_press: { concurrencySafe: false, destructive: true },
  webview_script: { concurrencySafe: false, destructive: true, deferLoading: true },
  webview_navigate: { concurrencySafe: false },
  // 生成 PDF：写新文件（不动已有内容），但同一个输入重跑结果一致。
  pdf_create: { concurrencySafe: false, idempotent: true },
  read: { readOnly: true, concurrencySafe: true, idempotent: true, maxResultBytes: 400_000 },
  glob: { readOnly: true, concurrencySafe: true, idempotent: true, maxResultBytes: 100_000 },
  grep: { readOnly: true, concurrencySafe: true, idempotent: true, maxResultBytes: 20_000 },
  lsp: { readOnly: true, concurrencySafe: true, idempotent: true },
  webfetch: { readOnly: true, concurrencySafe: true, idempotent: true },
  websearch: { readOnly: true, concurrencySafe: true, idempotent: true },
  task_status: { readOnly: true, concurrencySafe: true, idempotent: true },
  repo_overview: { readOnly: true, concurrencySafe: true, idempotent: true },
  repo_clone: { concurrencySafe: false },
  // 覆盖成同一内容是幂等的；但失败重跑可能写一半，所以只声明幂等不声明只读。
  write: { destructive: true, idempotent: true },
  edit: { destructive: true, idempotent: false },
  apply_patch: { destructive: true, idempotent: true },
  notebook_edit: {
    destructive: true,
    maxResultBytes: 100_000,
    searchHint: "edit Jupyter notebook cells (.ipynb)",
  },
  sleep: { readOnly: true, concurrencySafe: true, idempotent: true },
  cron_create: { concurrencySafe: false },
  cron_delete: { concurrencySafe: true, idempotent: true, destructive: true },
  cron_list: { readOnly: true, concurrencySafe: true, idempotent: true },
  patch: { destructive: true, idempotent: true },
  // Shell tool id and permission key are both "bash" (see tool/shell/id.ts).
  bash: {
    readOnly: (args) => shellSafe(args),
    concurrencySafe: (args) => shellSafe(args),
    // 只读命令重跑无副作用；其余命令（push、发消息、装包）不能自动重跑。
    idempotent: (args) => shellSafe(args),
    interrupt: "cancel",
  },
  // Dedicated PowerShell tool (CC `PowerShell`): same safety heuristics as bash.
  powershell: {
    readOnly: (args) => shellSafe(args),
    concurrencySafe: (args) => shellSafe(args),
    idempotent: (args) => shellSafe(args),
    interrupt: "cancel",
  },
  // Independent subagents operate on separate child sessions; the tool prompt
  // explicitly asks the model to launch them in parallel. Keep the interrupt
  // policy (a new user message blocks rather than cancels workers).
  // `task` 不直接读写工作区：它只是把活派给子代理。它持锁等整轮子代理跑完，
  // 而同队子代理的写操作需要同一把锁 —— 两边互等，运行会一直挂在 running。
  task: { concurrencySafe: true, interrupt: "block", workspace: false },
  orchestrator: { concurrencySafe: false },
  question: { concurrencySafe: false },
  // 两个模式开关都不直接改工作区：它们只改会话的权限档位。标 `workspace: false`
  // 让单写者锁/写串行队列跳过它们 —— `plan_exit` 会等用户点确认，占着写锁等人
  // 没有意义。workflow 的 phase 门禁也据此直接放行。
  plan_exit: { concurrencySafe: false, workspace: false },
  plan_enter: {
    concurrencySafe: false,
    workspace: false,
    searchHint: "switch to plan mode to design an approach before coding",
  },
  goal: { concurrencySafe: false },
  skill: { concurrencySafe: false },
  todo: { concurrencySafe: false },
  todoedit: { concurrencySafe: false },
  generate_image: { concurrencySafe: true, deferLoading: true },
  generate_video: { concurrencySafe: true, deferLoading: true },
  generate_narration: { concurrencySafe: true, deferLoading: true },
  memory: { readOnly: true, concurrencySafe: true, idempotent: true },
  // 数据库：读操作可并行；database_query 带 allowWrite 时不可并发（由工具自身声明覆盖）。
  database_list: { readOnly: true, concurrencySafe: true, idempotent: true },
  database_tables: { readOnly: true, concurrencySafe: true, idempotent: true },
  database_describe: { readOnly: true, concurrencySafe: true, idempotent: true },
  database_query: {
    destructive: (args) => Boolean((args as { allowWrite?: boolean }).allowWrite),
    maxResultBytes: 200_000,
  },
  team_run: { concurrencySafe: false },
  // 查运行状态是只读的：不推进、不花钱，重跑结果相同。
  team_run_status: { readOnly: true, concurrencySafe: true, idempotent: true },
  team_create: { concurrencySafe: false },
  team_delete: { concurrencySafe: false },
  team_list: { readOnly: true, concurrencySafe: true, idempotent: true },
  agent_list: { readOnly: true, concurrencySafe: true, idempotent: true },
  agent_message: { concurrencySafe: false },
  task_create: { concurrencySafe: false },
  task_list: { readOnly: true, concurrencySafe: true, idempotent: true },
  task_get: { readOnly: true, concurrencySafe: true, idempotent: true },
  task_update: { concurrencySafe: false },
  task_claim: { concurrencySafe: false },
  task_stop: { concurrencySafe: false },
  task_wait: { readOnly: true, concurrencySafe: true, idempotent: true },
  monitor: { concurrencySafe: true },
  subscribe: { concurrencySafe: true },
  cwd: { concurrencySafe: false },
  enter_worktree: { concurrencySafe: false },
  exit_worktree: { concurrencySafe: false },
  list_mcp_resources: { readOnly: true, concurrencySafe: true, idempotent: true },
  read_mcp_resource: { readOnly: true, concurrencySafe: true, idempotent: true },
  tool_search: { readOnly: true, concurrencySafe: true, idempotent: true },
  knowledge_search: { readOnly: true, concurrencySafe: true, idempotent: true },
  git: {
    readOnly: (args: unknown) =>
      ["status", "diff", "log", "branches"].includes(String((args as { action?: string } | undefined)?.action ?? "")),
    concurrencySafe: false,
  },
  rules_manage: {
    readOnly: (args: unknown) =>
      (args as { action?: string } | undefined)?.action !== "save" &&
      (args as { action?: string } | undefined)?.action !== "remove",
    concurrencySafe: false,
  },
  evolution_manage: {
    readOnly: (args: unknown) =>
      ["status", "preview"].includes(String((args as { action?: string } | undefined)?.action ?? "status")),
    concurrencySafe: false,
  },
  knowledge_manage: {
    readOnly: (args: unknown) => {
      const action = String((args as { action?: string } | undefined)?.action ?? "status")
      return ["status", "documents"].includes(action)
    },
    concurrencySafe: false,
    destructive: true,
  },
  knowledge_ocr: {
    readOnly: (args: unknown) => (args as { action?: string } | undefined)?.action !== "install",
    concurrencySafe: false,
  },
  memory_embedding_setup: {
    readOnly: (args: unknown) => (args as { action?: string } | undefined)?.action !== "install",
    concurrencySafe: false,
  },
  installation_doctor: {
    readOnly: (args: unknown) => (args as { action?: string } | undefined)?.action !== "upgrade",
    concurrencySafe: false,
  },
  lsp_setup: {
    readOnly: (args: unknown) => (args as { action?: string } | undefined)?.action !== "install",
    concurrencySafe: false,
  },
  skill_install: {
    readOnly: (args: unknown) => (args as { action?: string } | undefined)?.action !== "install",
    concurrencySafe: false,
  },
  // 准备环境会跑 pip：既不是只读，也不适合和别的工具并发。
  skill_python: {
    readOnly: (args: unknown) => (args as { action?: string } | undefined)?.action !== "prepare",
    concurrencySafe: false,
  },
  plugin_install: {
    readOnly: (args: unknown) => (args as { action?: string } | undefined)?.action === "status",
    concurrencySafe: false,
  },
  office_setup: {
    readOnly: (args: unknown) => (args as { action?: string } | undefined)?.action !== "verify",
    concurrencySafe: false,
  },
  provider_setup: {
    readOnly: (args: unknown) => (args as { action?: string } | undefined)?.action !== "configure",
    concurrencySafe: false,
  },
  mcp_setup: {
    readOnly: (args: unknown) =>
      !["connect", "add"].includes(String((args as { action?: string } | undefined)?.action ?? "status")),
    concurrencySafe: false,
  },
}

export function webSearchEnabled(providerID: ProviderID, flags = { exa: false, parallel: false }) {
  return providerID === ProviderID.builtin || flags.exa || flags.parallel
}

type TaskDef = Tool.InferDef<typeof TaskTool>
type ReadDef = Tool.InferDef<typeof ReadTool>

type State = {
  custom: Tool.Def[]
  builtin: Tool.Def[]
  searchWithoutTask: Tool.Def
  task: TaskDef
  read: ReadDef
}

// Keep specialist schemas discoverable without charging every coding turn for them.
const specialist =
  /^(?:office_|computer_|database_|cron_|(?:memory_embedding|provider|lsp|mcp)_setup$|(?:skill|plugin)_install$|knowledge_(?:ocr|manage)$|installation_doctor$|notebook_edit$)/

export interface Interface {
  readonly ids: () => Effect.Effect<string[]>
  readonly all: () => Effect.Effect<Tool.Def[]>
  readonly named: () => Effect.Effect<{ task: TaskDef; read: ReadDef }>
  readonly tools: (model: {
    providerID: ProviderID
    modelID: ModelID
    agent: Agent.Info
    /** Session used for deferred-tool activation. Omit to include every tool. */
    sessionID?: SessionID
    builtinOnly?: boolean
    switches?: Record<string, boolean>
  }) => Effect.Effect<Tool.Def[]>
  /** 已激活的延迟工具（tool_search / mcp_tool_search 共用同一份会话状态）。 */
  readonly activeTools: (sessionID: SessionID) => Effect.Effect<string[]>
  /** 激活延迟工具；下一轮 resolveTools 会带上完整 schema。 */
  readonly activateTools: (sessionID: SessionID, toolIDs: readonly string[]) => Effect.Effect<void>
  /** Rediscover custom tools from disk for the current instance. */
  readonly reload: () => Effect.Effect<string[]>
}

export class Service extends Context.Service<Service, Interface>()("@novaway/ToolRegistry") {}

/**
 * Resolve a tool only when its service is present in the current layer stack.
 *
 * Collaboration and planning tools (teams, tasks, goals, workflows) are
 * optional capabilities: embedders and tests that compose a minimal layer
 * should still get a working registry, just without those tools.
 */
const optional = (tag: any, effect: Effect.Effect<any, any, any>): Effect.Effect<any, never, never> =>
  Effect.serviceOption(tag).pipe(
    Effect.flatMap((option) =>
      option._tag === "Some" ? effect.pipe(Effect.provideService(tag, option.value)) : Effect.succeed(undefined as any),
    ),
    Effect.orDie,
  ) as Effect.Effect<any, never, never>

export const layer: Layer.Layer<
  Service,
  never,
  | Config.Service
  | PluginRuntimeService.Service
  | Plugin.Service
  | Question.Service
  | Todo.Service
  | Agent.Service
  | Skill.Service
  | Session.Service
  | SessionStatus.Service
  | BackgroundJob.Service
  | Provider.Service
  | Git.Service
  | Reference.Service
  | LSP.Service
  | MCP.Service
  | Instruction.Service
  | AppFileSystem.Service
  | Bus.Service
  | HttpClient.HttpClient
  | ChildProcessSpawner
  | Ripgrep.Service
  | Format.Service
  | Truncate.Service
  | RuntimeFlags.Service
  | ClientCapabilities.Service
  | Auth.Service
  | BrowserService.Service
  | Session.Service
  | Agent.Service
  | CronService
  | DatabaseModule.Service
> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const sessions = yield* Session.Service
    const plugin = yield* Plugin.Service
    const agents = yield* Agent.Service
    const skill = yield* Skill.Service
    const truncate = yield* Truncate.Service
    const flags = yield* RuntimeFlags.Service
    const capabilities = yield* ClientCapabilities.Service
    const auth = yield* Auth.Service
    const activation = yield* ActivationService
    const runtimeOption = yield* Effect.serviceOption(PluginRuntimeService.Service)
    const pluginRuntime = runtimeOption._tag === "Some" ? runtimeOption.value : undefined
    const invalid = yield* InvalidTool
    const task = yield* TaskTool
    const taskStatus = yield* TaskStatusTool
    const read = yield* ReadTool
    const question = yield* QuestionTool
    const todo = yield* TodoWriteTool
    const todoEdit = yield* TodoEditTool
    const lsptool = yield* LspTool
    const plan = yield* PlanExitTool
    const planEnter = yield* PlanEnterTool
    const webfetch = yield* WebFetchTool
    const websearch = yield* WebSearchTool
    const repoClone = yield* RepoCloneTool
    const repoOverview = yield* RepoOverviewTool
    const shell = yield* ShellTool
    const powershell = yield* PowerShellTool
    const globtool = yield* GlobTool
    const writetool = yield* WriteTool
    const edit = yield* EditTool
    const greptool = yield* GrepTool
    const patchtool = yield* ApplyPatchTool
    const notebookEdit = yield* NotebookEditTool
    const sleep = yield* SleepTool
    const cronCreate = yield* CronCreateTool
    const cronDelete = yield* CronDeleteTool
    const cronList = yield* CronListTool
    const skilltool = yield* SkillTool
    const memorytool = yield* MemoryTool
    const knowledgeSearch = yield* KnowledgeTool
    // 数据库工具把「数据库」页面里的连接直接给 Agent 用，替代原来的 dbx MCP server。
    const databaseList = yield* DatabaseListTool
    const databaseQuery = yield* DatabaseQueryTool
    const databaseTables = yield* DatabaseTablesTool
    const databaseDescribe = yield* DatabaseDescribeTool
    const knowledgeOcr = yield* KnowledgeOcrTool
    const knowledgeManage = yield* KnowledgeManageTool
    const rulesManage = yield* RulesManageTool
    const evolutionManage = yield* optional(Evolution.Service, EvolutionManageTool)
    const gittool = yield* GitTool
    const memoryEmbeddingSetup = yield* MemoryEmbeddingSetupTool
    const installationDoctor = yield* InstallationDoctorTool
    const lspSetup = yield* LspSetupTool
    const mcpSetup = yield* optional(MCP.Service, McpSetupTool)
    const listMcpResourcesTool = yield* optional(MCP.Service, ListMcpResourcesTool)
    const readMcpResourceTool = yield* optional(MCP.Service, ReadMcpResourceTool)
    const providerSetup = yield* ProviderSetupTool
    // Loaded lazily: office/platform imports SessionPrompt, which imports this
    // registry. A static import creates an initialization cycle (TDZ on
    // defaultLayer), so the module is imported on demand and the service is
    // resolved inside the tool itself.
    const officeSetup = yield* Effect.promise(async () => (await import("./office-setup")).OfficeSetupTool).pipe(
      Effect.flatMap((effect) => effect),
    )
    // PPTX 原地改字：只重写被点中的 shape，其余条目逐字节保留。
    const officePptxRead = yield* OfficePptxReadTool
    const officePptxEdit = yield* OfficePptxEditTool
    // DOCX / HTML / Markdown / 纯文本：同一套 OfficeOp，和右侧面板共用引擎。
    const officeDocumentCreate = yield* OfficeDocumentCreateTool
    const officeDocumentRead = yield* OfficeDocumentReadTool
    const officeDocumentEdit = yield* OfficeDocumentEditTool
    const officeDocumentExport = yield* OfficeDocumentExportTool
    const skillInstall = yield* SkillInstallTool
    const skillPython = yield* SkillPythonTool
    const pluginInstall = yield* PluginInstallTool
    const tempFilesTool = yield* TempFilesTool
    const verifyTool = yield* VerifyTool
    const reviewDocument = yield* ReviewDocumentTool
    const computerScreenshot = yield* ComputerScreenshotTool
    const computerStatus = yield* ComputerStatusTool
    const computerSnapshot = yield* ComputerSnapshotTool
    const computerClick = yield* ComputerClickTool
    const computerMove = yield* ComputerMoveTool
    const computerType = yield* ComputerTypeTool
    const computerKey = yield* ComputerKeyTool
    const computerScroll = yield* ComputerScrollTool
    const computerWindows = yield* ComputerWindowsTool
    const computerWaitForWindow = yield* ComputerWaitForWindowTool
    const computerFocus = yield* ComputerFocusTool
    const arenaTool = yield* ArenaTool
    const computerTask = yield* ComputerTaskTool
    const generateimagetool = yield* GenerateImageTool
    const generatevideotool = yield* GenerateVideoTool
    const generateNarrationTool = yield* GenerateNarrationTool
    const browserNavigate = yield* BrowserNavigateTool
    const browserSnapshot = yield* BrowserSnapshotTool
    const browserStatus = yield* BrowserStatusTool
    const browserTabs = yield* BrowserTabsTool
    const browserTabSwitch = yield* BrowserTabSwitchTool
    const browserClick = yield* BrowserClickTool
    const browserFill = yield* BrowserFillTool
    const browserPress = yield* BrowserPressTool
    const browserScreenshot = yield* BrowserScreenshotTool
    const browserConsole = yield* BrowserConsoleTool
    const browserNetwork = yield* BrowserNetworkTool
    const browserAccessibility = yield* BrowserAccessibilityTool
    const browserCookieImport = yield* BrowserCookieImportTool
    const browserClose = yield* BrowserCloseTool
    const webviewStatus = yield* WebviewStatusTool
    const webviewSnapshot = yield* WebviewSnapshotTool
    const webviewClick = yield* WebviewClickTool
    const webviewClickAt = yield* WebviewClickAtTool
    const webviewFill = yield* WebviewFillTool
    const webviewPress = yield* WebviewPressTool
    const webviewNavigate = yield* WebviewNavigateTool
    const webviewScript = yield* WebviewScriptTool
    const webviewScreenshot = yield* WebviewScreenshotTool
    const pdfCreate = yield* PdfCreateTool
    const goal = yield* optional(Goal.Service, GoalTool)
    const workflow = yield* optional(WorkflowService, WorkflowTool)
    // 动态工作流：脚本式编排。不依赖可选的 WorkflowService —— 它自带编译、沙箱与引擎。
    const createWorkflowTool = yield* CreateWorkflowTool
    const workflowRunTool = yield* WorkflowRunTool
    const resumeWorkflowTool = yield* ResumeWorkflowTool
    const saveWorkflowTool = yield* SaveWorkflowTool
    const listSavedWorkflowsTool = yield* ListSavedWorkflowsTool
    const orchestrator = yield* optional(OrchestratorService, OrchestratorTool)
    const agent = yield* Agent.Service
    const monitorTool = yield* MonitorTool
    const subscribeTool = yield* SubscribeTool
    const cwdTool = yield* CwdTool
    const worktreeEnterTool = yield* WorktreeEnterTool
    const worktreeExitTool = yield* WorktreeExitTool
    // team_run 只依赖可选服务，内部用 serviceOption 解析；没有团队服务时它会自己拒绝。
    const teamRunTool = yield* TeamRunTool
    const teamRunStatusTool = yield* TeamRunStatusTool
    const teamTool = yield* optional(TeamServiceInterface, TeamCreateTool)
    const teamDeleteTool = yield* optional(TeamServiceInterface, TeamDeleteTool)
    const teamListTool = yield* optional(TeamServiceInterface, TeamListTool)
    const agentListTool = yield* optional(TeamServiceInterface, AgentListTool)
    const agentMessageTool = yield* optional(AgentMailboxServiceInterface, AgentMessageTool)
    const taskCreateTool = yield* optional(AgentTaskListServiceInterface, TaskCreateTool)
    const taskListTool = yield* optional(AgentTaskListServiceInterface, TaskListTool)
    const taskGetTool = yield* optional(AgentTaskListServiceInterface, TaskGetTool)
    const taskUpdateTool = yield* optional(AgentTaskListServiceInterface, TaskUpdateTool)
    const taskClaimTool = yield* optional(AgentTaskListServiceInterface, TaskClaimTool)
    const taskStopTool = yield* optional(BackgroundJob.Service, TaskStopTool)
    const taskWaitTool = yield* optional(AgentTaskListServiceInterface, TaskWaitTool)

    const state = yield* InstanceState.make<State>(
      Effect.fn("ToolRegistry.state")(function* (ctx) {
        const pluginHost = pluginRuntime ? yield* pluginRuntime.get : undefined
        const bridge = yield* EffectBridge.make()
        if (pluginHost) {
          const subscription = pluginHost.registries.tools.onDidChange(() => {
            bridge.fork(Effect.asVoid(InstanceState.invalidate(state)))
          })
          yield* Effect.addFinalizer(() => Effect.sync(() => subscription.dispose()))
        }
        const custom: Tool.Def[] =
          pluginHost?.registries.tools
            .list()
            .map((entry) => PluginToolRuntime.adaptTool({ name: entry.name, contribution: entry.item })) ?? []

        function fromPlugin(id: string, def: ToolDefinition): Tool.Def {
          // Plugin tools still expose Zod args publicly; keep that compatibility
          // boxed at the registry boundary and give the LLM the original JSON Schema.
          const entries = Object.entries(def.args)
          const allZod = entries.every((entry) => isZodType(entry[1]))
          const zodParams = allZod ? z.object(def.args) : undefined
          const jsonSchema = zodParams ? zodJsonSchema(zodParams) : legacyJsonSchema(entries)
          const parameters = zodParams
            ? Schema.declare<unknown>((u): u is unknown => zodParams.safeParse(u).success)
            : Schema.Unknown
          return {
            id,
            parameters,
            jsonSchema,
            description: def.description,
            execute: (args, toolCtx) =>
              Effect.gen(function* () {
                const pluginCtx: PluginToolContext = {
                  ...toolCtx,
                  ask: (req) => toolCtx.ask(req),
                  directory: ctx.directory,
                  worktree: ctx.worktree,
                }
                const result = yield* Effect.promise(() => def.execute(args as any, pluginCtx))
                const output = typeof result === "string" ? result : result.output
                const metadata = typeof result === "string" ? {} : (result.metadata ?? {})
                const attachments = typeof result === "string" ? undefined : result.attachments
                const info = yield* agent.get(toolCtx.agent)
                if (!info) throw new Error(`agent "${toolCtx.agent}" is not available`)
                const out = yield* truncate.output(output, {}, info)
                return {
                  title: typeof result === "string" ? "" : (result.title ?? ""),
                  output: out.truncated ? out.content : output,
                  attachments,
                  metadata: {
                    ...metadata,
                    truncated: out.truncated,
                    ...(out.truncated && { outputPath: out.outputPath }),
                  },
                }
              }).pipe(
                Effect.withSpan("Tool.execute", {
                  attributes: {
                    "tool.name": id,
                    "session.id": toolCtx.sessionID,
                    "message.id": toolCtx.messageID,
                    ...(toolCtx.callID ? { "tool.call_id": toolCtx.callID } : {}),
                  },
                }),
              ),
          }
        }

        const dirs = yield* config.directories()
        const roots = new Set<string>(dirs)
        // Always include current project config roots so evolved tools are discoverable
        // even if config.directories was cached before .novaway existed.
        for (const base of [ctx.directory, ctx.worktree]) {
          if (!base) continue
          roots.add(path.join(base, ".novaway"))
        }
        const matches = Array.from(roots).flatMap((dir) => {
          try {
            return Glob.scanSync("{tool,tools}/*.{js,ts}", { cwd: dir, absolute: true, dot: true, symlink: true })
          } catch {
            return [] as string[]
          }
        })
        const extensions: ExtensionLoaded[] = yield* Effect.promise(() =>
          ExtensionLoader.scanCached({
            config: Global.Path.config,
            home: Global.Path.home,
            directory: ctx.directory,
            worktree: ctx.worktree,
          }),
        ).pipe(Effect.catch(() => Effect.succeed([] as ExtensionLoaded[])))
        for (const extension of extensions) {
          if (!extension.enabled) continue
          for (const contribution of extensionContributions(extension)) {
            if (contribution.kind !== "tool") continue
            const target = path.resolve(extension.root, contribution.path)
            try {
              const stat = Glob.scanSync("*", { cwd: target, absolute: true, dot: true, symlink: true })
              matches.push(...stat.filter((file) => /\.(js|ts)$/.test(file)))
            } catch {
              if (/\.(js|ts)$/.test(target)) matches.push(target)
            }
          }
        }
        if (matches.length) yield* config.waitForDependencies()
        for (const match of matches) {
          const namespace = path.basename(match, path.extname(match))
          // `match` is an absolute filesystem path from `Glob.scanSync(..., { absolute: true })`.
          // Import it as `file://` so Node on Windows accepts the dynamic import.
          const mod = yield* Effect.tryPromise({
            try: () => import(pathToFileURL(match).href),
            catch: (error) => error,
          }).pipe(
            Effect.catch((error) => {
              log.warn("skipping custom tool module that failed to load", { path: match, error: String(error) })
              return Effect.succeed(undefined)
            }),
          )
          if (!mod) continue
          for (const [id, def] of Object.entries(mod)) {
            if (!isPluginTool(def)) continue
            custom.push(fromPlugin(id === "default" ? namespace : `${namespace}_${id}`, def))
          }
        }

        const plugins = yield* plugin.list()
        for (const p of plugins) {
          for (const [id, def] of Object.entries(p.tool ?? {})) {
            custom.push(fromPlugin(id, def))
          }
        }

        const cfg = yield* config.get()
        const deferBuiltin = cfg.experimental?.defer_loading ?? true
        // Capability, not identity: a shell that renders prompts declares
        // `question` and gets the tool regardless of what it calls itself.
        const questionEnabled = capabilities.has("question") || flags.enableQuestionTool
        // 内嵌浏览器只有桌面壳能提供：普通浏览器标签页驱动不了 <webview>。
        // 能力不到就不注入 —— 模型看不到入口，自然不会去调一个必然超时的工具。
        const webviewEnabled = capabilities.has("webview")
        // 后台并行开关:配置优先(可被 /后台并行 切换),回退运行时 flag。
        const backgroundSubagentsEnabled =
          cfg.experimental?.background_subagents ?? flags.experimentalBackgroundSubagents
        const computerControlEnabled = cfg.experimental?.computer_control ?? flags.experimentalComputerControl
        // 团队编排总控（§13.1）：关闭时不注入 team_run —— 模型连入口都看不到，而不是调了才失败。
        const teamOrchestrationEnabled = TeamSwitch.enabled(cfg.experimental)
        // Arena stays out of the prompt unless opted in; it spawns N sessions.
        const arenaEnabled = ConfigArena.resolve(cfg.arena).enabled
        // Multi-step computer use is a separate opt-in from the single-step tools.
        const computerTaskEnabled = ConfigComputer.resolve(cfg.computer).enabled

        const tool = yield* Effect.all({
          invalid: Tool.init(invalid),
          shell: Tool.init(shell),
          powershell: Shell.powershell() ? Tool.init(powershell) : Effect.succeed(undefined),
          read: Tool.init(read),
          glob: Tool.init(globtool),
          grep: Tool.init(greptool),
          edit: Tool.init(edit),
          write: Tool.init(writetool),
          task: Tool.init(task),
          task_status: Tool.init(taskStatus),
          fetch: Tool.init(webfetch),
          todo: Tool.init(todo),
          todoEdit: Tool.init(todoEdit),
          search: Tool.init(websearch),
          repo_clone: Tool.init(repoClone),
          repo_overview: Tool.init(repoOverview),
          skill: Tool.init(skilltool),
          memory: Tool.init(memorytool),
          knowledge_search: Tool.init(knowledgeSearch),
          database_list: Tool.init(databaseList),
          database_query: Tool.init(databaseQuery),
          database_tables: Tool.init(databaseTables),
          database_describe: Tool.init(databaseDescribe),
          knowledge_ocr: Tool.init(knowledgeOcr),
          knowledge_manage: Tool.init(knowledgeManage),
          rules_manage: Tool.init(rulesManage),
          evolution_manage: evolutionManage ? Tool.init(evolutionManage) : Effect.succeed(undefined),
          git: Tool.init(gittool),
          memory_embedding_setup: Tool.init(memoryEmbeddingSetup),
          installation_doctor: Tool.init(installationDoctor),
          lsp_setup: Tool.init(lspSetup),
          mcp_setup: mcpSetup ? Tool.init(mcpSetup) : Effect.succeed(undefined),
          list_mcp_resources: listMcpResourcesTool ? Tool.init(listMcpResourcesTool) : Effect.succeed(undefined),
          read_mcp_resource: readMcpResourceTool ? Tool.init(readMcpResourceTool) : Effect.succeed(undefined),
          provider_setup: Tool.init(providerSetup),
          // office_setup 的运行期服务（OfficePlatform）在工具内部按需解析，
          // 这里把它当作无依赖工具注册。
          office_setup: Tool.init(officeSetup as any),
          office_pptx_read: Tool.init(officePptxRead as any),
          office_pptx_edit: Tool.init(officePptxEdit as any),
          office_document_create: Tool.init(officeDocumentCreate),
          office_document_read: Tool.init(officeDocumentRead as any),
          office_document_edit: Tool.init(officeDocumentEdit as any),
          office_document_export: Tool.init(officeDocumentExport as any),
          skill_install: Tool.init(skillInstall),
          skill_python: Tool.init(skillPython),
          plugin_install: Tool.init(pluginInstall),
          cleanup_temp_files: Tool.init(tempFilesTool),
          run_verification: Tool.init(verifyTool),
          review_document: Tool.init(reviewDocument),
          computer_screenshot: Tool.init(computerScreenshot),
          computer_status: Tool.init(computerStatus),
          computer_snapshot: Tool.init(computerSnapshot),
          computer_click: Tool.init(computerClick),
          computer_move: Tool.init(computerMove),
          computer_type: Tool.init(computerType),
          computer_key: Tool.init(computerKey),
          computer_scroll: Tool.init(computerScroll),
          computer_windows: Tool.init(computerWindows),
          computer_wait_for_window: Tool.init(computerWaitForWindow),
          computer_focus: Tool.init(computerFocus),
          patch: Tool.init(patchtool),
          notebook_edit: Tool.init(notebookEdit),
          sleep: Tool.init(sleep),
          cron_create: Tool.init(cronCreate),
          cron_delete: Tool.init(cronDelete),
          cron_list: Tool.init(cronList),
          question: Tool.init(question),
          lsp: Tool.init(lsptool),
          plan: Tool.init(plan),
          plan_enter: Tool.init(planEnter),
          generate_image: Tool.init(generateimagetool),
          generate_video: Tool.init(generatevideotool),
          generate_narration: Tool.init(generateNarrationTool),
          browser_navigate: Tool.init(browserNavigate),
          browser_open: Tool.init(browserNavigate),
          browser_snapshot: Tool.init(browserSnapshot),
          browser_status: Tool.init(browserStatus),
          browser_tabs: Tool.init(browserTabs),
          browser_tab_switch: Tool.init(browserTabSwitch),
          browser_click: Tool.init(browserClick),
          browser_fill: Tool.init(browserFill),
          browser_press: Tool.init(browserPress),
          browser_screenshot: Tool.init(browserScreenshot),
          browser_console: Tool.init(browserConsole),
          browser_network: Tool.init(browserNetwork),
          browser_accessibility: Tool.init(browserAccessibility),
          browser_cookie_import: Tool.init(browserCookieImport),
          browser_close: Tool.init(browserClose),
          webview_status: Tool.init(webviewStatus),
          webview_snapshot: Tool.init(webviewSnapshot),
          webview_click: Tool.init(webviewClick),
          webview_click_at: Tool.init(webviewClickAt),
          webview_fill: Tool.init(webviewFill),
          webview_press: Tool.init(webviewPress),
          webview_navigate: Tool.init(webviewNavigate),
          webview_script: Tool.init(webviewScript),
          webview_screenshot: Tool.init(webviewScreenshot),
          pdf_create: Tool.init(pdfCreate),
          goal: goal ? Tool.init(goal) : Effect.succeed(undefined),
          workflow: workflow ? Tool.init(workflow) : Effect.succeed(undefined),
          create_workflow: Tool.init(createWorkflowTool),
          workflow_run: Tool.init(workflowRunTool),
          resume_workflow_run: Tool.init(resumeWorkflowTool),
          save_workflow: Tool.init(saveWorkflowTool),
          list_saved_workflows: Tool.init(listSavedWorkflowsTool),
          orchestrator: orchestrator ? Tool.init(orchestrator) : Effect.succeed(undefined),
          arena_run: arenaEnabled ? Tool.init(arenaTool) : Effect.succeed(undefined),
          computer_task: computerTaskEnabled ? Tool.init(computerTask) : Effect.succeed(undefined),
          team_run: Tool.init(teamRunTool),
          team_run_status: Tool.init(teamRunStatusTool),
          team_create: teamTool ? Tool.init(teamTool) : Effect.succeed(undefined),
          team_delete: teamDeleteTool ? Tool.init(teamDeleteTool) : Effect.succeed(undefined),
          team_list: teamListTool ? Tool.init(teamListTool) : Effect.succeed(undefined),
          agent_list: agentListTool ? Tool.init(agentListTool) : Effect.succeed(undefined),
          agent_message: agentMessageTool ? Tool.init(agentMessageTool) : Effect.succeed(undefined),
          task_create: taskCreateTool ? Tool.init(taskCreateTool) : Effect.succeed(undefined),
          task_list: taskListTool ? Tool.init(taskListTool) : Effect.succeed(undefined),
          task_get: taskGetTool ? Tool.init(taskGetTool) : Effect.succeed(undefined),
          task_update: taskUpdateTool ? Tool.init(taskUpdateTool) : Effect.succeed(undefined),
          task_claim: taskClaimTool ? Tool.init(taskClaimTool) : Effect.succeed(undefined),
          task_stop: taskStopTool ? Tool.init(taskStopTool) : Effect.succeed(undefined),
          task_wait: taskWaitTool ? Tool.init(taskWaitTool) : Effect.succeed(undefined),
          monitor: Tool.init(monitorTool),
          subscribe: Tool.init(subscribeTool),
          cwd: Tool.init(cwdTool),
          enter_worktree: Tool.init(worktreeEnterTool),
          exit_worktree: Tool.init(worktreeExitTool),
        })

        // 浏览器的「打开 / 快照 / 截图 / 关闭」始终留在提示词里：这是验证页面的主路径。
        // 其余 browser_*（点击、输入、控制台…）仍然延迟加载。
        const coreBrowser = new Set([
          "browser_navigate",
          "browser_open",
          "browser_snapshot",
          "browser_status",
          "browser_tabs",
          "browser_screenshot",
          "browser_close",
        ])

        const decorate = <T extends Tool.Def>(def: T): T =>
          ({
            ...def,
            capabilities: {
              readOnly: false,
              concurrencySafe: false,
              // Long-tail tools are hidden from the first request unless the
              // user opted in; `tool_search` activates them per session.
              ...((def.id.startsWith("browser_") && !coreBrowser.has(def.id)) || def.id.startsWith("generate_")
                ? { deferLoading: true }
                : {}),
              ...CAPABILITIES[def.id],
              ...def.capabilities,
            },
          }) as T

        const builtinList = [
          tool.invalid,
          ...(questionEnabled ? [tool.question] : []),
          tool.shell,
          ...(tool.powershell ? [tool.powershell] : []),
          tool.read,
          tool.glob,
          tool.grep,
          tool.edit,
          tool.write,
          tool.task,
          ...(backgroundSubagentsEnabled ? [tool.task_status] : []),
          tool.fetch,
          tool.todo,
          tool.todoEdit,
          tool.search,
          ...(flags.experimentalScout ? [tool.repo_clone, tool.repo_overview] : []),
          tool.skill,
          ...(ConfigMemory.resolve(cfg.memory).enabled ? [tool.memory] : []),
          tool.knowledge_search,
          tool.database_list,
          tool.database_query,
          tool.database_tables,
          tool.database_describe,
          tool.knowledge_ocr,
          tool.knowledge_manage,
          tool.rules_manage,
          ...(tool.evolution_manage ? [tool.evolution_manage] : []),
          tool.git,
          tool.memory_embedding_setup,
          tool.installation_doctor,
          tool.lsp_setup,
          tool.mcp_setup!,
          tool.list_mcp_resources!,
          tool.read_mcp_resource!,
          tool.provider_setup,
          tool.office_setup,
          // PPTX 原地改字：先 read 拿 shapeId，再 edit 只改那一段。
          tool.office_pptx_read,
          tool.office_pptx_edit,
          tool.office_document_create,
          tool.office_document_read,
          tool.office_document_edit,
          tool.office_document_export,
          tool.skill_install,
          tool.skill_python,
          tool.plugin_install,
          tool.cleanup_temp_files,
          tool.run_verification,
          tool.review_document,
          ...(computerControlEnabled
            ? [
                tool.computer_screenshot,
                tool.computer_status,
                tool.computer_snapshot,
                tool.computer_click,
                tool.computer_move,
                tool.computer_type,
                tool.computer_key,
                tool.computer_scroll,
                tool.computer_windows,
                tool.computer_wait_for_window,
                tool.computer_focus,
              ]
            : []),
          tool.patch,
          tool.notebook_edit,
          tool.sleep,
          tool.cron_create,
          tool.cron_delete,
          tool.cron_list,
          ...(flags.experimentalLspTool ? [tool.lsp] : []),
          // `plan_exit` 是计划模式唯一的出口，恒注册：任何 shell 都能通过权限下拉把
          // 会话切到 plan mode（与 `experimentalPlanMode` 无关），此时提示词要求模型
          // 用 `plan_exit` 收尾 —— 工具不存在的话模型只能反复试写计划文件。
          // 它自己会处理"计划模式未开启"，所以注册进来是安全的。
          // `plan_enter` 仍走能力协商 + 实验开关：进计划模式需要 UI 主动申请。
          tool.plan,
          ...(flags.experimentalPlanMode && capabilities.has("plan") ? [tool.plan_enter] : []),
          tool.generate_image,
          tool.generate_video,
          tool.generate_narration,
          tool.monitor,
          tool.subscribe,
          tool.cwd,
          tool.enter_worktree,
          tool.exit_worktree,
          tool.browser_navigate,
          tool.browser_open,
          tool.browser_snapshot,
          tool.browser_status,
          tool.browser_tabs,
          tool.browser_tab_switch,
          tool.browser_click,
          tool.browser_fill,
          tool.browser_press,
          tool.browser_screenshot,
          tool.browser_console,
          tool.browser_network,
          tool.browser_accessibility,
          tool.browser_cookie_import,
          tool.browser_close,
          ...(webviewEnabled
            ? [
                tool.webview_status,
                tool.webview_snapshot,
                tool.webview_click,
                tool.webview_click_at,
                tool.webview_fill,
                tool.webview_press,
                tool.webview_navigate,
                tool.webview_script,
                tool.webview_screenshot,
              ]
            : []),
          tool.pdf_create,
          tool.goal!,
          tool.workflow!,
          tool.create_workflow,
          tool.workflow_run,
          tool.resume_workflow_run,
          tool.save_workflow,
          tool.list_saved_workflows,
          tool.orchestrator!,
          ...(arenaEnabled && tool.arena_run ? [tool.arena_run] : []),
          ...(computerTaskEnabled && tool.computer_task ? [tool.computer_task] : []),
          ...(teamOrchestrationEnabled ? [tool.team_run, tool.team_run_status] : []),
          tool.team_create!,
          tool.team_delete,
          tool.team_list,
          tool.agent_list,
          tool.agent_message,
          tool.task_create,
          tool.task_list,
          tool.task_get,
          tool.task_update,
          tool.task_claim,
          tool.task_wait,
          tool.task_stop,
        ]
          .filter((item): item is NonNullable<typeof item> => item !== undefined)
          .map(decorate)

        // When deferred loading is on, name the hidden tools in the search
        // description. Names cost a few dozen tokens; full schemas cost far
        // more and most sessions never touch these tools.
        const deferredNames = deferBuiltin
          ? [
              ...builtinList.filter((item) => item.capabilities?.deferLoading || specialist.test(item.id)),
              ...custom.map(decorate).filter((item) => item.capabilities?.deferLoading),
            ].map((item) => item.id)
          : []

        // The catalog is shared by concurrent sessions. Bind the search policy to the
        // definition returned for this turn, without mutating the cached tool.
        const search = (allowTask: boolean): Tool.Def => ({
          id: "tool_search",
          description: [
            "Search available tools by name or keyword. Use it to discover tools that are not in the current prompt.",
            allowTask && "Use agent:<keyword> to find permitted task agents by specialty, file format, skill or tool.",
            deferredNames.length > 0
              ? `Currently deferred (call tool_search with "select:<id>" to load): ${deferredNames.join(", ")}`
              : undefined,
          ]
            .filter(Boolean)
            .join(String.fromCharCode(10)),
          parameters: Schema.Struct({
            query: Schema.String.annotate({
              description:
                'Keywords to search tool names and descriptions. Use "select:<tool_id>" for a direct match, or "select:<prefix>*" to load a whole family at once (e.g. "select:browser_*").',
            }),
            max_results: Schema.optional(Schema.Number).annotate({ description: "Maximum results (default 5)" }),
          }),
          capabilities: { readOnly: true, concurrencySafe: true },
          execute: (args, ctx) =>
            Effect.gen(function* () {
              const query = String((args as { query?: unknown }).query ?? "")
              const limit = Math.max(1, Math.min(Number((args as { max_results?: unknown }).max_results ?? 5) || 5, 20))
              const lookup = /^agent:(.+)$/i.exec(query.trim())?.[1]?.trim().toLowerCase()
              if (lookup) {
                if (!allowTask)
                  return {
                    title: "0 agents",
                    output: "本轮未开放任务委派。请说明限制，并继续完成可以直接处理的部分。",
                    metadata: { matches: [], total: 0 },
                  }
                const caller = yield* agents.get(ctx.agent)
                const session = yield* sessions.get(ctx.sessionID).pipe(Effect.option)
                const catalog =
                  caller && Option.isSome(session)
                    ? yield* dispatchCatalog(caller, session.value.permission ?? [])
                    : { targets: [], unavailable: [] }
                const hits = searchDispatchTargets(catalog.targets, lookup)
                const top = hits.slice(0, limit)
                const reasons = searchDispatchTargets(catalog.unavailable, lookup)
                  .slice(0, Math.min(3, limit))
                  .map((item) => item.capability.name + "暂不可用，" + item.reason + "。")
                return {
                  title: `${top.length} agents`,
                  output:
                    [...top.map(describeDispatchTarget), ...reasons].join(NL) ||
                    "No matching agents. 当前项目没有匹配且可派发的能力。可换用任务关键词或文件格式查询，并检查扩展启用状态、工具、技能和会话授权。",
                  metadata: { matches: top.map((item) => item.agent.name), total: hits.length },
                }
              }
              const allDefs = [...builtinList, ...custom.map(decorate)].filter(
                (item) => allowTask || item.id !== TaskTool.id,
              )
              const select = /^select:(.+)$/i.exec(query.trim())
              const pattern = select?.[1]?.trim()
              const matches = select
                ? // `select:browser_*` / `select:task_*`：一次把一族工具全激活，
                  // 省得分页搜索挑不到自己要的那一个。
                  pattern?.endsWith("*")
                  ? allDefs.filter((item) => item.id.startsWith(pattern.slice(0, -1)))
                  : allDefs.filter((item) => item.id === pattern)
                : allDefs
                    .map((item) => {
                      const q = query.toLowerCase()
                      const name = item.id.toLowerCase()
                      const text = item.description.toLowerCase()
                      const words = q.split(/\s+/).filter(Boolean)
                      const score =
                        name === q
                          ? 100
                          : name.startsWith(q)
                            ? 80
                            : name.includes(q)
                              ? 60
                              : words.length && words.every((word) => text.includes(word))
                                ? 40
                                : 0
                      return { item, score }
                    })
                    .filter((entry) => entry.score > 0)
                    .sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id))
                    .map((entry) => entry.item)
              // 显式 select 不受 max_results 截断：前缀通配本来就是「整族激活」的意思。
              const top = select ? matches : matches.slice(0, limit)
              // Activate what was found so the next request includes the full
              // schema for these tools.
              if (ctx?.sessionID) {
                yield* activation.activate(
                  ctx.sessionID,
                  top.map((item) => item.id),
                )
              }
              const output =
                top.length === 0
                  ? `No tools matched "${query}".`
                  : top.map((item) => `- ${item.id}: ${item.description.split(NL)[0]}`).join(NL)
              return {
                title: `${top.length} tools`,
                output,
                metadata: { matches: top.map((item) => item.id), total: allDefs.length },
              }
            }).pipe(Effect.orDie),
        })

        return {
          custom: custom.map(decorate),
          builtin: [search(true), ...builtinList],
          searchWithoutTask: search(false),
          task: decorate(tool.task),
          read: decorate(tool.read),
        }
      }),
    )

    const all: Interface["all"] = Effect.fn("ToolRegistry.all")(function* () {
      const s = yield* InstanceState.get(state)
      return [...s.builtin, ...s.custom] as Tool.Def[]
    })

    const ids: Interface["ids"] = Effect.fn("ToolRegistry.ids")(function* () {
      return (yield* all()).map((tool) => tool.id)
    })

    const describeSkill = Effect.fn("ToolRegistry.describeSkill")(function* (agent: Agent.Info) {
      const list = yield* skill.available(agent)
      if (list.length === 0) return "No skills are currently available."
      const cfg = yield* config.get()
      const budget = Math.floor(100_000 * (cfg.skills?.listing_budget_fraction ?? 0.05))
      return [
        "Load a specialized skill that provides domain-specific instructions and workflows.",
        "",
        "When you recognize that a task matches one of the available skills listed below, use this tool to load the full skill instructions.",
        "",
        "The skill will inject detailed instructions, workflows, and access to bundled resources (scripts, references, templates) into the conversation context.",
        "",
        'Tool output includes a `<skill_content name="...">` block with the loaded content.',
        "",
        "The following skills provide specialized sets of instructions for particular tasks",
        "Invoke this tool to load a skill when a task matches one of the available skills listed below:",
        "",
        Skill.fmt(list, { verbose: false, budget }),
      ].join("\n")
    })

    const dispatchCatalog = Effect.fn("ToolRegistry.dispatchCatalog")(function* (
      agent: Agent.Info,
      session: Permission.Ruleset,
    ) {
      const cfg = yield* config.get()
      if (!canUseTask(agent, cfg.tools)) return { targets: [], unavailable: [] }
      const items = yield* agents.list()
      return workbenchDispatchCatalog(items, agent.name, Permission.merge(agent.permission, session), {
        tools: new Set(yield* ids()),
        skills: new Set((yield* skill.all()).map((item) => item.name)),
        overrides: cfg.tools,
        primaryOnly: cfg.experimental?.primary_tools,
        caller: agent,
        session,
      })
    })

    const describeTask = Effect.fn("ToolRegistry.describeTask")(function* (
      agent: Agent.Info,
      compact: boolean,
      sessionRules: Permission.Ruleset,
    ) {
      const list = (yield* dispatchCatalog(agent, sessionRules)).targets.toSorted(
        (a, b) => Number(!!b.capability) - Number(!!a.capability) || a.agent.name.localeCompare(b.agent.name),
      )
      const description = list.map(describeDispatchTarget).join(NL)
      if (!compact || description.length <= 8000)
        return ["Available agent types and the tools they have access to:", description].join("\n")
      return [
        "Available agent types. Use tool_search with query agent:<name or keyword> for specialist descriptions.",
        ...list
          .filter((item) => item.capability || item.agent.native)
          .map(describeDispatchTarget),
        "Specialists: " +
          list
            .filter((item) => !item.capability && !item.agent.native && item.agent.description)
            .map((item) => item.agent.name)
            .join(", "),
        "Manual invocation only: " +
          list
            .filter((item) => !item.capability && !item.agent.native && !item.agent.description)
            .map((item) => item.agent.name)
            .join(", "),
      ].join("\n")
    })

    const tools: Interface["tools"] = Effect.fn("ToolRegistry.tools")(function* (input) {
      const catalog = yield* InstanceState.get(state)
      const allTools = input.builtinOnly ? catalog.builtin : [...catalog.builtin, ...catalog.custom]
      const cfg = yield* config.get()
      const teamOrchestrationEnabled = TeamSwitch.enabled(cfg.experimental)
      const session = input.sessionID
        ? yield* sessions.get(input.sessionID).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
        : undefined
      const collaborationToolsEnabled =
        teamOrchestrationEnabled &&
        (input.sessionID === undefined || session?.teamMode === "auto" || session?.teamMode === "selected")
      const collaborationToolIDs = new Set([
        "team_run",
        "team_run_status",
        "team_create",
        "team_delete",
        "team_list",
        "agent_list",
        "agent_message",
        "task_create",
        "task_list",
        "task_get",
        "task_update",
        "task_claim",
        "task_wait",
        "task_stop",
      ])
      const hasImageOutput = (pcfg: ConfigProvider.Info) =>
        Object.values(pcfg.models ?? {}).some((m) => m.modalities?.output?.includes("image"))

      const isImageProvider = (pid: string, pcfg: ConfigProvider.Info) =>
        ProtocolRegistry.listImageProviders().includes(pid) || hasImageOutput(pcfg)
      const hasAudioOutput = (pcfg: ConfigProvider.Info) =>
        Object.values(pcfg.models ?? {}).some((m) => m.modalities?.output?.includes("audio"))
      const isNarrationProvider = (pid: string, pcfg: ConfigProvider.Info) =>
        TTS_PROVIDERS.has(pid) || hasAudioOutput(pcfg)

      const imageProviderAvailable =
        Object.entries(cfg.provider ?? {}).some(([pid, pcfg]) => isImageProvider(pid, pcfg)) ||
        !!process.env.AGNES_API_KEY
      const narrationProviderAvailable =
        Object.entries(cfg.provider ?? {}).some(([pid, pcfg]) => isNarrationProvider(pid, pcfg)) ||
        ["OPENAI_API_KEY", "DASHSCOPE_API_KEY", "MINIMAX_API_KEY", "ELEVENLABS_API_KEY", "SILICONFLOW_API_KEY"].some(
          (key) => !!process.env[key],
        )
      const allow = input.agent.tools?.length ? new Set(input.agent.tools) : undefined
      const deny = new Set(input.agent.disallowedTools ?? [])
      // 快速模式只保留完成编码任务所需的核心工具，砍掉编排、Office、
      // 浏览器、数据库、知识库、工作流等长尾能力，减少每轮工具 schema 体积
      // 和模型决策成本。仍然尊重 agent 的 allow/deny 与权限边界。
      // 会话有 ID 时以该会话（向上取根）的切换为准；没有会话的裸调用才回退全局配置。
      const fastMode = input.sessionID
        ? yield* sessions.fastModeOf(input.sessionID).pipe(Effect.catchCause(() => Effect.succeed(false)))
        : cfg.experimental?.fast_mode === true
      const fastToolIDs = new Set([
        "bash",
        "powershell",
        "read",
        "glob",
        "grep",
        "edit",
        "write",
        "apply_patch",
        "todowrite",
        "todoedit",
        "question",
        // 会话模式控制：plan 模式下唯一出口，砍掉会让模型卡在计划模式里。
        "plan_enter",
        "plan_exit",
      ])
      // 浏览器控制（含 PDF 打印）在设置页/扩展页可以整体关掉，开关落点是 config.browser.enabled。
      // 关掉后工具直接不出现在列表里，模型也就不会去 shell 里想办法。
      const browserEnabled = cfg.browser?.enabled !== false
      // config.tools 里的显式 false 对任何内置工具都生效（扩展页用它对单个能力做开关）。
      const toolOverrides = cfg.tools ?? {}
      const disabled = Permission.disabled(
        [TaskTool.id, "tool_search"],
        Permission.merge(input.agent.permission, session?.permission ?? []),
      )
      const allowTask = canUseTask(input.agent, toolOverrides, input.switches) && !disabled.has(TaskTool.id)
      const deferBuiltin = cfg.experimental?.defer_loading ?? true
      const deferEnabled = deferBuiltin && input.sessionID !== undefined
      const compact =
        deferEnabled &&
        !input.builtinOnly &&
        (!allow || allow.has("*") || allow.has("tool_search")) &&
        !deny.has("tool_search") &&
        input.switches?.tool_search !== false &&
        toolOverrides.tool_search !== false &&
        !disabled.has("tool_search")
      const activated = deferEnabled && input.sessionID ? new Set(yield* activation.list(input.sessionID)) : undefined
      const filtered = allTools.filter((tool) => {
        if (fastMode && !fastToolIDs.has(tool.id)) return false
        if (tool.id === TaskTool.id && !allowTask) return false
        if (allow && !allow.has("*") && !allow.has(tool.id)) return false
        if (deny.has(tool.id)) return false
        // 协作工具按会话模式过滤：显式仅主助手不能看到 team_create / task_*，
        // 否则模型仍可能绕过 team_run 自行创建临时团队或只建看板。
        if (collaborationToolIDs.has(tool.id) && !collaborationToolsEnabled) return false
        if (toolOverrides[tool.id] === false) return false
        if (
          compact &&
          specialist.test(tool.id) &&
          catalog.builtin.includes(tool) &&
          !allow?.has(tool.id) &&
          !input.switches?.[tool.id] &&
          !toolOverrides[tool.id] &&
          !activated?.has(tool.id)
        )
          return false
        if (!browserEnabled && (tool.id.startsWith("browser_") || tool.id === PdfCreateTool.id)) return false
        // 文档评审是主会话向用户本人要拍板的通道；子代理走 plan_approval，
        // 拿到 review_document 只会在没人能点卡片的会话里干等。
        if (tool.id === ReviewDocumentTool.id && (input.agent.mode === "subagent" || session?.parentID)) return false
        // Deferred tools stay out of the request until tool_search activates
        // them for this session.
        if (deferEnabled && tool.capabilities?.deferLoading && !activated?.has(tool.id)) return false
        if (tool.id === WebSearchTool.id) {
          return webSearchEnabled(input.providerID, { exa: flags.enableExa, parallel: flags.enableParallel })
        }

        const usePatch =
          input.modelID.includes("gpt-") && !input.modelID.includes("oss") && !input.modelID.includes("gpt-4")
        if (tool.id === ApplyPatchTool.id) return usePatch
        if (tool.id === EditTool.id || tool.id === WriteTool.id) return !usePatch

        if (tool.id === GenerateImageTool.id || tool.id === GenerateVideoTool.id) {
          return imageProviderAvailable
        }
        if (tool.id === GenerateNarrationTool.id) return narrationProviderAvailable

        return true
      })

      return yield* Effect.forEach(
        filtered,
        Effect.fnUntraced(function* (definition: Tool.Def) {
          const tool = definition.id === "tool_search" && !allowTask ? catalog.searchWithoutTask : definition
          using _ = log.time(tool.id)
          const output = {
            description: tool.description,
            parameters: tool.parameters,
            jsonSchema: tool.jsonSchema,
          }
          yield* plugin.trigger("tool.definition", { toolID: tool.id }, output)
          const jsonSchema =
            output.parameters === tool.parameters || output.jsonSchema !== tool.jsonSchema
              ? output.jsonSchema
              : undefined
          return {
            id: tool.id,
            description: [
              output.description,
              tool.id === TaskTool.id ? yield* describeTask(input.agent, compact, session?.permission ?? []) : undefined,
              tool.id === SkillTool.id ? yield* describeSkill(input.agent) : undefined,
            ]
              .filter(Boolean)
              .join("\n"),
            parameters: output.parameters,
            jsonSchema,
            execute: tool.execute,
            capabilities: tool.capabilities,
            formatValidationError: tool.formatValidationError,
          }
        }),
        { concurrency: "unbounded" },
      )
    })

    const named: Interface["named"] = Effect.fn("ToolRegistry.named")(function* () {
      const s = yield* InstanceState.get(state)
      return { task: s.task, read: s.read }
    })

    const activeTools: Interface["activeTools"] = Effect.fn("ToolRegistry.activeTools")(function* (sessionID) {
      return yield* activation.list(sessionID)
    })

    const activateTools: Interface["activateTools"] = Effect.fn("ToolRegistry.activateTools")(
      function* (sessionID, toolIDs) {
        yield* activation.activate(sessionID, toolIDs)
      },
    )

    const reload = Effect.fn("ToolRegistry.reload")(function* () {
      yield* config.invalidate()
      yield* InstanceState.invalidate(state)
      return yield* ids()
    })

    return Service.of({ ids, all, named, tools, reload, activeTools, activateTools })
  }),
).pipe(
  // Collaboration services are self-contained (Database only). Providing them
  // here keeps `ToolRegistry.layer` usable on its own, which matters for tests
  // and for embedders that compose a minimal layer stack.
  Layer.provide(TeamLayer),
  Layer.provide(AgentTaskListLayer),
  Layer.provide(AgentMailboxLayer),
  Layer.provide(SessionUsage.defaultLayer),
  Layer.provide(HookLayer),
  Layer.provide(Goal.defaultLayer),
  Layer.provide(WorkflowDefaultLayer),
  Layer.provide(WorkflowPolicyLayer),
  Layer.provide(OrchestratorDefaultLayer),
  Layer.provide(ActivationLayer),
  Layer.provide(ReadState.defaultLayer),
  Layer.provide(PlanApproval.defaultLayer),
  Layer.provide(DocumentReview.defaultLayer),
  Layer.provide(CronDefaultLayer),
)

export const defaultLayer: Layer.Layer<Service> = Layer.suspend(() =>
  layer
    .pipe(
      Layer.provide(Config.defaultLayer),
      Layer.provide(Plugin.defaultLayer),
      Layer.provide(Question.defaultLayer),
      Layer.provide(Todo.defaultLayer),
      Layer.provide(Skill.defaultLayer),
      Layer.provide(Agent.defaultLayer),
      Layer.provide(Session.defaultLayer),
      Layer.provide(Layer.mergeAll(SessionStatus.defaultLayer, BackgroundJob.defaultLayer)),
      Layer.provide(Provider.defaultLayer),
      Layer.provide(Git.defaultLayer),
      Layer.provide(Reference.defaultLayer),
      Layer.provide(LSP.defaultLayer),
      Layer.provide(Instruction.defaultLayer),
      Layer.provide(AppFileSystem.defaultLayer),
      Layer.provide(Bus.layer),
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(Format.defaultLayer),
      Layer.provide(CrossSpawnSpawner.defaultLayer),
      Layer.provide(Ripgrep.defaultLayer),
      Layer.provide(Truncate.defaultLayer),
    )
    .pipe(
      Layer.provide(PluginRuntimeService.defaultLayer),
      Layer.provide(DatabaseModule.defaultLayer),
      Layer.provide(Evolution.defaultLayer),
      Layer.provide(MCP.defaultLayer),
      Layer.provide(AppProcess.defaultLayer),
      Layer.provide(BrowserService.defaultLayer),
      Layer.provide(RuntimeFlags.defaultLayer),
      Layer.provide(ClientCapabilities.defaultLayer),
      Layer.provide(Auth.defaultLayer),
      Layer.provide(Goal.defaultLayer),
      Layer.provide(WorkflowDefaultLayer),
      Layer.provide(OrchestratorDefaultLayer),
      Layer.provide(TeamLayer),
      Layer.provide(HookLayer),
      Layer.provide(AgentTaskListLayer),
      Layer.provide(AgentMailboxLayer),
      Layer.provide(SessionUsage.defaultLayer),
    ),
) as Layer.Layer<Service>

function isZodType(value: unknown): value is z.ZodType {
  return typeof value === "object" && value !== null && "_zod" in value
}

function isPluginTool(value: unknown): value is ToolDefinition {
  return typeof value === "object" && value !== null && "args" in value && "description" in value && "execute" in value
}

function isJsonSchemaDefinition(value: unknown): value is JSONSchema7Definition {
  return typeof value === "boolean" || (typeof value === "object" && value !== null && !Array.isArray(value))
}

function legacyJsonSchema(entries: [string, unknown][]): JSONSchema7 {
  const properties = Object.fromEntries(
    entries.filter((entry): entry is [string, JSONSchema7Definition] => isJsonSchemaDefinition(entry[1])),
  )
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
  }
}

function zodJsonSchema(schema: z.ZodType): JSONSchema7 {
  const result = normalizeZodJsonSchema(z.toJSONSchema(schema, { io: "input", metadata: zodMetadataRegistry(schema) }))
  if (!isJsonSchemaObject(result)) throw new Error("plugin tool Zod schema produced a non-object JSON Schema")
  const { $defs, ...rest } = result
  return (
    $defs && isJsonSchemaObject($defs) ? { ...rest, definitions: $defs as JSONSchema7["definitions"] } : rest
  ) as JSONSchema7
}

function zodMetadataRegistry(schema: z.ZodType) {
  const registry = z.registry<Record<string, unknown>>()
  const seen = new WeakSet<object>()
  const collect = (value: unknown) => {
    if (typeof value !== "object" || value === null) return
    if (seen.has(value)) return
    seen.add(value)

    if (isZodType(value)) {
      const metadata = typeof value.meta === "function" ? value.meta() : undefined
      const description = typeof value.description === "string" ? value.description : undefined
      const merged = {
        ...(metadata && typeof metadata === "object" ? metadata : {}),
        ...(description ? { description } : {}),
      }
      if (Object.keys(merged).length) registry.add(value, merged)
      collect(value._zod.def)
      return
    }

    for (const item of Object.values(value)) collect(item)
  }
  collect(schema)
  return registry
}

function normalizeZodJsonSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => normalizeZodJsonSchema(item))
  if (typeof value !== "object" || value === null) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter((entry) =>
        (entry[0] === "exclusiveMaximum" || entry[0] === "exclusiveMinimum") && typeof entry[1] === "boolean"
          ? false
          : true,
      )
      .map(([key, item]) => [key, normalizeZodJsonSchema(item)]),
  )
}

function isJsonSchemaObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export * as ToolRegistry from "./registry"
