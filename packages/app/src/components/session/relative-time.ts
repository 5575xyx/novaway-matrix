const dayMs = 24 * 60 * 60 * 1_000
const units = [
  ["year", 365 * dayMs],
  ["month", 30 * dayMs],
  ["day", dayMs],
  ["hour", 60 * 60 * 1_000],
  ["minute", 60 * 1_000],
  ["second", 1_000],
] as const satisfies readonly (readonly [Intl.RelativeTimeFormatUnit, number])[]
const formatters = new Map<string, Intl.RelativeTimeFormat>()

export function formatRelativeTime(timestamp: number, locale: string, now = Date.now()) {
  const formatter = formatters.get(locale) ?? new Intl.RelativeTimeFormat(locale, { numeric: "always" })
  formatters.set(locale, formatter)
  const elapsed = timestamp - now
  const [unit, size] = units.find(([, duration]) => Math.round(elapsed / duration) !== 0) ?? units[units.length - 1]
  return formatter.format(Math.round(elapsed / size), unit)
}
