// Copyright 2019-2024 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

import { createSignal } from "solid-js"

const OS_NAME = (() => {
  if (navigator.userAgent.includes("Mac")) return "macos"
  if (navigator.userAgent.includes("Windows")) return "windows"
  if (navigator.userAgent.includes("Linux")) return "linux"
  return "unknown"
})()

const [webviewZoom, setWebviewZoom] = createSignal(1)
let requestedZoom = 1
let pending = 0
function syncZoom(factor: number) {
  setWebviewZoom(factor)
  if (!pending) requestedZoom = factor
}
window.api.onWindowZoom?.(syncZoom)
void window.api.getZoomFactor().then(syncZoom).catch(() => undefined)

function applyZoom(value: number) {
  requestedZoom = Math.max(0.2, Math.min(10, Math.round(value * 100) / 100))
  pending++
  void window.api.setZoomFactor(requestedZoom).catch(() => undefined).finally(() => {
    pending--
    if (!pending) requestedZoom = webviewZoom()
  })
}

window.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.altKey || event.isComposing) return
  if (!(OS_NAME === "macos" ? event.metaKey : event.ctrlKey)) return

  if (event.key === "-") {
    event.preventDefault()
    applyZoom(requestedZoom - 0.2)
    return
  }
  if (event.key === "=" || event.key === "+") {
    event.preventDefault()
    applyZoom(requestedZoom + 0.2)
    return
  }
  if (event.key === "0") {
    event.preventDefault()
    applyZoom(1)
  }
})

export { webviewZoom }
