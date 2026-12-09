import { describe, expect, test } from "bun:test"
import { defaultExtension, extensionOf, kindOfPath, officeFormatOf } from "../../src/office/engine/formats"

describe("轻量文档格式识别", () => {
  test("识别常见、旧式与文本格式，不加载引擎注册表", () => {
    expect(extensionOf("docs/REPORT.DOCM")).toBe("docm")
    expect(extensionOf("C:\\docs\\REPORT.DOCM")).toBe("docm")
    expect(officeFormatOf("docs/REPORT.DOCM")).toBe("docx")
    expect(officeFormatOf("budget.csv")).toBe("csv")
    expect(officeFormatOf("paper.pdf")).toBe("pdf")
    expect(officeFormatOf("archive.rtf")).toBe("legacy")
    expect(officeFormatOf("notes.md")).toBe("markdown")
    expect(officeFormatOf("readme.txt")).toBe("text")
    expect(kindOfPath("sheet.ods")).toBe("spreadsheet")
    expect(defaultExtension("presentation")).toBe("pptx")
  })
})
