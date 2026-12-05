import type { SessionStatus } from "@novaway/sdk/v2/client"

type StatusMap = Record<string, SessionStatus>
const liveStatus = new WeakMap<object, { revision: number; sessions: Map<string, number> }>()

export function markSessionStatusEvent(owner: object, sessionID: string) {
  const state = liveStatus.get(owner) ?? { revision: 0, sessions: new Map<string, number>() }
  state.sessions.set(sessionID, ++state.revision)
  liveStatus.set(owner, state)
}

export function captureSessionStatusSnapshot(owner: object) {
  const revision = liveStatus.get(owner)?.revision ?? 0
  const changed = (sessionID: string) => (liveStatus.get(owner)?.sessions.get(sessionID) ?? 0) > revision
  return {
    changed,
    merge(current: StatusMap, snapshot: StatusMap): StatusMap {
      const next = { ...snapshot }
      for (const id of new Set([...Object.keys(current), ...Object.keys(snapshot)])) {
        if (!changed(id)) continue
        const status = current[id]
        if (status) next[id] = status
        else delete next[id]
      }
      return next
    },
  }
}
