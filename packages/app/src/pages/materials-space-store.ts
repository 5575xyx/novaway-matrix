import { createSignal } from "solid-js"
import { mergeMaterialsAssets, type MaterialsAsset } from "./materials-space-model"

const STORAGE_KEY = "novaway.materials-space.v1"
const LIMIT = 3000
type Catalog = { assets: MaterialsAsset[]; hidden: string[] }
function read(): Catalog {
  try {
    const value: unknown = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "null")
    if (!value || typeof value !== "object") return { assets: [], hidden: [] }
    const catalog = value as Partial<Catalog>
    return {
      assets: Array.isArray(catalog.assets)
        ? catalog.assets.filter((item): item is MaterialsAsset => !!item && typeof item.id === "string")
        : [],
      hidden: Array.isArray(catalog.hidden) ? catalog.hidden.filter((id): id is string => typeof id === "string") : [],
    }
  } catch {
    return { assets: [], hidden: [] }
  }
}
const initial = read()
const [assets, setAssets] = createSignal(initial.assets)
const [hidden, setHidden] = createSignal(new Set(initial.hidden))
function persist() {
  try {
    globalThis.localStorage?.setItem(
      STORAGE_KEY,
      JSON.stringify({ assets: assets(), hidden: [...hidden()] } satisfies Catalog),
    )
  } catch {
    /* Storage is best effort; never block chat. */
  }
}
export function materialsAssets() {
  return assets()
}
export function isMaterialsAssetHidden(id: string) {
  return hidden().has(id)
}
export function restoreMaterialsAsset(asset: MaterialsAsset) {
  if (!hidden().has(asset.id)) return
  setHidden((current) => {
    const next = new Set(current)
    next.delete(asset.id)
    return next
  })
  setAssets((current) => [...current, asset].sort((a, b) => b.createdAt - a.createdAt).slice(0, LIMIT))
  persist()
}
export function indexMaterialsAssets(incoming: readonly MaterialsAsset[]) {
  const visible = incoming.filter((asset) => !hidden().has(asset.id))
  if (!visible.length) return
  const result = mergeMaterialsAssets(assets(), visible).slice(0, LIMIT)
  if (result.length === assets().length && result.every((asset, index) => asset === assets()[index])) return
  setAssets(result)
  persist()
}
/** Hides a catalog reference only; source file and conversation attachment remain untouched. */
export function forgetMaterialsAssets(ids: Set<string>) {
  setHidden((current) => new Set([...current, ...ids]))
  setAssets((current) => current.filter((asset) => !ids.has(asset.id)))
  persist()
}

export function toggleMaterialsFavorite(id: string) {
  setAssets((current) => current.map((asset) => (asset.id === id ? { ...asset, favorite: !asset.favorite } : asset)))
  persist()
}

export function clearMaterialsSpace() {
  setAssets([])
  setHidden(new Set<string>())
  persist()
}
