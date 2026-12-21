import { expect, test } from "bun:test"
import { measureSessionScroll } from "./session-scroll-state"

test("skips layout reads for stale, detached, or auto-following targets", () => {
  const target = {
    isConnected: true,
    get clientHeight(): number {
      throw new Error("unexpected layout read")
    },
    scrollHeight: 0,
    scrollTop: 0,
  }
  expect(measureSessionScroll(target, undefined, false)).toBeUndefined()
  expect(measureSessionScroll(target, target, true)).toBeUndefined()
  expect(measureSessionScroll(target, target, false, { clientHeight: 500, scrollHeight: 2000, scrollTop: 250 }))
    .toEqual({ overflow: true, bottom: false, jump: true })
  target.isConnected = false
  expect(measureSessionScroll(target, target, false)).toBeUndefined()
})

test("reads viewport height once and preserves jump and bottom thresholds", () => {
  let reads = 0
  const target = {
    isConnected: true,
    get clientHeight() {
      reads++
      return 600
    },
    scrollHeight: 1_500,
    scrollTop: 299,
  }
  expect(measureSessionScroll(target, target, false)).toEqual({ overflow: true, bottom: false, jump: true })
  expect(reads).toBe(1)
  target.scrollTop = 300
  expect(measureSessionScroll(target, target, false)).toEqual({ overflow: true, bottom: false, jump: false })
  target.scrollTop = 898
  expect(measureSessionScroll(target, target, false)).toEqual({ overflow: true, bottom: true, jump: false })
  target.scrollHeight = 600
  target.scrollTop = 0
  expect(measureSessionScroll(target, target, false)).toEqual({ overflow: false, bottom: true, jump: false })
})
