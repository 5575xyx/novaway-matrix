import { expect, test } from "bun:test"
import JSZip from "jszip"
import { unwrap } from "solid-js/store"
import { createOfficeGrid } from "./office-data-grid"
import { runSheetTask } from "./office-sheet-task"
import { base64ToBytes, bytesToBase64 } from "./office-preview-utils"

test("sheet worker snapshots rows before later edits and preserves Unicode in the workbook", async () => {
  const grid = createOfficeGrid([
    ["地区", "金额"],
    ["杭州", 99],
  ])
  grid.edit(1, 0, "苏州")
  const pending = runSheetTask({ kind: "xlsx", rows: unwrap(grid.state.rows) }, AbortSignal.timeout(10000))
  grid.edit(1, 0, "上海")
  const result = await pending
  if (result.kind !== "export") throw new Error("Expected a workbook")
  const zip = await JSZip.loadAsync(base64ToBytes(result.content))
  const sheet = await zip.file("xl/worksheets/sheet1.xml")?.async("string")
  expect(sheet).toContain("苏州")
  expect(sheet).not.toContain("上海")
  expect(sheet).toContain("<v>99</v>")
}, 15000)

test("worker CSV import and export preserve multiline fields, commas and quotes", async () => {
  const text = 'a,b\r\n"汉字,🙂","line 1\r\nline 2 ""quoted"""'
  const signal = AbortSignal.timeout(10000)
  const result = await runSheetTask({ kind: "import", text }, signal)
  if (result.kind !== "import" || !result.rows) throw new Error("Expected rows")
  expect(result.rows[1]?.[0]).toBe("汉字,🙂")
  const output = await runSheetTask({ kind: "csv", rows: result.rows }, signal)
  if (output.kind !== "export") throw new Error("Expected CSV output")
  expect(new TextDecoder().decode(base64ToBytes(output.content))).toBe(text)
}, 15000)

test("cancelled parsing rejects without returning replacement rows", async () => {
  const controller = new AbortController()
  const task = { kind: "import", text: "a,b\n".repeat(10000) } as const
  const pending = runSheetTask(task, controller.signal)
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: "AbortError" })
  await expect(runSheetTask(task, controller.signal)).rejects.toMatchObject({ name: "AbortError" })
})

test("chunked encoding keeps padding only at the end and respects subarray offsets", () => {
  const bytes = new Uint8Array(50000).map((_, i) => i % 251)
  for (const length of [24575, 24576, 24577, 49153]) {
    const part = bytes.subarray(3, 3 + length)
    Object.defineProperty(part, "toBase64", { value: undefined })
    expect(bytesToBase64(part)).toBe(Buffer.from(part).toString("base64"))
  }
})
