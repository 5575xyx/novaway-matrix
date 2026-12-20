import type { Part } from "@novaway/sdk/v2"

export type MaterialsAsset = {
  favorite?: boolean
  id: string
  kind: "uploaded" | "generated"
  name: string
  mime: string
  path?: string
  directory: string
  sessionID: string
  sessionTitle: string
  messageID: string
  sourcePartID?: string
  createdAt: number
}

type AssetSource = {
  directory: string
  sessionID: string
  sessionTitle: string
  messageID: string
  createdAt: number
  role: "user" | "assistant"
  parts: readonly Part[]
}

const pathFields = ["filePath", "file_path", "path", "file", "filename", "notebook_path"] as const
const writeTools = new Set([
  "write",
  "edit",
  "multiedit",
  "multi_edit",
  "apply_patch",
  "notebook_edit",
  "write_file",
  "create_file",
  "str_replace_editor",
])
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : undefined
const leaf = (path: string) => path.replaceAll("\\", "/").split("/").filter(Boolean).at(-1) ?? path
const mimeFromName = (name: string) => {
  const ext = name.split(".").pop()?.toLowerCase()
  return (
    (
      {
        pdf: "application/pdf",
        docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        webp: "image/webp",
        md: "text/markdown",
        txt: "text/plain",
      } as Record<string, string>
    )[ext ?? ""] ?? "application/octet-stream"
  )
}

/** Extract metadata references only; never copy attachment payloads or file contents into the catalog. */
export function collectMaterialsAssets(source: AssetSource): MaterialsAsset[] {
  const result: MaterialsAsset[] = []
  for (const part of source.parts) {
    if (part.type === "file") {
      const path = part.source?.type === "file" ? part.source.path : undefined
      const name = part.filename || (path ? leaf(path) : "attachment")
      result.push({
        id: `${source.role === "user" ? "upload" : "generated"}:${source.sessionID}:${part.id}`,
        kind: source.role === "user" ? "uploaded" : "generated",
        name,
        mime: part.mime,
        path,
        sourcePartID: part.id,
        ...sourceFields(source),
      })
      continue
    }
    if (part.type !== "tool") continue
    if (part.state.status !== "completed") continue
    for (const [index, attachment] of (part.state.attachments ?? []).entries()) {
      const path = attachment.source?.type === "file" ? attachment.source.path : undefined
      const name = attachment.filename || (path ? leaf(path) : "attachment")
      result.push({
        id: `generated:${source.sessionID}:${part.id}:attachment:${index}`,
        kind: "generated",
        name,
        mime: attachment.mime,
        path,
        sourcePartID: attachment.id,
        ...sourceFields(source),
      })
    }
    if (!writeTools.has(part.tool.toLowerCase())) continue
    const input = record(part.state.input)
    const metadata = record(part.state.metadata)
    const filediff = record(metadata?.filediff)
    const paths = new Set<string>()
    if (typeof filediff?.file === "string") paths.add(filediff.file)
    for (const field of pathFields) if (typeof input?.[field] === "string") paths.add(input[field] as string)
    if (typeof input?.patchText === "string")
      for (const match of input.patchText.matchAll(/^\*\*\* (?:Add|Update) File: *(.+)$/gm)) paths.add(match[1]!.trim())
    for (const path of paths) {
      const name = leaf(path)
      result.push({
        id: `generated:${source.sessionID}:${part.id}:${path}`,
        kind: "generated",
        name,
        mime: mimeFromName(name),
        path,
        ...sourceFields(source),
      })
    }
  }
  return result
}

const sourceFields = (source: AssetSource) => ({
  directory: source.directory,
  sessionID: source.sessionID,
  sessionTitle: source.sessionTitle,
  messageID: source.messageID,
  createdAt: source.createdAt,
})

export const categories = ["all", "document", "pdf", "slides", "sheet", "image", "web", "code", "other"] as const
export type Category = (typeof categories)[number]

