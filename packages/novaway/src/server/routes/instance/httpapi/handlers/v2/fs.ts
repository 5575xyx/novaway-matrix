import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { File } from "@/file"
import * as InstanceState from "@/effect/instance-state"
import { InstanceHttpApi } from "../../api"

const directoryBudget = 2048

// Walk the requested workspace scope without building the full fuzzy index.
// The location tells clients which workspace the returned paths are relative to.
export const fsHandlers = HttpApiBuilder.group(InstanceHttpApi, "v2.fs", (handlers) =>
  Effect.gen(function* () {
    const svc = yield* File.Service

    const fsFind = Effect.fn("V2FsHttpApi.find")(function* (ctx: {
      query: {
        query: string
        path?: string
        recursive?: "true" | "false"
        type?: "file" | "directory"
        limit?: number
      }
    }) {
      const instance = yield* InstanceState.context
      // Local directory-routed requests do not always have a control-plane
      // WorkspaceRef. The filesystem search is still valid without a workspace
      // id; only include it when the route context provides one.
      const workspaceID = yield* InstanceState.workspaceID.pipe(Effect.catch(() => Effect.succeed(undefined)))
      const limit = ctx.query.limit ?? 20
      const query = ctx.query.query.trim().toLowerCase()
      const results: Array<{ path: string; type: "file" | "directory" }> = []
      const pending = [ctx.query.path ?? ""]
      const queued = new Set(pending)
      let scanned = 0
      let partial = false
      const recursive = ctx.query.recursive !== "false"

      // Do not use File.search here. Its fuzzy index performs a full workspace
      // scan on a cold instance, which can block the UI while large workspaces
      // are still bootstrapping. The directory API already respects .gitignore;
      // walk only non-ignored directories and stop once the result limit is met.
      while (scanned < pending.length && scanned < directoryBudget && results.length < limit) {
        const dir = pending[scanned++]
        const nodes = yield* svc.list(dir).pipe(
          Effect.catch(() => {
            partial = true
            return Effect.succeed([])
          }),
        )
        for (const node of nodes) {
          if (node.ignored) continue
          const matches = !query || node.path.toLowerCase().includes(query)
          if (matches && (!ctx.query.type || node.type === ctx.query.type)) {
            results.push({ path: node.path, type: node.type })
            if (results.length >= limit) break
          }
          if (recursive && node.type === "directory" && !queued.has(node.path)) {
            queued.add(node.path)
            pending.push(node.path)
          }
        }
      }
      // Reaching the requested result limit is normal, not a scan failure.
      partial ||= results.length < limit && scanned < pending.length
      return {
        location: {
          directory: instance.directory,
          ...(workspaceID ? { workspaceID } : {}),
          project: {
            id: instance.project.id,
            directory: instance.project.worktree,
          },
        },
        data: results,
        ...(partial ? { partial } : {}),
      }
    })

    return handlers.handle("fsFind", fsFind)
  }),
)
