import { parseDiffFromFile, parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs"
import { formatPatch, parsePatch, structuredPatch } from "diff"
import type { SnapshotFileDiff, VcsFileDiff } from "@novaway/sdk/v2"

type LegacyDiff = {
  file: string
  patch?: string
  before?: string
  after?: string
  additions: number
  deletions: number
  status?: "added" | "deleted" | "modified"
}

type SnapshotDiff = SnapshotFileDiff & { file: string }
type ReviewDiff = SnapshotDiff | VcsFileDiff | LegacyDiff

export type ViewDiff = {
  file: string
  patch: string
  additions: number
  deletions: number
  status?: "added" | "deleted" | "modified"
  fileDiff: FileDiffMetadata
}

// Bound both the number of revisions and the retained patch text (UTF-16 code units).
const cache = new Map<string, { file: string; value: FileDiffMetadata }>()
const maxEntries = 128
const maxChars = 4 * 1024 * 1024
let cachedChars = 0

function patch(diff: ReviewDiff) {
  if (typeof diff.patch === "string") {
    try {
      const [patch] = parsePatch(diff.patch)
      const beforeLines: Array<{ text: string; newline: boolean }> = []
      const afterLines: Array<{ text: string; newline: boolean }> = []
      let previous: "-" | "+" | " " | undefined

      const patchIsPartial = patch.hunks.every((h) => h.oldStart > 1)

      for (const hunk of patch.hunks) {
        for (const line of hunk.lines) {
          if (line.startsWith("\\")) {
            if (previous === "-" || previous === " ") {
              const before = beforeLines.at(-1)
              if (before) before.newline = false
            }
            if (previous === "+" || previous === " ") {
              const after = afterLines.at(-1)
              if (after) after.newline = false
            }
            continue
          }

          if (line.startsWith("-")) {
            beforeLines.push({ text: line.slice(1), newline: true })
            previous = "-"
          } else if (line.startsWith("+")) {
            afterLines.push({ text: line.slice(1), newline: true })
            previous = "+"
          } else {
            // context line (starts with ' ')
            beforeLines.push({ text: line.slice(1), newline: true })
            afterLines.push({ text: line.slice(1), newline: true })
            previous = " "
          }
        }
      }

      return {
        before: beforeLines.map((line) => line.text + (line.newline ? "\n" : "")).join(""),
        after: afterLines.map((line) => line.text + (line.newline ? "\n" : "")).join(""),
        patch: diff.patch,
        patchIsPartial,
      }
    } catch {
      return { before: "", after: "", patch: diff.patch, patchIsPartial: false }
    }
  }
  return {
    before: "before" in diff && typeof diff.before === "string" ? diff.before : "",
    after: "after" in diff && typeof diff.after === "string" ? diff.after : "",
    patch: formatPatch(
      structuredPatch(
        diff.file,
        diff.file,
        "before" in diff && typeof diff.before === "string" ? diff.before : "",
        "after" in diff && typeof diff.after === "string" ? diff.after : "",
        "",
        "",
        { context: Number.MAX_SAFE_INTEGER },
      ),
    ),
    patchIsPartial: false,
  }
}

function metadata(diff: ReviewDiff) {
  // Look up persisted patches before parsing hunks and reconstructing both file contents.
  const legacy = typeof diff.patch === "string" ? undefined : patch(diff)
  const key = legacy?.patch ?? diff.patch!
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    if (hit.file === diff.file) {
      cache.set(key, hit)
      return { patch: key, fileDiff: hit.value }
    }
    cachedChars -= key.length
  }
  const next = legacy ?? patch(diff)
  const partial = next.patchIsPartial ? parsePatchFiles(key)[0]?.files[0] : undefined
  const value = partial ?? parseDiffFromFile(
    { name: diff.file, contents: next.before },
    { name: diff.file, contents: next.after },
  )
  if (key.length <= maxChars) {
    cache.set(key, { file: diff.file, value })
    cachedChars += key.length
    for (const oldest of cache.keys()) {
      if (cache.size <= maxEntries && cachedChars <= maxChars) break
      cache.delete(oldest)
      cachedChars -= oldest.length
    }
  }
  return { patch: key, fileDiff: value }
}

export function normalize(diff: ReviewDiff): ViewDiff {
  return {
    file: diff.file,
    ...metadata(diff),
    additions: diff.additions,
    deletions: diff.deletions,
    status: diff.status,
  }
}

export function text(diff: ViewDiff, side: "deletions" | "additions") {
  if (side === "deletions") return diff.fileDiff.deletionLines.join("")
  return diff.fileDiff.additionLines.join("")
}

/**
 * 用两份完整的文件内容直接构造对照（跟写打字机用）。
 *
 * 与 `normalize` 的区别：不生成补丁文本、**不走模块级缓存**。跟写期间每 90ms
 * 就有一个新的"当前内容"，缓存既不会被命中，还会把整份 FileDiffMetadata 长期
 * 留在内存里；这里算完的对象随下一次更新自然被回收。
 */
export function fromContents(input: {
  file: string
  before: string
  after: string
  additions?: number
  deletions?: number
  status?: "added" | "deleted" | "modified"
}): ViewDiff {
  return {
    file: input.file,
    patch: "",
    additions: input.additions ?? 0,
    deletions: input.deletions ?? 0,
    status: input.status,
    fileDiff: parseDiffFromFile(
      { name: input.file, contents: input.before },
      { name: input.file, contents: input.after },
    ),
  }
}
