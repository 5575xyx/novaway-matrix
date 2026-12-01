export type AndroidEmulatorStatusSnapshot = {
  enabled: boolean
  available: boolean
  emulatorAvailable?: boolean
  avds: string[]
}

const STATUS_EVENT = "novaway:android-emulator-status"

export function isAndroidEmulatorPanelReady(status: AndroidEmulatorStatusSnapshot) {
  return status.enabled && status.available && status.emulatorAvailable === true && status.avds.length > 0
}

export function publishAndroidEmulatorStatus(status: AndroidEmulatorStatusSnapshot) {
  if (typeof window === "undefined") return
  window.dispatchEvent(new CustomEvent<AndroidEmulatorStatusSnapshot>(STATUS_EVENT, { detail: status }))
}

export function subscribeAndroidEmulatorStatus(callback: (status: AndroidEmulatorStatusSnapshot) => void) {
  if (typeof window === "undefined") return () => {}
  const listener = (event: Event) => callback((event as CustomEvent<AndroidEmulatorStatusSnapshot>).detail)
  window.addEventListener(STATUS_EVENT, listener)
  return () => window.removeEventListener(STATUS_EVENT, listener)
}
