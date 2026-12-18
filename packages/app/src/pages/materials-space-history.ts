import type { GlobalSession, SessionMessagesResponse } from "@novaway/sdk/v2"
import { collectMaterialsAssets, type MaterialsAsset } from "./materials-space-model"

type Session = Pick<GlobalSession, "id" | "directory" | "title">
type Work = { session: Session; before?: string }

export function createMaterialsHistory(input: {
  list: (cursor?: number) => Promise<{ sessions: Session[]; next?: number }>
  messages: (session: Session, before?: string) => Promise<{ messages: SessionMessagesResponse; next?: string }>
  index: (items: MaterialsAsset[]) => void
  signal: AbortSignal
}) {
  const pending: Work[] = []
  const failed: Work[] = []
  const seen = new Set<string>()
  let cursor: number | undefined
  let exhausted = false

  // Bound the number of message pages per click, even for very long conversations.
  return async (retry = false) => {
    if (retry) pending.unshift(...failed.splice(0))
    if (!pending.length && !exhausted) {
      const page = await input.list(cursor)
      if (input.signal.aborted) return
      for (const session of page.sessions) {
        if (seen.has(session.id)) continue
        seen.add(session.id)
        pending.push({ session })
      }
      exhausted = !page.next || page.next <= 0 || (cursor !== undefined && page.next >= cursor)
      cursor = page.next
    }
    for (let count = 0; count < 8 && pending.length && !input.signal.aborted; count++) {
      const work = pending.shift()!
      const session = work.session
      const page = await input.messages(session, work.before).catch(() => undefined)
      if (input.signal.aborted) return
      if (!page) {
        failed.push(work)
        continue
      }
      const items = page.messages.flatMap(({ info, parts }) => {
        if (info.role === "assistant" && (info.time.completed === undefined || info.error)) return []
        return collectMaterialsAssets({
          directory: session.directory,
          sessionID: session.id,
          sessionTitle: session.title,
          messageID: info.id,
          role: info.role,
          parts,
          createdAt: info.role === "assistant" ? (info.time.completed ?? info.time.created) : info.time.created,
        })
      })
      if (items.length) input.index(items)
      if (page.next && page.next !== work.before) pending.push({ session, before: page.next })
    }
    return { more: !exhausted || pending.length > 0, failed: failed.length > 0 }
  }
}
