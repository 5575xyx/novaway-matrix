import type { NovawayClient, Session, SessionMessagesResponse } from "@novaway/sdk/v2/client"
import { directoryKey } from "./utils"

export function workspaceHistoryDirectories(
  opened: readonly { worktree: string; sandboxes?: readonly string[] }[],
  current?: string,
): string[] {
  const directories = opened.flatMap((project) => [project.worktree, ...(project.sandboxes ?? [])])
  if (current) directories.push(current)
  return [...new Set(directories.filter(Boolean).map(directoryKey))].sort()
}

export type WorkspaceHistoryProgress =
  | { phase: "workspaces"; completed: number; total: number }
  | { phase: "sessions"; completed: number; total: number }

export async function loadWorkspaceHistory(input: {
  client: NovawayClient["session"]
  directories: readonly string[]
  signal: AbortSignal
  onProgress?: (progress: WorkspaceHistoryProgress) => void
}) {
  const abort = new AbortController()
  const signal = AbortSignal.any([input.signal, abort.signal])
  const requestSignal = () => AbortSignal.any([signal, AbortSignal.timeout(20_000)])
  const sessions = new Map<string, Session>()
  const lists = new Map<string, Session[]>()
  const history = new Map<string, SessionMessagesResponse>()

  try {
    input.onProgress?.({ phase: "workspaces", completed: 0, total: input.directories.length })
    // /session defaults to 100 rows and has no cursor. Enumerate the full
    // list so archived rows cannot hide older unarchived sessions.
    for (const directory of input.directories) {
      for (let limit = 250; ; limit *= 2) {
        signal.throwIfAborted()
        const { data } = await input.client.list({ directory, limit }, { signal: requestSignal() })
        if (!data) throw new Error("Missing workspace session list")
        if (data.length >= limit) continue
        const active = data.filter((session) => session.time.archived === undefined)
        lists.set(directory, active)
        for (const session of active) sessions.set(session.id, session)
        input.onProgress?.({ phase: "workspaces", completed: lists.size, total: input.directories.length })
        break
      }
    }

    const remaining = sessions.values()
    let completed = 0
    input.onProgress?.({ phase: "sessions", completed, total: sessions.size })
    await Promise.all(
      Array.from({ length: Math.min(4, sessions.size) }, async () => {
        for (const session of remaining) {
          const items: SessionMessagesResponse = []
          const cursors = new Set<string>()
          let before: string | undefined
          do {
            signal.throwIfAborted()
            const page = await input.client.messages(
              { directory: session.directory, sessionID: session.id, limit: 200, before },
              { signal: requestSignal() },
            )
            if (!page.data) throw new Error("Missing workspace conversation history")
            for (const item of page.data) items.push(item)
            before = page.response.headers.get("x-next-cursor") ?? undefined
            if (!before) break
            if (cursors.has(before)) throw new Error("Repeated workspace message cursor")
            cursors.add(before)
          } while (before)
          history.set(session.id, items)
          completed++
          input.onProgress?.({ phase: "sessions", completed, total: sessions.size })
        }
      }),
    )
    signal.throwIfAborted()
    return { history, lists }
  } catch (error) {
    abort.abort()
    throw error
  }
}
