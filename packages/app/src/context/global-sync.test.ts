import { describe, expect, test } from "bun:test"
import { canDisposeDirectory, pickDirectoriesToEvict } from "./global-sync/eviction"
import {
  estimateRootSessionTotal,
  hydrateStartupSessionRows,
  loadRootSessionsWithFallback,
  unseenSessionChildren,
  SessionListError,
} from "./global-sync/session-load"
import type { Session } from "@novaway/sdk/v2/client"

describe("pickDirectoriesToEvict", () => {
  test("keeps pinned stores and evicts idle stores", () => {
    const now = 5_000
    const picks = pickDirectoriesToEvict({
      stores: ["a", "b", "c", "d"],
      state: new Map([
        ["a", { lastAccessAt: 1_000 }],
        ["b", { lastAccessAt: 4_900 }],
        ["c", { lastAccessAt: 4_800 }],
        ["d", { lastAccessAt: 3_000 }],
      ]),
      pins: new Set(["a"]),
      max: 2,
      ttl: 1_500,
      now,
    })

    expect(picks).toEqual(["d", "c"])
  })
})

describe("loadRootSessionsWithFallback", () => {
  test("uses limited roots query when supported", async () => {
    const calls: Array<{ directory: string; roots: true; limit?: number }> = []

    const result = await loadRootSessionsWithFallback({
      directory: "dir",
      limit: 10,
      list: async (query) => {
        calls.push(query)
        return { data: [] }
      },
    })

    expect(result.data).toEqual([])
    expect(result.limited).toBe(true)
    expect(calls).toEqual([{ directory: "dir", roots: true, limit: 10 }])
  })

  test("falls back only when a legacy server rejects the limit parameter", async () => {
    const calls: Array<{ directory: string; roots: true; limit?: number }> = []

    const result = await loadRootSessionsWithFallback({
      directory: "dir",
      limit: 25,
      list: async (query) => {
        calls.push(query)
        if (query.limit) throw new SessionListError(422)
        return { data: [] }
      },
    })

    expect(result.data).toEqual([])
    expect(result.limited).toBe(false)
    expect(calls).toEqual([
      { directory: "dir", roots: true, limit: 25 },
      { directory: "dir", roots: true },
    ])
  })

  test("rejects a missing list instead of treating it as an empty workspace", async () => {
    await expect(
      loadRootSessionsWithFallback({ directory: "dir", limit: 10, list: async () => ({ data: undefined }) }),
    ).rejects.toThrow("Session list response is missing a list")
  })

  test("does not issue an unbounded query after a server failure", async () => {
    let requests = 0
    await expect(
      loadRootSessionsWithFallback({
        directory: "dir",
        limit: 25,
        list: async () => {
          requests++
          throw new SessionListError(503)
        },
      }),
    ).rejects.toThrow("503")
    expect(requests).toBe(1)
  })
})

describe("unseenSessionChildren", () => {
  const child = (id: string, parentID = "root", archived?: number) =>
    ({ id, parentID, directory: "/workspace", time: { created: 1, updated: 1, archived } }) as Session

  test("keeps only unique, active children of the requested root", () => {
    const kept = child("kept")
    const rows = [kept, kept, child("archived", "root", 10), child("wrong-parent", "other")]
    expect(unseenSessionChildren("root", rows, new Set())).toEqual([kept])
  })

  test("a delayed snapshot does not resurrect an edited or deleted child or its parent", () => {
    const rows = [child("deleted"), child("updated"), child("unchanged")]
    expect(unseenSessionChildren("root", rows, new Set(["deleted", "updated"]))).toEqual([rows[2]])
    expect(unseenSessionChildren("root", rows, new Set(["root"]))).toEqual([])
  })
})

describe("hydrateStartupSessionRows", () => {
  const cached = [
    { id: "b", title: "cached title" },
    { id: "a", title: "previous session" },
  ] as Session[]

  test("a late cache cannot replace an authoritative empty list", () => {
    expect(hydrateStartupSessionRows(cached, [], true)).toBeUndefined()
  })

  test("hydrates remaining rows without overwriting freshly fetched session metadata", () => {
    const latest = { id: "b", title: "fresh title" } as Session
    expect(hydrateStartupSessionRows(cached, [latest], false)).toEqual([cached[1], latest])
  })
})

describe("estimateRootSessionTotal", () => {
  test("keeps exact total for full fetches", () => {
    expect(estimateRootSessionTotal({ count: 42, limit: 10, limited: false })).toBe(42)
  })

  test("marks has-more for full-limit limited fetches", () => {
    expect(estimateRootSessionTotal({ count: 10, limit: 10, limited: true })).toBe(11)
  })

  test("keeps exact total when limited fetch is under limit", () => {
    expect(estimateRootSessionTotal({ count: 9, limit: 10, limited: true })).toBe(9)
  })
})

describe("canDisposeDirectory", () => {
  test("rejects pinned or inflight directories", () => {
    expect(
      canDisposeDirectory({
        directory: "dir",
        hasStore: true,
        pinned: true,
        booting: false,
        loadingSessions: false,
      }),
    ).toBe(false)
    expect(
      canDisposeDirectory({
        directory: "dir",
        hasStore: true,
        pinned: false,
        booting: true,
        loadingSessions: false,
      }),
    ).toBe(false)
    expect(
      canDisposeDirectory({
        directory: "dir",
        hasStore: true,
        pinned: false,
        booting: false,
        loadingSessions: true,
      }),
    ).toBe(false)
  })

  test("accepts idle unpinned directory store", () => {
    expect(
      canDisposeDirectory({
        directory: "dir",
        hasStore: true,
        pinned: false,
        booting: false,
        loadingSessions: false,
      }),
    ).toBe(true)
  })
})
