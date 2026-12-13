import { createSignal } from "solid-js"

type Import = { collectionID: string; jobID?: string }

// Keep only identifiers, never uploaded content. A page may unmount before
// the server responds with a job ID; a subsequent mount can observe that ID.
export function createImportRegistry() {
  const [entries, setEntries] = createSignal(new Map<string, Import>())
  const current = (scope: string) => entries().get(scope)
  const start = (scope: string, collectionID: string) => {
    if (current(scope)) return false
    setEntries((items) => new Map(items).set(scope, { collectionID }))
    return true
  }
  const settle = (scope: string, jobID?: string) => {
    const item = current(scope)
    if (!item || item.jobID) return
    if (!jobID) return clear(scope)
    setEntries((items) => new Map(items).set(scope, { ...item, jobID }))
  }
  const clear = (scope: string, jobID?: string) => {
    if (current(scope)?.jobID !== jobID) return
    setEntries((items) => {
      const next = new Map(items)
      next.delete(scope)
      return next
    })
  }
  return { current, start, settle, clear }
}

export const knowledgeImports = createImportRegistry()

export async function encodeKnowledgeFiles(files: File[], signal: AbortSignal) {
  const payload: { name: string; data: string }[] = []
  for (const file of files) {
    signal.throwIfAborted()
    const reader = new FileReader()
    const cancel = () => reader.abort()
    signal.addEventListener("abort", cancel, { once: true })
    try {
      const data = await new Promise<string>((resolve, reject) => {
        reader.onerror = () => reject(reader.error ?? new Error("Could not read file"))
        reader.onabort = () => reject(signal.reason)
        reader.onload = () => {
          const result = String(reader.result)
          resolve(result.slice(result.indexOf(",") + 1))
        }
        reader.readAsDataURL(file)
      })
      signal.throwIfAborted()
      payload.push({ name: file.name, data })
    } finally {
      signal.removeEventListener("abort", cancel)
    }
  }
  return payload
}
