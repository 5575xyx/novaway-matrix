import { describe, expect, test } from "bun:test"
import { normalize, text } from "./session-diff"

describe("session diff", () => {
  test("retains recently reviewed revisions and evicts older ones", () => {
    const revision = (i: number) =>
      normalize({ file: "history.ts", before: "old", after: String(i), additions: 1, deletions: 1 }).fileDiff
    const hot = revision(0)
    const cold = revision(1)
    for (let i = 2; i <= 128; i++) {
      revision(i)
      expect(revision(0)).toBe(hot)
    }
    expect(revision(1)).not.toBe(cold)
  })

  test("shares parsed patches without reusing another file's name or stale counts", () => {
    const diff = { file: "one.ts", patch: "--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n", additions: 1, deletions: 1 }
    const first = normalize(diff)
    const next = normalize({ ...diff, additions: 2 })
    expect(next.fileDiff).toBe(first.fileDiff)
    expect(next.additions).toBe(2)
    expect(normalize({ ...diff, file: "two.ts" }).fileDiff.name).toBe("two.ts")
  })

  test("evicts large revisions by total patch length before reaching the entry limit", () => {
    const revision = (i: number) =>
      normalize({
        file: "large.ts",
        patch: "--- a\n+++ b\n@@ -1 +1 @@\n-old\n+" + "x".repeat(512 * 1024) + i + "\n",
        additions: 1,
        deletions: 1,
      }).fileDiff
    const first = revision(0)
    for (let i = 1; i < 8; i++) revision(i)
    expect(revision(0)).not.toBe(first)
  })

  test("keeps unified patch content", () => {
    const diff = {
      file: "a.ts",
      patch:
        "Index: a.ts\n===================================================================\n--- a.ts\t\n+++ a.ts\t\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n",
      additions: 1,
      deletions: 1,
      status: "modified" as const,
    }
    const view = normalize(diff)

    expect(view.patch).toBe(diff.patch)
    expect(view.fileDiff.name).toBe("a.ts")
    expect(text(view, "deletions")).toBe("one\ntwo\n")
    expect(text(view, "additions")).toBe("one\nthree\n")
  })

  test("keeps missing final newlines from unified patches", () => {
    const diff = {
      file: "a.ts",
      patch:
        "Index: a.ts\n===================================================================\n--- a.ts\t\n+++ a.ts\t\n@@ -1,2 +1,2 @@\n one\n-two\n\\ No newline at end of file\n+three\n\\ No newline at end of file\n",
      additions: 1,
      deletions: 1,
      status: "modified" as const,
    }
    const view = normalize(diff)

    expect(text(view, "deletions")).toBe("one\ntwo")
    expect(text(view, "additions")).toBe("one\nthree")
  })

  test("converts legacy content into a patch", () => {
    const diff = {
      file: "a.ts",
      before: "one\n",
      after: "two\n",
      additions: 1,
      deletions: 1,
      status: "modified" as const,
    }
    const view = normalize(diff)

    expect(view.patch).toContain("@@ -1,1 +1,1 @@")
    expect(text(view, "deletions")).toBe("one\n")
    expect(text(view, "additions")).toBe("two\n")
  })

  test("ignores malformed persisted patches", () => {
    const diff = {
      file: "a.ts",
      patch:
        "diff --git a/a.ts b/a.ts\nindex ff4ceb2..65a1de0 100644\n--- a/a.ts\n+++ b/a.ts\n@@ -1,3 +1,3 @@\n keep\n+add\n same\r",
      additions: 1,
      deletions: 1,
      status: "modified" as const,
    }
    const view = normalize(diff)

    expect(view.patch).toBe(diff.patch)
    expect(text(view, "deletions")).toBe("")
    expect(text(view, "additions")).toBe("")
  })
})
