import { describe, expect, test } from "bun:test"
import {
  collectNewSessionDeepLinks,
  collectOpenProjectDeepLinks,
  drainPendingDeepLinks,
  parseDeepLink,
  parseNewSessionDeepLink,
} from "./deep-links"
import { type Session } from "@novaway/sdk/v2/client"
import {
  childSessionOnPath,
  dateBucketOf,
  displayName,
  effectiveWorkspaceOrder,
  errorMessage,
  hasProjectPermissions,
  latestRootSession,
  recentRootSessions,
  sortedRootSessionsFrom,
} from "./helpers"
import { pathKey } from "@/utils/path-key"

const session = (input: Partial<Session> & Pick<Session, "id" | "directory">) =>
  ({
    title: "",
    version: "v2",
    parentID: undefined,
    messageCount: 0,
    permissions: { session: {}, share: {} },
    time: { created: 0, updated: 0, archived: undefined },
    ...input,
  }) as Session

describe("layout deep links", () => {
  test("parses open-project deep links", () => {
    expect(parseDeepLink("NovaWay://open-project?directory=/tmp/demo")).toBe("/tmp/demo")
  })

  test("ignores non-project deep links", () => {
    expect(parseDeepLink("NovaWay://other?directory=/tmp/demo")).toBeUndefined()
    expect(parseDeepLink("https://example.com")).toBeUndefined()
  })

  test("ignores malformed deep links safely", () => {
    expect(() => parseDeepLink("NovaWay://open-project/%E0%A4%A%")).not.toThrow()
    expect(parseDeepLink("NovaWay://open-project/%E0%A4%A%")).toBeUndefined()
  })

  test("parses links when URL.canParse is unavailable", () => {
    const original = Object.getOwnPropertyDescriptor(URL, "canParse")
    Object.defineProperty(URL, "canParse", { configurable: true, value: undefined })
    try {
      expect(parseDeepLink("NovaWay://open-project?directory=/tmp/demo")).toBe("/tmp/demo")
    } finally {
      if (original) Object.defineProperty(URL, "canParse", original)
      if (!original) Reflect.deleteProperty(URL, "canParse")
    }
  })

  test("ignores open-project deep links without directory", () => {
    expect(parseDeepLink("NovaWay://open-project")).toBeUndefined()
    expect(parseDeepLink("NovaWay://open-project?directory=")).toBeUndefined()
  })

  test("collects only valid open-project directories", () => {
    const result = collectOpenProjectDeepLinks([
      "NovaWay://open-project?directory=/a",
      "NovaWay://other?directory=/b",
      "NovaWay://open-project?directory=/c",
    ])
    expect(result).toEqual(["/a", "/c"])
  })

  test("parses new-session deep links with optional prompt", () => {
    expect(parseNewSessionDeepLink("NovaWay://new-session?directory=/tmp/demo")).toEqual({ directory: "/tmp/demo" })
    expect(parseNewSessionDeepLink("NovaWay://new-session?directory=/tmp/demo&prompt=hello%20world")).toEqual({
      directory: "/tmp/demo",
      prompt: "hello world",
    })
  })

  test("ignores new-session deep links without directory", () => {
    expect(parseNewSessionDeepLink("NovaWay://new-session")).toBeUndefined()
    expect(parseNewSessionDeepLink("NovaWay://new-session?directory=")).toBeUndefined()
  })

  test("collects only valid new-session deep links", () => {
    const result = collectNewSessionDeepLinks([
      "NovaWay://new-session?directory=/a",
      "NovaWay://open-project?directory=/b",
      "NovaWay://new-session?directory=/c&prompt=ship%20it",
    ])
    expect(result).toEqual([{ directory: "/a" }, { directory: "/c", prompt: "ship it" }])
  })

  test("drains global deep links once", () => {
    const target = {
      __NOVAWAY__: {
        deepLinks: ["NovaWay://open-project?directory=/a"],
      },
    } as unknown as Window & { __NOVAWAY__?: { deepLinks?: string[] } }

    expect(drainPendingDeepLinks(target)).toEqual(["NovaWay://open-project?directory=/a"])
    expect(drainPendingDeepLinks(target)).toEqual([])
  })
})

