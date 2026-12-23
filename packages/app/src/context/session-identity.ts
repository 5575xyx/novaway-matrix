import { createContext, useContext, type Accessor } from "solid-js"

export type SessionIdentity = { dir: string | undefined; id: string | undefined }

/** `dir` is the route-compatible workspace key, not the decoded filesystem path. */
export const SessionIdentityContext = createContext<Accessor<SessionIdentity>>()

/** Navigation state stays in the host. Never put a conversation or its draft in a plugin URL or iframe. */
export function pluginSessionID(dir: string | undefined, state: unknown) {
  if (!dir || !state || typeof state !== "object" || !("workspaceSession" in state)) return
  const session = state.workspaceSession
  if (!session || typeof session !== "object" || !("dir" in session) || session.dir !== dir) return
  if ("id" in session && typeof session.id === "string" && /^ses_[\w-]+$/.test(session.id)) return session.id
}

export function useSessionIdentity(fallback: () => SessionIdentity) {
  const identity = useContext(SessionIdentityContext)
  if (!identity) return fallback()
  return {
    get dir() {
      return identity().dir
    },
    get id() {
      return identity().id
    },
  }
}
