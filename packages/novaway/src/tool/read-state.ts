import { createHash } from "node:crypto"
import { stat } from "node:fs/promises"
import { Context, Effect, Layer, Option, Stream, SynchronizedRef } from "effect"
import { AppFileSystem } from "@novaway/core/filesystem"
import type { SessionID } from "@/session/schema"

/**
 * Per-session record of files the model has actually read.
 *
 * Edit/Write consult this before touching a file, mirroring Claude Code's
 * `readFileState`:
 *
 * - an unread file must be read first;
 * - a partial read permits targeted changes but not whole-file replacement;
 * - a file modified after the read (by the user, a watcher, or another tool)
 *   is stale, so the edit is rejected instead of silently applied to a
 *   different version.
 *
 * State is in-memory and scoped to a session. A restart simply makes the
 * model read again, which is the safe direction.
 */
export type Entry = {
  /** Absolute path as the caller supplied it (filled in by `record`). */
  path?: string
  /** Wall clock when the read completed. */
  timestamp: number
  /** File mtime observed at read time (epoch ms), 0 when unavailable. */
  mtime: number
  /** File size at read time. */
  size: number
  identity?: string
  digest?: string
  /** The read did not cover the whole file. */
  partial: boolean
  offset?: number
  limit?: number
}

export type Stat = Effect.Success<ReturnType<AppFileSystem.Interface["stat"]>>

export function digest(content: string | Uint8Array) {
  return createHash("sha256").update(content).digest("hex")
}

export function requireFullRead(entry: Entry | undefined, file: string) {
  if (entry?.partial)
    throw new Error(`[READ_REQUIRED] Only a partial view of ${file} was read. Use a targeted edit or read the entire file in one call before replacing or deleting it.`)
}

// Effect's portable stat omits ctime. Use the native change timestamp as
// an extra signal for writes between sampled regions.
export const changeTime = (file: string) =>
  Effect.tryPromise(() => stat(file, { bigint: true })).pipe(
    Effect.map((info) => info.ctimeNs.toString()),
    Effect.catch(() => Effect.succeed("unavailable")),
  )

const blockBytes = 64 * 1024

// Both the streaming verifier and the in-memory edit guard must hash the
// same ordered bytes. Coalesce overlaps with the head and other samples.
function sampleRanges(length: number, size: number) {
  const remaining = size - length
  if (remaining <= 0) return []
  if (remaining <= 4 * blockBytes) return [{ start: length, end: size }]
  const ranges: { start: number; end: number }[] = []
  for (const fraction of [0.25, 0.5, 0.75, 1]) {
    const offset = fraction === 1 ? size - blockBytes : Math.floor(size * fraction) - blockBytes / 2
    const start = Math.max(length, offset)
    const end = offset + blockBytes
    if (end <= start) continue
    const last = ranges.at(-1)
    if (last && last.end >= start) last.end = Math.max(last.end, end)
    else ranges.push({ start, end })
  }
  return ranges
}

export function prefixLength(value: string) {
  const match = /^sample2:([1-9]\d{0,14}):(\d{1,15}):(?:-?\d{1,21}|unavailable):[a-f0-9]{64}:[a-f0-9]{64}$/.exec(value)
  return match && Number(match[1]) <= Number(match[2]) ? Number(match[1]) : undefined
}

export function matchesDigest(bytes: Uint8Array, expected: string, time?: string) {
  const length = prefixLength(expected)
  if (!length) return expected === digest(bytes)
  const head = digest(bytes.subarray(0, length))
  const samples = createHash("sha256")
  for (const range of sampleRanges(length, bytes.length)) samples.update(bytes.subarray(range.start, range.end))
  return expected === `sample2:${length}:${bytes.length}:${time}:${head}:${samples.digest("hex")}`
}

export const sampledDigest = Effect.fn("ReadState.sampledDigest")(function* (
  fs: AppFileSystem.Interface, file: string, length: number, size: number, head: string,
) {
  const samples = createHash("sha256")
  for (const range of sampleRanges(length, size)) {
    yield* fs.stream(file, { offset: range.start, bytesToRead: range.end - range.start }).pipe(
      Stream.runForEach((bytes) => Effect.sync(() => { samples.update(bytes) })),
    )
  }
  const time = yield* changeTime(file)
  return { time, digest: `sample2:${length}:${size}:${time}:${head}:${samples.digest("hex")}` }
})

