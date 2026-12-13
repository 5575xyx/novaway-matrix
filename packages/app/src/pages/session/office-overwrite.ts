import JSZip from "jszip"

// Do not inflate every picture or worksheet to check a few opaque binary parts.
// Bound actual output, not the untrusted ZIP directory's declared sizes.
async function readPart(part: JSZip.JSZipObject, limit: number) {
  const entry = part as JSZip.JSZipObject & {
    internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array>
  }
  const stream = entry.internalStream("uint8array")
  const chunks: Uint8Array[] = []
  let size = 0
  await new Promise<void>((resolve, reject) => {
    stream
      .on("data", (chunk) => {
        size += chunk.length
        if (size > limit) {
          stream.pause()
          reject(new Error("Office 受保护内容过大，无法安全核对。"))
          return
        }
        chunks.push(chunk)
      })
      .on("error", reject)
      .on("end", () => resolve())
      .resume()
  })
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

export async function checkOfficeOverwrite(source: Uint8Array, output: Uint8Array) {
  const original = await JSZip.loadAsync(source)
  const names = Object.keys(original.files)
  if (names.some((name) => /^_xmlsignatures\//i.test(name))) return "原文件含数字签名，编辑后签名可能失效。"
  const main = ["word/document.xml", "xl/workbook.xml", "ppt/presentation.xml"].find((name) => original.file(name))
  const next = await JSZip.loadAsync(output)
  if (!main || !next.file(main) || !next.file("_rels/.rels")) return "生成文件缺少 Office 主文档或关系信息。"
  const types = next.file("[Content_Types].xml")
  if (!types) return "生成文件缺少 Office 格式信息。"
  const protectedPart =
    /^(word|xl|ppt)\/(vbaProject(?:Signature\w*)?\.bin|vbaData\.xml|embeddings\/.+|activeX\/.+\.bin)$/i
  const parts = names.filter((name) => protectedPart.test(name) && !original.files[name].dir)
  if (parts.some((name) => /\/vbaProject\.bin$/i.test(name))) {
    const relationships = next.file(main.replace(/\/([^/]+)$/, "/_rels/$1.rels"))
    if (
      !relationships ||
      !/vbaProject\.bin/i.test(new TextDecoder().decode(await readPart(relationships, 4 * 1024 * 1024)))
    )
      return "生成文件缺少宏关联信息。"
    const manifest = new TextDecoder().decode(await readPart(types, 4 * 1024 * 1024))
    if (!/macroEnabled/i.test(manifest) || !/vbaProject/i.test(manifest)) return "生成文件未保留宏格式声明。"
  }
  let remaining = 64 * 1024 * 1024
  for (const name of parts) {
    const candidate = next.file(name)
    if (!candidate) return "生成文件缺少原有的宏、控件或嵌入对象。"
    const before = await readPart(original.files[name], remaining)
    remaining -= before.length
    const after = await readPart(candidate, before.length)
    if (before.length !== after.length || before.some((byte, i) => byte !== after[i]))
      return "生成文件中的宏、控件或嵌入对象已改变。"
  }
}
