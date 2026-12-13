import type { IpcMainInvokeEvent } from "electron"

export function createWebviewClaims(now = () => performance.now()) {
  const claimed = new Map<string, number>()
  return (id: string, timeoutMs: number) => {
    if (typeof id !== "string" || !/^wv_[a-f0-9]{12}[a-z0-9]{14}$/i.test(id)) return false
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) return false
    const current = now()
    for (const [key, expires] of claimed) if (expires <= current) claimed.delete(key)
    // Never evict a live claim to make space: that could replay a side effect.
    if (claimed.has(id) || claimed.size >= 4096) return false
    claimed.set(id, current + Math.max(300_000, timeoutMs + 5_000))
    return true
  }
}

const claim = createWebviewClaims()

export function claimPlatformWebviewRequest(event: IpcMainInvokeEvent, id: string, timeoutMs: number) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame || event.sender.getType() !== "window")
    return false
  return claim(id, timeoutMs)
}
