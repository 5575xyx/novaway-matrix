import type { Message, Part, SnapshotFileDiff } from "@novaway/sdk/v2"
import { collectTurnWrittenPaths, snapshotPathKey, snapshotRoot } from "@novaway/core/written-files"
import type { SummaryDiff } from "./message-timeline.data"

// Snapshots span the whole worktree, including writes between turns by other sessions.
export function scopeSummaryDiffs(
  messages: readonly Message[],
  parts: (id: string) => readonly Part[],
  owners: ReadonlyMap<string, string>,
  directory: string,
) {
  const written = new Map<string, Set<string>>()
  for (const message of messages) {
    if (message.role !== "assistant") continue
    const owner = owners.get(message.parentID) ?? message.parentID
    const paths = written.get(owner) ?? new Set<string>()
    written.set(owner, paths)
    const root = message.path ? snapshotRoot(message.path) : directory
    for (const path of collectTurnWrittenPaths(parts(message.id), message.path?.cwd || directory, true)) {
      paths.add(snapshotPathKey(path, root))
    }
  }
  return (id: string, diffs: SnapshotFileDiff[] | undefined) => {
    const paths = written.get(owners.get(id) ?? id)
    const scoped = uniqueSummaryDiffs(diffs)
    // Older histories and snapshot-only fixtures have no tool parts to prove
    // who wrote a file. Keep their recorded diff instead of hiding the whole
    // turn's change card and review panel.
    if (!paths?.size) return scoped
    return scoped.filter((diff) => paths.has(snapshotPathKey(diff.file, directory)))
  }
}

/**
 * `.novaway/` 下是应用自己的产物（浏览器验证截图、计划文件、临时产物等）。
 *
 * 它们确实写进了工作区，也会出现在快照 diff 里，但不是用户眼里的"本次调整"：
 * 一轮里只要工具截了几张图，"本次调整 9 个文件"就会被 9 张 png 占满，
 * 真正改过的源码反而被挤到"还有 N 个文件"后面。
 */
function isAppArtifact(file: string) {
  return file.replaceAll("\\", "/").startsWith(".novaway/")
}

export function uniqueSummaryDiffs(diffs: SnapshotFileDiff[] | undefined) {
  const files = new Set<string>()
  return (diffs ?? [])
    .reduceRight<SummaryDiff[]>((result, diff) => {
      if (!isSummaryDiff(diff)) return result
      const file = diff.file
      if (isAppArtifact(file)) return result
      if (files.has(file)) return result
      files.add(file)
      result.push(diff)
      return result
    }, [])
    .reverse()
}

function isSummaryDiff(diff: SnapshotFileDiff): diff is SummaryDiff {
  return typeof diff.file === "string"
}
