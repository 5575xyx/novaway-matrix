import { expect, test } from "bun:test"
import JSZip from "jszip"
import { checkOfficeOverwrite } from "./office-overwrite"

function workbook() {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", "macroEnabled vbaProject")
  zip.file("_rels/.rels", "root")
  zip.file("xl/workbook.xml", "workbook")
  zip.file("xl/_rels/workbook.xml.rels", "vbaProject.bin")
  zip.file("xl/vbaProject.bin", new Uint8Array([1, 2, 3]))
  zip.file("xl/embeddings/linked.bin", new Uint8Array([7, 8]))
  return zip
}
const bytes = (zip: JSZip) => zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })

test("allows edits when opaque parts survive compression", async () => {
  const source = await bytes(workbook())
  const output = await bytes(workbook().file("xl/workbook.xml", "edited"))
  expect(await checkOfficeOverwrite(source, output)).toBeUndefined()
})

test("blocks stripped macros, lost links, changed binary objects and missing main parts", async () => {
  const source = await bytes(workbook())
  for (const name of [
    "xl/vbaProject.bin",
    "xl/embeddings/linked.bin",
    "xl/workbook.xml",
    "xl/_rels/workbook.xml.rels",
    "[Content_Types].xml",
    "_rels/.rels",
  ]) {
    expect(await checkOfficeOverwrite(source, await bytes(workbook().remove(name)))).toBeTruthy()
  }
  const changed = workbook().file("xl/vbaProject.bin", new Uint8Array([1, 2, 4]))
  expect(await checkOfficeOverwrite(source, await bytes(changed))).toContain("改变")
  expect(await checkOfficeOverwrite(source, await bytes(workbook().file("[Content_Types].xml", "sheet")))).toContain(
    "宏格式",
  )
  await expect(checkOfficeOverwrite(source, new Uint8Array([1]))).rejects.toThrow()
})

test("signed original requires a separate copy", async () => {
  const source = await bytes(workbook().file("_xmlsignatures/sig1.xml", "signature"))
  expect(await checkOfficeOverwrite(source, await bytes(workbook()))).toContain("签名")
})
