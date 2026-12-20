import { createHash } from "node:crypto"
import { lstat } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { AppFileSystem } from "@novaway/core/filesystem"
import { ReadState } from "@/tool/read-state"
import type { MessageV2 } from "./message-v2"

export function fileKey(file: string) {
  return createHash("sha256").update(process.platform === "win32" ? file.toLowerCase() : file).digest("hex")
}

type FileEvidence = { root: string; readAt: number; at: number; digest?: string; needsRead?: boolean; removed?: boolean }
export type GoalFiles = Map<string, FileEvidence>
const removed = Symbol("removed")

export function trackFile(files: GoalFiles, cwd: string, name: unknown, at = 0, digest?: unknown, readAt = 0, textRead = false) {
  if (typeof name !== "string" || !name || name.includes("\0")) return
  const file = path.resolve(cwd, name)
  if (!AppFileSystem.contains(cwd, file)) return
  const previous = files.get(file)
  const latestRead = Math.max(previous?.readAt ?? 0, readAt)
  if (previous && previous.at >= at) {
    previous.readAt = latestRead
    return
  }
  const valid = typeof digest === "string" && (/^[a-f0-9]{64}$/.test(digest) || ReadState.prefixLength(digest))
  // Older capped reads skipped the interior. Require a fresh sample even
  // if compaction removed the original text from the tool output.
  const legacy = typeof digest === "string" && /^(prefix|sample):/.test(digest)
  files.set(file, {
    root: cwd, at, readAt: latestRead, digest: valid ? digest : undefined,
    needsRead: legacy || (textRead && !valid), removed: digest === removed,
  })
}

export function trackPatch(files: GoalFiles, cwd: string, at: number, changes: readonly {
  filePath?: unknown; movePath?: unknown; type?: unknown; fileDigest?: unknown
}[]) {
  for (const file of changes) {
    if (!file) continue
    if (file.movePath || file.type === "delete") trackFile(files, cwd, file.filePath, at, removed)
    if (file.type !== "delete") trackFile(files, cwd, file.movePath ?? file.filePath, at, file.fileDigest)
  }
}

export function trackTools(files: GoalFiles, cwd: string, message: MessageV2.WithParts) {
  if (message.info.role !== "assistant") return
  for (const part of message.parts) {
    if (part.type !== "tool" || part.metadata?.providerExecuted || part.state.status !== "completed") continue
    const state = part.state
    if (state.metadata?.cancelled || state.metadata?.background) continue
    if (part.tool === "apply_patch" && Array.isArray(state.metadata?.files)) {
      trackPatch(files, cwd, state.time.end, state.metadata.files)
    }
    if (!["read", "write", "edit", "notebook_edit"].includes(part.tool)) continue
    trackFile(files, cwd, state.input.filePath ?? state.input.notebook_path, state.time.end,
      state.metadata?.fileDigest, part.tool === "read" ? state.time.start : 0,
      part.tool === "read" && /\n<type>(file|notebook)<\/type>/.test(state.output))
  }
}

export function fileVersions(fs: AppFileSystem.Interface, files: GoalFiles) {
  return Effect.forEach(files, ([file, entry]) => Effect.gen(function* () {
    // A dangling link still occupies a deleted path. Never follow a replacement
    // link or read the contents of a file that the patch expected to remove.
    if (entry.removed) return yield* Effect.promise(() => lstat(file).then(
      () => "present" as const,
      (error: NodeJS.ErrnoException) => error.code === "ENOENT" ? "missing" as const : "unknown" as const,
    ))
    const info = yield* fs.stat(file)
    if (info.type === "Directory") return "directory" as const
    const version = ReadState.version(info)
    // Snapshot paths and older sessions have no authenticated read result.
    // Only compare content for a known file within its original workspace.
    if (!entry.digest) return { ...version, digest: undefined }
    if (info.type !== "File") return "unknown" as const
    const root = yield* fs.realPath(entry.root)
    const resolved = yield* fs.realPath(file)
    if (!AppFileSystem.contains(root, resolved)) return "unknown" as const
    const length = ReadState.prefixLength(entry.digest)
    const prefix = length ? { length, size: version.size } : undefined
    return { ...version, digest: yield* ReadState.diskDigest(fs, resolved, prefix) }
  }).pipe(
    Effect.catch((error) => Effect.succeed(error.reason._tag === "NotFound" ? "missing" as const : "unknown" as const)),
    Effect.map((version) => [file, version] as const),
  ), { concurrency: 8 }).pipe(Effect.map((entries) => new Map(entries)))
}

type Version = (ReturnType<typeof ReadState.version> & { digest?: string }) | string

export function staleEvidence(record: FileEvidence, current: Version | undefined) {
  if (record.removed) return current !== "missing"
  if (record.needsRead) return true
  return !!record.digest && (!current || typeof current === "string" || current.digest !== record.digest)
}

export function sameVersion(before: Version, after: Version | undefined) {
  if (typeof before === "string" || typeof after === "string" || !after) return before === after
  return ReadState.matches(before, after) && before.digest === after.digest
}

// A discarded verdict must stay discarded when the application is restarted.
// Save only path digests on the ignored marker, not file contents or filenames.
export function pendingFileChecks(messages: MessageV2.WithParts[], goalID: string) {
  const pending = new Map<string, number>()
  let since = 0
  for (const message of messages) {
    if (message.info.role !== "assistant") continue
    for (const part of message.parts) {
      if (part.type !== "text" || !part.synthetic || !part.ignored || part.metadata?.fileReviewGoal !== goalID) continue
      const at = part.metadata.fileReviewTime
      const ids = part.metadata.fileReviewKeys
      if (!Number.isSafeInteger(at) || at <= 0 || !Array.isArray(ids)) continue
      for (const id of ids) {
        if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) continue
        pending.set(id, Math.max(at, pending.get(id) ?? 0))
        since = Math.max(since, at)
      }
    }
  }
  return { pending, since }
}
