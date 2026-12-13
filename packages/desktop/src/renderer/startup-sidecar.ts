import type { ServerReadyData } from "../preload/types"

let initialization: Promise<ServerReadyData> | undefined

export function initializeSidecar() {
  return (initialization ??= Promise.resolve().then(() =>
    window.api.awaitInitialization((step) => {
      document.dispatchEvent(new CustomEvent("novaway-desktop-init", { detail: step }))
    }),
  ))
}