describe("layout workspace helpers", () => {
  test("keeps isolated and legacy chats in the inbox without mixing in workspace sessions", () => {
    const chat = session({
      id: "chat",
      directory: "/data/global-chat/sessions/abc",
      projectID: "global-chat",
      scope: "project",
    })
    const legacy = session({ id: "legacy", directory: "/data/global-chat", scope: "global" })
    const project = session({ id: "project", directory: "/workspace", projectID: "other", scope: "project" })
    const rows = [
      chat,
      legacy,
      project,
      { ...chat, id: "child", parentID: chat.id },
      { ...chat, id: "archived", time: { created: 1, updated: 2, archived: 3 } },
    ]
    const inbox = sortedRootSessionsFrom([{ globalChat: true, session: rows }], 100)
    const workspace = sortedRootSessionsFrom([{ path: { directory: "/workspace" }, session: rows }], 100)
    expect(inbox.map((row) => row.id).sort()).toEqual(["chat", "legacy"])
    expect(workspace.map((row) => row.id)).toEqual(["project"])
  })

  test("recent sessions combine workspaces and inbox by last use without changing the source lists", () => {
    const project = session({ id: "a", directory: "/project", time: { created: 1, updated: 2 } })
    const sandbox = session({ id: "b", directory: "/sandbox", time: { created: 2, updated: 30 } })
    const chat = session({ id: "c", directory: "/private", projectID: "global-chat", time: { created: 3, updated: 20 } })
    const rows = [project, { ...project, id: "child", parentID: "a" }, sandbox]
    const stores = [
      { path: { directory: "/project" }, session: rows },
      { path: { directory: "/sandbox" }, session: [sandbox, sandbox] },
      { globalChat: true as const, session: [chat, { ...chat, id: "old", time: { ...chat.time, archived: 4 } }] },
    ]
    expect(recentRootSessions(stores, new Map()).map((row) => row.id)).toEqual(["b", "c", "a"])
    const visits = new Map([["a", 40], ["b", 5], ["old", 60], ["child", 70], ["deleted", 80]])
    expect(recentRootSessions(stores, visits).map((row) => row.id)).toEqual(["a", "b", "c"])
    expect(rows.map((row) => row.id)).toEqual(["a", "child", "b"])
    expect(project.time.updated).toBe(2)
  })

  test("normalizes trailing slash in workspace key", () => {
    expect(String(pathKey("/tmp/demo///"))).toBe("/tmp/demo")
    expect(String(pathKey("C:\\tmp\\demo\\\\"))).toBe("C:/tmp/demo")
  })

  test("preserves posix and drive roots in workspace key", () => {
    expect(String(pathKey("/"))).toBe("/")
    expect(String(pathKey("///"))).toBe("/")
    expect(String(pathKey("C:\\"))).toBe("C:/")
    expect(String(pathKey("C://"))).toBe("C:/")
    expect(String(pathKey("C:///"))).toBe("C:/")
  })

  test("keeps local first while preserving known order", () => {
    const result = effectiveWorkspaceOrder("/root", ["/root", "/b", "/c"], ["/root", "/c", "/a", "/b"])
    expect(result).toEqual(["/root", "/c", "/b"])
  })

  test("finds the latest root session across workspaces", () => {
    const result = latestRootSession(
      [
        {
          path: { directory: "/root" },
          session: [session({ id: "root", directory: "/root", time: { created: 1, updated: 1, archived: undefined } })],
        },
        {
          path: { directory: "/workspace" },
          session: [
            session({
              id: "workspace",
              directory: "/workspace",
              time: { created: 2, updated: 2, archived: undefined },
            }),
          ],
        },
      ],
      120_000,
    )

    expect(result?.id).toBe("workspace")
  })

  test("detects project permissions with a filter", () => {
    const result = hasProjectPermissions(
      {
        root: [{ id: "perm-root" }, { id: "perm-hidden" }],
        child: [{ id: "perm-child" }],
      },
      (item) => item.id === "perm-child",
    )

    expect(result).toBe(true)
  })

  test("ignores project permissions filtered out", () => {
    const result = hasProjectPermissions(
      {
        root: [{ id: "perm-root" }],
      },
      () => false,
    )

    expect(result).toBe(false)
  })

  test("ignores archived and child sessions when finding latest root session", () => {
    const result = latestRootSession(
      [
        {
          path: { directory: "/workspace" },
          session: [
            session({
              id: "archived",
              directory: "/workspace",
              time: { created: 10, updated: 10, archived: 10 },
            }),
            session({
              id: "child",
              directory: "/workspace",
              parentID: "parent",
              time: { created: 20, updated: 20, archived: undefined },
            }),
            session({
              id: "root",
              directory: "/workspace",
              time: { created: 30, updated: 30, archived: undefined },
            }),
          ],
        },
      ],
      120_000,
    )

    expect(result?.id).toBe("root")
  })

  test("finds the direct child on the active session path", () => {
    const list = [
      session({ id: "root", directory: "/workspace" }),
      session({ id: "child", directory: "/workspace", parentID: "root" }),
      session({ id: "leaf", directory: "/workspace", parentID: "child" }),
    ]

    expect(childSessionOnPath(list, "root", "leaf")?.id).toBe("child")
    expect(childSessionOnPath(list, "child", "leaf")?.id).toBe("leaf")
    expect(childSessionOnPath(list, "root", "root")).toBeUndefined()
    expect(childSessionOnPath(list, "root", "other")).toBeUndefined()
  })

  test("formats fallback project display name", () => {
    expect(displayName({ worktree: "/tmp/app" })).toBe("app")
    expect(displayName({ worktree: "/tmp/app", name: "My App" })).toBe("My App")
  })

  test("extracts api error message and fallback", () => {
    expect(errorMessage({ data: { message: "boom" } }, "fallback")).toBe("boom")
    expect(errorMessage(new Error("broken"), "fallback")).toBe("broken")
    expect(errorMessage("unknown", "fallback")).toBe("fallback")
  })
})

