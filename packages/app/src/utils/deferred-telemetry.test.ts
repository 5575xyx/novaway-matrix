import { describe, expect, it } from "bun:test"
import { createDeferredTelemetry } from "./deferred-telemetry"

describe("deferred telemetry", () => {
  it("buffers handled errors until the telemetry client is ready", async () => {
    const client = { name: "sentry" }
    const captured: unknown[] = []
    let initialized = 0
    const telemetry = createDeferredTelemetry({
      load: async () => client,
      initialize: () => initialized++,
      capture: (_, error) => captured.push(error),
    })

    const loading = telemetry.initialize()
    telemetry.capture("early error")
    await loading
    telemetry.capture("late error")

    expect(initialized).toBe(1)
    expect(captured).toEqual(["early error", "late error"])
  })

  it("loads the telemetry client only once", async () => {
    let loads = 0
    const telemetry = createDeferredTelemetry({
      load: async () => {
        loads++
        return { name: "sentry" }
      },
      initialize: () => undefined,
      capture: () => undefined,
    })

    await Promise.all([telemetry.initialize(), telemetry.initialize()])

    expect(loads).toBe(1)
  })
})
