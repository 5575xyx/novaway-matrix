import { execFile } from "node:child_process"
import { pathToFileURL } from "node:url"

// Unpackaged Electron apps are identified as Electron by Windows Toast unless
// their per-user AppUserModelId has a display name and icon of its own.
export function syncWindowsNotificationIdentity(appId: string, name: string, iconPath: string) {
  if (process.platform !== "win32" || !appId || !name.trim()) return
  const key = `HKCU\\Software\\Classes\\AppUserModelId\\${appId}`
  const entries = [
    ["DisplayName", name.trim()],
    ["IconUri", pathToFileURL(iconPath).href],
  ] as const

  const write = (index: number) => {
    const entry = entries[index]
    if (!entry) return
    execFile(
      "reg.exe",
      ["add", key, "/v", entry[0], "/t", "REG_SZ", "/d", entry[1], "/f"],
      { windowsHide: true },
      (error) => {
        if (error) console.warn(`[notification] could not register ${entry[0]}`, error)
        write(index + 1)
      },
    )
  }
  write(0)
}
