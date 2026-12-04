import {
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { lstat, readdir, statfs } from "node:fs/promises"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { randomUUID } from "node:crypto"
import { createRequire } from "node:module"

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

function migrationSources(input: { home: string; desktop: string }) {
  return [
    [input.desktop, "desktop"],
    [join(input.home, ".local", "share", "novaway"), join("data", "novaway")],
    [join(input.home, ".config", "novaway"), join("config", "novaway")],
    [join(input.home, ".cache", "novaway"), join("cache", "novaway")],
    [join(input.desktop, "novaway"), join("state", "novaway")],
  ] as const
}

function skipDesktopEntry(entry: string) {
  return (
    /^(Singleton|lockfile$)/i.test(entry) ||
    ["storage-root", "storage-migration", "storage-install-location"].includes(entry)
  )
}

export async function estimateStorageMigration(input: { home: string; desktop: string; parent: string }) {
  const disk = await statfs(input.parent, { bigint: true })
  const block = disk.bsize > 0n ? disk.bsize : 4096n
  const measure = async (path: string, desktopRoot = false): Promise<bigint> => {
    const info = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw error
    })
    if (!info) return 0n
    if (!info.isDirectory()) return block + ((info.size + block - 1n) / block) * block
    const entries = await readdir(path)
    let size = block
    // Sequential filesystem reads keep large dependency trees from exhausting file handles.
    for (const entry of entries) {
      if (desktopRoot && skipDesktopEntry(entry)) continue
      size += await measure(join(path, entry))
    }
    return size
  }
  let required = 64n * 1024n * 1024n // Directory metadata, profile bootstrap and space fluctuations.
  for (const [source] of migrationSources(input)) required += await measure(source, source === input.desktop)
  const available = (await statfs(input.parent, { bigint: true })).bavail * disk.bsize
  return { required, available }
}

