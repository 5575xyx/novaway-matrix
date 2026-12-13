import type { StoredAccount } from "../store"

type Snapshot = Pick<StoredAccount, "id" | "uid" | "platform" | "status" | "cookies" | "loginTime">

export async function verifyIdentity(
  account: Snapshot,
  platform: {
    detectLogin(cookies: Electron.Cookie[]): Promise<boolean>
    getAccountInfo(cookies: Electron.Cookie[]): Promise<{ platformUserId: string }>
  },
  read: (id: string) => Snapshot | undefined,
  signal: AbortSignal,
) {
  const uid = String(account.uid ?? "").trim()
  if (signal.aborted || !uid || account.status !== "valid") return false
  const cookies: Electron.Cookie[] = await Promise.resolve()
    .then(() => JSON.parse(account.cookies))
    .catch(() => [])
  if (
    !Array.isArray(cookies) ||
    !cookies.some(
      (item) => item?.name && item.value && (item.expirationDate == null || item.expirationDate > Date.now() / 1000),
    )
  )
    return false
  const stop = AbortSignal.any([signal, AbortSignal.timeout(15000)])
  if (stop.aborted) return false
  const info = await Promise.race([
    Promise.resolve()
      .then(() => platform.detectLogin(cookies))
      .then((valid) => (valid && !stop.aborted ? platform.getAccountInfo(cookies) : null))
      .catch(() => null),
    new Promise<null>((resolve) => stop.addEventListener("abort", () => resolve(null), { once: true })),
  ])
  if (stop.aborted || String(info?.platformUserId ?? "").trim() !== uid) return false
  const current = read(account.id)
  return (
    current?.status === "valid" &&
    current.platform === account.platform &&
    current.uid === account.uid &&
    current.cookies === account.cookies &&
    current.loginTime === account.loginTime
  )
}
