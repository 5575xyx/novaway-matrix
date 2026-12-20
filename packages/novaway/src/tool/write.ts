import { Schema } from "effect"
import * as path from "path"
import { Effect } from "effect"
import * as Tool from "./tool"
import { ReadState } from "./read-state"
import { LSP } from "@/lsp/lsp"
import { createTwoFilesPatch, diffLines } from "diff"
import DESCRIPTION from "./write.txt"
import { Bus } from "../bus"
import { File } from "../file"
import { FileWatcher } from "../file/watcher"
import { Format } from "../format"
import { AppFileSystem } from "@novaway/core/filesystem"
import { InstanceState } from "@/effect/instance-state"
import { trimDiff } from "./edit"
import { launchHint, typeHints } from "./type-hints"
import { Snapshot } from "@/snapshot"
import { assertExternalDirectoryEffect } from "./external-directory"
import * as Bom from "@/util/bom"
import {
  checkAfterWrite,
  commitApprovedWrite,
  formatWrittenFile,
  inspectWriteTarget,
  readEditableFile,
  withWriteLocks,
  writeRecovery,
} from "./approved-write"
import { record as recordTempFile } from "@/session/temp-files"

const MAX_PROJECT_DIAGNOSTICS_FILES = 5

// 会话可能跑在自己的 worktree 里（团队/竞技场），权限 pattern 与标题都相对它，
// 否则会把 worktree 内的文件当成 `../` 越界路径。
const permissionRoot = (instance: { directory: string; worktree: string }, directory?: string) =>
  directory ?? (instance.worktree === "/" ? instance.directory : instance.worktree)

export const Parameters = Schema.Struct({
  content: Schema.String.annotate({ description: "The content to write to the file" }),
  filePath: Schema.String.annotate({
    description: "The absolute path to the file to write (must be absolute, not relative)",
  }),
})

export const WriteTool = Tool.define(
  "write",
  Effect.gen(function* () {
    const lsp = yield* LSP.Service
    const fs = yield* AppFileSystem.Service
    const bus = yield* Bus.Service
    const format = yield* Format.Service
    const readState = yield* ReadState.Service

    return {
      description: DESCRIPTION + writeRecovery,
      parameters: Parameters,
      execute: (params: { content: string; filePath: string }, ctx: Tool.Context) =>
        Effect.gen(function* () {
          const warnings: string[] = []
          const instance = yield* InstanceState.context
          const filepath = path.isAbsolute(params.filePath)
            ? params.filePath
            : path.join(ctx.directory ?? instance.directory, params.filePath)
          yield* assertExternalDirectoryEffect(ctx, filepath)

          const info = yield* inspectWriteTarget(fs, filepath)
          const exists = !!info

          // Mirrors Claude Code's FileWriteTool: overwriting an existing file
          // requires that the model read the current contents first, and that
          // the file has not changed since that read.
          const entry = info ? yield* readState.get(ctx.sessionID, filepath) : undefined
          if (info) {
            if (!entry) {
              throw new Error(
                `[READ_REQUIRED] File has not been read yet: ${filepath}. Read the file first with the read tool before writing to it.`,
              )
            }
            if (!ReadState.unchanged(entry, info)) {
              throw new Error(
                `[FILE_CHANGED] File has been modified since it was last read: ${filepath}. Read the file again before writing to it.`,
              )
            }
          }

          ReadState.requireFullRead(entry, filepath)
          const source = exists ? yield* readEditableFile(fs, filepath, entry?.digest) : { bom: false, text: "" }
          const next = Bom.split(params.content)
          const desiredBom = source.bom || next.bom
          const contentOld = source.text
          let contentNew = next.text

          const diff = trimDiff(createTwoFilesPatch(filepath, filepath, contentOld, contentNew))
          let additions = 0
          let deletions = 0
          for (const change of diffLines(contentOld, contentNew)) {
            if (change.added) additions += change.count || 0
            if (change.removed) deletions += change.count || 0
          }
          const filediff: Snapshot.FileDiff = {
            file: filepath,
            patch: diff,
            additions,
            deletions,
          }
          yield* ctx.ask({
            permission: "edit",
            patterns: [path.relative(permissionRoot(instance, ctx.directory), filepath)],
            always: ["*"],
            metadata: {
              filepath,
              diff,
            },
          })

          const fileDigest = yield* withWriteLocks(
            [filepath],
            Effect.gen(function* () {
              yield* commitApprovedWrite(fs, filepath, exists ? source : undefined, Bom.join(contentNew, desiredBom))
              // 只有"新建的文件"才进入临时文件清单（修改已有文件不属于临时产物）。
              if (!exists) {
                yield* Effect.promise(() =>
                  recordTempFile({
                    sessionID: ctx.sessionID,
                    worktree: ctx.directory ?? (instance.worktree === "/" ? instance.directory : instance.worktree),
                    file: filepath,
                    tool: "write",
                  }),
                ).pipe(Effect.ignore)
              }
              contentNew = (yield* formatWrittenFile(format, fs, filepath, desiredBom, warnings)) ?? contentNew
              const digest = ReadState.digest(Bom.join(contentNew, desiredBom))
              const written = yield* fs.stat(filepath).pipe(Effect.catch(() => Effect.succeed(undefined)))
              if (written) {
                yield* readState.record(ctx.sessionID, filepath, {
                  timestamp: Date.now(),
                  ...ReadState.version(written),
                  digest,
                  partial: false,
                })
              }
              return digest
            }),
          )
          yield* bus.publish(File.Event.Edited, { file: filepath })
          yield* bus.publish(FileWatcher.Event.Updated, {
            file: filepath,
            event: exists ? "change" : "add",
          })

          let output = "Wrote file successfully."
          const diagnostics =
            (yield* checkAfterWrite(
              "language diagnostics",
              warnings,
              lsp.touchFile(filepath, "document").pipe(Effect.andThen(lsp.diagnostics())),
            )) ?? {}
          const normalizedFilepath = AppFileSystem.normalizePath(filepath)
          yield* launchHint(permissionRoot(instance, ctx.directory), filepath, contentNew, warnings)
          if (!diagnostics[normalizedFilepath]?.length) yield* typeHints(filepath, contentNew, warnings)
          let projectDiagnosticsCount = 0
          for (const [file, issues] of Object.entries(diagnostics)) {
            const current = file === normalizedFilepath
            if (!current && projectDiagnosticsCount >= MAX_PROJECT_DIAGNOSTICS_FILES) continue
            const block = LSP.Diagnostic.report(current ? filepath : file, issues)
            if (!block) continue
            if (current) {
              output += `\n\nLSP errors detected in this file, please fix:\n${block}`
              continue
            }
            projectDiagnosticsCount++
            output += `\n\nLSP errors detected in other files:\n${block}`
          }

          if (warnings.length) output += `\n\n${warnings.join("\n")}`

          return {
            title: path.relative(permissionRoot(instance, ctx.directory), filepath),
            metadata: {
              diagnostics,
              fileDigest,
              filepath,
              exists: exists,
              filediff,
            },
            output,
          }
        }).pipe(Effect.orDie),
    }
  }),
)
