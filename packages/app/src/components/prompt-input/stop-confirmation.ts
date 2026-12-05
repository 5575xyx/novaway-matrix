export type StopPhase = "requesting" | "waiting"

export function createStopConfirmation(input: {
  onChange: (sessionID: string, phase: StopPhase | undefined) => void
  onTimeout: (sessionID: string) => void
  schedule: (expire: () => void) => () => void
}) {
  const pending = new Map<string, { cancel?: () => void }>()
  const clear = (sessionID: string) => {
    const entry = pending.get(sessionID)
    if (!entry) return
    pending.delete(sessionID)
    entry.cancel?.()
    input.onChange(sessionID, undefined)
  }
  return {
    begin(sessionID: string) {
      if (pending.has(sessionID)) return false
      pending.set(sessionID, {})
      input.onChange(sessionID, "requesting")
      return true
    },
    acknowledge(sessionID: string) {
      const entry = pending.get(sessionID)
      if (!entry || entry.cancel) return
      entry.cancel = input.schedule(() => {
        if (pending.get(sessionID) !== entry) return
        clear(sessionID)
        input.onTimeout(sessionID)
      })
      input.onChange(sessionID, "waiting")
    },
    clear,
    dispose() {
      for (const sessionID of pending.keys()) clear(sessionID)
    },
  }
}
