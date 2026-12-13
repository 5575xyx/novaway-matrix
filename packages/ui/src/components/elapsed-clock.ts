import { createEffect, createSignal, onCleanup } from "solid-js"

// Only mounted, unfinished entries subscribe. Parallel tools share a single
// timer, and hidden windows catch up once instead of ticking in the background.
const [now, setNow] = createSignal(Date.now())
let listeners = 0
let timer: ReturnType<typeof setInterval> | undefined
function sync() {
  clearInterval(timer)
  timer = undefined
  if (!listeners || document.hidden) return
  setNow(Date.now())
  timer = setInterval(() => setNow(Date.now()), 1000)
}

export function useElapsedClock(active: () => boolean) {
  createEffect(() => {
    if (!active()) return
    if (++listeners === 1) {
      document.addEventListener("visibilitychange", sync)
      sync()
    }
    onCleanup(() => {
      if (--listeners) return
      document.removeEventListener("visibilitychange", sync)
      sync()
    })
  })
  return now
}
