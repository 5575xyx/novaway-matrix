import { describe, expect, test } from "bun:test"
import { officeStarterIcon } from "./office-starter-icons"

describe("office starter icons", () => {
  test("uses the format written in the starter detail", () => {
    expect(officeStarterIcon("document", "Word · 条款差异")).toEqual({ kind: "word", path: "document.docx" })
    expect(officeStarterIcon("data", "Excel · 差异清单")).toEqual({ kind: "excel", path: "workbook.xlsx" })
    expect(officeStarterIcon("ppt", "PPT · 可编辑图表")).toEqual({ kind: "ppt", path: "slides.pptx" })
    expect(officeStarterIcon("knowledge", "PDF · 来源索引")).toEqual({ kind: "pdf", path: "document.pdf" })
    expect(officeStarterIcon("communication", "邮件 · 回复草稿")).toEqual({ kind: "mail", path: "message.eml" })
  })

  test("falls back to the scene deliverable when the detail has no format", () => {
    expect(officeStarterIcon("meeting", "决议 · 责任清单").kind).toBe("word")
    expect(officeStarterIcon("data", "财务 · 支出偏差").kind).toBe("excel")
    expect(officeStarterIcon("web", "销售 · 转化看板").kind).toBe("html")
    expect(officeStarterIcon("design", "行政 · 流程梳理").kind).toBe("image")
    expect(officeStarterIcon("knowledge", "战略 · 证据清单").kind).toBe("pdf")
    expect(officeStarterIcon("communication", "个人 · 进度同步").kind).toBe("mail")
    expect(officeStarterIcon("task", "项目 · 里程碑").kind).toBe("excel")
  })
})
