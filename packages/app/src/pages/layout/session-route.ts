export function sessionIDFromRoutePath(pathname: string) {
  const segments = pathname.split("/").filter(Boolean)
  const sessionIndex = segments.lastIndexOf("session")
  return sessionIndex === -1 ? undefined : segments[sessionIndex + 1]
}
