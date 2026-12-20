import { execFile } from "node:child_process"
import { access, readFile, readdir } from "node:fs/promises"
import { dirname, extname, join } from "node:path"
import util from "node:util"

const execFilePromise = util.promisify(execFile)

const exists = (path: string) =>
  access(path)
    .then(() => true)
    .catch(() => false)

export function checkAppExists(appName: string) {
  if (process.platform === "win32") return true
  if (process.platform === "linux") return true
  return checkMacosApp(appName)
}

export function resolveAppPath(appName: string) {
  if (process.platform !== "win32") return appName
  return resolveWindowsAppPath(appName)
}

export function createWslConverter(run: (args: string[]) => Promise<string>) {
  // Multi-select sends one IPC call per file. Limit child processes across windows.
  const pending = new Map<string, Promise<string>>()
  const queue: VoidFunction[] = []
  let active = 0
  const convert = async (args: string[]) => {
    if (active >= 4) await new Promise<void>((resolve) => queue.push(resolve))
    else active++
    try {
      return (await run(args)).trim()
    } catch (error) {
      throw new Error(`Failed to run wslpath: ${String(error)}`, { cause: error })
    } finally {
      const next = queue.shift()
      if (next) next()
      else active--
    }
  }
  return (path: string, mode: "windows" | "linux" | null) => {
    const flag = mode === "windows" ? "-w" : "-u"
    const key = flag + path
    const hit = pending.get(key)
    if (hit) return hit
    const args = path.startsWith("~")
      ? ["-e", "sh", "-c", 'wslpath "$1" "$HOME$2"', "wslpath", flag, path.slice(1)]
      : ["-e", "wslpath", flag, path]
    const result = convert(args).finally(() => pending.delete(key))
    pending.set(key, result)
    return result
  }
}

const convertWsl = createWslConverter(async (args) =>
  (await execFilePromise("wsl", args, { windowsHide: true, timeout: 30_000 })).stdout,
)

export function wslPath(path: string, mode: "windows" | "linux" | null) {
  return process.platform === "win32" ? convertWsl(path, mode) : Promise.resolve(path)
}

async function checkMacosApp(appName: string) {
  const locations = [`/Applications/${appName}.app`, `/System/Applications/${appName}.app`]

  const home = process.env.HOME
  if (home) locations.push(`${home}/Applications/${appName}.app`)

  for (const location of locations) {
    if (await exists(location)) return true
  }

  return execFilePromise("which", [appName])
    .then(() => true)
    .catch(() => false)
}

async function resolveWindowsAppPath(appName: string): Promise<string | null> {
  const systemRoot = process.env.WINDIR ?? process.env.SystemRoot ?? "C:\\Windows"
  const systemApps: Record<string, string> = {
    "explorer.exe": join(systemRoot, "explorer.exe"),
    "powershell.exe": join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    "cmd.exe": join(systemRoot, "System32", "cmd.exe"),
  }
  const knownSystemApp = systemApps[appName.toLowerCase()]
  if (knownSystemApp && (await exists(knownSystemApp))) return knownSystemApp

  let output: string
  try {
    output = await execFilePromise("where", [appName]).then((r) => r.stdout.toString())
  } catch {
    return null
  }

  const paths = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  const hasExt = (path: string, ext: string) => extname(path).toLowerCase() === `.${ext}`

  const exe = paths.find((path) => hasExt(path, "exe"))
  if (exe) return exe

  const resolveCmd = async (path: string) => {
    const content = await readFile(path, "utf8")
    for (const token of content.split('"').map((value: string) => value.trim())) {
      const lower = token.toLowerCase()
      if (!lower.includes(".exe")) continue

      const index = lower.indexOf("%~dp0")
      if (index >= 0) {
        const base = dirname(path)
        const suffix = token.slice(index + 5)
        const resolved = suffix
          .replace(/\//g, "\\")
          .split("\\")
          .filter((part: string) => part && part !== ".")
          .reduce((current: string, part: string) => {
            if (part === "..") return dirname(current)
            return join(current, part)
          }, base)

        if (await exists(resolved)) return resolved
      }

      if (await exists(token)) return token
    }

    return null
  }

  for (const path of paths) {
    if (hasExt(path, "cmd") || hasExt(path, "bat")) {
      const resolved = await resolveCmd(path)
      if (resolved) return resolved
    }

    if (!extname(path)) {
      const cmd = `${path}.cmd`
      if (await exists(cmd)) {
        const resolved = await resolveCmd(cmd)
        if (resolved) return resolved
      }

      const bat = `${path}.bat`
      if (await exists(bat)) {
        const resolved = await resolveCmd(bat)
        if (resolved) return resolved
      }
    }
  }

  const key = appName
    .split("")
    .filter((value: string) => /[a-z0-9]/i.test(value))
    .map((value: string) => value.toLowerCase())
    .join("")

  if (key) {
    for (const path of paths) {
      const dirs = [dirname(path), dirname(dirname(path)), dirname(dirname(dirname(path)))]
      for (const dir of dirs) {
        try {
          for (const entry of await readdir(dir)) {
            const candidate = join(dir, entry)
            if (!hasExt(candidate, "exe")) continue
            const stem = entry.replace(/\.exe$/i, "")
            const name = stem
              .split("")
              .filter((value: string) => /[a-z0-9]/i.test(value))
              .map((value: string) => value.toLowerCase())
              .join("")
            if (name.includes(key) || key.includes(name)) return candidate
          }
        } catch {
          continue
        }
      }
    }
  }

  return paths[0] ?? null
}
