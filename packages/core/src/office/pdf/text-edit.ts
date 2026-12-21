/**
 * PDF 原地改字：在页面内容流里替换已有的文字。
 *
 * 只做「换字符串」这一件事 —— 字体、字号、坐标、颜色全部沿用原 run，
 * 所以替换后排版基本不动。文字被拆成多个 run（"Hel" + "lo"）时这里不猜：
 * 找不到就明确报错，让用户改用叠加文字 / 批注。
 *
 * 按 Tf 的字体编码解析文本绘制指令，跳过无法安全反向编码的字体。
 */
import { parse } from "./content-parser"
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib"

export type StreamEntry = { ref?: PDFRef; stream: PDFRawStream }

function bytesToText(bytes: Uint8Array): string {
  let out = ""
  for (const byte of bytes) out += String.fromCharCode(byte)
  return out
}

function textToBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  for (let index = 0; index < text.length; index += 1) out[index] = text.charCodeAt(index) & 0xff
  return out
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-fA-F]/g, "")
  const out = new Uint8Array(Math.ceil(clean.length / 2))
  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number.parseInt(clean.slice(index * 2, index * 2 + 2).padEnd(2, "0"), 16)
  }
  return out
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ""
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0").toUpperCase()
  return out
}

function utf16ToBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2)
  const view = new DataView(out.buffer)
  for (let index = 0; index < text.length; index += 1) view.setUint16(index * 2, text.charCodeAt(index))
  return out
}

function bytesToUtf16(bytes: Uint8Array): string {
  let out = ""
  for (let index = 0; index + 1 < bytes.length; index += 2) {
    out += String.fromCharCode((bytes[index]! << 8) | bytes[index + 1]!)
  }
  return out
}

/** PDF 字面量字符串的转义规则（八进制、括号、反斜杠）。 */
export function decodeLiteral(raw: string): string {
  let out = ""
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!
    if (char !== "\\") {
      out += char
      continue
    }
    index += 1
    const next = raw[index]
    if (next === undefined) break
    if (next === "n") out += "\n"
    else if (next === "r") out += "\r"
    else if (next === "t") out += "\t"
    else if (next === "b") out += "\b"
    else if (next === "f") out += "\f"
    else if (next === "(" || next === ")" || next === "\\") out += next
    else if (next === "\n") continue
    else if (next === "\r") {
      if (raw[index + 1] === "\n") index += 1
    } else if (next >= "0" && next <= "7") {
      let octal = next
      for (let extra = 0; extra < 2; extra += 1) {
        const digit = raw[index + 1]
        if (digit !== undefined && digit >= "0" && digit <= "7") {
          octal += digit
          index += 1
        } else break
      }
      out += String.fromCharCode(Number.parseInt(octal, 8))
    } else out += next
  }
  return out
}

function encodeLiteral(text: string): string {
  let out = ""
  for (const char of text) {
    const code = char.charCodeAt(0)
    if (char === "\\" || char === "(" || char === ")") out += "\\" + char
    else if (code < 32 || code > 126) out += "\\" + code.toString(8).padStart(3, "0")
    else out += char
  }
  return out
}

export function contentStreams(doc: PDFDocument, contents: unknown): StreamEntry[] {
  const list: StreamEntry[] = []
  const push = (value: unknown) => {
    if (value instanceof PDFRawStream) list.push({ stream: value })
  }
  if (contents instanceof PDFArray) {
    for (let index = 0; index < contents.size(); index += 1) {
      const item = contents.get(index)
      if (item instanceof PDFRef) {
        const looked = doc.context.lookup(item)
        if (looked instanceof PDFRawStream) list.push({ ref: item, stream: looked })
      } else push(item)
    }
  } else if (contents instanceof PDFRef) {
    const looked = doc.context.lookup(contents)
    if (looked instanceof PDFRawStream) list.push({ ref: contents, stream: looked })
  } else push(contents)
  return list
}

