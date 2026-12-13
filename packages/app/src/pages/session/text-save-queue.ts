// Blur and unmount may flush a scheduled edit, but must never turn a restored
// draft or a cancelled conflict into an implicit write.
export function createTextSaveQueue(enabled: () => boolean, save: (automatic: boolean) => Promise<boolean>) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let queued: "manual" | "auto" | undefined
  const cancel = () => {
    clearTimeout(timer)
    timer = undefined
    queued = undefined
  }
  const run = async (automatic: boolean) => {
    if (automatic && !enabled()) return
    if (running) {
      if (queued !== "manual") queued = automatic ? "auto" : "manual"
      return
    }
    running = true
    try {
      const saved = await save(automatic)
      if (!saved) cancel()
    } finally {
      running = false
    }
    const next = queued
    queued = undefined
    if (next) await run(next === "auto")
  }
  const flush = () => {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
    return run(true)
  }
  return {
    cancel,
    flush,
    schedule() {
      clearTimeout(timer)
      timer = enabled() ? setTimeout(flush, 800) : undefined
    },
    manual() {
      clearTimeout(timer)
      timer = undefined
      return run(false)
    },
  }
}
