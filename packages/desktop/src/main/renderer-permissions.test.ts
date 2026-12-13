import { expect, test } from "bun:test"
import { createRendererPermissionPolicy } from "./renderer-permissions"

const trusted = "https://renderer.invalid"

test("two windows in the same session keep independent permission ownership through close and reopen", () => {
  const policy = createRendererPermissionPolicy((url) => url === trusted)
  const closeFirst = policy.track(1)
  const closeSecond = policy.track(2)
  expect(policy.allows(1, "media", true, trusted)).toBe(true)
  expect(policy.allows(2, "media", true, trusted)).toBe(true)
  closeSecond()
  expect(policy.allows(2, "media", true, trusted)).toBe(false)
  expect(policy.allows(1, "media", true, trusted)).toBe(true)
  closeFirst()
  const closeNew = policy.track(3)
  expect(policy.allows(1, "notifications", false, trusted)).toBe(false)
  expect(policy.allows(3, "notifications", false, trusted)).toBe(true)
  closeNew()
  expect(policy.allows(3, "notifications", false, trusted)).toBe(false)
})

test("untracked guests, unknown origins and non-audio media are denied", () => {
  const policy = createRendererPermissionPolicy((url) => url === trusted)
  policy.track(1)
  expect(policy.allows(undefined, "media", true, trusted)).toBe(false)
  expect(policy.allows(2, "media", true, trusted)).toBe(false)
  expect(policy.allows(1, "media", true, "https://untrusted.invalid")).toBe(false)
  expect(policy.allows(1, "media", false, trusted)).toBe(false)
  expect(policy.allows(1, "geolocation", false, trusted)).toBe(false)
  expect(policy.allows(1, "clipboard-sanitized-write", false, trusted)).toBe(true)
})
