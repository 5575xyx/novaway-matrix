import { expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { createKeepAwake } from "./keep-awake"

function fixture() {
  const live = new Set<number>()
  let next = 0
  const awake = createKeepAwake({
    start: () => {
      const id = next++
      live.add(id)
      return id
    },
    isStarted: (id) => live.has(id),
    stop: (id) => live.delete(id),
  })
  const events = new EventEmitter()
  const sender = Object.assign(events, { isDestroyed: () => false, getType: () => "window" })
  return { awake, live, sender, events }
}

test("repeated toggles never accumulate blockers or teardown listeners", () => {
  const f = fixture()
  for (let index = 0; index < 1000; index++) {
    f.awake.set(f.sender, true)
    f.awake.set(f.sender, true)
    f.awake.set(f.sender, false)
  }
  expect(f.live.size).toBe(0)
  expect(f.events.eventNames()).toEqual([])
})

test("crash, native invalidation and final destruction release only the current request", () => {
  const f = fixture()
  f.awake.set(f.sender, true)
  f.events.emit("render-process-gone")
  expect(f.live.size).toBe(0)
  expect(f.events.eventNames()).toEqual([])
  f.awake.set(f.sender, true)
  f.live.clear()
  expect(f.awake.get(f.sender)).toBe(false)
  f.awake.set(f.sender, true)
  expect(f.live.size).toBe(1)
  f.events.emit("destroyed")
  expect(f.live.size).toBe(0)
  expect(f.events.eventNames()).toEqual([])
})
