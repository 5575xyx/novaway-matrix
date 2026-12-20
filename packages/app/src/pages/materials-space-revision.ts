import { documentFile, type LocalCopy } from "./materials-space-copies"

export type RevisionSource = { copy: LocalCopy; blob: Blob }
export type RevisionChange = { id: number; text: string }

export function parseSuggestions(raw: string, entries: readonly string[], selected: readonly number[]) {
  const parsed: unknown = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""))
  if (!Array.isArray(parsed)) throw Error("Invalid revision")
  const allowed = new Set(selected)
  const changes: RevisionChange[] = []
  for (const item of parsed) {
    if (
      !item ||
      typeof item !== "object" ||
      !Number.isInteger(item.id) ||
      !allowed.delete(item.id) ||
      typeof item.text !== "string" ||
      !item.text.trim() ||
      item.text.length > 8000 ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(item.text)
    )
      throw Error("Invalid change")
    if (entries[item.id] !== item.text) changes.push({ id: item.id, text: item.text })
  }
  return changes
}

export async function revisionFields(source: RevisionSource) {
  const entries: string[] = []
  const locations: string[] = []
  const setters: ((text: string) => void)[] = []
  const add = (text: string, set: (value: string) => void, location: string) => {
    if (entries.length >= 250 || !text.trim() || text.length > 8000) return
    entries.push(text)
    locations.push(location)
    setters.push(set)
  }
  const doc = source.copy.document && structuredClone(source.copy.document)
  if (doc) {
    if (doc.template !== "plan") add(doc.title, (text) => (doc.title = text), "H1")
    doc.rows.forEach((row, index) =>
      row.forEach((cell, column) => {
        if (doc.template === "todo" && column === 0) return
        if (doc.template === "plan" && /^[=+@-]/.test(cell.trimStart())) return
        const position = doc.template === "plan" ? String.fromCharCode(65 + column) : "§ "
        add(cell, (text) => (row[column] = text), position + (index + 1))
      }),
    )
    return {
      entries,
      locations,
      apply: async (changes: RevisionChange[]) => {
        for (const change of changes) {
          if (doc.template === "plan" && /^[=+@-]/.test(change.text.trimStart())) throw Error("Formula blocked")
          setters[change.id](change.text)
        }
        return { blob: documentFile(doc), document: doc }
      },
    }
  }
  if (source.blob.size > 32 * 1024 * 1024) throw Error("Too large")
  const zip = await (await import("jszip")).default.loadAsync(await source.blob.arrayBuffer())
  if (zip.file(/^_xmlsignatures\//i).length) throw Error("Signed document")
  const parser = new DOMParser()
  let remaining = 32 * 1024 * 1024
  const read = async (path: string) => {
    const part = zip.file(path)
    if (!part) throw Error("Missing XML")
    const data = "_data" in part ? part._data : undefined
    if (
      data &&
      typeof data === "object" &&
      "uncompressedSize" in data &&
      typeof data.uncompressedSize === "number" &&
      data.uncompressedSize > remaining
    )
      throw Error("XML too large")
    const xml = await part.async("string")
    remaining -= xml.length
    if (remaining < 0) throw Error("XML too large")
    if (!xml || xml.includes("<!DOCTYPE")) throw Error("Invalid XML")
    const document = parser.parseFromString(xml, "application/xml")
    if (document.querySelector("parsererror")) throw Error("Invalid XML")
    return document
  }
  const dirty = new Map<string, Document>()
  const nodes = (root: Document | Element, name: string) => Array.from(root.getElementsByTagNameNS("*", name))
  const shared = zip.file("xl/sharedStrings.xml") ? nodes(await read("xl/sharedStrings.xml"), "si") : []
  const paths = zip
    .file(/^(word\/document|ppt\/slides\/slide\d+|xl\/worksheets\/sheet\d+)\.xml$/)
    .map((part) => part.name)
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
  for (const path of paths) {
    if (entries.length >= 250) break
    const document = await read(path)
    const sheet = path.startsWith("xl/")
    const part = path
      .split("/")
      .pop()!
      .replace(/\.xml$/, "")
    const paragraphs = new Map(nodes(document, "p").map((p, i) => [p, i + 1] as const))
    for (const node of nodes(document, sheet ? "c" : "t")) {
      if (entries.length >= 250) break
      if (!sheet) {
        if (!node.parentElement || node.parentElement.localName !== "r" || nodes(node.parentElement, "vanish").length)
          continue
        const paragraph = node.parentElement.parentElement
        const number = paragraph && paragraphs.get(paragraph)
        const prefix = path.startsWith("ppt/") ? part + " · " : ""
        add(
          node.textContent ?? "",
          (value) => {
            node.textContent = value
            if (value.trim() !== value)
              node.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve")
            dirty.set(path, document)
          },
          prefix + (number ? "¶ " + number : "#" + (entries.length + 1)),
        )
        continue
      }
      if (nodes(node, "f").length) continue
      const address = part + " · " + (node.getAttribute("r") || "#" + (entries.length + 1))
      const type = node.getAttribute("t")
      const value = nodes(node, "v")[0]
      if (type === "s" && value) {
        const entry = shared[Number(value.textContent)]
        if (!entry || nodes(entry, "r").length) continue
        add(
          nodes(entry, "t")[0]?.textContent ?? "",
          (text) => {
            const inline = document.createElementNS(node.namespaceURI, "is")
            const content = document.createElementNS(node.namespaceURI, "t")
            content.textContent = text
            inline.append(content)
            node.setAttribute("t", "inlineStr")
            value.replaceWith(inline)
            dirty.set(path, document)
          },
          address,
        )
        continue
      }
      const content = type === "inlineStr" ? nodes(node, "t")[0] : type === "str" ? value : undefined
      if (!content || nodes(node, "r").length) continue
      add(
        content.textContent ?? "",
        (text) => {
          content.textContent = text
          dirty.set(path, document)
        },
        address,
      )
    }
  }
  return {
    entries,
    locations,
    apply: async (changes: RevisionChange[]) => {
      for (const change of changes) setters[change.id](change.text)
      for (const [path, document] of dirty) zip.file(path, new XMLSerializer().serializeToString(document))
      return {
        blob: await zip.generateAsync({ type: "blob", mimeType: source.blob.type, compression: "DEFLATE" }),
        document: undefined,
      }
    },
  }
}
