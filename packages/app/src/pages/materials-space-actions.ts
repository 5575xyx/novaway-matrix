import type { MaterialsAsset } from "./materials-space-model"

const recentKey = "novaway.library.recent.v1"
const displayKey = "novaway.library.display.v1"
type Display = { mode: "grid" | "list"; hide: boolean }

export function materialsDisplay(): Display {
  try {
    const value = JSON.parse(localStorage.getItem(displayKey) ?? "{}") as Partial<Display>
    return { mode: value?.mode === "grid" ? "grid" : "list", hide: value?.hide === true }
  } catch {
    return { mode: "list", hide: false }
  }
}

export function rememberDisplay(display: Display) {
  try {
    localStorage.setItem(displayKey, JSON.stringify({ mode: display.mode, hide: display.hide }))
  } catch {
    // The current view remains usable when browser storage is unavailable.
  }
}
export function recentMaterials(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(recentKey) ?? "[]")
    return Array.isArray(ids) ? ids.filter((id) => typeof id === "string").slice(0, 200) : []
  } catch {
    return []
  }
}

export function recordMaterials(ids: string[]) {
  try {
    localStorage.setItem(recentKey, JSON.stringify(ids.slice(0, 200)))
  } catch {
    /* Private browsing may disable storage. */
  }
}

export function archiveName(name: string, used: Set<string>) {
  const leaf =
    (name.split(/[\\/]/).at(-1) ?? "")
      .replace(/[<>:"|?*\x00-\x1f]/g, "_")
      .trim()
      .replace(/[. ]+$/, "") || "file"
  const safe = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(leaf) ? "_" + leaf : leaf
  const dot = safe.lastIndexOf(".")
  const ext = dot > 0 ? safe.slice(dot) : ""
  const stem = dot > 0 ? safe.slice(0, dot) : safe
  let candidate = safe
  for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = stem + " (" + n + ")" + ext
  used.add(candidate.toLowerCase())
  return candidate
}

export async function downloadMaterials(
  items: MaterialsAsset[],
  read: (item: MaterialsAsset) => Promise<Blob | string>,
  signal: AbortSignal,
) {
  const { default: JSZip } = await import("jszip")
  const zip = new JSZip()
  const names = new Set<string>()
  const failed: string[] = []
  let total = 0
  for (const item of items) {
    signal.throwIfAborted()
    const blob = await read(item).catch(() => undefined)
    if (!blob || typeof blob === "string") {
      failed.push(item.id)
      continue
    }
    total += blob.size
    if (total > 128 * 1024 * 1024) throw new RangeError("ZIP size limit")
    zip.file(archiveName(item.name, names), await blob.arrayBuffer())
  }
  if (names.size) {
    const data = await zip.generateAsync({ type: "blob" })
    signal.throwIfAborted()
    const link = document.createElement("a")
    link.download = "NovaWay-" + new Date().toISOString().slice(0, 10) + ".zip"
    link.href = URL.createObjectURL(data)
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  }
  return failed
}