export const diskDigest = Effect.fn("ReadState.diskDigest")(function* (
  fs: AppFileSystem.Interface, file: string, prefix?: { length: number; size: number },
) {
  const hash = createHash("sha256")
  yield* fs.stream(file, { bytesToRead: prefix?.length }).pipe(
    Stream.runForEach((bytes) => Effect.sync(() => { hash.update(bytes) })),
  )
  const value = hash.digest("hex")
  return prefix ? (yield* sampledDigest(fs, file, prefix.length, prefix.size, value)).digest : value
})

export function reusable(fs: AppFileSystem.Interface, file: string, entry: Entry, info: Stat) {
  if (!unchanged(entry, info) || !entry.digest || info.type !== "File") return Effect.succeed(false)
  return diskDigest(fs, file).pipe(Effect.map((value) => value === entry.digest), Effect.catch(() => Effect.succeed(false)))
}

export function version(info: Stat) {
  return {
    mtime: Option.getOrUndefined(info.mtime)?.getTime() ?? 0,
    size: Number(info.size),
    identity: [info.type, info.dev, Option.getOrUndefined(info.ino), Option.getOrUndefined(info.birthtime)?.getTime()].join("/"),
  }
}

export function unchanged(entry: Pick<Entry, "mtime" | "size" | "identity">, info: Stat) {
  return matches(entry, version(info))
}

export function matches(entry: Pick<Entry, "mtime" | "size" | "identity">, current: ReturnType<typeof version>) {
  return entry.mtime === current.mtime && entry.size === current.size &&
    (entry.identity === undefined || entry.identity === current.identity)
}

export interface Interface {
  readonly get: (sessionID: SessionID, filePath: string) => Effect.Effect<Entry | undefined>
  readonly record: (sessionID: SessionID, filePath: string, entry: Entry) => Effect.Effect<void>
  /** Every file this session has read, with its absolute path. */
  readonly list: (sessionID: SessionID) => Effect.Effect<{ path: string; entry: Entry }[]>
  /** Forget a single file (used when it changed on disk behind our back). */
  readonly forget: (sessionID: SessionID, filePath: string) => Effect.Effect<void>
  readonly clear: (sessionID: SessionID) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@novaway/ReadState") {}

function key(filePath: string) {
  const resolved = AppFileSystem.resolve(filePath)
  return process.platform === "win32" ? resolved.toLowerCase() : resolved
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const state = yield* SynchronizedRef.make(new Map<string, Map<string, Entry>>())

    const get: Interface["get"] = Effect.fn("ReadState.get")(function* (sessionID, filePath) {
      const map = yield* SynchronizedRef.get(state)
      return map.get(sessionID)?.get(key(filePath))
    })

    const record: Interface["record"] = Effect.fn("ReadState.record")(function* (sessionID, filePath, entry) {
      const stored: Entry = { ...entry, path: entry.path ?? AppFileSystem.resolve(filePath) }
      yield* SynchronizedRef.update(state, (map) => {
        const next = new Map(map)
        const entries = new Map(map.get(sessionID) ?? [])
        entries.set(key(filePath), stored)
        next.set(sessionID, entries)
        return next
      })
    })

    const list: Interface["list"] = Effect.fn("ReadState.list")(function* (sessionID) {
      const map = yield* SynchronizedRef.get(state)
      const entries = map.get(sessionID)
      if (!entries) return []
      return Array.from(entries.entries(), ([key, entry]) => ({ path: entry.path ?? key, entry }))
    })

    const forget: Interface["forget"] = Effect.fn("ReadState.forget")(function* (sessionID, filePath) {
      yield* SynchronizedRef.update(state, (map) => {
        const entries = map.get(sessionID)
        if (!entries?.has(key(filePath))) return map
        const next = new Map(map)
        const updated = new Map(entries)
        updated.delete(key(filePath))
        next.set(sessionID, updated)
        return next
      })
    })

    const clear: Interface["clear"] = Effect.fn("ReadState.clear")(function* (sessionID) {
      yield* SynchronizedRef.update(state, (map) => {
        if (!map.has(sessionID)) return map
        const next = new Map(map)
        next.delete(sessionID)
        return next
      })
    })

    return Service.of({ get, record, list, forget, clear })
  }),
)

export const defaultLayer = layer

export * as ReadState from "./read-state"
