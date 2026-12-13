import { createSignal } from "solid-js"

// One owner per read channel. A late response must stay obsolete even after A -> B -> A.
export function knowledgeRead() {
  const [pending, setPending] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  let active: AbortController | undefined
  let retry: (() => Promise<void>) | undefined
  let disposed = false
  const reset = () => {
    active?.abort()
    active = undefined
    retry = undefined
    setPending(false)
    setFailed(false)
  }
  const run = async <T>(read: (signal: AbortSignal) => Promise<T>, apply: (data: T) => void) => {
    if (disposed) return
    active?.abort()
    const controller = new AbortController()
    active = controller
    setPending(true)
    setFailed(false)
    retry = undefined
    try {
      const data = await read(AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]))
      if (active === controller) apply(data)
    } catch {
      if (active !== controller) return
      retry = () => run(read, apply)
      setFailed(true)
    } finally {
      if (active === controller) setPending(false)
    }
  }
  return {
    run,
    reset,
    pending,
    failed,
    retry: () => retry?.(),
    dispose: () => {
      disposed = true
      reset()
    },
  }
}
