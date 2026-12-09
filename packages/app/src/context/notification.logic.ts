export const TEAM_RUN_ATTENTION_STATES = new Set([
  "done",
  "partial",
  "failed",
  "awaiting_approval",
  "needs_review",
  "blocked",
])

/** A durable run notification is emitted only on an observed state edge. */
export const shouldNotifyTeamRun = (input: { initialized: boolean; previous?: string; state: string }) =>
  input.initialized &&
  input.previous !== undefined &&
  input.previous !== input.state &&
  TEAM_RUN_ATTENTION_STATES.has(input.state)

/** Prevents an SSE edge and its fallback poll from emitting duplicate notifications. */
export const shouldNotifyTeamRunTransition = (input: { from: string; state: string; lastNotifiedState?: string }) =>
  shouldNotifyTeamRun({ initialized: true, previous: input.from, state: input.state }) &&
  input.lastNotifiedState !== input.state
