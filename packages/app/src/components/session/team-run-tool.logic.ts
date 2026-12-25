export type TeamRunState =
  | "queued"
  | "planning"
  | "running"
  | "awaiting_approval"
  | "needs_review"
  | "paused"
  | "blocked"
  | "done"
  | "partial"
  | "failed"
  | "exceeded"
  | "cancelled"
  | "unknown"

const STATES = new Set<TeamRunState>([
  "queued",
  "planning",
  "running",
  "awaiting_approval",
  "needs_review",
  "paused",
  "blocked",
  "done",
  "partial",
  "failed",
  "exceeded",
  "cancelled",
])

/** The run API has had a few historical spellings; keep the chat row stable across them. */
export function normalizeTeamRunState(value: unknown): TeamRunState {
  if (typeof value !== "string") return "unknown"
  if (value === "waiting_approval" || value === "waiting_for_approval") return "awaiting_approval"
  if (value === "completed" || value === "succeeded" || value === "success") return "done"
  if (value === "pending" || value === "waiting") return "queued"
  return STATES.has(value as TeamRunState) ? (value as TeamRunState) : "unknown"
}

export function teamRunDisplayState(input: {
  run?: { state?: unknown; phase?: unknown }
  metadataState?: unknown
  toolStatus?: string
}): TeamRunState {
  if (input.run?.state === "running" && !input.run.phase) return "queued"
  const state = normalizeTeamRunState(input.run?.state ?? input.metadataState)
  if (state !== "unknown") return state
  if (input.toolStatus === "error") return "failed"
  if (input.toolStatus === "pending" || input.toolStatus === "running") return "running"
  // A completed tool call is only a receipt, not a completed team run.
  return "unknown"
}

export function teamRunExecutor(input: { expert?: unknown; team?: unknown }): "expert" | "team" {
  return typeof input.expert === "string" && input.expert.length > 0 ? "expert" : "team"
}

export function teamRunStateLabelKey(state: TeamRunState) {
  return `team.run.tool.state.${state}` as const
}

const PHASES = new Set([
  "understanding",
  "planning",
  "working",
  "executing",
  "running",
  "reviewing",
  "delivering",
  "rework",
  "verify-merged",
])

const ASSIGNMENT_STATES = new Set([
  "created",
  "delivered",
  "accepted",
  "running",
  "waiting",
  "blocked",
  "reported",
  "verifying",
  "succeeded",
  "failed",
  "cancelled",
  "expired",
  "needs_review",
])

export function teamRunPhaseLabelKey(value: unknown) {
  const phase = typeof value === "string" ? value : ""
  return `team.run.tool.phase.${PHASES.has(phase) ? phase : "other"}` as const
}

export function teamRunAssignmentLabelKey(value: unknown) {
  const status = typeof value === "string" ? value : ""
  return `team.run.tool.assignment.${ASSIGNMENT_STATES.has(status) ? status : "other"}` as const
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

/** Keep the chat card useful without dumping arbitrary worker payloads into the transcript. */
export function teamRunAssignmentDetails(reportValue: unknown, verificationValue: unknown) {
  const report = record(reportValue)
  const verification = record(verificationValue)
  const summary = typeof report?.summary === "string" ? report.summary.trim() : ""
  const outcome = typeof verification?.outcome === "string" ? verification.outcome : ""
  const verificationSummary =
    typeof verification?.summary === "string"
      ? verification.summary.trim()
      : typeof verification?.reason === "string"
        ? verification.reason.trim()
        : ""
  const rawBlockers = Array.isArray(report?.blockers) ? report.blockers : []
  const blockerDetails = rawBlockers
    .flatMap((value) => {
      const item = record(value)
      const detail =
        typeof value === "string"
          ? value.trim()
          : ([item?.summary, item?.reason, item?.message, item?.description]
              .find((text): text is string => typeof text === "string" && text.trim().length > 0)
              ?.trim() ?? "")
      return detail ? [detail.length > 140 ? `${detail.slice(0, 140).trimEnd()}…` : detail] : []
    })
    .slice(0, 2)
  return {
    summary: summary.length > 240 ? `${summary.slice(0, 240).trimEnd()}…` : summary,
    verificationOutcome: ["succeeded", "failed", "needs_review"].includes(outcome) ? outcome : "",
    verificationSummary:
      verificationSummary.length > 180 ? `${verificationSummary.slice(0, 180).trimEnd()}…` : verificationSummary,
    blockers: rawBlockers.length,
    blockerDetails,
  }
}

export function teamRunLatestAssignments<
  T extends { id?: unknown; taskID?: unknown; attempt?: unknown; updatedAt?: unknown },
>(assignments: readonly T[]) {
  const latestByTask = new Map<string, T>()
  assignments.forEach((item, index) => {
    const key = typeof item.taskID === "string" ? item.taskID : typeof item.id === "string" ? item.id : `row-${index}`
    const previous = latestByTask.get(key)
    if (!previous || Number(item.attempt ?? 0) > Number(previous.attempt ?? 0)) {
      latestByTask.set(key, item)
      return
    }
    if (
      Number(item.attempt ?? 0) === Number(previous.attempt ?? 0) &&
      Number(item.updatedAt ?? 0) > Number(previous.updatedAt ?? 0)
    ) {
      latestByTask.set(key, item)
    }
  })
  return [...latestByTask.values()].sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0))
}

