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

const TURN_DELIVERY_LABELS = [
  "delivery.verified",
  "delivery.completed",
  "delivery.blocked",
  "delivery.failed",
  "delivery.unverified",
  "delivery.pending",
] as const

export type TurnDeliveryLabel = (typeof TURN_DELIVERY_LABELS)[number]

const isTurnDeliveryLabel = (value: unknown): value is TurnDeliveryLabel =>
  typeof value === "string" && (TURN_DELIVERY_LABELS as readonly string[]).includes(value)

export function restoreTurnDeliveryLabels(input: {
  notifications: readonly { type: string; directory?: string; session?: string; time?: number; metadata?: unknown }[]
  directory: string
  latestTurnBySession: ReadonlyMap<string, string>
  identity: (directory: string, session: string) => string
}) {
  const restored: Record<string, TurnDeliveryLabel> = {}
  const latestTerminal = new Map<string, { type: string; time: number; index: number }>()
  input.notifications.forEach((notification, index) => {
    if (
      notification.directory !== input.directory ||
      !notification.session ||
      (notification.type !== "turn-complete" && notification.type !== "error")
    )
      return
    const previous = latestTerminal.get(notification.session)
    const time = notification.time ?? 0
    if (!previous || time > previous.time || (time === previous.time && index > previous.index))
      latestTerminal.set(notification.session, { type: notification.type, time, index })
  })
  input.notifications.forEach((notification, index) => {
    if (notification.type !== "turn-complete" || notification.directory !== input.directory || !notification.session)
      return
    if (latestTerminal.get(notification.session)?.index !== index) return
    const latestTurnID = input.latestTurnBySession.get(notification.session)
    if (!latestTurnID || !notification.metadata || typeof notification.metadata !== "object") return
    const turnID: unknown = Reflect.get(notification.metadata, "turnID")
    const label: unknown = Reflect.get(notification.metadata, "deliveryKey")
    if (turnID !== latestTurnID || !isTurnDeliveryLabel(label)) return
    restored[input.identity(notification.directory, notification.session)] = label
  })
  return restored
}
