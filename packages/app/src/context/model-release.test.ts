import { describe, expect, test } from "bun:test"
import { isRecentlyReleased, modelReleaseTimestamp } from "./model-release"

describe("model release dates", () => {
  test("parses ISO timestamps and rejects missing or invalid dates", () => {
    expect(modelReleaseTimestamp("2026-12-01T00:00:00.000Z")).toBe(Date.parse("2026-12-01T00:00:00.000Z"))
    expect(modelReleaseTimestamp("")).toBeUndefined()
    expect(modelReleaseTimestamp("not-a-date")).toBeUndefined()
  })

  test("matches the prior six 30-day-month window, including future dates", () => {
    const now = Date.parse("2026-12-09T00:00:00.000Z")
    const month = 30 * 24 * 60 * 60 * 1_000
    expect(isRecentlyReleased(now - 6 * month + 1, now)).toBe(true)
    expect(isRecentlyReleased(now - 6 * month, now)).toBe(false)
    expect(isRecentlyReleased(now + 6 * month - 1, now)).toBe(true)
    expect(isRecentlyReleased(now + 6 * month, now)).toBe(false)
  })
})
