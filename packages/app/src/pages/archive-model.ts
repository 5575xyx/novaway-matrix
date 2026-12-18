import type { Session } from "@novaway/sdk/v2/client"

export type ArchiveFilter = {
  query: string
  directory: string
  days: number
  order: "newest" | "oldest" | "byName"
}

export function archivedRows(items: readonly Session[], filter: ArchiveFilter, now = Date.now()) {
  const terms = filter.query.normalize("NFKC").toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const since = now - filter.days * 86400000
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
  return items
    .filter((item) => {
      if (item.time.archived == null || item.parentID) return false
      if (filter.directory && item.directory !== filter.directory) return false
      if (filter.days && item.time.archived < since) return false
      if (!terms.length) return true
      const fields = [item.title, item.directory, item.id].join(" ").normalize("NFKC").toLocaleLowerCase()
      return terms.every((term) => fields.includes(term))
    })
    .sort((a, b) => {
      const delta = (b.time.archived ?? 0) - (a.time.archived ?? 0)
      if (filter.order === "byName") return collator.compare(a.title, b.title) || delta
      return (filter.order === "oldest" ? -delta : delta) || a.id.localeCompare(b.id)
    })
}
