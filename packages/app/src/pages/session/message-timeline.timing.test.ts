import { expect, test } from "bun:test"
import { createMemo, createRoot, createSignal } from "solid-js"
import { isServer } from "solid-js/web"
import { createTurnTime } from "./message-timeline.timing"

test("a turn without replies has no timer, a pending reply has no end", () => {
  createRoot((dispose) => {
    expect(
      createTurnTime(
        () => 20,
        () => [],
      )(),
    ).toEqual({})
    expect(
      createTurnTime(
        () => 20,
        () => [{ time: { created: 30 } }],
      )(),
    ).toEqual({ start: 20, end: undefined })
    dispose()
  })
})

test("out-of-order parallel replies use the earliest creation and latest completion", () => {
  createRoot((dispose) => {
    const timing = createTurnTime(
      () => 20,
      () => [
        { time: { created: 30, completed: 80 } },
        { time: { created: 10, completed: 60 } },
        { time: { created: 50 } },
      ],
    )
    expect(timing()).toEqual({ start: 10, end: 80 })
    dispose()
  })
})

// Run with bun --conditions=browser test to exercise Solid's reactive renderer.
test.skipIf(isServer)("completing one of 1000 turns only invalidates its own timing consumer", () => {
  createRoot((dispose) => {
    let reads = 0
    const turns = Array.from({ length: 1000 }, () => {
      const [completed, finish] = createSignal<number>()
      const timing = createTurnTime(
        () => 10,
        () => [{ time: { created: 20, completed: completed() } }],
      )
      const end = createMemo(() => {
        reads++
        return timing().end
      })
      return { finish, end }
    })
    expect(reads).toBe(1000)
    turns[999]!.finish(50)
    expect(turns[999]!.end()).toBe(50)
    expect(reads).toBe(1001)
    dispose()
  })
})