describe("task date buckets", () => {
  // 固定成本地正午，日界才与运行机器的时区无关：桶的边界全部落在「本地零点」上。
  const noon = new Date(2026, 10, 7, 12, 0, 0).getTime()
  const dayStart = new Date(2026, 10, 7, 0, 0, 0).getTime()
  const day = 24 * 60 * 60 * 1000
  const bucket = (updated: number) =>
    dateBucketOf(session({ id: "s", directory: "/root", time: { created: 0, updated, archived: undefined } }), noon)

  test("uses local day boundaries, not rolling 24 hours", () => {
    expect(bucket(noon)).toBe("today")
    // 今天零点整仍算今天；差一毫秒就是昨天。
    expect(bucket(dayStart)).toBe("today")
    expect(bucket(dayStart - 1)).toBe("yesterday")
  })

  test("keeps the last 6 days in the week bucket", () => {
    expect(bucket(dayStart - day)).toBe("yesterday")
    expect(bucket(dayStart - 6 * day)).toBe("week")
    expect(bucket(dayStart - 6 * day - 1)).toBe("older")
    expect(bucket(dayStart - 30 * day)).toBe("older")
  })

  test("falls back to created time", () => {
    // updated 在类型上必填，这里只测运行时真的缺了怎么办。
    const stale = { ...session({ id: "s", directory: "/root" }), time: { created: dayStart - day } } as Session
    expect(dateBucketOf(stale, noon)).toBe("yesterday")
  })
})
