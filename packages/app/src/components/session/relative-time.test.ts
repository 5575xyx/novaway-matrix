import { describe, expect, test } from "bun:test"
import { formatRelativeTime } from "./relative-time"

describe("formatRelativeTime", () => {
  test("formats relative dates using the requested locale", () => {
    const now = Date.parse("2026-12-09T12:00:00.000Z")
    expect(formatRelativeTime(now - 24 * 60 * 60 * 1_000, "en", now)).toBe("1 day ago")
    expect(formatRelativeTime(now + 10 * 24 * 60 * 60 * 1_000, "en", now)).toBe("in 10 days")
    expect(formatRelativeTime(now + 10 * 24 * 60 * 60 * 1_000, "ja", now)).toBe("10 日後")
  })

  test("uses the closest rounded unit and accepts epoch timestamps", () => {
    const now = Date.parse("2026-12-09T12:00:00.000Z")
    expect(formatRelativeTime(now, "en", now)).toBe("in 0 seconds")
    expect(formatRelativeTime(now + 30 * 24 * 60 * 60 * 1_000, "en", now)).toBe("in 1 month")
    expect(formatRelativeTime(0, "en", now)).toBe("57 years ago")
  })
})
