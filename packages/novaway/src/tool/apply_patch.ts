import * as path from "path"
import { Effect, Schema } from "effect"
import * as Tool from "./tool"
import {
  checkAfterWrite,
  commitApprovedWrite,
  formatWrittenFile,
  inspectWriteTarget,
  readEditableFile,
  verifyVersion,
  withWriteLocks,
  writePathKey,
  type FileVersion,
  writeRecovery,
} from "./approved-write"
import { ReadState } from "./read-state"
import { Bus } from "../bus"
import { FileWatcher } from "../file/watcher"
import { InstanceState } from "@/effect/instance-state"
import { Patch } from "../patch"
import { createTwoFilesPatch, diffLines } from "diff"
import { assertExternalDirectoryEffect } from "./external-directory"
import { trimDiff } from "./edit"
import { launchHint } from "./type-hints"
import { LSP } from "@/lsp/lsp"
import { AppFileSystem } from "@novaway/core/filesystem"
import DESCRIPTION from "./apply_patch.txt"
import { File } from "../file"
import { Format } from "../format"
import * as Bom from "@/util/bom"
import { record as recordTempFile } from "@/session/temp-files"

export const Parameters = Schema.Struct({
  patchText: Schema.String.annotate({ description: "The full patch text that describes all changes to be made" }),
})

// 会话可能跑在自己的 worktree 里（团队/竞技场），路径都相对它。
const permissionRoot = (instance: { directory: string; worktree: string }, directory?: string) =>
  directory ?? (instance.worktree === "/" ? instance.directory : instance.worktree)

