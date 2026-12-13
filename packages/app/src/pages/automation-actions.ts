import { createSignal } from "solid-js"

// Lock before invoking the SDK, including same-tick clicks and conflicting actions on the same schedule.
export function createAutomationActions() {
  const [pending, setPending] = createSignal(new Set<string>())
  const busy = (key: string) => pending().has(key)
  const run = async (key: string, action: () => Promise<void>) => {
    if (busy(key)) return
    setPending((keys) => new Set(keys).add(key))
    try {
      await action()
    } finally {
      setPending((keys) => {
        const next = new Set(keys)
        next.delete(key)
        return next
      })
    }
  }
  return { busy, run }
}

export function automationRunStatus(result: { status: string; error?: string } | undefined, failure: string) {
  if (result?.status === "running" || result?.status === "completed") return result.status
  throw new Error(result?.error || failure)
}
