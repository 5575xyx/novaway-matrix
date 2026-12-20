import { createEffect, createSignal, onCleanup } from "solid-js"
import { materialTerms } from "./materials-space-model"
import { readCopy, type LocalCopy } from "./materials-space-copies"
import { revisionFields } from "./materials-space-revision"

type Hit = { terms: string[]; before: string; match: string; after: string }
type Search = { hits: Map<string, Hit>; busy: boolean; skipped: number }

const office = /\.(docx|pptx|xlsx)$/i
const text = /\.(txt|md|mdx|csv|tsv|json|log|yaml|yml|xml|html?|css|js|ts|tsx|jsx|py|sql)$/i

async function readText(copy: LocalCopy) {
  const blob = await readCopy(copy.id)
  if (office.test(copy.name)) {
    const fields = await revisionFields({ copy, blob })
    return fields.entries.join("\n")
  }
  return blob.slice(0, 512 * 1024).text()
}

export function createContentSearch(query: () => string, copies: () => LocalCopy[]) {
  const [result, setResult] = createSignal<Search>({ hits: new Map(), busy: false, skipped: 0 })
  // Keep a bounded cache only for the active search. No extracted text is persisted.
  const cache = new Map<string, { savedAt: number; body: string }>()
  let size = 0
  createEffect(() => {
    const terms = materialTerms(query()).filter((term) => !term.startsWith("#"))
    if (!terms.length) {
      cache.clear()
      size = 0
      setResult({ hits: new Map(), busy: false, skipped: 0 })
      return
    }
    const items = copies().filter(
      (copy) => office.test(copy.name) || text.test(copy.name) || copy.mime.startsWith("text/"),
    )
    const hits = new Map<string, Hit>()
    let cancelled = false
    let skipped = 0
    setResult({ hits: new Map(), busy: true, skipped })
    const scan = async () => {
      for (const [index, copy] of items.entries()) {
        if (cancelled) return
        const cached = cache.get(copy.id)
        const valid = cached?.savedAt === copy.savedAt
        const body = valid
          ? cached.body
          : await readText(copy)
              .then((value) => value.normalize("NFKC"))
              .catch(() => undefined)
        if (cancelled) return
        if (body === undefined) {
          skipped++
          continue
        }
        if (!valid && size + body.length <= 4_000_000) {
          size += body.length - (cached?.body.length ?? 0)
          cache.set(copy.id, { savedAt: copy.savedAt, body })
        }
        const lower = body.toLocaleLowerCase()
        const found = terms.filter((term) => lower.includes(term))
        const first = found[0]
        if (first) {
          const at = lower.indexOf(first)
          const end = at + first.length
          hits.set(copy.id, {
            terms: found,
            before: (at > 38 ? "…" : "") + body.slice(Math.max(0, at - 38), at),
            match: body.slice(at, end),
            after: body.slice(end, end + 64) + (end + 64 < body.length ? "…" : ""),
          })
        }
        if (index % 20 === 19) {
          setResult({ hits: new Map(hits), busy: true, skipped })
          await new Promise((resolve) => setTimeout(resolve, 0))
        }
      }
      if (!cancelled) setResult({ hits, busy: false, skipped })
    }
    const timer = setTimeout(() => void scan(), 260)
    onCleanup(() => {
      cancelled = true
      clearTimeout(timer)
    })
  })
  return result
}
