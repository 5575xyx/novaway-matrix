export type TimelineViewportAnchor = { key: string; offset: number }

// Virtua buffers ahead of motion only. Keep a small trail on either edge
// for direction changes, without mounting any new rows to populate it.
export function timelineScrollTrail(keys: readonly string[], mounted: ReadonlySet<string>, first: number, last: number) {
  const trail: string[] = []
  for (let i = Math.max(0, first - 6); i <= first && i < keys.length; i++) {
    if (mounted.has(keys[i]!)) trail.push(keys[i]!)
  }
  for (let i = Math.max(first + 1, last); i <= last + 6 && i < keys.length; i++) {
    if (mounted.has(keys[i]!)) trail.push(keys[i]!)
  }
  return trail
}

export function resolveTimelineViewportAnchor(anchor: TimelineViewportAnchor, keys: readonly string[]) {
  const index = keys.indexOf(anchor.key)
  if (index < 0) return
  return { index, offset: anchor.offset }
}

export const TIMELINE_RECOVERY_WINDOW = 48

/** Bound DOM work without changing the loaded history or its ordering. */
export function timelineRecoveryWindow(keys: readonly string[], anchorKey?: string) {
  const maxStart = Math.max(0, keys.length - TIMELINE_RECOVERY_WINDOW)
  const anchor = anchorKey === undefined ? -1 : keys.indexOf(anchorKey)
  const start = anchor < 0 ? maxStart : Math.min(maxStart, Math.max(0, anchor - (TIMELINE_RECOVERY_WINDOW >> 1)))
  const end = Math.min(keys.length, start + TIMELINE_RECOVERY_WINDOW)
  return { start, end, keys: keys.slice(start, end) }
}
