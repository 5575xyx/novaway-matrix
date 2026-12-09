import type { Session } from "@novaway/sdk/v2/client"
import { createMemo, type Accessor } from "solid-js"
import { pathKey } from "@/utils/path-key"

/** Root rows may reorder without changing which directory stores supply their children. */
export function createSidebarChildIndex(
  roots: Accessor<readonly Session[]>,
  sessionsIn: (directory: string) => readonly Session[] | undefined,
) {
  const directories = createMemo(
    () => [...new Set(roots().map((root) => pathKey(root.directory)))],
    [],
    { equals: (a, b) => a.length === b.length && a.every((dir, index) => dir === b[index]) },
  )
  return createMemo(() => indexSidebarChildren(directories(), sessionsIn))
}

/** Preserve directory/row order and the first copy of each child. */
function indexSidebarChildren(
  directories: readonly string[],
  sessionsIn: (directory: string) => readonly Session[] | undefined,
) {
  const children = new Map<string, Session[]>()
  const seenByParent = new Map<string, Set<string>>()
  for (const directory of directories) {
    for (const session of sessionsIn(directory) ?? []) {
      if (!session.parentID) continue
      const seen = seenByParent.get(session.parentID)
      if (!seen) {
        seenByParent.set(session.parentID, new Set([session.id]))
        children.set(session.parentID, [session])
        continue
      }
      if (seen.has(session.id)) continue
      seen.add(session.id)
      children.get(session.parentID)!.push(session)
    }
  }
  return children
}
