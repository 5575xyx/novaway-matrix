import { setTimeout as delay } from "node:timers/promises"

export async function waitForSidecarHealth(url: string, password: string, signal: AbortSignal) {
  const healthUrl = new URL("/global/health", url)
  const headers = { authorization: `Basic ${Buffer.from(`NovaWay:${password}`).toString("base64")}` }

  while (true) {
    signal.throwIfAborted()
    const response = await fetch(healthUrl, {
      headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
    }).catch(() => undefined)
    void response?.body?.cancel().catch(() => undefined)
    signal.throwIfAborted()
    if (response?.ok) return
    // The sidecar has already reported that it is listening. Only delay retries.
    await delay(100, undefined, { signal })
  }
}
