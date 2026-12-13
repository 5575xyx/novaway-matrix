import { expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { createStreamRegistry } from "./android-stream-registry"

class Owner extends EventEmitter {
  destroyed = false
  isDestroyed() {
    return this.destroyed
  }
}

test("repeated stops and natural disconnects release window listeners exactly once", () => {
  const owner = new Owner()
  const released: string[] = []
  const registry = createStreamRegistry((device) => released.push(device))
  let closed = 0
  for (let i = 0; i < 120; i++) {
    const lease = registry.reserve("a", String(i), owner)
    lease.attach({
      close() {
        closed++
        lease.detach()
      },
    })
    if (i % 2) lease.detach()
    registry.get("a")?.stop()
    lease.detach()
  }
  expect(owner.listenerCount("destroyed")).toBe(0)
  expect(released).toHaveLength(120)
  expect(closed).toBe(60)
})

test("late startup and old window cleanup cannot replace or stop a newer stream", () => {
  const owner = new Owner()
  const next = new Owner()
  const closed: string[] = []
  const registry = createStreamRegistry(() => {})
  const old = registry.reserve("a", "old", owner)
  const other = registry.reserve("b", "other", owner)
  const current = registry.reserve("a", "new", next)
  expect(current.attach({ close: () => closed.push("new") })).toBe(true)
  expect(old.attach({ close: () => closed.push("old") })).toBe(false)
  old.detach()
  owner.destroyed = true
  owner.emit("destroyed")
  expect(other.attach({ close: () => closed.push("other") })).toBe(false)
  expect(() => registry.reserve("a", "invalid", owner)).toThrow()
  expect(current.current()).toBe(true)
  expect(closed).toEqual(["old", "other"])
  next.emit("destroyed")
  expect(closed).toEqual(["old", "other", "new"])
  expect([...registry.values()]).toHaveLength(0)
})
