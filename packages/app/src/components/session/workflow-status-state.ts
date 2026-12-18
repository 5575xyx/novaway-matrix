import type { useSDK } from "@/context/sdk"

export type WorkflowState = {
  turnID?: string
  route?: string
  phase?: string
  routeLocked?: boolean
  questionCalls?: number
  questionBudget?: number
  verificationStatus?: string
  deliveryStatus?: string
  revision?: number
}

export type WorkflowStatePatch = Pick<WorkflowState, "route" | "phase" | "verificationStatus" | "deliveryStatus">
export type WorkflowSDK = ReturnType<typeof useSDK>
export type WorkflowConflict = { base: WorkflowState; local: WorkflowState; remote: WorkflowState }

const reasonKeys = {
  passed: "delivery.passed",
  failed: "delivery.failed",
  missing: "delivery.missing",
  running: "delivery.running",
  partial: "delivery.partial",
  skipped: "delivery.skipped",
  not_required: "delivery.notRequired",
  unverified: "delivery.unverified",
  pending: "delivery.pending",
} as const

export function verificationHistory(events: unknown, sessionID: string, turnID: string) {
  if (!Array.isArray(events)) return []
  return events.flatMap((event: unknown) => {
    if (!event || typeof event !== "object") return []
    const row = event as Record<string, unknown>
    if (row.session_id !== sessionID || row.turn_id !== turnID || row.type !== "verification.changed") return []
    if (!row.payload || typeof row.payload !== "object") return []
    const payload = row.payload as Record<string, unknown>
    const reason =
      payload.status === "failed"
        ? "failed"
        : payload.reason === "passed" && payload.status !== "passed"
          ? "unverified"
          : (payload.reason ?? payload.status)
    const key =
      typeof reason === "string" && Object.hasOwn(reasonKeys, reason)
        ? reasonKeys[reason as keyof typeof reasonKeys]
        : "delivery.unverified"
    const count = payload.fileCount
    return [
      {
        key,
        count: typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : undefined,
      },
    ] as const
  })
}

const phaseOrder = [
  "intake",
  "grill-me",
  "design",
  "plan",
  "implementation",
  "review",
  "verification",
  "delivery",
  "completed",
  "blocked",
]

export function turnDeliveryKey(state: WorkflowState | undefined, turnID: string | undefined) {
  if (turnID && state?.turnID === turnID) return deliveryKey(state)
}

export function deliveryKey(state?: WorkflowState) {
  if (!state) return
  const normalized = normalizeWorkflowState(state)
  if (normalized.phase === "blocked" || normalized.deliveryStatus === "blocked") {
    if (normalized.verificationStatus === "failed") return "delivery.failed"
    if (normalized.verificationStatus === "unverified") return "delivery.unverified"
    if (normalized.verificationStatus === "pending") return "delivery.pending"
    return "delivery.blocked"
  }
  if (normalized.phase === "completed")
    return normalized.verificationStatus === "passed" ? "delivery.verified" : "delivery.completed"
}

function normalizeWorkflowState(state: WorkflowState): WorkflowState {
  if (state.phase !== "completed" && state.deliveryStatus !== "completed") return state
  const verified = state.verificationStatus === "passed" || state.verificationStatus === "not_required"
  if (verified && state.phase === "completed" && state.deliveryStatus === "completed") return state
  return { ...state, phase: "blocked", deliveryStatus: "blocked" }
}

function workflowURL(sdk: Pick<WorkflowSDK, "url">, id: string, directory?: string) {
  const query = directory ? "?directory=" + encodeURIComponent(directory) : ""
  return `${sdk.url}/session/${encodeURIComponent(id)}/workflow-state${query}`
}

export async function readWorkflowState(
  sdk: Pick<WorkflowSDK, "url" | "request"> & Partial<Pick<WorkflowSDK, "directory">>,
  id: string,
  directory = sdk.directory,
): Promise<WorkflowState | undefined> {
  try {
    const response = await sdk.request(workflowURL(sdk, id, directory), { signal: AbortSignal.timeout(4000) })
    if (!response.ok) return undefined
    const body = await response.text()
    if (!body.trim()) return undefined
    const state = JSON.parse(body)
    if (!state || typeof state !== "object" || Array.isArray(state)) return
    return normalizeWorkflowState(state)
  } catch {
    // The endpoint is optional for older servers and may return an empty body
    // while a session is being created. Status UI should stay silent in either case.
    return undefined
  }
}

export function mergeWorkflowState(base: WorkflowState, local: WorkflowState, remote: WorkflowState): WorkflowState {
  if (base.turnID !== remote.turnID || local.turnID !== remote.turnID) return remote
  const choose = <K extends keyof WorkflowState>(key: K) =>
    local[key] !== base[key] && remote[key] === base[key] ? local[key] : remote[key]
  const localPhase = phaseOrder.indexOf(local.phase ?? "")
  const remotePhase = phaseOrder.indexOf(remote.phase ?? "")
  return normalizeWorkflowState({
    ...remote,
    route: choose("route"),
    // A phase can only move forward. This prevents a stale browser from
    // taking a workflow back to an earlier phase after a conflict.
    phase: localPhase > remotePhase ? local.phase : remote.phase,
    verificationStatus: choose("verificationStatus"),
    deliveryStatus: choose("deliveryStatus"),
  })
}

export function patchFrom(remote: WorkflowState, merged: WorkflowState): WorkflowStatePatch {
  const patch: WorkflowStatePatch = {}
  for (const key of ["route", "phase", "verificationStatus", "deliveryStatus"] as const) {
    if (merged[key] !== undefined && merged[key] !== remote[key]) patch[key] = merged[key]
  }
  return patch
}

export async function updateWorkflowState(
  sdk: WorkflowSDK,
  id: string,
  base: WorkflowState,
  patch: WorkflowStatePatch,
): Promise<{ state?: WorkflowState; conflict?: WorkflowConflict; error?: string }> {
  const expectedRevision = base.revision ?? 0
  const directory = sdk.directory
  try {
    const response = await sdk.request(workflowURL(sdk, id, directory), {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision, patch }),
    })
    if (response.status === 409) {
      const remote = await readWorkflowState(sdk, id, directory)
      if (!remote) return { error: "无法加载冲突后的最新 Workflow 状态" }
      if (base.turnID !== remote.turnID) return { state: remote, error: "任务已切换，未应用旧任务的修改" }
      const conflictBase = base
      const local = { ...conflictBase, ...patch }
      return { conflict: { base: conflictBase, local, remote } }
    }
    if (!response.ok) return { error: `Workflow 状态更新失败（${response.status}）` }
    return { state: normalizeWorkflowState((await response.json()) as WorkflowState) }
  } catch {
    return { error: "无法连接 Workflow 服务" }
  }
}
