/** Retry the acknowledgement only, never the page action. */
export async function deliverWebviewResult(
  send: (signal: AbortSignal) => Promise<{ response?: Response }>,
  lifetime: AbortSignal,
  delays = [250, 750],
) {
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    if (lifetime.aborted) return
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(2_000)])
    const result = await Promise.resolve()
      .then(() => send(signal))
      .catch(() => undefined)
    if (lifetime.aborted || result?.response?.ok) return
    const status = result?.response?.status
    if (status !== undefined && status < 500 && status !== 408) return
    const delay = delays[attempt]
    if (delay === undefined) return
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        lifetime.removeEventListener("abort", finish)
        resolve()
      }
      const timer = setTimeout(finish, delay)
      lifetime.addEventListener("abort", finish, { once: true })
    })
  }
}
