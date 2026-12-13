import { expect, spyOn, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { isServer } from "solid-js/web"
import { useElapsedClock } from "./elapsed-clock"

test.skipIf(isServer || typeof document === "undefined")(
  "live entries share one clock and release it on hide, completion or disposal",
  () => {
    const start = spyOn(globalThis, "setInterval")
    const stop = spyOn(globalThis, "clearInterval")
    const previous = Object.getOwnPropertyDescriptor(document, "hidden")
    let hidden = false
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden })
    const [running, setRunning] = createSignal(true)
    const dispose = createRoot((dispose) => {
      for (let i = 0; i < 100; i++) useElapsedClock(running)
      return dispose
    })
    try {
      expect(start).toHaveBeenCalledTimes(1)
      hidden = true
      document.dispatchEvent(new Event("visibilitychange"))
      expect(stop).toHaveBeenCalledWith(start.mock.results[0]!.value)
      hidden = false
      document.dispatchEvent(new Event("visibilitychange"))
      expect(start).toHaveBeenCalledTimes(2)
      setRunning(false)
      expect(stop).toHaveBeenCalledWith(start.mock.results[1]!.value)
      setRunning(true)
      dispose()
      expect(stop).toHaveBeenCalledWith(start.mock.results[2]!.value)
      document.dispatchEvent(new Event("visibilitychange"))
      expect(start).toHaveBeenCalledTimes(3)
    } finally {
      dispose()
      if (previous) Object.defineProperty(document, "hidden", previous)
      else Reflect.deleteProperty(document, "hidden")
      start.mockRestore()
      stop.mockRestore()
    }
  },
)
