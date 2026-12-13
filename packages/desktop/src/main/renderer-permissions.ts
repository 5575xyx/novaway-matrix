import type { Session, WebContents } from "electron"

const permissions = new Set(["clipboard-sanitized-write", "notifications", "media"])

export function createRendererPermissionPolicy(isTrusted: (url?: string) => boolean) {
  const active = new Set<number>()
  return {
    track(id: number) {
      active.add(id)
      return () => {
        active.delete(id)
      }
    },
    allows(id: number | undefined, permission: string, audioOnly: boolean, ...urls: (string | undefined)[]) {
      return (
        id !== undefined &&
        active.has(id) &&
        permissions.has(permission) &&
        (permission !== "media" || audioOnly) &&
        urls.some(isTrusted)
      )
    },
  }
}

const sessions = new WeakMap<Session, ReturnType<typeof createRendererPermissionPolicy>>()

export function trackRendererPermissions(contents: WebContents, isTrusted: (url?: string) => boolean) {
  const session = contents.session
  const existing = sessions.get(session)
  if (existing) {
    contents.once("destroyed", existing.track(contents.id))
    return
  }
  const policy = createRendererPermissionPolicy(isTrusted)
  sessions.set(session, policy)
  contents.once("destroyed", policy.track(contents.id))
  session.setPermissionRequestHandler((sender, permission, callback, details) => {
    const types = "mediaTypes" in details ? details.mediaTypes : undefined
    callback(policy.allows(sender?.id, permission, types?.length === 1 && types[0] === "audio", details.requestingUrl))
  })
  session.setPermissionCheckHandler((sender, permission, origin, details) =>
    policy.allows(sender?.id, permission, details.mediaType === "audio", details.requestingUrl, origin),
  )
}
