import { BrowserWindow, dialog } from "electron"

const desktopWindows = new WeakMap<BrowserWindow, (url: string) => boolean>()

// Upgrades and relaunches may stop the sidecar or launch an installer before a
// window can veto closing. Require saving/discarding in the editor first.
export async function officeEditorsReadyToRestart() {
  for (const win of BrowserWindow.getAllWindows()) {
    const trusted = desktopWindows.get(win)
    if (!trusted || win.isDestroyed() || win.webContents.isDestroyed()) continue
    const contents = win.webContents
    if (!trusted(contents.getURL())) continue
    const deadline = AbortSignal.timeout(3_000)
    const ready = await Promise.race([
      contents.executeJavaScript('window.dispatchEvent(new Event("novaway:check-office-dirty", { cancelable: true }))'),
      new Promise<undefined>((resolve) => deadline.addEventListener("abort", () => resolve(undefined), { once: true })),
    ]).catch(() => undefined)
    if (ready === true || win.isDestroyed()) continue
    if (win.isMinimized()) win.restore()
    win.show()
    await dialog.showMessageBox(win, {
      type: "warning",
      message: "暂时无法重启 NovaWay",
      detail:
        ready === false
          ? "请等待草稿备份完成，或手动保存未保存的文本和 Office 文档后重试。"
          : "暂时无法检查文档保存状态。请返回窗口，确认文档已保存后重试。",
      buttons: ["返回编辑"],
    })
    return false
  }
  return true
}

export function trackOfficeEditorWindow(
  win: BrowserWindow,
  trusted: (url: string) => boolean,
  onCanceled?: () => void,
) {
  desktopWindows.set(win, trusted)
  win.webContents.on("will-prevent-unload", (event) => {
    if (!trusted(win.webContents.getURL())) return
    if (win.isMinimized()) win.restore()
    win.show()
    const choice = dialog.showMessageBoxSync(win, {
      type: "warning",
      message: "文档尚未保存",
      detail: "文本草稿尚未备份完成，或 Office 文档有未保存的改动。继续操作可能丢失这些内容。",
      buttons: ["返回编辑", "放弃改动并继续"],
      defaultId: 0,
      cancelId: 0,
    })
    // Unlike the renderer's beforeunload event, preventing this main-process event allows closing.
    if (choice === 1) {
      event.preventDefault()
      return
    }
    onCanceled?.()
  })
}
