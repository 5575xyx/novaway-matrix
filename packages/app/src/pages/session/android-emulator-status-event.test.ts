import { describe, expect, it } from "bun:test"
import { isAndroidEmulatorPanelReady } from "./android-emulator-status-event"

const readyStatus = { enabled: true, available: true, emulatorAvailable: true, avds: ["NovaWay_Pixel_API37"] }

describe("Android emulator side-pane readiness", () => {
  it("shows the panel only when enabled and the SDK emulator and an AVD are ready", () => {
    expect(isAndroidEmulatorPanelReady(readyStatus)).toBe(true)
    expect(isAndroidEmulatorPanelReady({ ...readyStatus, enabled: false })).toBe(false)
    expect(isAndroidEmulatorPanelReady({ ...readyStatus, available: false })).toBe(false)
    expect(isAndroidEmulatorPanelReady({ ...readyStatus, emulatorAvailable: false })).toBe(false)
    expect(isAndroidEmulatorPanelReady({ ...readyStatus, avds: [] })).toBe(false)
  })
})
