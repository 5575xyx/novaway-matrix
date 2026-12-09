const sixMonthsMs = 180 * 24 * 60 * 60 * 1_000

export function modelReleaseTimestamp(value: string | undefined) {
  if (!value) return
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return
  return timestamp
}

export function isRecentlyReleased(timestamp: number, now = Date.now()) {
  return Math.abs(timestamp - now) < sixMonthsMs
}
