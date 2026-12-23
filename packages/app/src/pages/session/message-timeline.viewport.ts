export type TimelineViewportAnchor = { key: string; offset: number }

// A turn can span several rows. Retain recently crossed rows on reversals
// without mounting unseen history. The timeline releases them on scroll idle.
export function timelineScrollTrail(keys: readonly string[], mounted: ReadonlySet<string>, first: number, last: number) {
  // Keep a wide reversal buffer while the mounted set is small. Once a fast
  // scroll has accumulated many rows, shrink it so retained history stays bounded.
  const trailRows = mounted.size > 96 ? 16 : 48
  const trail: string[] = []
  // Measurements can shift either viewport edge by several items in one frame.
  // Cover both sides of each edge, even for a range full of zero-height rows.
  const headEnd = Math.min(first + 8, last)
  for (let i = Math.max(0, first - trailRows); i <= headEnd && i < keys.length; i++) {
    if (mounted.has(keys[i]!)) trail.push(keys[i]!)
  }
  for (let i = Math.max(headEnd + 1, last - 8); i <= last + trailRows && i < keys.length; i++) {
    if (mounted.has(keys[i]!)) trail.push(keys[i]!)
  }
  return trail
}

export function resolveTimelineViewportAnchor(
  anchor: TimelineViewportAnchor,
  keys: readonly string[],
  positions?: ReadonlyMap<string, number>,
) {
  const hint = positions?.get(anchor.key)
  // Duplicate rows are collapsed in the virtual list but not in the source positions.
  const index = hint !== undefined && keys[hint] === anchor.key ? hint : keys.indexOf(anchor.key)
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
