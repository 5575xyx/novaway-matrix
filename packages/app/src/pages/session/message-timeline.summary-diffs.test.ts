import { describe, expect, test } from "bun:test"
import type { Message, Part, SnapshotFileDiff } from "@novaway/sdk/v2"
import { scopeSummaryDiffs, uniqueSummaryDiffs } from "./message-timeline.summary-diffs"

const diff = (file: string, additions: number) =>
  ({
    file,
    additions,
    deletions: 0,
  }) satisfies SnapshotFileDiff

describe("uniqueSummaryDiffs", () => {
  test("??????????????????", () => {
    const alpha = diff("alpha.ts", 1)
    const beta = diff("beta.ts", 1)
    const invalid = { additions: 1, deletions: 0 } satisfies SnapshotFileDiff

    expect(uniqueSummaryDiffs(undefined)).toEqual([])
    expect(uniqueSummaryDiffs([])).toEqual([])
    expect(uniqueSummaryDiffs([invalid])).toEqual([])

    const result = uniqueSummaryDiffs([alpha, invalid, beta])
    expect(result).toEqual([alpha, beta])
    expect(result[0]).toBe(alpha)
    expect(result[1]).toBe(beta)
  })

  test("????????????????????????", () => {
    const oldAlpha = diff("alpha.ts", 1)
    const oldBeta = diff("beta.ts", 1)
    const newAlpha = diff("alpha.ts", 2)
    const charlie = diff("charlie.ts", 1)
    const newBeta = diff("beta.ts", 2)

    const result = uniqueSummaryDiffs([oldAlpha, oldBeta, newAlpha, charlie, newBeta])

    expect(result).toEqual([newAlpha, charlie, newBeta])
    expect(result[0]).toBe(newAlpha)
    expect(result[1]).toBe(charlie)
    expect(result[2]).toBe(newBeta)
  })
})

describe("uniqueSummaryDiffs 忽略应用自己的产物", () => {
  test("证据截图不算本次调整", () => {
    const shot = diff(".novaway/browser/evidence/a.png", 0)
    const shotWindows = diff([".novaway", "browser", "evidence", "b.png"].join(String.fromCharCode(92)), 0)
    const page = diff("page.html", 12)

    expect(uniqueSummaryDiffs([shot, shotWindows, page])).toEqual([page])
    expect(uniqueSummaryDiffs([shot, shotWindows])).toEqual([])
  })
})

describe("scopeSummaryDiffs", () => {
  const user = (id: string) => ({ id, role: "user", sessionID: "ses_test" }) as Message
  const assistant = (id: string, parentID: string, cwd: string) =>
    ({
      id,
      role: "assistant",
      sessionID: "ses_test",
      parentID,
      path: { cwd, root: cwd },
    }) as Message
  const write = (file: string) =>
    ({
      id: `prt_${file}`,
      type: "tool",
      tool: "write",
      state: { status: "completed", input: { filePath: file }, metadata: {} },
    }) as unknown as Part

  test("有写入证据时只保留本轮写过的文件", () => {
    const cwd = "/workspace"
    const messages = [user("u1"), assistant("a1", "u1", cwd), user("u2"), assistant("a2", "u2", cwd)]
    const byMessage = new Map([
      ["a1", [write("src/one.ts")]],
      ["a2", [write("src/two.ts")]],
    ])
    const scope = scopeSummaryDiffs(messages, (id) => byMessage.get(id) ?? [], new Map(), cwd)
    const diffs = [diff("src/one.ts", 1), diff("src/two.ts", 1)]

    expect(scope("u1", diffs).map((item) => item.file)).toEqual(["src/one.ts"])
    expect(scope("u2", diffs).map((item) => item.file)).toEqual(["src/two.ts"])
  })

  test("没有可归属的写入证据时保留快照 diff，避免丢失历史变更卡", () => {
    const cwd = "/workspace"
    const messages = [user("u1"), assistant("a1", "u1", cwd)]
    const scope = scopeSummaryDiffs(messages, () => [], new Map(), cwd)
    const diffs = [diff("src/one.ts", 1), diff("src/two.ts", 2)]

    expect(scope("u1", diffs).map((item) => item.file)).toEqual(["src/one.ts", "src/two.ts"])
  })
})
