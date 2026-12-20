import type { MaterialsAsset } from "./materials-space-model"
import type { Classification } from "./materials-space-labels"
import { archiveName } from "./materials-space-actions"

export type LibraryDocument = {
  template: "todo" | "brief" | "plan" | "page"
  title: string
  rows: string[][]
}

export type CopyVersion = { savedAt: number; capturedAt: number; size: number; reason: "edit" | "revision" | "undo" }
export type LocalCopy = MaterialsAsset & {
  savedAt: number
  size: number
  document?: LibraryDocument
  versions?: CopyVersion[]
}

export function versionSize(copy: LocalCopy) {
  return copy.versions?.reduce((size, version) => size + version.size, 0) ?? 0
}

export async function readVersion(id: string, savedAt: number) {
  const data = await transaction<{ blob: Blob; document?: LibraryDocument } | undefined>("readonly", (tx) =>
    tx.objectStore("files").get([id, savedAt]),
  )
  if (!data) throw Error("Version unavailable")
  return data
}

export function documentFile(doc: LibraryDocument) {
  if (doc.template === "plan") {
    const csv = doc.rows
      .map((row) =>
        row.map((cell) => (/[",\r\n]/.test(cell) ? '"' + cell.replaceAll('"', '""') + '"' : cell)).join(","),
      )
      .join("\r\n")
    return new Blob([csv + "\r\n"], { type: "text/csv" })
  }
  return new Blob([documentMarkdown(doc)], { type: "text/markdown" })
}

export function documentMarkdown(doc: LibraryDocument) {
  const body = doc.rows
    .map(([key, text]) => {
      if (doc.template === "todo" && key === "heading") return "## " + text + "\n"
      if (doc.template === "todo") return "- [" + (key || " ") + "] " + text.replaceAll("\n", "\n  ")
      return (key ? "## " + key + "\n\n" : "") + text
    })
    .join(doc.template === "todo" ? "\n" : "\n\n")
  return "# " + doc.title + "\n\n" + body + "\n"
}

export async function writeDocument(copy: LocalCopy, document: LibraryDocument, firstEdit = false) {
  return writeCopyContent(copy, documentFile(document), document, "edit", firstEdit)
}

export class CopyConflict extends Error {}

export async function writeCopyContent(
  copy: LocalCopy,
  blob: Blob,
  document?: LibraryDocument,
  reason: CopyVersion["reason"] = "edit",
  firstEdit = false,
) {
  const savedAt = Math.max(Date.now(), copy.savedAt + 1)
  let versions = copy.versions
  const current = await transaction<LocalCopy | undefined>("readwrite", (tx) => {
    const store = tx.objectStore("metadata")
    const request = store.get(copy.id)
    request.onsuccess = () => {
      const item: LocalCopy | undefined = request.result
      if (!item || item.savedAt !== copy.savedAt) return
      const files = tx.objectStore("files")
      const latest = item.versions?.[0]
      const limit = 64 * 1024 * 1024
      versions = item.versions
      // Coalesce typing into five-minute intervals. Always preserve the state before an AI change.
      if (
        item.size <= limit &&
        (firstEdit ||
          reason !== "edit" ||
          !latest ||
          latest.reason !== "edit" ||
          savedAt - latest.capturedAt >= 300_000)
      ) {
        const previous = files.get(copy.id)
        previous.onsuccess = () => {
          if (!previous.result) return tx.abort()
          files.put({ blob: previous.result, document: item.document }, [copy.id, item.savedAt])
        }
        versions = [{ savedAt: item.savedAt, capturedAt: savedAt, size: item.size, reason }]
        let total = item.size
        for (const version of item.versions ?? []) {
          total += version.size
          if (versions.length < 8 && total <= limit) versions.push(version)
          else files.delete([copy.id, version.savedAt])
        }
      }
      files.put(blob, copy.id)
      store.put({ ...item, document, size: blob.size, savedAt, versions })
    }
    return request
  })
  if (!current || current.savedAt !== copy.savedAt) throw new CopyConflict("Document changed or removed")
  return { ...current, document, size: blob.size, savedAt, versions }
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

// Keep the optimistic write token paired with the exact bytes opened in the editor.
export async function openCopy(id: string) {
  let blob: Blob | undefined
  const copy = await transaction<LocalCopy | undefined>("readonly", (tx) => {
    const bytes = tx.objectStore("files").get(id)
    bytes.onsuccess = () => {
      blob = bytes.result
    }
    return tx.objectStore("metadata").get(id)
  })
  if (!copy || !blob) throw new CopyConflict("Document removed")
  return { copy, blob }
}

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

export type TrashedCopy = { key: string; copy: LocalCopy; deletedAt: number; group?: Classification }

// The file store uses string keys for active files and numeric suffixes for snapshots.
// Keep the trash index separate so a conversation can save the same attachment again.
export const listTrash = () =>
  transaction<TrashedCopy[]>("readonly", (tx) =>
    tx.objectStore("files").getAll(IDBKeyRange.bound(["trash"], ["trash", []])),
  )

function moveBytes(tx: IDBTransaction, copy: LocalCopy, from: string, to: string) {
  const files = tx.objectStore("files")
  for (const time of [undefined, ...(copy.versions ?? []).map((version) => version.savedAt)]) {
    const source = time === undefined ? from : [from, time]
    const request = files.get(source)
    request.onsuccess = () => {
      if (!request.result) return tx.abort()
      files.add(request.result, time === undefined ? to : [to, time])
      files.delete(source)
    }
  }
}

export async function trashCopies(copies: LocalCopy[], labels: Record<string, Classification>) {
  const entries: TrashedCopy[] = []
  await transaction("readwrite", (tx) => {
    const store = tx.objectStore("metadata")
    for (const copy of copies) {
      const request = store.get(copy.id)
      request.onsuccess = () => {
        const current: LocalCopy | undefined = request.result
        if (!current || current.savedAt !== copy.savedAt || current.name !== copy.name) return tx.abort()
        const key = "deleted:" + crypto.randomUUID()
        const entry = { key, copy: current, deletedAt: Date.now(), group: labels["copy:" + copy.id] }
        entries.push(entry)
        tx.objectStore("files").add(entry, ["trash", key])
        moveBytes(tx, current, copy.id, key)
        store.delete(copy.id)
      }
    }
    return store.count()
  })
  return entries
}

export async function restoreCopy(key: string) {
  let restored: LocalCopy | undefined
  await transaction("readwrite", (tx) => {
    const files = tx.objectStore("files")
    const store = tx.objectStore("metadata")
    const request = files.get(["trash", key])
    request.onsuccess = () => {
      const entry: TrashedCopy | undefined = request.result
      if (!entry || entry.key !== key) return tx.abort()
      const existing = store.getAll()
      existing.onsuccess = () => {
        const copies: LocalCopy[] = existing.result
        const original = entry.copy
        const id = copies.some((item) => item.id === original.id) ? "local:" + crypto.randomUUID() : original.id
        const names = new Set(copies.map((item) => item.name.toLowerCase()))
        const name = names.has(original.name.toLowerCase()) ? archiveName(original.name, names) : original.name
        restored = { ...original, id, name, savedAt: Math.max(Date.now(), original.savedAt + 1) }
        moveBytes(tx, original, key, id)
        store.add(restored)
        files.delete(["trash", key])
      }
    }
    return request
  })
  if (!restored) throw Error("Missing copy")
  return restored
}

export async function purgeTrash(keys: string[]) {
  await transaction("readwrite", (tx) => {
    const files = tx.objectStore("files")
    for (const key of keys) {
      if (!key.startsWith("deleted:")) throw Error("Invalid trash key")
      const request = files.get(["trash", key])
      request.onsuccess = () => {
        if (request.result?.key !== key) return tx.abort()
        files.delete(IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER]))
        files.delete(key)
        files.delete(["trash", key])
      }
    }
    return files.count()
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
