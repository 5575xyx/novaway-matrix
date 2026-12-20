import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { CrossSpawnSpawner } from "@novaway/core/cross-spawn-spawner"
import { symlink, utimes, writeFile } from "node:fs/promises"
import path from "node:path"
import { AppFileSystem } from "@novaway/core/filesystem"
import { fileVersions, sameVersion, staleEvidence, trackFile, trackPatch, type GoalFiles } from "../../src/session/goal-files"
import { ReadState } from "../../src/tool/read-state"
import { tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.merge(AppFileSystem.defaultLayer, CrossSpawnSpawner.defaultLayer))

it.live("goal review rejects recreated patch deletions and move sources until refreshed", () =>
  Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service
    const cwd = yield* tmpdirScoped()
    const files: GoalFiles = new Map()
    const source = path.join(cwd, "source.txt")
    const deleted = path.join(cwd, "deleted.txt")
    const target = path.join(cwd, "target.txt")
    yield* Effect.promise(() => writeFile(target, "new"))
    trackPatch(files, cwd, 5, [
      { type: "delete", filePath: deleted },
      { type: "move", filePath: source, movePath: target, fileDigest: ReadState.digest("new") },
    ])
    trackFile(files, cwd, source, 4, ReadState.digest("old"), 3)
    trackFile(files, cwd, deleted)
    const before = yield* fileVersions(fs, files)
    expect(files.size).toBe(3)
    for (const [file, record] of files) expect(staleEvidence(record, before.get(file))).toBe(false)
    yield* Effect.promise(() => writeFile(source, "restored"))
    yield* Effect.promise(() => writeFile(deleted, "user change"))
    const after = yield* fileVersions(fs, files)
    for (const [file, record] of files) {
      expect(staleEvidence(record, after.get(file))).toBe(file !== target)
      expect(sameVersion(before.get(file)!, after.get(file))).toBe(file === target)
    }
    trackFile(files, cwd, source, 7, ReadState.digest("restored"), 6, true)
    trackPatch(files, cwd, 8, [{ type: "add", filePath: deleted, fileDigest: ReadState.digest("user change") }])
    const refreshed = yield* fileVersions(fs, files)
    for (const [file, record] of files) expect(staleEvidence(record, refreshed.get(file))).toBe(false)
  }),
)

it.live("goal checks detect changed bytes despite identical file metadata", () =>
  Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service
    const cwd = yield* tmpdirScoped()
    const file = path.join(cwd, "settings.txt")
    const time = new Date(1700000000000)
    const files: GoalFiles = new Map()
    const original = "\uFEFFalpha\r\n"
    const updated = "\uFEFFbravo\r\n"
    const save = (content: string) => Effect.promise(async () => {
      await writeFile(file, content)
      await utimes(file, time, time)
    })
    yield* save(original)
    trackFile(files, cwd, file, 3, ReadState.digest(original), 2)
    trackFile(files, cwd, file, 1, ReadState.digest("older"))
    trackFile(files, cwd, file)
    const before = (yield* fileVersions(fs, files)).get(file)
    if (!before || typeof before === "string") throw new Error("expected file version")
    expect(before.digest).toBe(ReadState.digest(original))
    expect(sameVersion(before, (yield* fileVersions(fs, files)).get(file))).toBe(true)
    yield* save(updated)
    const after = (yield* fileVersions(fs, files)).get(file)
    if (!after || typeof after === "string") throw new Error("expected file version")
    expect(ReadState.matches(before, after)).toBe(true)
    expect(sameVersion(before, after)).toBe(false)
    expect(after.digest).toBe(ReadState.digest(updated))
  }),
)

it.live("goal checks verify the exact byte range of capped reads after recovery", () =>
  Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service
    const cwd = yield* tmpdirScoped()
    const file = path.join(cwd, "partial.txt")
    const files: GoalFiles = new Map()
    yield* Effect.promise(() => writeFile(file, "alpha-tail"))
    const digest = yield* ReadState.diskDigest(fs, file, { length: 5, size: 10 })
    trackFile(files, cwd, file, 2, undefined, 1, true)
    expect(files.get(file)?.needsRead).toBe(true)
    trackFile(files, cwd, file, 3, "prefix:5:10:" + ReadState.digest("alpha"), 2)
    expect(files.get(file)?.needsRead).toBe(true)
    trackFile(files, cwd, file, 4, digest, 3, true)
    expect(files.get(file)?.needsRead).toBe(false)
    for (const text of ["alpha-tail", "bravo-tail", "alpha-longer"]) {
      if (text !== "alpha-tail") yield* Effect.promise(() => writeFile(file, text))
      const version = (yield* fileVersions(fs, files)).get(file)
      if (!version || typeof version === "string") throw new Error("expected file version")
      expect(version.digest === digest).toBe(text === "alpha-tail")
    }
  }),
)