export function runStorageMigration(input: { home: string; desktop: string; env: NodeJS.ProcessEnv }) {
  const request = migrationRequest(input.desktop)
  if (!existsSync(request)) return false
  const target = readFileSync(request, "utf8")
  // Consume the request once. A failure must not prevent normal legacy startup on the next launch.
  rmSync(request)
  const pointer = storagePointer(input.desktop)
  if (hasStorageOverrides(input.env, input.desktop) || existsSync(pointer))
    throw new Error("NovaWay storage settings have changed")
  if (!isAbsolute(target)) throw new Error("Invalid migration destination")

  const sources = migrationSources(input)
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
  let phase = "复制和校验文件"
  try {
    for (const name of ["desktop", "data", "config", "cache", "state", "temp"]) mkdirSync(join(staging, name))
    const mapLink = (source: string, link: string) => {
      const resolved = resolve(dirname(source), link)
      const mapping = sources.find(([root]) => isInside(root, resolved))
      if (!mapping) return resolved
      return join(target, mapping[1], relative(mapping[0], resolved))
    }
    const buffers = [Buffer.allocUnsafe(256 * 1024), Buffer.allocUnsafe(256 * 1024)] as const
    for (const [source, destination] of sources) {
      if (existsSync(source))
        copyVerified(source, join(staging, destination), mapLink, buffers, source === input.desktop)
    }
    phase = "检查 NovaWay 数据库"
    const data = join(staging, "data", "novaway")
    if (existsSync(data)) {
      for (const entry of readdirSync(data)) {
        if (/^novaway(?:-[a-zA-Z0-9._-]+)?\.db$/.test(entry)) verifyDatabase(join(data, entry))
      }
    }
    phase = "保存新存储位置"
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
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    // Read free space before rollback returns the blocks used by the partial copy.
    const spaceAtFailure = code === "ENOSPC" ? destinationSpace(parent) : ""
    // Windows can refuse to remove in-use staging files. Never replace the copy/commit error
    // with a cleanup error, or attempt to clean the source or the published destination.
    const leftovers = [dirname(staging) === parent ? staging : undefined, pointerTemp].flatMap((path) => {
      if (!path) return []
      try {
        if (path === staging) rmSync(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
        else rmSync(path, { force: true })
        return []
      } catch {
        return [path]
      }
    })
    const cleanup = leftovers.length ? `\n未能清理迁移临时文件：\n${leftovers.join("\n")}` : ""
    const spaceAfterCleanup = spaceAtFailure ? destinationSpace(parent) : ""
    const space = spaceAtFailure ? `\n目标盘可用空间：失败时 ${spaceAtFailure}；清理后 ${spaceAfterCleanup}。` : ""
    const failure = new Error(
      `${phase}失败：${error instanceof Error ? error.message : String(error)}${space}${cleanup}`,
      {
        cause: error,
      },
    )
    throw Object.assign(failure, { code, leftovers })
  }
}

function destinationSpace(parent: string) {
  try {
    const disk = statfsSync(parent, { bigint: true })
    return `${(Number(disk.bavail * disk.bsize) / 1024 ** 3).toFixed(2)} GiB`
  } catch {
    return "无法读取"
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
  buffers: readonly [Buffer, Buffer],
  desktopRoot = false,
) {
  const before = lstatSync(source)
  if (before.isDirectory()) {
    mkdirSync(destination, { recursive: true })
    for (const entry of readdirSync(source)) {
      if (desktopRoot && skipDesktopEntry(entry)) continue
      copyVerified(join(source, entry), join(destination, entry), mapLink, buffers)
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
  const equal = sameFileContent(source, destination, before.size, buffers)
  const after = statSync(source)
  if (!equal || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
    throw new Error(`File changed or could not be verified during migration: ${source}`)
  }
}

function sameFileContent(source: string, destination: string, size: number, buffers: readonly [Buffer, Buffer]) {
  if (statSync(destination).size !== size) return false
  if (size === 0) return true
  const from = openSync(source, "r")
  try {
    const to = openSync(destination, "r")
    try {
      for (let remaining = size; remaining > 0; ) {
        const length = Math.min(remaining, buffers[0].length)
        if (!readChunk(from, buffers[0], length) || !readChunk(to, buffers[1], length)) return false
        if (!buffers[0].subarray(0, length).equals(buffers[1].subarray(0, length))) return false
        remaining -= length
      }
      return true
    } finally {
      closeSync(to)
    }
  } finally {
    closeSync(from)
  }
}

function readChunk(fd: number, buffer: Buffer, length: number) {
  for (let offset = 0; offset < length; ) {
    const count = readSync(fd, buffer, offset, length - offset, null)
    if (!count) return false
    offset += count
  }
  return true
}

function verifyDatabase(path: string) {
  if (!lstatSync(path).isFile()) throw new Error(`Expected a regular database file: ${path}`)
  const require = createRequire(import.meta.url)
  try {
    const rows = (() => {
      if (process.versions.bun) {
        const sqlite = require("bun:sqlite") as {
          Database: new (
            path: string,
            options: { readonly: boolean },
          ) => {
            prepare: (sql: string) => { all: () => unknown[]; finalize: () => void }
            close: () => void
          }
        }
        const db = new sqlite.Database(path, { readonly: true })
        try {
          const statement = db.prepare("PRAGMA integrity_check")
          try {
            return statement.all()
          } finally {
            statement.finalize()
          }
        } finally {
          db.close()
        }
      }
      const sqlite = require("node:sqlite") as typeof import("node:sqlite")
      const db = new sqlite.DatabaseSync(path, { readOnly: true })
      try {
        return db.prepare("PRAGMA integrity_check").all()
      } finally {
        db.close()
      }
    })() as { integrity_check?: unknown }[]
    if (rows.length !== 1 || rows[0]?.integrity_check !== "ok")
      throw new Error(`SQLite integrity check failed: ${path}`)
  } catch (error) {
    throw new Error(`Could not verify database ${path}: ${error}`, { cause: error })
  }
}
