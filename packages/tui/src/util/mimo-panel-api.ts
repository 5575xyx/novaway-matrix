import type { NovawayClient } from "@novaway/sdk-v2-latest/v2"
import { rawClient } from "./raw-client"

// checkpoint / goal / workflow 这几个后端组已在服务端注册,但生成的类型化 SDK
// 尚未包含它们的方法。这里取底层 hey-api 客户端直连这些路由
// (字段名的坑见 raw-client.ts —— 之前写 `_client` 取到 undefined,
// 这几个面板一直在静默返回空列表)。
function raw(client: NovawayClient) {
  return rawClient(client)
}

// ---- 检查点 ----
export type CheckpointItem = {
  id: string
  sessionId: string
  name: string
  reason?: string
  tags: string[]
  createdAt: string
  updatedAt: string
}

export const checkpointApi = {
  async list(client: NovawayClient, sessionID: string): Promise<CheckpointItem[]> {
    const res = await raw(client).get({ url: `/session/${sessionID}/checkpoints` })
    if (res.error) return []
    return (res.data as CheckpointItem[]) ?? []
  },
  async create(client: NovawayClient, sessionID: string, name: string, reason?: string): Promise<boolean> {
    const res = await raw(client).post({ url: `/session/${sessionID}/checkpoints`, body: { name, reason } })
    return !res.error
  },
  async restore(client: NovawayClient, checkpointID: string): Promise<boolean> {
    const res = await raw(client).post({ url: `/checkpoints/${checkpointID}/restore` })
    return !res.error
  },
  async remove(client: NovawayClient, checkpointID: string): Promise<boolean> {
    const res = await raw(client).delete({ url: `/checkpoints/${checkpointID}` })
    return !res.error
  },
}

