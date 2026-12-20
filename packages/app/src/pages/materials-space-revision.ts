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
  const setters: ((text: string) => void)[] = []
  const add = (text: string, set: (value: string) => void) => {
    if (entries.length >= 250 || !text.trim() || text.length > 8000) return
    entries.push(text)
    setters.push(set)
  }
  const doc = source.copy.document && structuredClone(source.copy.document)
  if (doc) {
    if (doc.template !== "plan") add(doc.title, (text) => (doc.title = text))
    doc.rows.forEach((row) =>
      row.forEach((cell, column) => {
        if (doc.template === "todo" && column === 0) return
        if (doc.template === "plan" && /^[=+@-]/.test(cell.trimStart())) return
        add(cell, (text) => (row[column] = text))
      }),
    )
    return {
      entries,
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
  const read = async (path: string) => {
    const xml = await zip.file(path)?.async("string")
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
    for (const node of nodes(document, sheet ? "c" : "t")) {
      if (entries.length >= 250) break
      if (!sheet) {
        if (!node.parentElement || node.parentElement.localName !== "r" || nodes(node.parentElement, "vanish").length)
          continue
        add(node.textContent ?? "", (value) => {
          node.textContent = value
          dirty.set(path, document)
        })
        continue
      }
      if (nodes(node, "f").length) continue
      const type = node.getAttribute("t")
      const value = nodes(node, "v")[0]
      if (type === "s" && value) {
        const entry = shared[Number(value.textContent)]
        if (!entry || nodes(entry, "r").length) continue
        add(nodes(entry, "t")[0]?.textContent ?? "", (text) => {
          const inline = document.createElementNS(node.namespaceURI, "is")
          const content = document.createElementNS(node.namespaceURI, "t")
          content.textContent = text
          inline.append(content)
          node.setAttribute("t", "inlineStr")
          value.replaceWith(inline)
          dirty.set(path, document)
        })
        continue
      }
      const content = type === "inlineStr" ? nodes(node, "t")[0] : type === "str" ? value : undefined
      if (!content || nodes(node, "r").length) continue
      add(content.textContent ?? "", (text) => {
        content.textContent = text
        dirty.set(path, document)
      })
    }
  }
  return {
    entries,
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
