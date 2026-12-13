import { describe, expect, test } from "bun:test"
import JSZip from "jszip"
import { csvFromRows, parseCsvRows, parseOfficeMarkdownTable, spreadsheetColumnName, xlsxFromRows } from "./office-spreadsheet"

describe("office spreadsheet helpers", () => {
  test("parses the first markdown table and drops its divider row", () => {
    expect(parseOfficeMarkdownTable("# Report\n\n| Name | Count |\n| --- | ---: |\n| A | 2 |\n")).toEqual([
      ["Name", "Count"],
      ["A", "2"],
    ])
  })

  test("preserves escaped pipe characters inside Markdown table cells", () => {
    expect(parseOfficeMarkdownTable("| Name | Note |\n| --- | --- |\n| A\\|B | keeps \\| inside |" )).toEqual([
      ["Name", "Note"],
      ["A|B", "keeps | inside"],
    ])
  })

  test("parses quoted CSV values, escaped quotes, and multiline cells", () => {
    expect(parseCsvRows('Name,Note\r\nA,"line 1\r\nline 2 and ""quoted"""')).toEqual([
      ["Name", "Note"],
      ["A", 'line 1\r\nline 2 and "quoted"'],
    ])
  })

  test("rejects incomplete or malformed CSV quotes instead of importing corrupted cells", () => {
    expect(parseCsvRows('Name,Note\nA,"unfinished')).toBeUndefined()
    expect(parseCsvRows('Name,No"te')).toBeUndefined()
    expect(parseCsvRows(" ")).toEqual([])
  })

  test("labels columns beyond Z using spreadsheet references", () => {
    expect(
      [spreadsheetColumnName(0), spreadsheetColumnName(25), spreadsheetColumnName(26), spreadsheetColumnName(27), spreadsheetColumnName(701)],
    ).toEqual([
      "A",
      "Z",
      "AA",
      "AB",
      "ZZ",
    ])
  })

  test("escapes CSV values with commas and quotes", () => {
    expect(
      csvFromRows([
        ["产品", "收入"],
        ['"AI" 助手', "1,200"],
      ]),
    ).toBe('产品,收入\r\n"""AI"" 助手","1,200"')
  })

  test("builds a valid xlsx package with worksheet content", async () => {
    const bytes = await xlsxFromRows([
      ["产品", "收入"],
      ["AI", 1200],
    ])
    const zip = await JSZip.loadAsync(bytes)
    expect(zip.file("xl/workbook.xml")).toBeDefined()
    const sheet = await zip.file("xl/worksheets/sheet1.xml")?.async("string")
    expect(sheet).toContain("<worksheet")
    expect(sheet).toContain("AI")
  })
})
