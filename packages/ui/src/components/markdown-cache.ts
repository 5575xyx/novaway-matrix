// HTML after highlighting can be much larger than the original Markdown.
// Budget UTF-16 code units in addition to the entry count.
export function createMarkdownCache(limit = 200, budget = 8 * 1024 * 1024) {
  const entries = new Map<string, { hash: string; html: string }>()
  let size = 0
  return {
    get(key: string, hash: string) {
      const entry = entries.get(key)
      if (!entry || hash !== entry.hash) return
      entries.delete(key)
      entries.set(key, entry)
      return entry.html
    },
    set(key: string, hash: string, html: string) {
      size -= entries.get(key)?.html.length ?? 0
      entries.delete(key)
      if (html.length > budget) return
      entries.set(key, { hash, html })
      size += html.length
      while (entries.size > limit || size > budget) {
        const first = entries.keys().next()
        if (first.done) break
        size -= entries.get(first.value)!.html.length
        entries.delete(first.value)
      }
    },
  }
}