// ---- 目标 ----
export type GoalStatus = "blocked" | "paused" | "pending" | "in_progress" | "completed" | "cancelled"
export type GoalItem = {
  id: string
  title: string
  description?: string
  status: GoalStatus
  stop?: { reason: string; detail?: string }
  executionConfig?: { mode?: string; superAgentRunId?: string; maxIterations?: number; pauseRequested?: boolean }
  usage?: { tokens: number; maxTokens?: number; activeMs: number }
  priority: "high" | "medium" | "low"
  progress: number
  tags: string[]
  createdAt: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export const goalApi = {
  async list(client: NovawayClient, sessionID: string): Promise<GoalItem[]> {
    const res = await raw(client).get({ url: `/session/${sessionID}/goals` })
    if (res.error || !Array.isArray(res.data)) throw new Error("Failed to load goals")
    return res.data as GoalItem[]
  },
  async create(
    client: NovawayClient,
    sessionID: string,
    title: string,
    priority: "high" | "medium" | "low" = "medium",
  ): Promise<boolean> {
    const res = await raw(client).post({ url: `/session/${sessionID}/goals`, body: { title, priority } })
    return !res.error
  },
  async updateStatus(
    client: NovawayClient,
    sessionID: string,
    goal: GoalItem,
    status: GoalStatus,
    onWait?: (status: string) => void,
  ): Promise<boolean> {
    if (goal.status === "completed" || goal.status === "cancelled") return false
    if (status !== "paused" && status !== "cancelled" && status !== "in_progress") return false
    const url = `/session/${sessionID}/goals/${goal.id}`
    if (goal.executionConfig?.mode === "durable") {
      const id = goal.executionConfig.superAgentRunId
      if (!id || goal.status === "pending") return false
      const path = "/super-agent/runs/" + encodeURIComponent(id)
      const current = await raw(client).get({ url: path })
      const run = current.data
      if (current.error || !isRecord(run) || run.id !== id || !isRecord(run.goal)) return false
      if (run.goal.sessionId !== sessionID || run.goal.goalId !== goal.id) return false
      // Approval and review waits are also shown as paused in the goal list.
      const action = status === "paused" ? "pause" : status === "cancelled" ? "cancel" : "resume"
      if (action === "resume" && run.status !== "paused") {
        if (typeof run.status === "string") onWait?.(run.status)
        return false
      }
      if (action === "pause" && run.status !== "running" && run.status !== "planning") return false
      if (
        action === "cancel" &&
        !["paused", "planning", "running", "ready", "waiting_input", "waiting_approval", "needs_review"].includes(
          String(run.status),
        )
      )
        return false
      const response = await raw(client).post({ url: path + "/" + action, ...(action === "pause" ? { body: {} } : {}) })
      const updated = response.data
      return (
        !response.error &&
        isRecord(updated) &&
        updated.id === id &&
        updated.status === (status === "in_progress" ? "running" : status)
      )
    }
    const config = { maxIterations: 20, ...goal.executionConfig }
    if (status === "in_progress") {
      const start = goal.status === "pending"
      const res = await raw(client).post({
        url: `/session/${sessionID}/prompt_async`,
        body: {
          goalExecution: { ...config, goalId: goal.id },
          goalResumeOnly: !start,
          parts: start ? [{ type: "text", text: goal.description || goal.title }] : [],
        },
      })
      return !res.error
    }
    const res = await raw(client).patch({ url, body: { status } })
    return !res.error
  },
}

// ---- 工作流(执行引擎已接活:start 触发真实多步子代理编排,UI 轮询 run 状态)----
export type WorkflowStatus = "draft" | "running" | "paused" | "completed" | "failed"
export type WorkflowRunStatus = "pending" | "running" | "completed" | "failed"
export type WorkflowState = {
  currentStep: string
  completedSteps: string[]
  outputs: Record<string, unknown>
  startedAt?: string
  completedAt?: string
}
export type WorkflowItem = {
  id: string
  name: string
  description?: string
  status: WorkflowStatus
  steps: Array<{ id: string; name: string; type: string }>
  state?: WorkflowState | null
  createdAt: string
}
export type WorkflowRunItem = {
  id: string
  workflowId: string
  sessionId: string
  status: WorkflowRunStatus
  state?: WorkflowState | null
  error?: string
  startedAt?: string
  completedAt?: string
  createdAt: string
}
export type WorkflowTemplateItem = {
  id: string
  name: string
  description: string
  steps: number
}

export const workflowApi = {
  async list(client: NovawayClient, sessionID: string): Promise<WorkflowItem[]> {
    const res = await raw(client).get({ url: `/session/${sessionID}/workflows` })
    if (res.error) return []
    return (res.data as WorkflowItem[]) ?? []
  },
  async create(client: NovawayClient, sessionID: string, name: string): Promise<boolean> {
    const res = await raw(client).post({ url: `/session/${sessionID}/workflows`, body: { name, steps: [] } })
    return !res.error
  },
  async listTemplates(client: NovawayClient): Promise<WorkflowTemplateItem[]> {
    const res = await raw(client).get({ url: `/workflow-templates` })
    if (res.error) return []
    return (res.data as WorkflowTemplateItem[]) ?? []
  },
  async createFromTemplate(
    client: NovawayClient,
    sessionID: string,
    template: string,
    name?: string,
  ): Promise<boolean> {
    const res = await raw(client).post({
      url: `/session/${sessionID}/workflows/from-template`,
      body: { template, ...(name ? { name } : {}) },
    })
    return !res.error
  },
  async listRuns(client: NovawayClient, workflowID: string): Promise<WorkflowRunItem[]> {
    const res = await raw(client).get({ url: `/workflows/${workflowID}/runs` })
    if (res.error) return []
    return (res.data as WorkflowRunItem[]) ?? []
  },
  async start(client: NovawayClient, workflowID: string): Promise<boolean> {
    const res = await raw(client).post({ url: `/workflows/${workflowID}/start` })
    return !res.error
  },
  async remove(client: NovawayClient, workflowID: string): Promise<boolean> {
    const res = await raw(client).delete({ url: `/workflows/${workflowID}` })
    return !res.error
  },
}

// ---- 编排(多代理协调:按依赖拓扑并发派生子代理,结果在任务间传递)----
export type OrchestratorPlanStatus = "draft" | "running" | "completed" | "failed"
export type OrchestratorTaskStatus = "pending" | "running" | "completed" | "failed"
export type OrchestratorTaskItem = {
  id: string
  name: string
  type: "agent" | "tool" | "skill"
  config: Record<string, unknown>
  dependencies: string[]
  status: OrchestratorTaskStatus
  result?: unknown
  error?: string
}
export type OrchestratorPlanItem = {
  id: string
  sessionId: string
  name: string
  tasks: OrchestratorTaskItem[]
  status: OrchestratorPlanStatus
  error?: string
  createdAt: string
  updatedAt: string
}

export const orchestratorApi = {
  async list(client: NovawayClient, sessionID: string): Promise<OrchestratorPlanItem[]> {
    const res = await raw(client).get({ url: `/session/${sessionID}/orchestrator/plans` })
    if (res.error) return []
    return (res.data as OrchestratorPlanItem[]) ?? []
  },
  async get(client: NovawayClient, planID: string): Promise<OrchestratorPlanItem | undefined> {
    const res = await raw(client).get({ url: `/orchestrator/plans/${planID}` })
    if (res.error) return undefined
    return res.data as OrchestratorPlanItem
  },
  async create(
    client: NovawayClient,
    sessionID: string,
    name: string,
    tasks: Array<Pick<OrchestratorTaskItem, "name" | "type" | "config" | "dependencies">>,
  ): Promise<boolean> {
    const res = await raw(client).post({
      url: `/session/${sessionID}/orchestrator/plans`,
      body: { name, tasks },
    })
    return !res.error
  },
  async execute(client: NovawayClient, planID: string): Promise<boolean> {
    const res = await raw(client).post({ url: `/orchestrator/plans/${planID}/execute` })
    return !res.error
  },
  async remove(client: NovawayClient, planID: string): Promise<boolean> {
    const res = await raw(client).delete({ url: `/orchestrator/plans/${planID}` })
    return !res.error
  },
}