export const ApplyPatchTool = Tool.define(
  "apply_patch",
  Effect.gen(function* () {
    const lsp = yield* LSP.Service
    const afs = yield* AppFileSystem.Service
    const format = yield* Format.Service
    const bus = yield* Bus.Service
    const readState = yield* ReadState.Service


    const run = Effect.fn("ApplyPatchTool.execute")(function* (
      params: Schema.Schema.Type<typeof Parameters>,
      ctx: Tool.Context,
    ) {
      if (!params.patchText) {
        return yield* Effect.fail(new Error("patchText is required"))
      }

      // Parse the patch to get hunks
      let hunks: Patch.Hunk[]
      try {
        const parseResult = Patch.parsePatch(params.patchText)
        hunks = parseResult.hunks
      } catch (error) {
        return yield* Effect.fail(new Error(`apply_patch verification failed: ${error}`))
      }

      if (hunks.length === 0) {
        const normalized = params.patchText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim()
        if (normalized === "*** Begin Patch\n*** End Patch") {
          return yield* Effect.fail(new Error("patch rejected: empty patch"))
        }
        return yield* Effect.fail(new Error("apply_patch verification failed: no hunks found"))
      }

      const instance = yield* InstanceState.context
      const root = permissionRoot(instance, ctx.directory)

      // Mirrors Edit/Write: a patch may only rewrite (or delete) content the
      // model has actually read, and only while that content is still what is
      // on disk. Without this an update silently replaces lines the model is
      // reasoning about from memory.
      const assertFresh = Effect.fn("ApplyPatchTool.assertFresh")(function* (filePath: string) {
        const info = yield* inspectWriteTarget(afs, filePath)
        if (!info) return
        const entry = yield* readState.get(ctx.sessionID, filePath)
        if (!entry) {
          throw new Error(
            `[READ_REQUIRED] File has not been read yet: ${filePath}. Read the file first with the read tool before patching it.`,
          )
        }
        if (!ReadState.unchanged(entry, info)) {
          throw new Error(
            `[FILE_CHANGED] File has been modified since it was last read: ${filePath}. Read the file again before patching it.`,
          )
        }
        return entry
      })

      /** Keep the session's read state in sync, like Edit/Write do after a change. */
      const digests = new Map<string, string>()
      const recordWrite = Effect.fn("ApplyPatchTool.recordWrite")(function* (filePath: string, content: string, partial = false) {
        const digest = ReadState.digest(content)
        digests.set(filePath, digest)
        const info = yield* afs.stat(filePath).pipe(Effect.catch(() => Effect.succeed(undefined)))
        if (!info) return
        yield* readState.record(ctx.sessionID, filePath, {
          timestamp: Date.now(),
          ...ReadState.version(info),
          digest,
          partial,
        })
      })

      // Validate file paths and check permissions
      const fileChanges: Array<{
        filePath: string
        oldContent: string
        newContent: string
        type: "add" | "update" | "delete" | "move"
        movePath?: string
        diff: string
        additions: number
        deletions: number
        bom: boolean
        source: FileVersion
        destination?: FileVersion
        partial?: boolean
      }> = []

      for (const hunk of hunks) {
        const filePath = path.resolve(ctx.directory ?? instance.directory, hunk.path)
        yield* assertExternalDirectoryEffect(ctx, filePath)

        switch (hunk.type) {
          case "add": {
            // `Add File` is a write: overwriting a file the model has not read
            // (or that changed since it read) would discard unseen content.
            const existing = yield* assertFresh(filePath)
            ReadState.requireFullRead(existing, filePath)
            const source = existing ? yield* readEditableFile(afs, filePath, existing.digest) : undefined
            const oldContent = source?.text ?? ""
            const newContent =
              hunk.contents.length === 0 || hunk.contents.endsWith("\n") ? hunk.contents : `${hunk.contents}\n`
            const next = Bom.split(newContent)
            const diff = trimDiff(createTwoFilesPatch(filePath, filePath, oldContent, next.text))

            let additions = 0
            let deletions = 0
            for (const change of diffLines(oldContent, next.text)) {
              if (change.added) additions += change.count || 0
              if (change.removed) deletions += change.count || 0
            }

            fileChanges.push({
              filePath,
              oldContent,
              newContent: next.text,
              type: "add",
              diff,
              additions,
              deletions,
              bom: source?.bom || next.bom,
              source,
            })

            break
          }

          case "update": {
            // Check if file exists for update
            const stats = yield* assertFresh(filePath)
            if (!stats) {
              return yield* Effect.fail(
                new Error(`apply_patch verification failed: Failed to read file to update: ${filePath}`),
              )
            }

            const source = yield* readEditableFile(afs, filePath, stats.digest)
            const oldContent = source.text
            let newContent = oldContent
            let bom = source.bom

            // Apply the update chunks to get new content
            try {
              const fileUpdate = Patch.deriveNewContentsFromChunks(
                filePath,
                hunk.chunks,
                Bom.join(source.text, source.bom),
              )
              newContent = fileUpdate.content
              bom = fileUpdate.bom
            } catch (error) {
              return yield* Effect.fail(new Error(`apply_patch verification failed: ${error}`))
            }

            const diff = trimDiff(createTwoFilesPatch(filePath, filePath, oldContent, newContent))

            let additions = 0
            let deletions = 0
            for (const change of diffLines(oldContent, newContent)) {
              if (change.added) additions += change.count || 0
              if (change.removed) deletions += change.count || 0
            }

            const movePath = hunk.move_path
              ? path.resolve(ctx.directory ?? instance.directory, hunk.move_path)
              : undefined
            yield* assertExternalDirectoryEffect(ctx, movePath)
            if (movePath && writePathKey(movePath) === writePathKey(filePath)) {
              return yield* Effect.fail(new Error(`Move destination is the source: ${filePath}`))
            }
            const destinationInfo = movePath ? yield* assertFresh(movePath) : undefined
            if (movePath) ReadState.requireFullRead(destinationInfo, movePath)
            const destination = movePath && destinationInfo ? yield* readEditableFile(afs, movePath, destinationInfo.digest) : undefined

            fileChanges.push({
              filePath,
              oldContent,
              newContent,
              type: hunk.move_path ? "move" : "update",
              partial: stats.partial,
              movePath,
              source,
              destination,
              diff,
              additions,
              deletions,
              bom,
            })

            break
          }

          case "delete": {
            const existing = yield* assertFresh(filePath)
            ReadState.requireFullRead(existing, filePath)
            const source = yield* readEditableFile(afs, filePath, existing?.digest).pipe(
              Effect.catch((error) =>
                Effect.fail(
                  new Error(
                    `apply_patch verification failed: ${error instanceof Error ? error.message : String(error)}`,
                  ),
                ),
              ),
            )
            const contentToDelete = source.text
            const deleteDiff = trimDiff(createTwoFilesPatch(filePath, filePath, contentToDelete, ""))

            const deletions = contentToDelete.split("\n").length

            fileChanges.push({
              filePath,
              oldContent: contentToDelete,
              newContent: "",
              type: "delete",
              diff: deleteDiff,
              additions: 0,
              deletions,
              bom: source.bom,
              source,
            })

            break
          }
        }
      }

      const targets = fileChanges.flatMap((change) =>
        change.movePath ? [change.filePath, change.movePath] : [change.filePath],
      )
      const targetKeys = new Set<string>()
      for (const target of targets) {
        const key = writePathKey(target)
        if (targetKeys.has(key)) {
          return yield* Effect.fail(
            new Error(
              `[PATCH_PATH_CONFLICT] Multiple operations target ${target}; combine them into one operation per file.`,
            ),
          )
        }
        targetKeys.add(key)
      }
      for (const target of targetKeys) {
        for (let parent = path.dirname(target); parent !== path.dirname(parent); parent = path.dirname(parent)) {
          if (!targetKeys.has(parent)) continue
          return yield* Effect.fail(
            new Error(
              `[PATCH_PATH_CONFLICT] ${parent} cannot be both a file and a parent of ${target}. Split the patch into separate operations.`,
            ),
          )
        }
      }

      // A move over an existing file has two independent effects. Show both
      // real diffs instead of only showing edits to the source document.
      const relativePathOf = (target: string) => path.relative(root, target).replaceAll("\\", "/")
      const files = fileChanges.flatMap((change) => {
        if (change.movePath && change.destination) {
          const destination = change.movePath
          const counts = diffLines(change.destination.text, change.newContent)
          return [
            {
              filePath: change.filePath,
              relativePath: relativePathOf(change.filePath),
              type: "delete" as const,
              movePath: undefined,
              patch: trimDiff(createTwoFilesPatch(change.filePath, change.filePath, change.oldContent, "")),
              additions: 0,
              deletions: diffLines(change.oldContent, "")[0]?.count ?? 0,
            },
            {
              filePath: destination,
              relativePath: relativePathOf(destination),
              type: "update" as const,
              movePath: undefined,
              patch: trimDiff(
                createTwoFilesPatch(destination, destination, change.destination.text, change.newContent),
              ),
              additions: counts.reduce((total, line) => total + (line.added ? (line.count ?? 0) : 0), 0),
              deletions: counts.reduce((total, line) => total + (line.removed ? (line.count ?? 0) : 0), 0),
            },
          ]
        }
        return [
          {
            filePath: change.filePath,
            relativePath: relativePathOf(change.movePath ?? change.filePath),
            type: change.type === "add" && change.source ? ("update" as const) : change.type,
            patch: change.diff,
            additions: change.additions,
            deletions: change.deletions,
            movePath: change.movePath,
          },
        ]
      })
      const totalDiff = files.map((file) => file.patch).join("\n")

      // Both paths of a move participate in permission checks, even if one is
      // within a directory with different plan-mode rules.
      const relativePaths = fileChanges.flatMap((change) =>
        change.movePath
          ? [relativePathOf(change.filePath), relativePathOf(change.movePath)]
          : [relativePathOf(change.filePath)],
      )
      yield* ctx.ask({
        permission: "edit",
        patterns: relativePaths,
        always: ["*"],
        metadata: {
          filepath: relativePaths.join(", "),
          // Keep canonical absolute targets alongside the human-readable
          // relative label. Plan-mode permission checks must validate every
          // source and destination of a patch/move, even when the session
          // runs from a subdirectory of the worktree.
          filepaths: fileChanges.flatMap((change) =>
            change.movePath ? [change.filePath, change.movePath] : [change.filePath],
          ),
          diff: totalDiff,
          files,
        },
      })

      const warnings: string[] = []
      const applied: string[] = []
      const planned = fileChanges.flatMap((change) => {
        if (change.movePath) return [`wrote ${change.movePath}`, `removed ${change.filePath}`]
        return [`${change.type === "delete" ? "removed" : "wrote"} ${change.filePath}`]
      })
      yield* withWriteLocks(
        targets,
        Effect.gen(function* () {
          // Check every approved version before mutating any file in the batch.
          for (const change of fileChanges) {
            yield* verifyVersion(afs, change.filePath, change.source)
            if (change.movePath) yield* verifyVersion(afs, change.movePath, change.destination)
          }

          for (const change of fileChanges) {
            const target = change.movePath ?? change.filePath
            if (change.type !== "delete") {
              const expected = change.movePath ? change.destination : change.source
              if (change.movePath) yield* verifyVersion(afs, change.filePath, change.source)
              yield* commitApprovedWrite(afs, target, expected, Bom.join(change.newContent, change.bom))
              applied.push(`wrote ${target}`)
              const formatted = yield* formatWrittenFile(format, afs, target, change.bom, warnings)
              yield* recordWrite(target, Bom.join(formatted ?? change.newContent, change.bom), change.partial)
              yield* bus.publish(File.Event.Edited, { file: target })
              yield* bus.publish(FileWatcher.Event.Updated, { file: target, event: expected ? "change" : "add" })
              if (!expected && (change.type === "add" || change.movePath)) {
                yield* Effect.promise(() =>
                  recordTempFile({ sessionID: ctx.sessionID, worktree: root, file: target, tool: "apply_patch" }),
                ).pipe(Effect.ignore)
              }
            }
            if (change.type === "delete" || change.movePath) {
              yield* verifyVersion(afs, change.filePath, change.source)
              yield* afs.remove(change.filePath)
              applied.push(`removed ${change.filePath}`)
              yield* readState.forget(ctx.sessionID, change.filePath)
              yield* bus.publish(FileWatcher.Event.Updated, { file: change.filePath, event: "unlink" })
            }
          }
        }),
      ).pipe(
        Effect.mapError((error) => {
          if (!applied.length) return error
          const remaining = planned
            .slice(applied.length)
            .map((item) => `- ${item}`)
            .join("\n")
          return new Error(
            `[PARTIAL_WRITE] ${error.message}\nAlready applied:\n${applied.join("\n")}\nNot confirmed:\n${remaining}\nInspect the remaining changes before retrying.`,
            { cause: error },
          )
        }),
      )

      // Notify LSP of file changes and collect diagnostics
      const diagnostics =
        (yield* checkAfterWrite(
          "language diagnostics",
          warnings,
          Effect.gen(function* () {
            for (const change of fileChanges) {
              if (change.type !== "delete") yield* lsp.touchFile(change.movePath ?? change.filePath, "document")
            }
            return yield* lsp.diagnostics()
          }),
        )) ?? {}

      // Generate output summary
      for (const change of fileChanges) {
        if (change.type !== "delete") yield* launchHint(root, change.movePath ?? change.filePath, change.newContent, warnings)
      }
      const summaryLines = fileChanges.map((change) => {
        if (change.movePath) return `R ${relativePathOf(change.filePath)} -> ${relativePathOf(change.movePath)}`
        if (change.type === "add") {
          return `${change.source ? "M" : "A"} ${relativePathOf(change.filePath)}`
        }
        if (change.type === "delete") {
          return `D ${path.relative(root, change.filePath).replaceAll("\\", "/")}`
        }
        const target = change.movePath ?? change.filePath
        return `M ${path.relative(root, target).replaceAll("\\", "/")}`
      })
      let output = `Success. Updated the following files:\n${summaryLines.join("\n")}`

      for (const change of fileChanges) {
        if (change.type === "delete") continue
        const target = change.movePath ?? change.filePath
        const block = LSP.Diagnostic.report(target, diagnostics[AppFileSystem.normalizePath(target)] ?? [])
        if (!block) continue
        const rel = path.relative(root, target).replaceAll("\\", "/")
        output += `\n\nLSP errors detected in ${rel}, please fix:\n${block}`
      }

      if (warnings.length) output += `\n\n${warnings.join("\n")}`

      return {
        title: output,
        metadata: {
          diff: totalDiff,
          files: files.map((file) => ({ ...file, fileDigest: digests.get(file.movePath ?? file.filePath) })),
          diagnostics,
        },
        output,
      }
    })

    return {
      description: DESCRIPTION + writeRecovery,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        run(params, ctx).pipe(Effect.orDie),
    }
  }),
)
