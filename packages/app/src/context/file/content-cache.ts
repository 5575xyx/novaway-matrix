import type { FileContent } from "@novaway/sdk/v2"

const MAX_FILE_CONTENT_ENTRIES = 40
const MAX_FILE_CONTENT_BYTES = 20 * 1024 * 1024

type Entry = {
  path: string
  owner: Map<string, Entry>
  pinned: () => boolean
  evict: () => void
}

const lru = new Map<Entry, number>()
let total = 0

export function approxBytes(content: FileContent) {
  const patchBytes =
    content.patch?.hunks.reduce((sum, hunk) => {
      return sum + hunk.lines.reduce((lineSum, line) => lineSum + line.length, 0)
    }, 0) ?? 0

  return (content.content.length + (content.diff?.length ?? 0) + patchBytes) * 2
}

function remove(entry: Entry) {
  total -= lru.get(entry) ?? 0
  lru.delete(entry)
  entry.owner.delete(entry.path)
}

// One budget per renderer. Relative paths only identify entries within their own provider.
export function createFileContentCache(isPinned: (path: string) => boolean, evict: (path: string) => void) {
  const entries = new Map<string, Entry>()
  const touch = (path: string, bytes?: number) => {
    const existing = entries.get(path)
    if (!existing && bytes === undefined) return
    const entry = existing ?? {
      path,
      owner: entries,
      pinned: () => isPinned(path),
      evict: () => evict(path),
    }
    const previous = lru.get(entry) ?? 0
    const next = bytes ?? previous
    total += next - previous
    if (existing) lru.delete(entry)
    else entries.set(path, entry)
    lru.set(entry, next)
  }

  return {
    touch,
    remove(path: string) {
      const entry = entries.get(path)
      if (entry) remove(entry)
    },
    clear() {
      for (const entry of entries.values()) remove(entry)
    },
    trim(keep?: string) {
      if (lru.size <= MAX_FILE_CONTENT_ENTRIES && total <= MAX_FILE_CONTENT_BYTES) return
      const protectedEntry = keep === undefined ? undefined : entries.get(keep)
      const dropped: Entry[] = []
      for (const entry of lru.keys()) {
        if (lru.size <= MAX_FILE_CONTENT_ENTRIES && total <= MAX_FILE_CONTENT_BYTES) break
        if (entry === protectedEntry || entry.pinned()) continue
        remove(entry)
        dropped.push(entry)
      }
      for (const entry of dropped) entry.evict()
    },
  }
}

export function getFileContentBytesTotal() {
  return total
}

export function getFileContentEntryCount() {
  return lru.size
}
