import { usePlatform } from "@/context/platform"
import type { ServerConnection } from "@/context/server"
import { createSdkForServer } from "./server"

export type ServerHealth = { healthy: boolean; version?: string; sessionLibrary?: string }

export function sessionLibraryOf(data: unknown) {
  if (data && typeof data === "object" && "sessionLibrary" in data && typeof data.sessionLibrary === "string") {
    return data.sessionLibrary
  }
}

interface CheckServerHealthOptions {
  timeoutMs?: number
  signal?: AbortSignal
  retryCount?: number
  retryDelayMs?: number
}

const defaultTimeoutMs = 3000
const defaultRetryCount = 2
const defaultRetryDelayMs = 100
const cacheMs = 750
const healthCache = new Map<
  string,
  { at: number; done: boolean; fetch: typeof globalThis.fetch; promise: Promise<ServerHealth> }
>()

function cacheKey(server: ServerConnection.HttpBase) {
  return `${server.url}\n${server.username ?? ""}\n${server.password ?? ""}`
}

function timeoutSignal(timeoutMs: number) {
  const timeout = (AbortSignal as unknown as { timeout?: (ms: number) => AbortSignal }).timeout
  if (timeout) {
    try {
      return {
        signal: timeout.call(AbortSignal, timeoutMs),
        clear: undefined as (() => void) | undefined,
      }
    } catch {}
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return { signal: controller.signal, clear: () => clearTimeout(timer) }
}

function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException("Aborted", "AbortError"))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

function retryable(error: unknown, signal?: AbortSignal) {
  if (signal?.aborted) return false
  if (!(error instanceof Error)) return false
  if (error.name === "AbortError" || error.name === "TimeoutError") return false
  if (error instanceof TypeError) return true
  return /network|fetch|econnreset|econnrefused|enotfound|timedout/i.test(error.message)
}

export async function checkServerHealth(
  server: ServerConnection.HttpBase,
  fetch: typeof globalThis.fetch,
  opts?: CheckServerHealthOptions,
): Promise<ServerHealth> {
  const timeout = opts?.signal ? undefined : timeoutSignal(opts?.timeoutMs ?? defaultTimeoutMs)
  const signal = opts?.signal ?? timeout?.signal
  const retryCount = opts?.retryCount ?? defaultRetryCount
  const retryDelayMs = opts?.retryDelayMs ?? defaultRetryDelayMs
  const next = (count: number, error: unknown) => {
    if (count >= retryCount || !retryable(error, signal)) return Promise.resolve({ healthy: false } as const)
    return wait(retryDelayMs * (count + 1), signal)
      .then(() => attempt(count + 1))
      .catch(() => ({ healthy: false }))
  }
  const attempt = (count: number): Promise<ServerHealth> =>
    createSdkForServer({
      server,
      fetch,
      signal,
    })
      .global.health()
      .then((x) => {
        if (x.error) return next(count, x.error)
        const data = x.data
        return { healthy: data?.healthy === true, version: data?.version, sessionLibrary: sessionLibraryOf(data) }
      })
      .catch((error) => next(count, error))
  return attempt(0).finally(() => timeout?.clear?.())
}

export function checkStartupServerHealth(input: {
  check: () => Promise<ServerHealth>
  shouldRetryOnce: () => boolean
  onSettled: () => void
  sleep?: (ms: number) => Promise<void>
  timeoutMs?: number
}) {
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const timeoutMs = input.timeoutMs ?? 10_000
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const run = async () => {
    while (!timedOut) {
      const result = await input.check()
      if (timedOut || result.healthy) return timedOut ? { healthy: false } : result
      if (input.shouldRetryOnce()) {
        await sleep(1_000)
        if (timedOut) return { healthy: false }
        const retry = await input.check()
        return timedOut || !retry.healthy ? { healthy: false } : retry
      }
      await sleep(500)
    }
    return { healthy: false }
  }

  const deadline = new Promise<ServerHealth>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true
      resolve({ healthy: false })
    }, timeoutMs)
  })

  return Promise.race([run(), deadline]).finally(() => {
    if (timer) clearTimeout(timer)
    input.onSettled()
  })
}

export function useCheckServerHealth() {
  const platform = usePlatform()
  const fetcher = platform.fetch ?? globalThis.fetch

  return (http: ServerConnection.HttpBase) => {
    const key = cacheKey(http)
    const hit = healthCache.get(key)
    const now = Date.now()
    if (hit && hit.fetch === fetcher && (!hit.done || now - hit.at < cacheMs)) return hit.promise
    const promise = checkServerHealth(http, fetcher).finally(() => {
      const next = healthCache.get(key)
      if (!next || next.promise !== promise) return
      next.done = true
      next.at = Date.now()
      // Drop inactive endpoints and their connection details even if they are never queried again.
      setTimeout(() => {
        if (healthCache.get(key) === next) healthCache.delete(key)
      }, cacheMs)
    })
    healthCache.set(key, { at: now, done: false, fetch: fetcher, promise })
    return promise
  }
}
