import type { MaterialsAsset } from "./materials-space-model"

export type LibraryDocument = {
  template: "todo" | "brief" | "plan" | "page"
  title: string
  rows: string[][]
}

export type LocalCopy = MaterialsAsset & { savedAt: number; size: number; document?: LibraryDocument }

export function documentFile(doc: LibraryDocument) {
  if (doc.template === "plan") {
    const csv = doc.rows
      .map((row) =>
        row.map((cell) => (/[",\r\n]/.test(cell) ? '"' + cell.replaceAll('"', '""') + '"' : cell)).join(","),
      )
      .join("\r\n")
    return new Blob([csv + "\r\n"], { type: "text/csv" })
  }
  const body = doc.rows
    .map(([key, text]) => {
      if (doc.template === "todo") return "- [" + (key || " ") + "] " + text.replaceAll("\n", "\n  ")
      return (key ? "## " + key + "\n\n" : "") + text
    })
    .join(doc.template === "todo" ? "\n" : "\n\n")
  return new Blob(["# " + doc.title + "\n\n" + body + "\n"], { type: "text/markdown" })
}

export async function writeDocument(copy: LocalCopy, document: LibraryDocument) {
  return writeCopyContent(copy, documentFile(document), document)
}

export async function writeCopyContent(copy: LocalCopy, blob: Blob, document?: LibraryDocument) {
  const savedAt = Math.max(Date.now(), copy.savedAt + 1)
  const current = await transaction<LocalCopy | undefined>("readwrite", (tx) => {
    const store = tx.objectStore("metadata")
    const request = store.get(copy.id)
    request.onsuccess = () => {
      const item: LocalCopy | undefined = request.result
      if (!item || item.savedAt !== copy.savedAt) return
      tx.objectStore("files").put(blob, copy.id)
      store.put({ ...item, document, size: blob.size, savedAt })
    }
    return request
  })
  if (!current || current.savedAt !== copy.savedAt) throw Error("Document changed or removed")
  return { ...current, document, size: blob.size, savedAt }
}

async function transaction<T>(mode: IDBTransactionMode, run: (tx: IDBTransaction) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("novaway.materials.copies", 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore("metadata", { keyPath: "id" })
      request.result.createObjectStore("files")
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(["metadata", "files"], mode)
    tx.onabort = () => reject(tx.error)
    try {
      const request = run(tx)
      tx.oncomplete = () => resolve(request.result)
    } catch (error) {
      tx.abort()
      reject(error)
    }
  }).finally(() => db.close())
}

export const listCopies = () => transaction<LocalCopy[]>("readonly", (tx) => tx.objectStore("metadata").getAll())

export async function readCopy(id: string) {
  const blob = await transaction<Blob | undefined>("readonly", (tx) => tx.objectStore("files").get(id))
  if (!blob) throw Error("Local copy unavailable")
  return blob
}

export async function saveCopy(asset: MaterialsAsset, blob: Blob, document?: LibraryDocument) {
  const metadata = { ...asset, ...(document && { document }), size: blob.size, savedAt: Date.now() }
  // Store bytes, never a reference to a user-selected filesystem File.
  const bytes = new Blob([await blob.arrayBuffer()], { type: blob.type })
  await transaction("readwrite", (tx) => {
    tx.objectStore("files").add(bytes, asset.id)
    return tx.objectStore("metadata").add(metadata)
  })
  return metadata
}

export async function deleteCopy(id: string) {
  await transaction("readwrite", (tx) => {
    tx.objectStore("files").delete(id)
    return tx.objectStore("metadata").delete(id)
  })
}

export function copyExtension(name: string) {
  const index = name.lastIndexOf(".")
  return index > 0 ? name.slice(index) : ""
}

export function validCopyName(original: string, name: string) {
  return (
    name.length > 0 &&
    name.length <= 255 &&
    name === name.trim() &&
    !/[<>:"/\\|?*\x00-\x1f]|[. ]$/.test(name) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name) &&
    copyExtension(name).toLowerCase() === copyExtension(original).toLowerCase()
  )
}

export function formatCopySize(bytes: number) {
  const unit = Math.min(3, Math.floor(Math.log2(Math.max(1, bytes)) / 10))
  return (
    (bytes / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 1 }) +
    " " +
    ["B", "KiB", "MiB", "GiB"][unit]
  )
}

export async function updateCopy(id: string, patch: { name: string } | { favorite: boolean }) {
  const current = await transaction<LocalCopy | undefined>("readwrite", (tx) => {
    const store = tx.objectStore("metadata")
    const request = store.get(id)
    request.onsuccess = () => {
      const item: LocalCopy | undefined = request.result
      if (!item) return
      if ("name" in patch && !validCopyName(item.name, patch.name)) {
        tx.abort()
        return
      }
      store.put({ ...item, ...patch })
    }
    return request
  })
  if (!current) throw Error("Copy no longer exists")
  return { ...current, ...patch }
}

export async function saveSelectedCopies(input: {
  items: readonly MaterialsAsset[]
  existing: ReadonlySet<string>
  read: (item: MaterialsAsset, signal: AbortSignal) => Promise<Blob | string>
  write: (item: MaterialsAsset, blob: Blob) => Promise<LocalCopy>
  signal: AbortSignal
  progress: (count: number, name: string) => void
}) {
  const added: LocalCopy[] = []
  const skipped: string[] = []
  const failures: { item: MaterialsAsset; reason: "read" | "write" }[] = []
  const saved = new Set(input.existing)
  const remaining: MaterialsAsset[] = []
  for (const [index, item] of input.items.entries()) {
    if (saved.has(item.id)) {
      skipped.push(item.id)
      continue
    }
    if (input.signal.aborted) {
      remaining.push(item)
      continue
    }
    input.progress(index, item.name)
    const blob = await input.read(item, input.signal).catch(() => undefined)
    if (input.signal.aborted) {
      remaining.push(item)
      continue
    }
    if (!blob || typeof blob === "string") {
      failures.push({ item, reason: "read" })
      continue
    }
    const result = await input.write(item, blob).catch(() => undefined)
    if (!result) {
      failures.push({ item, reason: "write" })
      continue
    }
    saved.add(item.id)
    added.push(result)
  }
  return { added, skipped, failures, remaining }
}
