import { afterEach, describe, expect } from "bun:test"
import { Cause, Effect, Exit, Layer, Option } from "effect"
import { systemError } from "effect/PlatformError"
import { commitApprovedWrite } from "../../src/tool/approved-write"
import path from "path"
import fs from "fs/promises"
import { WriteTool } from "../../src/tool/write"
import { LSP } from "@/lsp/lsp"
import { AppFileSystem } from "@novaway/core/filesystem"
import { Bus } from "../../src/bus"
import { Format } from "../../src/format"
import { Truncate } from "@/tool/truncate"
import { Tool } from "@/tool/tool"
import { ReadState } from "../../src/tool/read-state"
import { Agent } from "../../src/agent/agent"
import { SessionID, MessageID } from "../../src/session/schema"
import { CrossSpawnSpawner } from "@novaway/core/cross-spawn-spawner"
import { disposeAllInstances, provideTmpdirInstance, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const ctx = {
  sessionID: SessionID.make("ses_test-write-session"),
  messageID: MessageID.make("msg_test"),
  callID: "",
  agent: "build",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

afterEach(async () => {
  await disposeAllInstances()
})

const it = testEffect(
  Layer.mergeAll(
    LSP.defaultLayer,
    AppFileSystem.defaultLayer,
    Bus.layer,
    Format.defaultLayer,
    CrossSpawnSpawner.defaultLayer,
    Truncate.defaultLayer,
    Agent.defaultLayer,
    ReadState.defaultLayer,
  ),
)

const init = Effect.fn("WriteToolTest.init")(function* () {
  const info = yield* WriteTool
  return yield* info.init()
})

const run = Effect.fn("WriteToolTest.run")(function* (
  args: Tool.InferParameters<typeof WriteTool>,
  next: Tool.Context = ctx,
) {
  const tool = yield* init()
  return yield* tool.execute(args, next)
})

/** Create an existing file and mark it as read, as a real session would. */
const seed = Effect.fn("WriteToolTest.seed")(function* (filepath: string, content: string) {
  yield* Effect.promise(() => fs.writeFile(filepath, content, "utf-8"))
  const afs = yield* AppFileSystem.Service
  const state = yield* ReadState.Service
  const info = yield* afs.stat(filepath)
  yield* state.record(ctx.sessionID, filepath, {
    timestamp: Date.now(),
    mtime: info.mtime.pipe(
      Option.map((time) => time.getTime()),
      Option.getOrElse(() => 0),
    ),
    size: Number(info.size),
    partial: false,
  })
})

describe("tool.write", () => {
  describe("new file creation", () => {
    it.instance("writes content to new file", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "newfile.txt")
        const result = yield* run({ filePath: filepath, content: "Hello, World!" })

        expect(result.output).toContain("Wrote file successfully")
        expect(result.metadata.exists).toBe(false)

        const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
        expect(content).toBe("Hello, World!")
      }),
    )

    it.instance("creates parent directories if needed", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "nested", "deep", "file.txt")
        yield* run({ filePath: filepath, content: "nested content" })

        const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
        expect(content).toBe("nested content")
      }),
    )

    it.instance("handles relative paths by resolving to instance directory", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        yield* run({ filePath: "relative.txt", content: "relative content" })

        const content = yield* Effect.promise(() => fs.readFile(path.join(test.directory, "relative.txt"), "utf-8"))
        expect(content).toBe("relative content")
      }),
    )

    it.instance("uses project-relative permission path for .novaway plans when worktree is root", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, ".novaway", "plans", "test-plan.md")
        let patterns: readonly string[] = []
        yield* run(
          { filePath: filepath, content: "plan content" },
          {
            ...ctx,
            ask: (input) =>
              Effect.sync(() => {
                patterns = input.patterns
              }),
          },
        )

        expect(patterns.map((item) => item.replaceAll("\\", "/"))).toEqual([".novaway/plans/test-plan.md"])
      }),
    )
  })

  describe("existing file overwrite", () => {
    it.instance("overwrites existing file content", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "existing.txt")
        yield* seed(filepath, "old content")
        const result = yield* run({ filePath: filepath, content: "new content" })

        expect(result.output).toContain("Wrote file successfully")
        expect(result.metadata.exists).toBe(true)

        const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
        expect(content).toBe("new content")
      }),
    )

    it.instance("preserves BOM when overwriting existing files", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "existing.cs")
        const bom = String.fromCharCode(0xfeff)
        yield* seed(filepath, `${bom}using System;\n`)

        yield* run({ filePath: filepath, content: "using Up;\n" })

        const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
        expect(content.charCodeAt(0)).toBe(0xfeff)
        expect(content.slice(1)).toBe("using Up;\n")
      }),
    )

    it.instance(
      "restores BOM after formatter strips it",
      () =>
        Effect.gen(function* () {
          const test = yield* TestInstance
          const filepath = path.join(test.directory, "formatted.cs")
          const bom = String.fromCharCode(0xfeff)
          yield* seed(filepath, `${bom}using System;\n`)

          yield* run({ filePath: filepath, content: "using Up;\n" })

          const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
          expect(content.charCodeAt(0)).toBe(0xfeff)
          expect(content.slice(1)).toBe("using Up;\n")
        }),
      {
        config: {
          formatter: {
            stripbom: {
              extensions: [".cs"],
              command: [
                "node",
                "-e",
                "const fs = require('fs'); const file = process.argv[1]; let text = fs.readFileSync(file, 'utf8'); if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); fs.writeFileSync(file, text, 'utf8')",
                "$FILE",
              ],
            },
          },
        },
      },
    )

    it.instance("returns diff in metadata for existing files", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "file.txt")
        yield* seed(filepath, "old")
        const result = yield* run({ filePath: filepath, content: "new" })

        expect(result.metadata).toHaveProperty("filepath", filepath)
        expect(result.metadata).toHaveProperty("exists", true)
      }),
    )
  })

  describe("file permissions", () => {
    it.instance("sets file permissions when writing sensitive data", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "sensitive.json")
        yield* run({ filePath: filepath, content: JSON.stringify({ secret: "data" }) })

        if (process.platform !== "win32") {
          const stats = yield* Effect.promise(() => fs.stat(filepath))
          expect(stats.mode & 0o777).toBe(0o644)
        }
      }),
    )
  })

  describe("content types", () => {
    it.instance("writes JSON content", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "data.json")
        const data = { key: "value", nested: { array: [1, 2, 3] } }
        yield* run({ filePath: filepath, content: JSON.stringify(data, null, 2) })

        const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
        expect(JSON.parse(content)).toEqual(data)
      }),
    )

    it.instance("writes binary-safe content", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "binary.bin")
        const content = "Hello\x00World\x01\x02\x03"
        yield* run({ filePath: filepath, content })

        const buf = yield* Effect.promise(() => fs.readFile(filepath))
        expect(buf.toString()).toBe(content)
      }),
    )

    it.instance("writes empty content", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "empty.txt")
        yield* run({ filePath: filepath, content: "" })

        const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
        expect(content).toBe("")

        const stats = yield* Effect.promise(() => fs.stat(filepath))
        expect(stats.size).toBe(0)
      }),
    )

    it.instance("writes multi-line content", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "multiline.txt")
        const lines = ["Line 1", "Line 2", "Line 3", ""].join("\n")
        yield* run({ filePath: filepath, content: lines })

        const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
        expect(content).toBe(lines)
      }),
    )

    it.instance("handles different line endings", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "crlf.txt")
        const content = "Line 1\r\nLine 2\r\nLine 3"
        yield* run({ filePath: filepath, content })

        const buf = yield* Effect.promise(() => fs.readFile(filepath))
        expect(buf.toString()).toBe(content)
      }),
    )
  })

  it.instance("refuses whole-file replacement from a partial view even with a current digest", () =>
    Effect.gen(function* () {
      const filePath = path.join((yield* TestInstance).directory, "limited.txt")
      const text = "visible\nunseen"
      yield* seed(filePath, text)
      const state = yield* ReadState.Service
      const entry = yield* state.get(ctx.sessionID, filePath)
      if (!entry) throw new Error("missing read")
      yield* state.record(ctx.sessionID, filePath, { ...entry, partial: true, digest: ReadState.digest(text) })
      const exit = yield* run({ filePath, content: "replacement" }).pipe(Effect.exit)
      expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("[READ_REQUIRED]")
      expect(yield* Effect.promise(() => fs.readFile(filePath, "utf8"))).toBe(text)
    }),
  )

  it.instance("refuses a second write after an in-place rewrite with restored timestamps", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const filePath = path.join(test.directory, "saved.txt")
      yield* run({ filePath, content: "alpha" })
      const original = yield* Effect.promise(() => fs.stat(filePath))
      yield* Effect.promise(() => fs.writeFile(filePath, "bravo"))
      yield* Effect.promise(() => fs.utimes(filePath, original.atime, original.mtime))
      const exit = yield* run({ filePath, content: "third" }).pipe(Effect.exit)
      expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("[FILE_CHANGED]")
      expect(yield* Effect.promise(() => fs.readFile(filePath, "utf8"))).toBe("bravo")
    }),
  )

  for (const existing of [true, false]) {
    it.instance(`preserves a file changed during approval (existed: ${existing})`, () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "approval-race.txt")
        if (existing) yield* seed(filepath, "before approval")
        const exit = yield* run(
          { filePath: filepath, content: "approved content" },
          {
            ...ctx,
            ask: () => Effect.promise(() => fs.writeFile(filepath, "changed externally", "utf-8")),
          },
        ).pipe(Effect.exit)
        expect(exit._tag).toBe("Failure")
        expect(yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))).toBe("changed externally")
      }),
    )
  }

  describe("error handling", () => {
    it.instance("retries a busy open and replaces the whole file without leaving trailing bytes", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "busy.txt")
        const original = "long previous content"
        yield* seed(filepath, original)
        const filesystem = yield* AppFileSystem.Service
        let attempts = 0
        const open: AppFileSystem.Interface["open"] = (target, options) =>
          Effect.suspend(() => {
            attempts++
            if (attempts === 1) return Effect.fail(systemError({ _tag: "Busy", module: "FileSystem", method: "open" }))
            return filesystem.open(target, options)
          })
        yield* commitApprovedWrite({ ...filesystem, open }, filepath, { text: original, bom: false }, "新")
        expect(attempts).toBe(2)
        expect(yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))).toBe("新")
      }),
    )

    it.instance("rechecks the file after a busy open and never overwrites a newer version", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "busy-changed.txt")
        yield* seed(filepath, "original")
        const filesystem = yield* AppFileSystem.Service
        const open: AppFileSystem.Interface["open"] = () =>
          Effect.promise(() => fs.writeFile(filepath, "newer version")).pipe(
            Effect.andThen(Effect.fail(systemError({ _tag: "Busy", module: "FileSystem", method: "open" }))),
          )
        const exit = yield* commitApprovedWrite(
          { ...filesystem, open },
          filepath,
          { text: "original", bom: false },
          "replacement",
        ).pipe(Effect.exit)
        expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("[FILE_CHANGED]")
        expect(yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))).toBe("newer version")
      }),
    )

    it.instance("does not replay a write after bytes may already have changed", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "partial-io.txt")
        yield* seed(filepath, "original")
        const filesystem = yield* AppFileSystem.Service
        let attempts = 0
        const open: AppFileSystem.Interface["open"] = (target, options) =>
          Effect.suspend(() => {
            attempts++
            return filesystem.open(target, options).pipe(
              Effect.map((handle) => ({
                ...handle,
                truncate: handle.truncate.bind(handle),
                writeAll: (bytes: Uint8Array) =>
                  handle
                    .writeAll(bytes.subarray(0, 1))
                    .pipe(
                      Effect.andThen(Effect.fail(systemError({ _tag: "Busy", module: "FileSystem", method: "write" }))),
                    ),
              })),
            )
          })
        const exit = yield* commitApprovedWrite(
          { ...filesystem, open },
          filepath,
          { text: "original", bom: false },
          "replacement",
        ).pipe(Effect.exit)
        expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("[WRITE_UNCERTAIN]")
        expect(attempts).toBe(1)
        expect(yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))).toBe("rriginal")
      }),
    )

    it.instance("rejects invalid UTF-8 without requesting approval or changing the original bytes", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "original.txt")
        yield* seed(filepath, "a")
        yield* Effect.promise(() => fs.writeFile(filepath, Uint8Array.of(0xff)))
        const state = yield* ReadState.Service
        const info = yield* Effect.promise(() => fs.stat(filepath))
        yield* state.record(ctx.sessionID, filepath, {
          timestamp: Date.now(),
          mtime: info.mtime.getTime(),
          size: info.size,
          partial: false,
        })
        const exit = yield* run(
          { filePath: filepath, content: "replacement" },
          {
            ...ctx,
            ask: () => Effect.die(new Error("unexpected approval")),
          },
        ).pipe(Effect.exit)
        expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("[UNSUPPORTED_ENCODING]")
        expect(Array.from(yield* Effect.promise(() => fs.readFile(filepath)))).toEqual([0xff])
      }),
    )

    it.instance("rejects a directory before requesting edit approval", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const exit = yield* run(
          { filePath: test.directory, content: "data" },
          {
            ...ctx,
            ask: () => Effect.die(new Error("unexpected approval")),
          },
        ).pipe(Effect.exit)
        expect(Exit.isFailure(exit) && Cause.pretty(exit.cause)).toContain("[INVALID_WRITE_TARGET]")
      }),
    )

    it.instance(
      "reports a failed formatter without failing an already completed write",
      () =>
        Effect.gen(function* () {
          const test = yield* TestInstance
          const filepath = path.join(test.directory, "format-failure.testfmt")
          const result = yield* run({ filePath: filepath, content: "saved content" })
          expect(result.output).toContain("Wrote file successfully")
          expect(result.output).toContain("[POST_WRITE_WARNING]")
          expect(yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))).toBe("saved content")
        }),
      { config: { formatter: { broken: { extensions: [".testfmt"], command: ["node", "-e", "process.exit(1)"] } } } },
    )

    it.instance("throws error when OS denies write access", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const readonlyPath = path.join(test.directory, "readonly.txt")
        yield* seed(readonlyPath, "test")
        yield* Effect.promise(() => fs.chmod(readonlyPath, 0o444))
        const exit = yield* run({ filePath: readonlyPath, content: "new content" }).pipe(Effect.exit)
        expect(exit._tag).toBe("Failure")
      }),
    )
  })

  describe("title generation", () => {
    it.instance("returns relative path as title", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "src", "components", "Button.tsx")
        yield* Effect.promise(() => fs.mkdir(path.dirname(filepath), { recursive: true }))

        const result = yield* run({ filePath: filepath, content: "export const Button = () => {}" })
        expect(result.title).toEndWith(path.join("src", "components", "Button.tsx"))
      }),
    )
  })
})
