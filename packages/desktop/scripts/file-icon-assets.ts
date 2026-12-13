import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { normalizePath, type Plugin } from "vite"
import { mappedFileIconNames } from "../../ui/src/components/file-icons/choose"

const spritePath = normalizePath(
  fileURLToPath(new URL("../../ui/src/components/file-icons/sprite.svg", import.meta.url)),
)
const assetBase = "__NOVAWAY_FILE_ICON_BASE__"
const inlineIcons = new Set(["Document", "Folder", "FolderOpen"])

// Keep the existing inline wrapper so markdown and rows adopted by pop-out windows
// keep their icons. Only fixed-color artwork becomes a separate, local image.
export function splitFileIconArtwork(sprite: string) {
  const names = new Set<string>(mappedFileIconNames())
  const assets = new Map<string, string>()
  const symbols: string[] = []
  for (const match of sprite.matchAll(/<symbol\b([^>]*)>([\s\S]*?)<\/symbol>/g)) {
    const attributes = match[1]
    const name = attributes.match(/\bid="([a-zA-Z0-9_-]+)"/)?.[1]
    if (!name || !names.delete(name)) continue
    const artwork = attributes.replace(/\s+id="[^"]+"/, "") + ">" + match[2]
    const viewBox = attributes
      .match(/\bviewBox="([^"]+)"/)?.[1]
      .trim()
      .split(/[\s,]+/)
    if (
      inlineIcons.has(name) ||
      /currentColor|context-fill|context-stroke|var\(--/i.test(artwork) ||
      viewBox?.length !== 4
    ) {
      symbols.push(match[0])
      continue
    }
    const x = viewBox[0]
    const y = viewBox[1]
    const width = viewBox[2]
    const height = viewBox[3]
    assets.set(
      name,
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"${artwork}</svg>`,
    )
    symbols.push(
      `<symbol${attributes}><image x="${x}" y="${y}" width="${width}" height="${height}" href="${assetBase}${name}.svg" /></symbol>`,
    )
  }
  if (names.size) throw new Error(`Missing file icon symbols: ${[...names].join(", ")}`)
  return { sprite: symbols.join(""), assets }
}

export function fileIconAssets(): Plugin {
  let assetsDir = ""
  return {
    name: "novaway:desktop-file-icon-assets",
    apply: "build",
    enforce: "pre",
    configResolved(config) {
      assetsDir = config.build.assetsDir
    },
    async load(id) {
      if (normalizePath(id) !== `${spritePath}?raw`) return null
      this.addWatchFile(spritePath)
      const split = splitFileIconArtwork(await readFile(spritePath, "utf8"))
      const hash = createHash("sha256").update(split.sprite)
      for (const source of split.assets.values()) hash.update(source)
      const dir = [assetsDir, `file-icons-${hash.digest("hex").slice(0, 12)}`].filter(Boolean).join("/")
      const references = Array.from(split.assets, (entry) =>
        this.emitFile({ type: "asset", fileName: `${dir}/${entry[0]}.svg`, source: entry[1] }),
      )
      if (references.length === 0) return `export default ${JSON.stringify(split.sprite)}`
      // Let Rollup resolve the asset URL for both relative and absolute Vite bases.
      return `const base = new URL(".", import.meta.ROLLUP_FILE_URL_${references[0]}).href;
export default ${JSON.stringify(split.sprite)}.replaceAll(${JSON.stringify(assetBase)}, base);`
    },
  }
}
