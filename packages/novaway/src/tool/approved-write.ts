import { Cause, Effect, Schedule, Semaphore } from "effect"
import { AppFileSystem } from "@novaway/core/filesystem"
import type { PlatformError } from "effect/PlatformError"
import { dirname } from "path"
import type { Interface as Formatter } from "../format"
import * as Bom from "@/util/bom"
import { ReadState } from "./read-state"

const locks = Array.from({ length: 256 }, () => Semaphore.makeUnsafe(1))

export function writePathKey(filepath: string) {
  const resolved = AppFileSystem.resolve(filepath)
  return process.platform === "win32" ? resolved.toLowerCase() : resolved
}

// Fixed stripes bound memory; a stable acquisition order prevents batch deadlocks.
export function withWriteLocks<A, E, R>(paths: readonly string[], effect: Effect.Effect<A, E, R>) {
  const stripes = paths.map((filepath) => {
    const key = writePathKey(filepath)
    return Array.from(key).reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) & 255, 0)
  })
  return Array.from(new Set(stripes))
    .sort((a, b) => a - b)
    .reduceRight((next, stripe) => locks[stripe].withPermits(1)(next), effect)
}

export const writeRecovery =
  "\n\nRecovery: For READ_REQUIRED, read the file before retrying. For FILE_CHANGED, read it again and rebuild the diff; do not replay the old write. For OS_ACCESS_DENIED or OS_WRITE_DENIED, report the path and OS restriction; do not bypass it with another tool. For UNSUPPORTED_ENCODING, stop rather than converting the file implicitly. For FILE_BUSY, report the remaining lock after automatic retries. For WRITE_UNCERTAIN, inspect the file before attempting another write. For PARTIAL_WRITE, inspect what was applied and retry only what remains. POST_WRITE_WARNING means the file change was applied; do not replay it to fix formatting or diagnostics."

function inspectError(filepath: string, error: PlatformError) {
  const code = error.reason._tag === "PermissionDenied" ? "OS_ACCESS_DENIED" : "FILE_ACCESS_FAILED"
  return new Error(`[${code}] Cannot inspect ${filepath}: ${error.message}`, { cause: error })
}

export const inspectWriteTarget = Effect.fn("Tool.inspectWriteTarget")(function* (
  fs: AppFileSystem.Interface,
  filepath: string,
) {
  const result = yield* Effect.result(fs.stat(filepath))
  if (result._tag === "Success") {
    if (result.success.type === "File") return result.success
    const kind =
      result.success.type === "Directory" ? "a directory, not a file" : `not a regular file (${result.success.type})`
    return yield* Effect.fail(new Error(`[INVALID_WRITE_TARGET] Path is ${kind}: ${filepath}`))
  }
  if (result.failure.reason._tag === "PermissionDenied")
    return yield* Effect.fail(inspectError(filepath, result.failure))

  // stat can report a missing target even when an intermediate component is
  // actually a file. Resolve that ambiguity without creating directories.
  let inaccessible: Error | undefined =
    result.failure.reason._tag === "NotFound" ? undefined : inspectError(filepath, result.failure)
  for (let parent = dirname(filepath); parent !== filepath; parent = dirname(parent)) {
    const ancestor = yield* Effect.result(fs.stat(parent))
    if (ancestor._tag === "Success") {
      if (ancestor.success.type !== "Directory") {
        return yield* Effect.fail(
          new Error(`[INVALID_WRITE_TARGET] Parent is not a directory: ${parent} (target: ${filepath})`),
        )
      }
      break
    }
    if (ancestor.failure.reason._tag === "PermissionDenied")
      return yield* Effect.fail(inspectError(parent, ancestor.failure))
    if (ancestor.failure.reason._tag !== "NotFound") inaccessible ??= inspectError(parent, ancestor.failure)
    if (parent === dirname(parent)) break
  }
  if (inaccessible) return yield* Effect.fail(inaccessible)
})

// The default decoder replaces invalid bytes, which makes a preview lossy and
// can also make distinct on-disk versions look identical during approval.
export const readEditableFile = Effect.fn("Tool.readEditableFile")(function* (
  fs: AppFileSystem.Interface,
  filepath: string,
  expectedDigest?: string,
) {
  const bytes = yield* fs.readFile(filepath)
  const time = expectedDigest && ReadState.prefixLength(expectedDigest) ? yield* ReadState.changeTime(filepath) : undefined
  if (expectedDigest && !ReadState.matchesDigest(bytes, expectedDigest, time)) {
    return yield* Effect.fail(new Error(`[FILE_CHANGED] File has been modified since it was last read: ${filepath}. Read it again before editing.`))
  }
  return yield* Effect.try({
    try: () => Bom.split(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)),
    catch: (cause) =>
      new Error(
        `[UNSUPPORTED_ENCODING] ${filepath} is not valid UTF-8. Use an editor that preserves the original encoding.`,
        { cause },
      ),
  })
})

