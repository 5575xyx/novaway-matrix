import type { Info } from "./job"

// A retry can only reuse an existing watcher. Never accept a command or URL from the request.
export function retryTarget(job: Info, sessionID: string, startedAt: number) {
  const meta = job.metadata
  if (job.status !== "error" || job.started_at !== startedAt || meta?.sessionID !== sessionID ||
      meta.resumable !== true || meta.auth || meta.headers) return
  if (job.type !== "monitor" && job.type !== "subscribe") return
  const value = job.type === "monitor" ? meta.command : meta.url
  if (typeof value !== "string" || !value.trim()) return
  if (job.type === "subscribe" && (!URL.canParse(value) || !/^https?:\/\//.test(value))) return
  if (typeof meta.timeout !== "number" || !Number.isFinite(meta.timeout) || meta.timeout <= 0) return
  const every = job.type === "subscribe" ? meta.every : 1
  if (typeof every !== "number" || !Number.isFinite(every) || every < 1) return
  const pattern = typeof meta.pattern === "string" ? meta.pattern : undefined
  if (pattern) {
    try { new RegExp(pattern) } catch { return }
  }
  return { kind: job.type, value, pattern, timeout: meta.timeout, every }
}
