import { execFile } from "node:child_process"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

export type ListeningPort = {
  address: string
  port: number
  pid: number | null
  processName: string
}

function normalizedPort(address: string, port: unknown, pid: unknown, processName: unknown): ListeningPort | undefined {
  const number = Number(port)
  if (!Number.isInteger(number) || number < 1 || number > 65535) return undefined
  const processId = Number(pid)
  return {
    address: address || "*",
    port: number,
    pid: Number.isInteger(processId) && processId > 0 ? processId : null,
    processName: typeof processName === "string" && processName ? processName : "Unknown",
  }
}

export function parsePowerShellListeningPorts(output: string): ListeningPort[] {
  if (!output.trim()) return []
  const parsed: unknown = JSON.parse(output)
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  const result = rows.flatMap((value) => {
    if (!value || typeof value !== "object") return []
    const row = value as Record<string, unknown>
    const item = normalizedPort(String(row.address ?? "*"), row.port, row.pid, row.processName)
    return item ? [item] : []
  })
  return deduplicate(result)
}

export function parseNetstatListeningPorts(
  output: string,
  processNames: ReadonlyMap<number, string> = new Map(),
): ListeningPort[] {
  const result: ListeningPort[] = []
  for (const line of output.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/)
    if (fields[0]?.toUpperCase() !== "TCP" || fields.at(-2)?.toUpperCase() !== "LISTENING") continue
    const local = fields[1] ?? ""
    const match = /^(.*):(\d+)$/.exec(local)
    if (!match) continue
    const pid = Number(fields.at(-1))
    const item = normalizedPort(match[1], match[2], pid, processNames.get(pid) ?? "Unknown")
    if (item) result.push(item)
  }
  return deduplicate(result)
}

export function parseLsofListeningPorts(output: string): ListeningPort[] {
  const result: ListeningPort[] = []
  let pid: number | null = null
  let processName = "Unknown"
  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith("p")) {
      pid = Number(line.slice(1)) || null
      processName = "Unknown"
    } else if (line.startsWith("c")) {
      processName = line.slice(1) || "Unknown"
    } else if (line.startsWith("n")) {
      const name = line.slice(1)
      const match = /:(\d+)$/.exec(name)
      if (!match) continue
      const item = normalizedPort(name.slice(0, -match[0].length) || "*", match[1], pid, processName)
      if (item) result.push(item)
    }
  }
  return deduplicate(result)
}

function deduplicate(input: ListeningPort[]): ListeningPort[] {
  const byOwner = new Map<string, ListeningPort>()
  for (const item of input) {
    const key = `${item.port}:${item.pid ?? item.processName.toLowerCase()}`
    const current = byOwner.get(key)
    if (!current || current.address === "127.0.0.1" || current.address === "::1") byOwner.set(key, item)
  }
  return [...byOwner.values()].sort((a, b) => a.port - b.port || a.processName.localeCompare(b.processName))
}

export function createPortReader(scan = listListeningPorts) {
  let pending: Promise<ListeningPort[]> | undefined
  return () => {
    pending ??= scan().finally(() => {
      pending = undefined
    })
    return pending
  }
}

export async function listListeningPorts(platform = process.platform): Promise<ListeningPort[]> {
  if (platform === "win32") {
    const script = [
      "$rows = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object {",
      "  $proc = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue",
      "  [PSCustomObject]@{ address = $_.LocalAddress; port = $_.LocalPort; pid = $_.OwningProcess; processName = $proc.ProcessName }",
      "}",
      "ConvertTo-Json -InputObject @($rows) -Compress",
    ].join("\n")
    try {
      const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        timeout: 10_000,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
      })
      return parsePowerShellListeningPorts(stdout)
    } catch (powershellError) {
      try {
        const [{ stdout: netstat }, { stdout: tasklist }] = await Promise.all([
          execFileAsync("netstat.exe", ["-ano", "-p", "tcp"], { timeout: 10_000, windowsHide: true }),
          execFileAsync("tasklist.exe", ["/FO", "CSV", "/NH"], { timeout: 10_000, windowsHide: true }),
        ])
        const names = new Map<number, string>()
        for (const line of tasklist.split(/\r?\n/)) {
          const match = /^\"([^\"]+)\",\"(\d+)\"/.exec(line)
          if (match) names.set(Number(match[2]), match[1])
        }
        return parseNetstatListeningPorts(netstat, names)
      } catch {
        throw powershellError
      }
    }
  }

  try {
    const { stdout } = await execFileAsync("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"], {
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
    })
    return parseLsofListeningPorts(stdout)
  } catch (lsofError) {
    try {
      const { stdout } = await execFileAsync("ss", ["-ltnp"], { timeout: 10_000, maxBuffer: 2 * 1024 * 1024 })
      const result: ListeningPort[] = []
      for (const line of stdout.split(/\r?\n/).slice(1)) {
        const fields = line.trim().split(/\s+/)
        const local = fields[3] ?? ""
        const endpoint = /^(.*):(\d+)$/.exec(local)
        if (!endpoint) continue
        const owner = /users:\(\(\"([^\"]+)",pid=(\d+)/.exec(line)
        const item = normalizedPort(endpoint[1], endpoint[2], owner?.[2], owner?.[1])
        if (item) result.push(item)
      }
      return deduplicate(result)
    } catch {
      throw lsofError
    }
  }
}
