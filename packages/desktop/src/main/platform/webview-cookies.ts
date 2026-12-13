import { webContents, type IpcMainInvokeEvent, type Cookie } from "electron"
import { restoreCookies } from "./cookie-restore"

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

  return restoreCookies(
    guest.session.cookies,
    data.cookies,
    () =>
      !guest.isDestroyed() &&
      !event.sender.isDestroyed() &&
      guest.hostWebContents === event.sender &&
      event.senderFrame === event.sender.mainFrame &&
      guest.getURL() === "about:blank",
  )
}
