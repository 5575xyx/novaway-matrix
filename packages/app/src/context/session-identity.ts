import { createContext, useContext, type Accessor } from "solid-js"

export type SessionIdentity = { dir: string | undefined; id: string | undefined }

/** `dir` is the route-compatible workspace key, not the decoded filesystem path. */
export const SessionIdentityContext = createContext<Accessor<SessionIdentity>>()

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
