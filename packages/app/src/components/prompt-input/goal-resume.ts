export const GOAL_RESUME_LEASE_RETRY_MS = 61_000
export const GOAL_RESUME_START_TIMEOUT_MS = 70_000
export const GOAL_RESUME_STATUS_RETRY_MS = 500
export const GOAL_RESUME_STATUS_FAILURE_LIMIT = 3

export function goalResumeStarted(input: { sessionBusy: boolean; goalStatus?: string }) {
  return input.sessionBusy || input.goalStatus === "completed"
}

export function shouldRetryGoalResume(input: {
  sessionBusy: boolean
  goalStatus?: string
  elapsedMs: number
  retried: boolean
}) {
  return (
    !input.retried &&
    !input.sessionBusy &&
    (input.goalStatus === "paused" || input.goalStatus === "blocked" || input.goalStatus === "in_progress") &&
    input.elapsedMs >= GOAL_RESUME_LEASE_RETRY_MS
  )
}

export function goalNeedsRecovery(input: {
  goalStatus?: string
  runLeaseUntil?: number
  sessionIdle: boolean
  now: number
}) {
  return (
    input.goalStatus === "in_progress" &&
    input.sessionIdle &&
    input.runLeaseUntil !== undefined &&
    input.runLeaseUntil <= input.now
  )
}

export function goalResumeFailed(input: { sessionBusy: boolean; errorObserved: boolean }) {
  return !input.sessionBusy && input.errorObserved
}

export function goalResumeStatusUnavailable(input: { consecutiveFailures: number }) {
  return input.consecutiveFailures >= GOAL_RESUME_STATUS_FAILURE_LIMIT
}

export type RecoverableGoal = {
  id: string
  title: string
  status: string
  createdAt?: string | number
  updatedAt?: string | number
  executionConfig?: { mode?: string }
}

function goalTimestamp(value: string | number | undefined) {
  if (typeof value === "number") return value
  if (typeof value === "string") return Date.parse(value)
  return 0
}

export function latestRecoverableGoal(goals: readonly RecoverableGoal[]) {
  return goals
    .filter((goal) => goal.status === "paused" || goal.status === "blocked" || goal.status === "in_progress")
    .slice()
    .sort((left, right) => goalTimestamp(right.updatedAt) - goalTimestamp(left.updatedAt))[0]
}

export type GoalRuntime = {
  activeMs?: number
  stop?: { reason: string; detail?: string }
  usage?: { tokens: number; maxTokens?: number; activeMs: number; maxActiveMs?: number; turns: number }
}
