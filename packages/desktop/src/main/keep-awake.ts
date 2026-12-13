import type { PowerSaveBlocker } from "electron"

type Owner = {
  isDestroyed(): boolean
  getType(): string
  once(event: "destroyed" | "render-process-gone", listener: () => void): void
  removeListener(event: "destroyed" | "render-process-gone", listener: () => void): void
}

/** Each window owns one native request, independent of the current route or visibility. */
export function createKeepAwake(blocker: PowerSaveBlocker) {
  const owners = new WeakMap<Owner, { id: number; release: () => void }>()
  const get = (sender: Owner) => {
    const owner = owners.get(sender)
    if (!owner) return false
    if (blocker.isStarted(owner.id)) return true
    owner.release()
    return false
  }
  const set = (sender: Owner, enabled: unknown) => {
    if (sender.isDestroyed() || sender.getType() !== "window") return false
    if (enabled !== true) {
      owners.get(sender)?.release()
      return false
    }
    if (get(sender)) return true
    const id = blocker.start("prevent-app-suspension")
    const release = () => {
      if (owners.get(sender)?.id !== id) return
      owners.delete(sender)
      sender.removeListener("destroyed", release)
      sender.removeListener("render-process-gone", release)
      if (blocker.isStarted(id)) blocker.stop(id)
    }
    owners.set(sender, { id, release })
    sender.once("destroyed", release)
    sender.once("render-process-gone", release)
    return true
  }
  return { get, set }
}
