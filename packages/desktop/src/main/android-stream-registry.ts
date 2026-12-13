export type StreamOwner = {
  isDestroyed(): boolean
  once(event: "destroyed", listener: () => void): unknown
  removeListener(event: "destroyed", listener: () => void): unknown
}

// Reserve the device before async startup. A late result is closed, never
// installed over a newer stream, even if the renderer was destroyed meanwhile.
export function createStreamRegistry<T extends { close(): void }>(release: (device: string) => void) {
  type Entry = { id: string; owner: StreamOwner; session?: T; stop: () => void }
  const entries = new Map<string, Entry>()
  return {
    get: (device: string) => entries.get(device),
    values: () => entries.values(),
    reserve(device: string, id: string, owner: StreamOwner) {
      if (owner.isDestroyed()) throw new Error("Stream owner was destroyed")
      entries.get(device)?.stop()
      const current = () => entries.get(device) === entry
      const detach = () => {
        if (!current()) return
        entries.delete(device)
        owner.removeListener("destroyed", stop)
        release(device)
      }
      const stop = () => {
        if (!current()) return
        detach()
        entry.session?.close()
      }
      const entry: Entry = { id, owner, stop }
      entries.set(device, entry)
      owner.once("destroyed", stop)
      return {
        current,
        detach,
        attach(session: T) {
          if (!current() || owner.isDestroyed()) {
            detach()
            session.close()
            return false
          }
          entry.session = session
          return true
        },
      }
    },
  }
}
