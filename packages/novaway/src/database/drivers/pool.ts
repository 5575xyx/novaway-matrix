import type { ResolvedConnection } from "./types"

// Keep credentials out of map keys. A saved profile revision also separates
// connections resolved by another process before a password change.
export function connectionKey(connection: ResolvedConnection) {
  return JSON.stringify([
    connection.id,
    connection.revision,
    connection.type,
    Boolean(connection.ssl),
    connection.tlsHost,
    connection.host,
    connection.port,
    connection.database,
    connection.db,
    connection.user,
  ])
}

// Detach every database and SSH endpoint synchronously, before awaiting close.
export async function drain<T>(cache: Map<string, T>, id: string, dispose: (entry: T) => Promise<unknown>) {
  const prefix = `[${JSON.stringify(id)},`
  const entries: T[] = []
  for (const [key, entry] of cache) {
    if (!key.startsWith(prefix)) continue
    cache.delete(key)
    entries.push(entry)
  }
  await Promise.allSettled(entries.map(async (entry) => dispose(entry)))
}
