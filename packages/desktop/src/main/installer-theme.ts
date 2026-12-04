import { mkdirSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export function writeInstallerTheme(userData: string, mode: "light" | "dark") {
  // SetupEngine.cs reads this small, channel-specific file before the app starts.
  mkdirSync(userData, { recursive: true })
  const file = join(userData, "installer-theme")
  const pending = `${file}.${process.pid}.tmp`
  writeFileSync(pending, mode)
  renameSync(pending, file)
}