export type FileVersion = ReturnType<typeof Bom.split> | undefined

const changed = (filepath: string) =>
  new Error(`[FILE_CHANGED] ${filepath} changed before the approved write. Read it again and regenerate the diff.`)

export const readVersion = Effect.fn("Tool.readVersion")(function* (fs: AppFileSystem.Interface, filepath: string) {
  return yield* readEditableFile(fs, filepath).pipe(
    Effect.catchIf(
      (error) => "reason" in error && error.reason._tag === "NotFound",
      () => Effect.succeed(undefined),
    ),
  )
})

export const verifyVersion = Effect.fn("Tool.verifyVersion")(function* (
  fs: AppFileSystem.Interface,
  filepath: string,
  expected: FileVersion,
) {
  const info = yield* inspectWriteTarget(fs, filepath)
  if (!!info !== !!expected) return yield* Effect.fail(changed(filepath))
  const current = info ? yield* readVersion(fs, filepath) : undefined
  if (current?.bom !== expected?.bom || current?.text !== expected?.text) return yield* Effect.fail(changed(filepath))
})

function isTemporaryWriteError(error: Error | PlatformError) {
  if (!("reason" in error)) return false
  const tag = error.reason._tag
  return tag === "Busy" || tag === "WouldBlock" || tag === "TimedOut"
}

// Call under withWriteLocks after approval. Exclusive creation also protects against outside writers.
export const commitApprovedWrite = Effect.fn("Tool.commitApprovedWrite")(function* (
  fs: AppFileSystem.Interface,
  filepath: string,
  expected: FileVersion,
  content: string,
) {
  const bytes = new TextEncoder().encode(content)
  yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* Effect.gen(function* () {
        yield* verifyVersion(fs, filepath, expected)
        if (!expected) yield* fs.ensureDir(dirname(filepath))
        // r+ neither truncates nor recreates a file that disappeared after validation.
        return yield* fs.open(filepath, { flag: expected ? "r+" : "wx" })
      }).pipe(
        Effect.retry({
          times: 3,
          schedule: Schedule.exponential(100),
          while: isTemporaryWriteError,
        }),
        Effect.mapError((error) => {
          if (!("reason" in error)) return error
          const reason = error.reason._tag
          if ((!expected && reason === "AlreadyExists") || (expected && reason === "NotFound")) {
            return changed(filepath)
          }
          const denied = reason === "PermissionDenied"
          const busy = isTemporaryWriteError(error)
          const code = denied ? "OS_WRITE_DENIED" : busy ? "FILE_BUSY" : "WRITE_FAILED"
          const hint = denied
            ? " Check file/folder permissions or read-only attributes. App approval does not override OS restrictions."
            : busy
              ? " The file remained busy after retrying. Close the program using it and retry."
              : ""
          return new Error(`[${code}] Could not open ${filepath} for writing: ${error.message}.${hint}`, {
            cause: error,
          })
        }),
      )

      // Only opening is retried. Once bytes may have changed, replaying the
      // operation would hide an uncertain or partial write.
      yield* (bytes.byteLength ? handle.writeAll(bytes) : Effect.void).pipe(
        Effect.andThen(expected ? handle.truncate(bytes.byteLength) : Effect.void),
        Effect.mapError(
          (cause) =>
            new Error(
              `[WRITE_UNCERTAIN] Writing ${filepath} was interrupted by an I/O error. The file may have changed; read it before retrying: ${cause.message}`,
              { cause },
            ),
        ),
      )
    }),
  )
})

export const formatWrittenFile = Effect.fn("Tool.formatWrittenFile")(function* (
  format: Formatter,
  fs: AppFileSystem.Interface,
  filepath: string,
  bom: boolean,
  warnings: string[],
) {
  return yield* checkAfterWrite(
    "formatting",
    warnings,
    Effect.gen(function* () {
      const ran = yield* format.file(filepath, (name) => {
        warnings.push(`[POST_WRITE_WARNING] ${filepath} was written, but formatter ${name} failed.`)
      })
      if (ran) return yield* Bom.syncFile(fs, filepath, bom)
    }),
  )
})

export function checkAfterWrite<A, E, R>(stage: string, warnings: string[], effect: Effect.Effect<A, E, R>) {
  return effect.pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterrupts(cause)) return Effect.failCause(cause)
      warnings.push(`[POST_WRITE_WARNING] File changes were applied, but ${stage} failed: ${Cause.squash(cause)}`)
      return Effect.succeed(undefined)
    }),
  )
}
