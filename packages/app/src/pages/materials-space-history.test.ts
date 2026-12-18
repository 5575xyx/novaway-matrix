import { expect, test } from "bun:test"
import type { SessionMessagesResponse } from "@novaway/sdk/v2"
import { createMaterialsHistory } from "./materials-space-history"
import type { MaterialsAsset } from "./materials-space-model"

const session = { directory: "E:/project", id: "s", title: "Report" }
const messages = [
  {
    info: { id: "m", role: "user", time: { created: 4 } },
    parts: [{ id: "p", type: "file", mime: "application/pdf", filename: "brief.pdf", url: "data:private" }],
  },
  {
    info: { id: "a", role: "assistant", time: { created: 5 } },
    parts: [{ id: "q", type: "file", mime: "image/png", filename: "pending.png" }],
  },
] as SessionMessagesResponse

test("indexes history incrementally, ignores unfinished answers and stops at a repeated cursor", async () => {
  const assets: MaterialsAsset[] = []
  const calls: (number | undefined)[] = []
  const scan = createMaterialsHistory({
    signal: new AbortController().signal,
    list: async (cursor) => {
      calls.push(cursor)
      return { sessions: [session], next: 20 }
    },
    messages: async (_, before) => ({ messages: before ? [] : messages, next: "older" }),
    index: (items) => assets.push(...items),
  })
  expect(await scan()).toEqual({ more: true, failed: false })
  expect(await scan()).toEqual({ more: false, failed: false })
  expect(calls).toEqual([undefined, 20])
  expect(assets.map((a) => a.name)).toEqual(["brief.pdf"])
  expect(JSON.stringify(assets)).not.toContain("data:private")
})

test("limits work per batch and retries only failed requests", async () => {
  const ids: string[] = []
  const scan = createMaterialsHistory({
    signal: new AbortController().signal,
    list: async () => ({ sessions: Array.from({ length: 9 }, (_, i) => ({ ...session, id: String(i) })) }),
    messages: async (s) => {
      ids.push(s.id)
      if (ids.length === 1) throw Error("offline")
      return { messages }
    },
    index: () => {},
  })
  expect(await scan()).toEqual({ more: true, failed: true })
  expect(ids).toHaveLength(8)
  expect(await scan(true)).toEqual({ more: false, failed: false })
  expect(ids.slice(8)).toEqual(["0", "8"])
})

test("closing the library discards pending responses", async () => {
  const controller = new AbortController()
  const scan = createMaterialsHistory({
    signal: controller.signal,
    list: async () => ({ sessions: [session] }),
    messages: async () => {
      controller.abort()
      return { messages }
    },
    index: () => {
      throw Error("unexpected index")
    },
  })
  expect(await scan()).toBeUndefined()
})
