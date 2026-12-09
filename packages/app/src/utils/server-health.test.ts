import { describe, expect, test } from "bun:test"
import type { ServerConnection } from "@/context/server"
import { checkServerHealth, checkStartupServerHealth } from "./server-health"

const server: ServerConnection.HttpBase = {
  url: "http://localhost:4096",
}

function abortFromInput(input: RequestInfo | URL, init?: RequestInit) {
  if (init?.signal) return init.signal
  if (input instanceof Request) return input.signal
  return undefined
}

describe("checkServerHealth", () => {
  test("returns healthy response with version", async () => {
    const fetch = (async () =>
      new Response(JSON.stringify({ healthy: true, version: "1.2.3" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof globalThis.fetch

    const result = await checkServerHealth(server, fetch)

    expect(result).toEqual({ healthy: true, version: "1.2.3" })
  })

  test("returns unhealthy when request fails", async () => {
    const fetch = (async () => {
      throw new Error("network")
    }) as unknown as typeof globalThis.fetch

    const result = await checkServerHealth(server, fetch)

    expect(result).toEqual({ healthy: false })
  })

  test("uses timeout fallback when AbortSignal.timeout is unavailable", async () => {
    const timeout = Object.getOwnPropertyDescriptor(AbortSignal, "timeout")
    Object.defineProperty(AbortSignal, "timeout", {
      configurable: true,
      value: undefined,
    })

    let aborted = false
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = abortFromInput(input, init)
        signal?.addEventListener(
          "abort",
          () => {
            aborted = true
            reject(new DOMException("Aborted", "AbortError"))
          },
          { once: true },
        )
      })) as unknown as typeof globalThis.fetch

    const result = await checkServerHealth(server, fetch, {
      timeoutMs: 10,
    }).finally(() => {
      if (timeout) Object.defineProperty(AbortSignal, "timeout", timeout)
      if (!timeout) Reflect.deleteProperty(AbortSignal, "timeout")
    })

    expect(aborted).toBe(true)
    expect(result).toEqual({ healthy: false })
  })

  test("uses provided abort signal", async () => {
    let signal: AbortSignal | undefined
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      signal = abortFromInput(input, init)
      return new Response(JSON.stringify({ healthy: true, version: "1.2.3" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as unknown as typeof globalThis.fetch

    const abort = new AbortController()
    await checkServerHealth(server, fetch, {
      signal: abort.signal,
    })

    expect(signal).toBe(abort.signal)
  })

  test("retries transient failures and eventually succeeds", async () => {
    let count = 0
    const fetch = (async () => {
      count += 1
      if (count < 3) throw new TypeError("network")
      return new Response(JSON.stringify({ healthy: true, version: "1.2.3" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as unknown as typeof globalThis.fetch

    const result = await checkServerHealth(server, fetch, {
      retryCount: 2,
      retryDelayMs: 1,
    })

    expect(count).toBe(3)
    expect(result).toEqual({ healthy: true, version: "1.2.3" })
  })

  test("returns unhealthy when retries are exhausted", async () => {
    let count = 0
    const fetch = (async () => {
      count += 1
      throw new TypeError("network")
    }) as unknown as typeof globalThis.fetch

    const result = await checkServerHealth(server, fetch, {
      retryCount: 2,
      retryDelayMs: 1,
    })

    expect(count).toBe(3)
    expect(result).toEqual({ healthy: false })
  })
})

describe("checkStartupServerHealth", () => {
  test("retries blocking non-HTTP connections until healthy and then settles", async () => {
    let count = 0
    let settled = 0
    const waits: number[] = []
    const result = await checkStartupServerHealth({
      check: async () => {
        count += 1
        return count < 3 ? { healthy: false } : { healthy: true, version: "1.2.3" }
      },
      shouldRetryOnce: () => false,
      sleep: async (ms) => {
        waits.push(ms)
      },
      onSettled: () => settled++,
    })

    expect(count).toBe(3)
    expect(waits).toEqual([500, 500])
    expect(settled).toBe(1)
    expect(result).toEqual({ healthy: true, version: "1.2.3" })
  })

  test("limits HTTP/background failures to one delayed retry", async () => {
    let count = 0
    const waits: number[] = []
    const result = await checkStartupServerHealth({
      check: async () => {
        count += 1
        return { healthy: false }
      },
      shouldRetryOnce: () => true,
      sleep: async (ms) => {
        waits.push(ms)
      },
      onSettled: () => {},
    })

    expect(count).toBe(2)
    expect(waits).toEqual([1_000])
    expect(result).toEqual({ healthy: false })
  })

  test("times out an in-flight probe and does not schedule another retry", async () => {
    let count = 0
    let release!: (value: { healthy: boolean }) => void
    const pending = new Promise<{ healthy: boolean }>((resolve) => (release = resolve))
    const result = await checkStartupServerHealth({
      check: () => {
        count += 1
        return pending
      },
      shouldRetryOnce: () => false,
      timeoutMs: 5,
      onSettled: () => {},
    })
    release({ healthy: false })
    await Promise.resolve()
    await Promise.resolve()

    expect(result).toEqual({ healthy: false })
    expect(count).toBe(1)
  })
})
