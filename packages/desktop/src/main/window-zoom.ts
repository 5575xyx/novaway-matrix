import type { BrowserWindow } from "electron"

export function normalizeZoom(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 1
  return Math.max(0.2, Math.min(10, Math.round(value * 100) / 100))
}

export function createWindowZoom(read: () => unknown, save: (value: number) => void, update: (win: BrowserWindow) => void) {
  const windows = new Set<BrowserWindow>()
  let factor: number | undefined
  const current = () => (factor ??= normalizeZoom(read()))
  function apply(win: BrowserWindow) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) return
    win.webContents.setZoomFactor(current())
    update(win)
    win.webContents.send("window-zoom", current())
  }
  function set(value: number) {
    const next = normalizeZoom(value)
    if (current() === next) return
    factor = next
    for (const win of windows) apply(win)
    save(next)
  }
  function step(direction: "in" | "out") {
    set(current() + (direction === "in" ? 0.2 : -0.2))
  }
  function attach(win: BrowserWindow) {
    windows.add(win)
    win.once("closed", () => windows.delete(win))
    win.webContents.on("dom-ready", () => apply(win))
    win.webContents.on("zoom-changed", (_, direction) => step(direction))
  }
  return { attach, set, step, current }
}