it.live("capped goal evidence detects same-size tail rewrites with restored timestamps", () =>
  Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service
    const cwd = yield* tmpdirScoped()
    const file = path.join(cwd, "large.txt")
    const files: GoalFiles = new Map()
    const time = new Date(1700000000000)
    const body = "a".repeat(1024 * 1024)
    const save = (suffix: string) => Effect.promise(async () => {
      await writeFile(file, body + suffix)
      await utimes(file, time, time)
    })
    yield* save("alpha")
    const length = 256 * 1024
    const sample = yield* ReadState.sampledDigest(fs, file, length, body.length + 5, ReadState.digest(body.slice(0, length)))
    trackFile(files, cwd, file, 2, sample.digest, 1, true)
    const before = (yield* fileVersions(fs, files)).get(file)
    if (!before || typeof before === "string") throw new Error("expected file version")
    expect(before.digest).toBe(sample.digest)
    yield* save("bravo")
    const after = (yield* fileVersions(fs, files)).get(file)
    if (!after || typeof after === "string") throw new Error("expected file version")
    expect(ReadState.matches(before, after)).toBe(true)
    expect(sameVersion(before, after)).toBe(false)
    expect(ReadState.matchesDigest(Buffer.from(body + "bravo"), sample.digest, sample.time)).toBe(false)
  }),
)

it.live("capped reads detect interior rewrites even with a fixed change time", () =>
  Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service
    const cwd = yield* tmpdirScoped()
    const file = path.join(cwd, "middle.txt")
    const files: GoalFiles = new Map()
    const bytes = Buffer.alloc(8 * 1024 * 1024, 97)
    const length = 256 * 1024
    yield* Effect.promise(() => writeFile(file, bytes))
    const sample = yield* ReadState.sampledDigest(fs, file, length, bytes.length, ReadState.digest(bytes.subarray(0, length)))
    trackFile(files, cwd, file, 1, sample.digest.replace("sample2:", "sample:"))
    expect(files.get(file)?.needsRead).toBe(true)
    trackFile(files, cwd, file, 2, sample.digest, 1, true)
    expect(files.get(file)?.needsRead).toBe(false)
    expect(ReadState.matchesDigest(bytes, sample.digest, sample.time)).toBe(true)
    for (const offset of [bytes.length / 4, bytes.length / 2, bytes.length * 3 / 4]) {
      bytes[offset] = 98
      expect(ReadState.matchesDigest(bytes, sample.digest, sample.time)).toBe(false)
      bytes[offset] = 97
    }
    bytes[bytes.length / 2] = 98
    yield* Effect.promise(() => writeFile(file, bytes))
    const version = (yield* fileVersions(fs, files)).get(file)
    if (!version || typeof version === "string") throw new Error("expected file version")
    expect(version.digest?.split(":").at(-1)).not.toBe(sample.digest.split(":").at(-1))
    expect(staleEvidence(files.get(file)!, version)).toBe(true)
  }),
)

it.live("goal checks do not hash files reached through a link outside the workspace", () =>
  Effect.gen(function* () {
    const fs = yield* AppFileSystem.Service
    const cwd = yield* tmpdirScoped()
    const outside = yield* tmpdirScoped()
    const file = path.join(cwd, "link", "other.txt")
    const files: GoalFiles = new Map()
    yield* Effect.promise(() => writeFile(path.join(outside, "other.txt"), "external"))
    yield* Effect.promise(() => symlink(outside, path.join(cwd, "link"), process.platform === "win32" ? "junction" : "dir"))
    trackFile(files, cwd, file, 1, ReadState.digest("original"))
    trackFile(files, cwd, path.join(outside, "other.txt"), 2, ReadState.digest("ignored"))
    expect(files.size).toBe(1)
    expect((yield* fileVersions(fs, files)).get(file)).toBe("unknown")
  }),
)
