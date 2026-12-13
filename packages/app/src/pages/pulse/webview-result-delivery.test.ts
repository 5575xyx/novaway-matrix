import { expect, test } from "bun:test"
import { deliverWebviewResult } from "./webview-result-delivery"

const response = (status: number) => ({ response: new Response(null, { status }) })

test("retries a lost acknowledgement and a temporary server failure with the original result", async () => {
  const result = { requestID: "fixture", ok: true, data: "executed once" }
  const posted: Array<typeof result> = []
  await deliverWebviewResult(
    async () => {
      posted.push(result)
      if (posted.length === 1) throw new TypeError("connection reset")
      return response(posted.length === 2 ? 503 : 204)
    },
    new AbortController().signal,
    [0, 0],
  )
  expect(posted).toEqual([result, result, result])
})

test("does not retry permanent responses or exceed the delivery budget", async () => {
  const signal = new AbortController().signal
  for (const scenario of [
    { status: 401, calls: 1 },
    { status: 503, calls: 3 },
  ]) {
    let calls = 0
    await deliverWebviewResult(
      async () => {
        calls++
        return response(scenario.status)
      },
      signal,
      [0, 0],
    )
    expect(calls).toBe(scenario.calls)
  }
})

test("workspace disposal aborts in-flight delivery and prevents any resend", async () => {
  const workspace = new AbortController()
  const started = Promise.withResolvers<AbortSignal>()
  let calls = 0
  const delivery = deliverWebviewResult(
    (signal) => {
      calls++
      started.resolve(signal)
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
    },
    workspace.signal,
    [0, 0],
  )
  const signal = await started.promise
  workspace.abort()
  await delivery
  expect(signal.aborted).toBe(true)
  expect(calls).toBe(1)
})
