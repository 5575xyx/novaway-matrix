import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { randomUUID } from "node:crypto"

export const migrationRequest = (desktop: string) => join(desktop, "storage-migration")
export const storagePointer = (desktop: string) => join(desktop, "storage-root")
export const migratedSession = (root: string) => join(root, ".legacy-session")
// Update/relaunch can inherit the legacy state path set by preferAppEnv. It is still the default.
export const hasStorageOverrides = (env: NodeJS.ProcessEnv, legacyDesktop: string) =>
  [
    env.XDG_DATA_HOME,
    env.XDG_CONFIG_HOME,
    env.XDG_CACHE_HOME,
    env.XDG_STATE_HOME && relative(legacyDesktop, env.XDG_STATE_HOME) !== "",
    env.NOVAWAY_CONFIG_DIR,
    env.NOVAWAY_DB,
  ].some(Boolean)

export function runStorageMigration(input: { home: string; desktop: string; env: NodeJS.ProcessEnv }) {
  const request = migrationRequest(input.desktop)
  if (!existsSync(request)) return false
  const target = readFileSync(request, "utf8")
  // Consume the request once. A failure must not prevent normal legacy startup on the next launch.
  rmSync(request)
  const pointer = storagePointer(input.desktop)
  if (hasStorageOverrides(input.env, input.desktop) || existsSync(pointer)) throw new Error("NovaWay storage settings have changed")
  if (!isAbsolute(target)) throw new Error("Invalid migration destination")

  const sources = [
    [input.desktop, "desktop"],
    [join(input.home, ".local", "share", "novaway"), join("data", "novaway")],
    [join(input.home, ".config", "novaway"), join("config", "novaway")],
    [join(input.home, ".cache", "novaway"), join("cache", "novaway")],
    [join(input.desktop, "novaway"), join("state", "novaway")],
  ] as const
  const parent = realpathSync(dirname(target))
  for (const [source] of sources) {
    if (!existsSync(source)) continue
    if (isInside(realpathSync(source), parent)) {
      throw new Error("Choose a destination outside existing NovaWay data directories")
    }
  }
  if (existsSync(target)) throw new Error(`Destination already exists: ${target}`)
  const staging = mkdtempSync(join(parent, ".novaway-migration-"))
  const pointerTemp = `${pointer}.${randomUUID()}.tmp`
  try {
    for (const name of ["desktop", "data", "config", "cache", "state", "temp"]) mkdirSync(join(staging, name))
    const mapLink = (source: string, link: string) => {
      const resolved = resolve(dirname(source), link)
      const mapping = sources.find(([root]) => isInside(root, resolved))
      if (!mapping) return resolved
      return join(target, mapping[1], relative(mapping[0], resolved))
    }
    for (const [source, destination] of sources) {
      if (existsSync(source)) copyVerified(source, join(staging, destination), mapLink, source === input.desktop)
    }
    // Legacy resource-location overrides only changed what the UI scanned, not where the core wrote.
    // Do not let a copied override report/clean the old data directory after the switch.
    const settings = join(staging, "desktop", "novaway.settings")
    if (lstatSync(settings, { throwIfNoEntry: false })?.isFile()) {
      const data = JSON.parse(readFileSync(settings, "utf8")) as Record<string, unknown>
      if (Object.hasOwn(data, "resource-management.paths")) {
        delete data["resource-management.paths"]
        writeFileSync(settings, JSON.stringify(data, null, 2))
      }
    }
    // Chromium previously put sessionData inside userData; preserve its profile layout.
    writeFileSync(migratedSession(staging), "", { flag: "wx" })
    writeFileSync(pointerTemp, target, { flag: "wx" })
    if (existsSync(target)) throw new Error(`Destination already exists: ${target}`)
    renameSync(staging, target)
    renameSync(pointerTemp, pointer)
    return true
  } finally {
    // Only remove the uniquely allocated staging directory, never a destination or source profile.
    if (dirname(staging) === parent) rmSync(staging, { recursive: true, force: true })
    rmSync(pointerTemp, { force: true })
  }
}

function isInside(root: string, candidate: string) {
  const offset = relative(root, candidate)
  return !offset || (!isAbsolute(offset) && offset !== ".." && !offset.startsWith(`..${sep}`))
}

function copyVerified(
  source: string,
  destination: string,
  mapLink: (source: string, link: string) => string,
  desktopRoot = false,
) {
  const before = lstatSync(source)
  if (before.isDirectory()) {
    mkdirSync(destination, { recursive: true })
    for (const entry of readdirSync(source)) {
      if (
        desktopRoot &&
        (/^(Singleton|lockfile$)/i.test(entry) || entry === "storage-root" || entry === "storage-migration")
      )
        continue
      copyVerified(join(source, entry), join(destination, entry), mapLink)
    }
    return
  }
  if (before.isSymbolicLink()) {
    const target = mapLink(source, readlinkSync(source))
    const isDirectory = statSync(source, { throwIfNoEntry: false })?.isDirectory()
    symlinkSync(target, destination, isDirectory ? "junction" : "file")
    return
  }
  if (!before.isFile()) throw new Error(`Unsupported file type: ${source}`)
  copyFileSync(source, destination)
  const after = statSync(source)
  if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || statSync(destination).size !== before.size) {
    throw new Error(`File changed or could not be verified during migration: ${source}`)
  }
}
