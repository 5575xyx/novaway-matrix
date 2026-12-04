import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs"
import { dirname, basename, isAbsolute, join } from "node:path"
import { createHash } from "node:crypto"
import { hasStorageOverrides, migratedSession, storagePointer } from "./storage-migration"

export function installStorage(input: {
  exe: string
  home: string
  appId: string
  legacyDesktop: string
  env: NodeJS.ProcessEnv
  onUnavailable: (root: string, error: unknown) => void
}) {
  const pointer = storagePointer(input.legacyDesktop)
  const installerChoice = join(input.legacyDesktop, "storage-install-location")
  const readRoot = (file = pointer) => {
    try {
      const root = readFileSync(file, "utf8")
      if (!isAbsolute(root)) throw new Error(`Invalid NovaWay storage location: ${file}`)
      return root
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
      throw error
    }
  }
  const prepare = (root: string) => {
    const paths = {
      desktop: join(root, "desktop"),
      session: existsSync(migratedSession(root)) ? join(root, "desktop") : join(root, "session"),
      env: {
        XDG_DATA_HOME: join(root, "data"),
        XDG_CONFIG_HOME: join(root, "config"),
        XDG_CACHE_HOME: join(root, "cache"),
        XDG_STATE_HOME: join(root, "state"),
        TEMP: join(root, "temp"),
        TMP: join(root, "temp"),
      },
    }
    for (const dir of [paths.desktop, paths.session, ...new Set(Object.values(paths.env))]) {
      mkdirSync(dir, { recursive: true })
      rmdirSync(mkdtempSync(join(dir, ".write-test-")))
    }
    return paths
  }

  // Keep the selected profile even if a subsequent installer is run from another directory.
  // Do not silently create an empty profile if the selected drive/profile is missing.
  const selected = readRoot()
  if (selected) {
    readdirSync(join(selected, "desktop"))
    readdirSync(join(selected, "data"))
    return prepare(selected)
  }

  const entries = (dir: string) => {
    try {
      return readdirSync(dir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
      throw error
    }
  }
  if (hasStorageOverrides(input.env, input.legacyDesktop)) return
  if (
    entries(input.legacyDesktop).some(
      (entry) =>
        entry !== "installer-theme" && entry !== "storage-install-location" && entry.toLowerCase() !== "lockfile",
    )
  )
    return
  if (
    [
      join(input.home, ".local", "share"),
      join(input.home, ".config"),
      join(input.home, ".cache"),
      join(input.home, ".local", "state"),
    ].some((dir) => entries(join(dir, "novaway")).length > 0)
  )
    return

  const install = dirname(input.exe)
  const user = createHash("sha256").update(input.home.toLowerCase()).digest("hex").slice(0, 16)
  const chosen = readRoot(installerChoice)
  const root = chosen ?? join(dirname(install), `${basename(install)} Data`, input.appId, user)
  try {
    if (chosen && readdirSync(chosen).length > 0)
      throw new Error(`Selected NovaWay data directory is no longer empty: ${chosen}`)
    const paths = prepare(root)
    mkdirSync(input.legacyDesktop, { recursive: true })
    writeFileSync(pointer, root, { flag: "wx" })
    return paths
  } catch (error) {
    const winner = readRoot()
    if (winner) return prepare(winner)
    if (chosen) throw error
    input.onUnavailable(root, error)
  }
}