export function materialCategory(asset: Pick<MaterialsAsset, "name" | "mime">): Category {
  const name = asset.name.toLowerCase()
  const mime = asset.mime.toLowerCase().split(";")[0]!
  if (/\.(png|jpe?g|webp|avif|gif|svg|bmp|heic|tiff?)$/.test(name) || mime.startsWith("image/")) return "image"
  if (name.endsWith(".pdf") || mime === "application/pdf") return "pdf"
  if (/\.(pptx?|odp|key)$/.test(name) || /presentation|powerpoint/.test(mime)) return "slides"
  if (/\.(xlsx?|xlsm|csv|tsv|ods|numbers)$/.test(name) || /spreadsheet|excel|text\/csv/.test(mime)) return "sheet"
  if (/\.(html?|xhtml)$/.test(name) || mime === "text/html") return "web"
  if (
    /\.([cm]?[jt]sx?|py|go|rs|java|kt|swift|cpp|cs|c|h|css|scss|vue|svelte|rb|php|sh|ps1|sql|json|ya?ml|xml|toml)$/.test(
      name,
    ) ||
    /javascript|json/.test(mime)
  )
    return "code"
  if (/\.(docx?|odt|rtf|md|txt|pages)$/.test(name) || /word|text\/(plain|markdown)/.test(mime)) return "document"
  return "other"
}

export const orders = ["newest", "oldest", "byName", "largest", "smallest"] as const
export type MaterialOrder = (typeof orders)[number]
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
export function materialTime(asset: MaterialsAsset) {
  return "savedAt" in asset && typeof asset.savedAt === "number" ? asset.savedAt : asset.createdAt
}
function materialSize(asset: MaterialsAsset) {
  return "size" in asset && typeof asset.size === "number" ? asset.size : 0
}

export function materialTerms(query: string) {
  return (
    query
      .normalize("NFKC")
      .toLocaleLowerCase()
      .match(/#?"[^"]+"|[^\s]+/g)
      ?.map((word) => word.replaceAll('"', ""))
      .filter(Boolean) ?? []
  )
}

export function filterMaterialsAssets(
  assets: readonly MaterialsAsset[],
  query: string,
  kind: "all" | MaterialsAsset["kind"],
  directory = "all",
  category: Category = "all",
  order: MaterialOrder = "newest",
  labels?: (asset: MaterialsAsset) => { folder: string; tags: string[] } | undefined,
  content?: ReadonlyMap<string, { terms: string[] }>,
) {
  const terms = materialTerms(query)
  const matches = (item: MaterialsAsset) => {
    if (!terms.length) return true
    const group = labels?.(item)
    const tags = group?.tags.map((tag) => tag.normalize("NFKC").toLocaleLowerCase()) ?? []
    const fields = [item.name, item.sessionTitle, item.directory, item.path, group?.folder, ...tags]
      .filter(Boolean)
      .map((value) => value!.normalize("NFKC").toLocaleLowerCase())
    return terms.every((term) =>
      term.startsWith("#") && term.length > 1
        ? tags.includes(term.slice(1)) || fields.some((field) => field.includes(term))
        : fields.some((field) => field.includes(term)) || content?.get(item.id)?.terms.includes(term),
    )
  }
  return assets
    .filter(
      (asset) =>
        (category === "all" || materialCategory(asset) === category) &&
        (kind === "all" || asset.kind === kind) &&
        (directory === "all" || asset.directory === directory) &&
        matches(asset),
    )
    .sort((a, b) => {
      const delta =
        order === "largest"
          ? materialSize(b) - materialSize(a)
          : order === "smallest"
            ? materialSize(a) - materialSize(b)
            : order === "oldest"
              ? materialTime(a) - materialTime(b)
              : order === "newest"
                ? materialTime(b) - materialTime(a)
                : 0
      return delta || collator.compare(a.name, b.name)
    })
}

export function materialsDirectories(assets: readonly MaterialsAsset[]) {
  return [...new Set(assets.map((asset) => asset.directory).filter(Boolean))].sort((a, b) => a.localeCompare(b))
}

export function mergeMaterialsAssets(current: readonly MaterialsAsset[], incoming: readonly MaterialsAsset[]) {
  const assets = new Map(current.map((asset) => [asset.id, asset]))
  for (const asset of incoming) {
    const old = assets.get(asset.id)
    const item = old?.favorite ? { ...asset, favorite: true } : asset
    if (
      old &&
      old.name === item.name &&
      old.kind === item.kind &&
      old.mime === item.mime &&
      old.path === item.path &&
      old.directory === item.directory &&
      old.sessionID === item.sessionID &&
      old.sessionTitle === item.sessionTitle &&
      old.messageID === item.messageID &&
      old.sourcePartID === item.sourcePartID &&
      old.createdAt === item.createdAt
    )
      continue
    assets.set(asset.id, item)
  }
  return [...assets.values()].sort((a, b) => b.createdAt - a.createdAt)
}
