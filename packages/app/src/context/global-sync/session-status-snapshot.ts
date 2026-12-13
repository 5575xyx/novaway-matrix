import type { SessionStatus } from "@novaway/sdk/v2/client"

type StatusMap = Record<string, SessionStatus>
// Only in-flight snapshots need event history. Idle workspaces retain no session IDs.
const snapshots = new WeakMap<object, Set<Set<string>>>()

export function markSessionStatusEvent(owner: object, sessionID: string) {
  const pending = snapshots.get(owner)
  if (!pending) return
  for (const changes of pending) changes.add(sessionID)
}

export function captureSessionStatusSnapshot(owner: object) {
  const pending = snapshots.get(owner) ?? new Set<Set<string>>()
  const changes = new Set<string>()
  pending.add(changes)
  snapshots.set(owner, pending)
  const changed = (sessionID: string) => changes.has(sessionID)
  return {
    changed,
    dispose() {
      pending.delete(changes)
      changes.clear()
      if (!pending.size && snapshots.get(owner) === pending) snapshots.delete(owner)
    },
    merge(current: StatusMap, snapshot: StatusMap): StatusMap {
      const next = { ...snapshot }
      for (const id of changes) {
        const status = current[id]
        if (status) next[id] = status
        else delete next[id]
      }
      return next
    },
  }
}
