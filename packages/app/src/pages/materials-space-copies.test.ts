import { expect, test } from "bun:test"
import {
  documentFile,
  saveSelectedCopies,
  copyExtension,
  validCopyName,
  formatCopySize,
} from "./materials-space-copies"

test("local copies keep their extension and reject invalid Windows names", () => {
  expect(copyExtension(".env")).toBe("")
  expect(validCopyName(".env", "settings")).toBeTrue()
  expect(validCopyName("old.txt", "report.2026.TXT")).toBeTrue()
  for (const name of [
    "",
    "../report.txt",
    "foo\\report.txt",
    "con.txt",
    "file.txt ",
    "file.pdf",
    "file:ads.txt",
    ".txt",
    "foo?.txt",
  ])
    expect(validCopyName("old.txt", name)).toBeFalse()
})
test("copy sizes use binary units", () => {
  expect(formatCopySize(0)).toBe("0 B")
  expect(formatCopySize(1024)).toBe("1 KiB")
  expect(formatCopySize(1024 ** 2)).toBe("1 MiB")
})

const samples = ["saved", "missing", "full", "ok"].map((id) => ({
  id,
  name: id + ".txt",
  kind: "uploaded" as const,
  mime: "text/plain",
  directory: "project",
  sessionID: "s",
  sessionTitle: "test",
  messageID: "m",
  createdAt: 1,
}))

test("saving a selection skips existing files and separates read and write failures", async () => {
  const reads: string[] = []
  const result = await saveSelectedCopies({
    items: samples,
    existing: new Set(["saved"]),
    signal: new AbortController().signal,
    progress: () => {},
    read: async (item) => {
      reads.push(item.id)
      if (item.id === "missing") throw Error("missing")
      return new Blob([item.name])
    },
    write: async (item, blob) => {
      if (item.id === "full") throw Error("full")
      return { ...item, savedAt: 2, size: blob.size }
    },
  })
  expect(reads).toEqual(["missing", "full", "ok"])
  expect(result.skipped).toEqual(["saved"])
  expect(result.failures.map((f) => [f.item.id, f.reason])).toEqual([
    ["missing", "read"],
    ["full", "write"],
  ])
  expect(result.added.map((item) => item.id)).toEqual(["ok"])
})

test("cancelling a batch preserves committed copies and stops before writing the current read", async () => {
  const controller = new AbortController()
  const reads: string[] = []
  const result = await saveSelectedCopies({
    items: samples,
    existing: new Set(),
    signal: controller.signal,
    progress: () => {},
    read: async (item) => {
      reads.push(item.id)
      if (item.id === "missing") controller.abort()
      return new Blob([item.name])
    },
    write: async (item, blob) => ({ ...item, savedAt: 2, size: blob.size }),
  })
  expect(reads).toEqual(["saved", "missing"])
  expect(result.added.map((item) => item.id)).toEqual(["saved"])
  expect(result.remaining).toEqual(samples.slice(1))
  expect(result.failures).toEqual([])
})

test("editable copies export checked Markdown, headings and quoted CSV fields", async () => {
  const todo = documentFile({
    template: "todo",
    title: "Work",
    rows: [
      ["x", "Review\nlater"],
      ["", "Send"],
    ],
  })
  expect(await todo.text()).toBe("# Work\n\n- [x] Review\n  later\n- [ ] Send\n")
  const brief = documentFile({ template: "brief", title: "Plan", rows: [["Goal", "Ship"]] })
  expect(await brief.text()).toBe("# Plan\n\n## Goal\n\nShip\n")
  const sheet = documentFile({
    template: "plan",
    title: "Data",
    rows: [
      ["A", "B"],
      ['a,"b"', "001"],
    ],
  })
  expect(await sheet.text()).toBe('A,B\r\n"a,""b""",001\r\n')
})
