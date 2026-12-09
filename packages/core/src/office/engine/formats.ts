import type { DocumentKind, OfficeFormat } from "./contract"

const KIND_BY_EXTENSION: Record<string, DocumentKind> = {
  docx: "document",
  docm: "document",
  dotx: "document",
  dotm: "document",
  doc: "document",
  odt: "document",
  rtf: "document",
  xlsx: "spreadsheet",
  xlsm: "spreadsheet",
  xltx: "spreadsheet",
  xltm: "spreadsheet",
  xls: "spreadsheet",
  ods: "spreadsheet",
  csv: "spreadsheet",
  pptx: "presentation",
  pptm: "presentation",
  potx: "presentation",
  potm: "presentation",
  ppsx: "presentation",
  ppsm: "presentation",
  ppt: "presentation",
  odp: "presentation",
  pdf: "pdf",
  md: "markdown",
  markdown: "markdown",
  mdown: "markdown",
  mkd: "markdown",
  mdx: "markdown",
  html: "richtext",
  htm: "richtext",
  xhtml: "richtext",
  shtml: "richtext",
}

const OOXML_ALIASES: Record<string, OfficeFormat> = {
  docm: "docx",
  dotx: "docx",
  dotm: "docx",
  xlsm: "xlsx",
  xltx: "xlsx",
  xltm: "xlsx",
  pptm: "pptx",
  potx: "pptx",
  potm: "pptx",
  ppsx: "pptx",
  ppsm: "pptx",
}
const LEGACY_EXTENSIONS = new Set(["odt", "ods", "odp", "rtf", "doc", "xls", "ppt"])
const EXTENSION_REGISTRY = new Map<string, string>()
const KIND_BY_FORMAT = new Map<string, DocumentKind>()
const normalizeExtension = (extension: string) => extension.replace(/^\./, "").toLowerCase()

/** Registry hooks keep plugin formats visible to lightweight format consumers. */
export function setExtensionFormat(extension: string, format: string) {
  EXTENSION_REGISTRY.set(normalizeExtension(extension), format)
}

export function deleteExtensionsOfFormat(format: string) {
  for (const [extension, owner] of EXTENSION_REGISTRY) {
    if (owner === format) EXTENSION_REGISTRY.delete(extension)
  }
}

export function setFormatKind(format: string, kind: DocumentKind) {
  KIND_BY_FORMAT.set(format, kind)
}

export function deleteFormatKind(format: string) {
  KIND_BY_FORMAT.delete(format)
}

export function formatKind(format: string): DocumentKind | undefined {
  return KIND_BY_FORMAT.get(format)
}

export function extensionOf(path: string): string {
  const name = path.split(/[/\\]/).pop() ?? path
  const dot = name.lastIndexOf(".")
  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase()
}

export function kindOfPath(path: string): DocumentKind {
  const extension = extensionOf(path)
  const builtinKind = KIND_BY_EXTENSION[extension]
  if (builtinKind) return builtinKind
  const dynamic = EXTENSION_REGISTRY.get(extension)
  if (dynamic) return KIND_BY_FORMAT.get(dynamic) ?? "plaintext"
  return "plaintext"
}

/** 新建文档时的默认扩展名。 */
export function defaultExtension(kind: DocumentKind): string {
  switch (kind) {
    case "document":
      return "docx"
    case "spreadsheet":
      return "xlsx"
    case "presentation":
      return "pptx"
    case "pdf":
      return "pdf"
    case "markdown":
      return "md"
    case "richtext":
      return "html"
    default:
      return "txt"
  }
}

export function officeFormatOf(path: string): OfficeFormat | undefined {
  const extension = extensionOf(path)
  const registered = EXTENSION_REGISTRY.get(extension)
  if (registered) return registered as OfficeFormat
  const alias = OOXML_ALIASES[extension]
  if (alias) return alias
  const kind = kindOfPath(path)
  if (kind === "document" && extension === "docx") return "docx"
  if (kind === "presentation" && extension === "pptx") return "pptx"
  if (kind === "spreadsheet" && extension === "xlsx") return "xlsx"
  if (kind === "spreadsheet" && extension === "csv") return "csv"
  if (kind === "pdf") return "pdf"
  if (LEGACY_EXTENSIONS.has(extension)) return "legacy"
  if (kind === "richtext") return "html"
  if (kind === "markdown") return "markdown"
  if (kind === "plaintext") return "text"
  return undefined
}