export function teamRunAssignmentProgress(
  assignments: readonly { id?: unknown; taskID?: unknown; attempt?: unknown; status?: unknown; updatedAt?: unknown }[],
) {
  const latest = teamRunLatestAssignments(assignments)
  const total = latest.length
  const done = latest.filter((item) => item.status === "succeeded").length
  const attention = latest.filter((item) =>
    ["failed", "blocked", "needs_review", "expired"].includes(String(item.status)),
  ).length
  return { total, done, attention, percent: total ? Math.round((done / total) * 100) : 0 }
}

export function teamRunIsActive(value: unknown) {
  return ["queued", "planning", "running"].includes(normalizeTeamRunState(value))
}

export function teamRunIsTerminal(value: unknown) {
  return ["done", "partial", "failed", "exceeded", "cancelled"].includes(normalizeTeamRunState(value))
}

export function teamRunPollDelay(state: unknown, hasDetail: boolean, consecutiveFailures: number, isVisible = true) {
  if (hasDetail && teamRunIsTerminal(state)) return undefined
  if (consecutiveFailures > 0) {
    const retry = Math.min(30_000, 5_000 * 2 ** Math.min(consecutiveFailures - 1, 3))
    return isVisible ? retry : Math.max(30_000, retry)
  }
  if (teamRunIsActive(state)) return isVisible ? 2_500 : 30_000
  if (["awaiting_approval", "needs_review", "paused", "blocked"].includes(normalizeTeamRunState(state)))
    return isVisible ? 15_000 : 60_000
  // Keep retrying while no authoritative run snapshot is available, even if the tool receipt looks terminal.
  return isVisible ? 5_000 : 30_000
}

export function teamRunIsWaitingForUser(value: unknown) {
  const state = normalizeTeamRunState(value)
  return state === "awaiting_approval" || state === "needs_review"
}

/**
 * 行内状态图标。团队运行一旦落到终态失败（failed/exceeded/cancelled），
 * 不能只靠徽标变红而让主状态还画成完成的绿勾；没有权威 run 快照时才回退
 * 到工具调用本身的 status。
 */
export function teamRunStatus(state: unknown, toolStatus: string | undefined) {
  const normalized = normalizeTeamRunState(state)
  if (teamRunIsActive(normalized)) return "running"
  if (["failed", "exceeded", "cancelled"].includes(normalized)) return "error"
  if (normalized !== "unknown") return "completed"
  return toolStatus === "error" ? "error" : "completed"
}

/** States that should stay visible because they are incomplete or need user attention. */
export function teamRunNeedsAttention(value: unknown) {
  return ["awaiting_approval", "needs_review", "paused", "blocked", "partial", "failed", "exceeded"].includes(
    normalizeTeamRunState(value),
  )
}
export function teamRunNeedsSyncAttention(runID: unknown, syncStatus: unknown) {
  return typeof runID === "string" && runID.length > 0 && ["stale", "unavailable"].includes(String(syncStatus))
}

export function teamRunPolicy(input: { allowWrites?: unknown; readOnly?: unknown }) {
  // The persisted run is authoritative. Before it exists, team_run's conservative
  // default is read-only; this prevents a missing metadata field from looking approved.
  if (input.readOnly === true) return "read-only" as const
  if (input.readOnly === false || input.allowWrites === true) return "write" as const
  return "read-only" as const
}

export function teamRunPolicyLabelKey(policy: ReturnType<typeof teamRunPolicy>) {
  return policy === "write" ? "team.run.tool.policy.write" : "team.run.tool.policy.readOnly"
}

export function teamRunApprovalLabelKey(input: { state: unknown; policy: ReturnType<typeof teamRunPolicy> }) {
  const state = normalizeTeamRunState(input.state)
  if (state === "awaiting_approval") return "team.run.tool.approval.waiting"
  if (state === "needs_review") return "team.run.tool.approval.review"
  return input.policy === "read-only" ? "team.run.tool.approval.auto" : "team.run.tool.approval.guarded"
}
