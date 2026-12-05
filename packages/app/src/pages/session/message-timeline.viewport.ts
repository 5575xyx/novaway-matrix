export type TimelineViewportAnchor = { key: string; offset: number }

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
