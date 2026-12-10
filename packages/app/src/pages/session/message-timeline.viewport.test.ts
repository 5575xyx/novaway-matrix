import { expect, test } from "bun:test"
import {
  resolveTimelineViewportAnchor,
  timelineRecoveryWindow,
  TIMELINE_RECOVERY_WINDOW,
} from "./message-timeline.viewport"

test("restores the same row and within-row offset after history insertion", () => {
  const anchor = { key: "reading", offset: 28 }
  expect(resolveTimelineViewportAnchor(anchor, ["reading", "newer"])).toEqual({ index: 0, offset: 28 })
  expect(resolveTimelineViewportAnchor(anchor, ["older", "reading", "newer"])).toEqual({ index: 1, offset: 28 })
})

test("does not jump to an unrelated row when the anchored key disappears", () => {
  expect(resolveTimelineViewportAnchor({ key: "removed", offset: 15 }, ["unrelated"])).toBeUndefined()
})

test("caps a long history and allows walking through it without skipping rows", () => {
  const keys = Array.from({ length: 10_000 }, (_, index) => `row-${index}`)
  const latest = timelineRecoveryWindow(keys)
  expect(latest.keys).toEqual(keys.slice(-TIMELINE_RECOVERY_WINDOW))
  let page = timelineRecoveryWindow(keys, keys[0])
  let reached = 0
  while (true) {
    expect(page.start <= reached).toBe(true)
    expect(page.keys.length).toBeLessThanOrEqual(TIMELINE_RECOVERY_WINDOW)
    reached = page.end
    if (reached === keys.length) break
    page = timelineRecoveryWindow(keys, keys[reached])
  }
  const previous = timelineRecoveryWindow(keys, keys[latest.start - 1])
  expect(previous.start).toBeLessThan(latest.start)
  expect(previous.end).toBeGreaterThan(latest.start)
})

test("keeps a historical target mounted as new output arrives or older history is prepended", () => {
  const keys = Array.from({ length: 300 }, (_, index) => `row-${index}`)
  const anchor = keys[100]
  const initial = timelineRecoveryWindow(keys, anchor)
  const updated = timelineRecoveryWindow(["prepended", ...keys, "streamed"], anchor)
  expect(updated.keys).toEqual(initial.keys)
  expect(updated.keys).toContain(anchor)
  expect(timelineRecoveryWindow(["one", "two"], "missing").keys).toEqual(["one", "two"])
})
