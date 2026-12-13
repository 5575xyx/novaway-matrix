import { setTimeout as delay } from "node:timers/promises"
import type { SidecarListener, HealthCheck } from "./server"

const delays = [1000, 2000, 5000, 10000, 30000, 60000]

// One owner for the complete child lifecycle. Exit and readiness rejection often
// describe the same failure; only the loop can consume a retry or launch a child.
export function superviseSidecar(options: {
  launch: (
    onExit: (code: number) => void,
    signal: AbortSignal,
  ) => Promise<{ listener: SidecarListener; health: HealthCheck }>
  listening: () => void
  healthy: (attempt: number) => void
  failed: (error: unknown, retryIn: number | undefined) => void
  wait?: (ms: number, signal: AbortSignal) => Promise<void>
  now?: () => number
}) {
  const controller = new AbortController()
  const signal = controller.signal
  const first = Promise.withResolvers<void>()
  const stopped = Promise.withResolvers<void>()
  const now = options.now ?? (() => performance.now())
  const wait = options.wait ?? ((ms, signal) => delay(ms, undefined, { signal }))
  const run = async () => {
    let attempt = 0
    while (!signal.aborted) {
      const exit = Promise.withResolvers<number>()
      let exitCode: number | undefined
      let child: SidecarListener | undefined
      let failure: unknown
      try {
        const next = await options.launch((code) => {
          exitCode = code
          exit.resolve(code)
        }, signal)
        child = next.listener
        if (!signal.aborted) options.listening()
        const ended = exit.promise.then((code) => ({ code }))
        const ready = await Promise.race([ended, stopped.promise, next.health.wait])
        if (signal.aborted) return
        if (ready || exitCode !== undefined) throw new Error(`Sidecar exited before healthy: ${exitCode}`)
        const since = now()
        options.healthy(attempt)
        first.resolve()
        const result = await Promise.race([ended, stopped.promise])
        if (!result) return
        if (now() - since >= 60000) attempt = 0
        failure = new Error(`Sidecar exited: ${result.code}`)
      } catch (error) {
        failure = error
      } finally {
        await child?.stop()
      }
      if (signal.aborted) return
      // Let the renderer display its connection state while recovery continues.
      first.resolve()
      const retryIn = delays[attempt++]
      options.failed(failure, retryIn)
      if (retryIn === undefined) return
      await wait(retryIn, signal)
    }
  }
  const done = run()
    .catch((error) => {
      if (!signal.aborted) options.failed(error, undefined)
    })
    .finally(() => first.resolve())
  return {
    initialized: first.promise,
    stop: () => {
      controller.abort()
      stopped.resolve()
      return done
    },
  }
}
