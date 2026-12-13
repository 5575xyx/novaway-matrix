import { webContents, type Cookie, type IpcMainInvokeEvent } from "electron"

export async function restorePlatformWebviewCookies(
  event: IpcMainInvokeEvent,
  data: { webViewId: number; cookies: Cookie[] },
) {
  if (!Number.isSafeInteger(data?.webViewId) || !Array.isArray(data.cookies)) return { success: false }
  const guest = webContents.fromId(data.webViewId)
  if (
    !event.senderFrame ||
    event.senderFrame !== event.sender.mainFrame ||
    !guest ||
    guest.isDestroyed() ||
    guest.hostWebContents !== event.sender ||
    guest.session.getStoragePath() !== null ||
    guest.session === event.sender.session
  )
    return { success: false }

  const target = guest.session.cookies
  let setCount = 0
  for (const cookie of data.cookies) {
    if (guest.isDestroyed()) return { success: false }
    if (
      !cookie ||
      typeof cookie.domain !== "string" ||
      typeof cookie.name !== "string" ||
      typeof cookie.value !== "string"
    )
      continue
    const host = cookie.domain.replace(/^\./, "")
    if (!/^[a-z0-9.-]+$/i.test(host)) continue
    if (cookie.expirationDate !== undefined && cookie.expirationDate <= Date.now() / 1000) continue
    const result = await target
      .set({
        url: `https://${cookie.domain.startsWith(".") ? "www." : ""}${host}`,
        name: cookie.name,
        value: cookie.value,
        domain: cookie.hostOnly ? undefined : cookie.domain,
        path: cookie.path,
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        sameSite: cookie.sameSite,
        expirationDate: cookie.expirationDate,
      })
      .then(
        () => true,
        () => false,
      )
    if (result) setCount++
  }
  return { success: !guest.isDestroyed() && (data.cookies.length === 0 || setCount > 0), setCount }
}