function rewrittenStream(doc: PDFDocument, entry: StreamEntry, bytes: Uint8Array) {
  const dict = PDFDict.withContext(doc.context)
  for (const [key, value] of entry.stream.dict.entries()) {
    const name = key.toString()
    if (name === "/Filter" || name === "/DecodeParms" || name === "/Length") continue
    dict.set(key, value)
  }
  dict.set(PDFName.of("Length"), PDFNumber.of(bytes.length))
  return PDFRawStream.of(dict, bytes)
}

export function rewriteStream(doc: PDFDocument, entry: StreamEntry, bytes: Uint8Array): void {
  if (entry.ref) doc.context.assign(entry.ref, rewrittenStream(doc, entry, bytes))
}

/**
 * 在页面的内容流里替换文字。返回替换次数；0 表示没有找到（调用方据此报错）。
 */
export function replacePageText(
  doc: PDFDocument,
  pageIndex: number,
  find: string,
  replace: string,
  all = false,
): number {
  if (find === "") return 0
  const page = doc.getPage(pageIndex)
  const contents = page.node.Contents()
  const entries = contentStreams(doc, contents)
  const fonts = page.node.Resources()?.lookupMaybe(PDFName.of("Font"), PDFDict)
  if (!contents || !fonts) return 0
  // 多页可能共享同一内容流或数组，仅替换当前页的引用。
  const streams =
    contents instanceof PDFArray ? contents.clone() : doc.context.obj([page.node.get(PDFName.of("Contents"))!])
  if (streams.size() !== entries.length) throw new Error("页面包含无法读取的内容流，已取消替换")
  type Encoding = "wide" | "simple" | undefined
  const stack: Encoding[] = []
  let encoding: Encoding
  let count = 0
  for (const [index, entry] of entries.entries()) {
    if (!all && count) break
    const content = bytesToText(decodePDFRawStream(entry.stream).decode())
    let offset = 0
    let output = ""
    for (const step of parse(content)) {
      if (!all && count) break
      if (step.operator === "q") stack.push(encoding)
      if (step.operator === "Q") encoding = stack.pop()
      if (step.operator === "Tf") {
        const key = step.operands[0]
        const font = key?.kind === "name" ? fonts.lookupMaybe(PDFName.of(key.value), PDFDict) : undefined
        const name = font?.get(PDFName.of("Encoding"))?.toString()
        encoding = undefined
        if (!font || font.has(PDFName.of("ToUnicode"))) continue
        if (name === "/UniGB-UCS2-H") encoding = "wide"
        if (name === "/WinAnsiEncoding" || (!name && font.get(PDFName.of("Subtype"))?.toString() === "/Type1"))
          encoding = "simple"
        continue
      }
      if (!encoding || !["Tj", "TJ", "'", '"'].includes(step.operator)) continue
      const items = step.operands.flatMap((item) => (item.kind === "array" ? item.items : [item]))
      for (const item of items) {
        if (!all && count) break
        if (item.kind !== "string") continue
        const raw = item.raw.slice(1, -1)
        const bytes = item.hex ? hexToBytes(raw) : textToBytes(decodeLiteral(raw))
        const text = encoding === "wide" ? bytesToUtf16(bytes) : bytesToText(bytes)
        const at = text.indexOf(find)
        if (at < 0) continue
        if (encoding === "simple" && /[^\x20-\x7e\xa0-\xff]/.test(replace))
          throw new Error("原文字体无法写入这些字符，请使用叠加文字或修改源文档")
        if (encoding === "wide" && /[\ud800-\udfff]/.test(replace)) throw new Error("当前 PDF 字体不支持这些字符")
        const parts = all ? text.split(find) : [text.slice(0, at), text.slice(at + find.length)]
        count += parts.length - 1
        const next = parts.join(replace)
        const encoded = encoding === "wide" ? utf16ToBytes(next) : textToBytes(next)
        output += content.slice(offset, item.start + 1)
        output += item.hex ? bytesToHex(encoded) : encodeLiteral(bytesToText(encoded))
        offset = item.start + item.raw.length - 1
      }
    }
    if (!offset) continue
    streams.set(index, doc.context.register(rewrittenStream(doc, entry, textToBytes(output + content.slice(offset)))))
  }
  if (count) page.node.set(PDFName.of("Contents"), streams)
  return count
}
