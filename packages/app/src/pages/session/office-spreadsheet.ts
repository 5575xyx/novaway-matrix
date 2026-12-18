import JSZip from "jszip"

export type OfficeSpreadsheetCell = string | number

function xmlEscape(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

export function spreadsheetColumnName(index: number) {
  let value = ""
  let current = index + 1
  while (current > 0) {
    const remainder = (current - 1) % 26
    value = String.fromCharCode(65 + remainder) + value
    current = Math.floor((current - 1) / 26)
  }
  return value
}

function cellXml(row: number, column: number, value: OfficeSpreadsheetCell) {
  const ref = `${spreadsheetColumnName(column)}${row + 1}`
  if (typeof value === "number" && Number.isFinite(value)) {
    return `<c r="${ref}"><v>${value}</v></c>`
  }
  return `<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(String(value))}</t></is></c>`
}

export function parseOfficeMarkdownTable(body: string): OfficeSpreadsheetCell[][] {
  const lines = body.replace(/\r\n?/g, "\n").split("\n")
  const tables: string[][] = []
  let current: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.startsWith("|")) {
      current.push(trimmed)
      continue
    }
    if (current.length === 0) continue
    tables.push(current)
    current = []
  }
  if (current.length > 0) tables.push(current)
  const parsed = tables
    .map((table) => table.filter((line) => !/^\|[\s:\-|]+\|?$/.test(line)))
    .map((table) => table.map(parseMarkdownTableRow))
  return parsed.find((table) => table.length > 0) ?? [["", "", ""]]
}

function parseMarkdownTableRow(line: string) {
  const source = line.replace(/^\|/, "").replace(/\|$/, "")
  const cells: string[] = []
  let cell = ""
  for (const character of source) {
    if (character !== "|") {
      cell += character
      continue
    }
    const escaped = (cell.match(/\\+$/)?.[0].length ?? 0) % 2 === 1
    if (escaped) {
      cell = cell.slice(0, -1) + character
      continue
    }
    cells.push(cell.trim())
    cell = ""
  }
  cells.push(cell.trim())
  return cells
}

export function parseCsvRows(input: string): string[][] | undefined {
  const result: string[][] = []
  let row: string[] = []
  let cell = ""
  let quoted = false
  let closedQuote = false
  const pushRow = () => {
    row.push(cell)
    if (row.some((value) => value.trim().length > 0)) result.push(row)
    row = []
    cell = ""
    closedQuote = false
  }

  for (let index = 0; index < input.length; index++) {
    const character = input[index]
    if (quoted) {
      if (character !== '"') {
        cell += character
        continue
      }
      if (input[index + 1] === '"') {
        cell += '"'
        index++
        continue
      }
      quoted = false
      closedQuote = true
      continue
    }
    if (character === '"') {
      if (cell.length > 0 || closedQuote) return
      quoted = true
      continue
    }
    if (
      closedQuote &&
      character !== "," &&
      character !== "\n" &&
      character !== "\r" &&
      character !== " " &&
      character !== "\t"
    )
      return
    if (character === ",") {
      row.push(cell)
      cell = ""
      closedQuote = false
      continue
    }
    if (character === "\n" || character === "\r") {
      if (character === "\r" && input[index + 1] === "\n") index++
      pushRow()
      continue
    }
    if (!closedQuote) cell += character
  }

  if (quoted) return
  row.push(cell)
  if (row.some((value) => value.trim().length > 0)) result.push(row)
  return result
}

export function csvFromRows(rows: OfficeSpreadsheetCell[][]) {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const text = String(cell)
          return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
        })
        .join(","),
    )
    .join("\r\n")
}

export async function xlsxFromRows(rows: OfficeSpreadsheetCell[][]) {
  const zip = new JSZip()
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="数据" sheetId="1" r:id="rId1"/></sheets>
</workbook>`
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetData>${rows
    .map(
      (row, rowIndex) =>
        `<row r="${rowIndex + 1}">${row.map((cell, colIndex) => cellXml(rowIndex, colIndex, cell)).join("")}</row>`,
    )
    .join("")}</sheetData>
</worksheet>`

  zip.file("[Content_Types].xml", contentTypes)
  zip.file("_rels/.rels", rels)
  zip.file("xl/workbook.xml", workbook)
  zip.file("xl/_rels/workbook.xml.rels", workbookRels)
  zip.file("xl/worksheets/sheet1.xml", sheetXml)
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }))
}
