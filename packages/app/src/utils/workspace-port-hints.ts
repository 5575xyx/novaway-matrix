export type WorkspacePortHint = { directory: string; session: string; port: number; url: string; seenAt: number }

const hints = new Map<string, WorkspacePortHint>()
const MAX_AGE = 24 * 60 * 60 * 1000

export function rememberWorkspacePort(directory: string, session: string, input: string, now = Date.now()): void {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return
  }
  if (
    !["localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]"].includes(url.hostname) &&
    !/^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(url.hostname)
  )
    return
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80))
  if (!Number.isInteger(port) || port < 1 || port > 65535) return
  const hint = { directory, session, port, url: url.origin, seenAt: now }
  hints.set(`${directory}\0${session}\0${port}`, hint)
  for (const [key, value] of hints) if (now - value.seenAt > MAX_AGE) hints.delete(key)
}

export function getWorkspacePortHints(now = Date.now()): WorkspacePortHint[] {
  for (const [key, value] of hints) if (now - value.seenAt > MAX_AGE) hints.delete(key)
  return [...hints.values()]
}
