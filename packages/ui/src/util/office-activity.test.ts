import { expect, test } from "bun:test"
import { officeActivity, officePreview } from "./office-activity"

test("draft previews are bounded and distinct from successful writes", () => {
  const input = {
    filePath: "private/试题.docx",
    sections: Array.from({ length: 10 }, (_, i) => ({ heading: "部分" + i, text: "问题".repeat(500) })),
    password: "secret",
  }
  expect(officeActivity("office_document_create", input, "zh")).toEqual({ title: "新建 试题.docx", detail: "10 个章节" })
  const preview = officePreview("office_document_create", input, "zh")
  expect(preview).toContain("部分0\n问题")
  expect(preview).not.toMatch(/secret|private|部分8/)
  expect(preview.length).toBeLessThan(2600)
})

test("shows presentation outlines and sheet sizes without dumping cells", () => {
  const preview = (input: Record<string, unknown>) => officePreview("office_document_create", input, "zh")
  expect(preview({ slides: [{ title: "计划", lines: ["启动", "验收"] }] })).toContain("计划\n启动 · 验收")
  expect(preview({ sheets: [{ name: "明细", rows: [["secret"]] }] })).toBe("拟写内容节选\n\n1. 明细\n1 行")
  expect(preview({ sections: [null, {}] })).toBe("")
})

test("handles exports, edits and pending inputs without affecting other tools", () => {
  expect(officeActivity("office_document_export", { filePath: "a.docx", target: "pdf" }, "zh")?.title).toBe("导出 a.docx → PDF")
  expect(officeActivity("office_pptx_edit", { texts: [{}], shapes: [{}] }, "zh")?.detail).toBe("2 项修改")
  expect(officeActivity("office_document_read", undefined, "en")?.title).toBe("Read document")
  expect(officeActivity("toString", {}, "en")).toBeUndefined()
})
