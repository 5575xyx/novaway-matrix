import type { LocalPTY } from "../context/terminal"

type Snapshot = Required<Pick<LocalPTY, "buffer" | "cursor" | "rows" | "cols" | "scrollY">>

export function createTerminalSnapshots(
  exists: (id: string) => boolean,
  commit: (id: string, snapshot: Snapshot) => void,
) {
  const jobs = new Map<string, { controller: AbortController; done: Promise<void> }>()

  const cancel = (id: string) => {
    jobs.get(id)?.controller.abort()
    jobs.delete(id)
  }
  return {
    cancel,
    clear() {
      for (const id of jobs.keys()) cancel(id)
    },
    pending: (id: string) => jobs.get(id)?.done,
    async save(id: string, read: (signal: AbortSignal) => Promise<Snapshot | undefined>) {
      cancel(id)
      if (!exists(id)) return
      const controller = new AbortController()
      const done = Promise.resolve()
        .then(() => (controller.signal.aborted ? undefined : read(controller.signal)))
        .then((snapshot) => {
          if (snapshot && !controller.signal.aborted && exists(id)) commit(id, snapshot)
        })
        .finally(() => {
          if (jobs.get(id)?.controller === controller) jobs.delete(id)
        })
      jobs.set(id, { controller, done })
      return done
    },
  }
}
