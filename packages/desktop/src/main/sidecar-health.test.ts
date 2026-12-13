import { expect, spyOn, test } from "bun:test"
import { waitForSidecarHealth } from "./sidecar-health"

test("probes immediately and authenticates retries until the endpoint is healthy", async () => {
  const requests: { path: string; auth: string | null }[] = []
  using server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      requests.push({ path: new URL(request.url).pathname, auth: request.headers.get("authorization") })
      return new Response(null, { status: requests.length === 1 ? 503 : 200 })
    },
  })

  using fetch = spyOn(globalThis, "fetch")
  const ready = waitForSidecarHealth(server.url.href, "secret", AbortSignal.timeout(2000))
  expect(fetch).toHaveBeenCalledTimes(1)
  await ready
  expect(requests.map((request) => request.path)).toEqual(["/global/health", "/global/health"])
  expect(requests.map((request) => request.auth)).toEqual(["Basic Tm92YVdheTpzZWNyZXQ=", "Basic Tm92YVdheTpzZWNyZXQ="])
})

test("aborts an in-flight request on sidecar exit or startup timeout", async () => {
  const abort = new AbortController()
  const reason = new Error("sidecar exited")
  using server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch() {
      abort.abort(reason)
      return new Response(null, { status: 503 })
    },
  })

  await expect(waitForSidecarHealth(server.url.href, "secret", abort.signal)).rejects.toBe(reason)
})
