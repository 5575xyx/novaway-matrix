// 技能使用账本：`skill` 工具每次加载技能时记一笔，供生命周期巡检（curator）
// 和技能排序使用。
//
// 存成项目目录下的 JSON，而不是走 DB：技能本身是磁盘文件，使用记录跟着项目
// 目录走，迁移/备份时不会出现「文件在、记录没了」。写入按目录串行化，避免同一
// 进程内并发加载技能时互相覆盖。

import fs from "node:fs/promises"
import path from "node:path"
import { createHash, randomUUID } from "node:crypto"
import { Flock } from "@novaway/core/util/flock"

export const USAGE_FILE = path.join(".novaway", "skill-usage.json")

type Observation = { session: string; change: "recovery" | "regression" }
export type Usage = { count: number; lastUsed: number; revision?: string; observations?: Observation[] }
export type Ledger = Record<string, Usage>

export function revision(skill: { content: string; version?: string }) {
  return createHash("sha256")
    .update(JSON.stringify([skill.version, skill.content]))
    .digest("hex")
}

const locks = new Map<string, Promise<unknown>>()

export function read(directory: string): Promise<Ledger> {
  return load(directory).catch(() => ({}))
}

async function load(directory: string): Promise<Ledger> {
  const raw = await fs.readFile(path.join(directory, USAGE_FILE), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error
  })
  if (raw === undefined) return {}
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid skill usage ledger")
  const ledger: Ledger = Object.create(null)
  for (const [name, value] of Object.entries(parsed)) {
    if (!value || typeof value !== "object") continue
    const entry = Object.fromEntries(Object.entries(value))
    if (
      typeof entry.count !== "number" ||
      !Number.isSafeInteger(entry.count) ||
      entry.count < 0 ||
      typeof entry.lastUsed !== "number" ||
      !Number.isFinite(entry.lastUsed)
    )
      continue
    const sessions = new Set<string>()
    const observations = Array.isArray(entry.observations)
      ? entry.observations.slice(-8).flatMap((item): Observation[] => {
          if (
            !item ||
            typeof item.session !== "string" ||
            !/^[a-f0-9]{64}$/.test(item.session) ||
            sessions.has(item.session) ||
            (item.change !== "recovery" && item.change !== "regression")
          )
            return []
          sessions.add(item.session)
          return [{ session: item.session, change: item.change }]
        })
      : []
    ledger[name] = {
      count: entry.count,
      lastUsed: entry.lastUsed,
      ...(typeof entry.revision === "string" ? { revision: entry.revision } : {}),
      ...(observations.length ? { observations } : {}),
    }
  }
  return ledger
}

async function update(input: { directory: string; name: string }, change: (usage?: Usage) => Usage | undefined) {
  const target = path.resolve(input.directory, USAGE_FILE)
  const previous = locks.get(target) ?? Promise.resolve()
  const next = previous.then(async () => {
    // Desktop and CLI can update the same workspace concurrently.
    await using _ = await Flock.acquire("skill-usage", {
      dir: path.dirname(target),
      timeoutMs: 1500,
      baseDelayMs: 10,
      maxDelayMs: 100,
    })
    // A failed read must never replace an existing ledger with just one entry.
    const ledger = await load(input.directory)
    const current = change(Object.hasOwn(ledger, input.name) ? ledger[input.name] : undefined)
    if (!current) return
    Object.defineProperty(ledger, input.name, { value: current, enumerable: true, configurable: true })
    const temp = target + "." + randomUUID() + ".tmp"
    try {
      await fs.writeFile(temp, JSON.stringify(ledger, null, 2) + "\n", { flag: "wx", mode: 0o600 })
      await fs.rename(temp, target)
    } finally {
      await fs.rm(temp, { force: true })
    }
  })
  const pending = next.catch(() => undefined)
  locks.set(target, pending)
  return next.finally(() => {
    if (locks.get(target) === pending) locks.delete(target)
  })
}

export function record(input: { directory: string; name: string; now?: number; revision?: string }) {
  return update(input, (current) => ({
    count: (current?.count ?? 0) + 1,
    lastUsed: input.now ?? Date.now(),
    ...(input.revision ? { revision: input.revision } : {}),
    ...(current?.observations && current.revision === input.revision ? { observations: current.observations } : {}),
  }))
}

/** One observation per session and skill revision. Never persist commands or test output. */
export function observe(input: {
  directory: string
  name: string
  revision: string
  sessionID: string
  change: Observation["change"]
}) {
  const session = createHash("sha256").update(input.sessionID).digest("hex")
  return update(input, (current) => {
    if (!current || current.revision !== input.revision) return
    const prior = (current.observations ?? []).filter((item) => item.session !== session)
    return { ...current, observations: [...prior.slice(-7), { session, change: input.change }] }
  })
}
