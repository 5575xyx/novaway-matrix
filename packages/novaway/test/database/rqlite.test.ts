import { expect, test } from "bun:test"
import { query } from "@/database/drivers/rqlite"

async function withResponse(body: string, signal?: AbortSignal) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(body) })
  try {
    return await query({ id: "test", name: "test", type: "rqlite", port: server.port }, "select 1", {
      limit: 1,
      offset: 0,
      signal,
    })
  } finally {
    await server.stop(true)
  }
}

test("rqlite preserves valid results and rejects missing or malformed responses", async () => {
  const page = await withResponse(JSON.stringify({ results: [{ columns: ["name"], values: [["中文"], ["other"]] }] }))
  expect(page).toEqual({ columns: ["name"], rows: [["中文"]], truncated: true })
  await expect(withResponse("{} ")).rejects.toThrow("Missing rqlite query result")
  await expect(withResponse("invalid")).rejects.toThrow()
  await expect(withResponse('{"error":"busy"}')).rejects.toThrow("busy")
})

test("rqlite bounds the body before parsing and respects cancellation", async () => {
  await expect(withResponse("x".repeat(16 * 1024 * 1024 + 1))).rejects.toThrow("16 MiB")
  await expect(withResponse('{"results":[{}]}', AbortSignal.abort())).rejects.toThrow()
})
