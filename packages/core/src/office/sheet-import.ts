import { parseCsv } from "./csv/table"
import { indexToColumn } from "./engine/contract"

// Only plain decimals with at most 15 significant digits survive an Excel round trip.
// Quoted fields, identifiers, dates and formula-looking strings stay literal.
function valueOfCell(value: string, raw: string) {
  if (raw.startsWith('"')) return value
  const text = value.trim()
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(text)) return value
  const digits = text.replace(/[-.]/g, "").replace(/^0+/, "")
  if (digits.length > 15) return value
  const number = Number(text)
  return digits && Math.abs(number) < 2.2250738585072014e-308 ? value : number
}

export function sheetImport(body: string) {
  const source = body.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
  const tab = source.replace(/"(?:[^"]|"")*"/g, "").includes("\t")
  const table = parseCsv(source, tab ? "\t" : ",")
  const columns = table.rows[0]?.length ?? 0
  let width = 0
  let problem = ""
  if (table.rows.length > 1048575) problem = "数据和文件标题合计不能超过 1048576 行"
  const rows = table.rows.map((row, index) => {
    // Existing callers also supply tab-separated headers with comma-separated records.
    const single = row[0]
    const alternate =
      tab && row.length === 1 && single && !single.raw.startsWith('"') && single.raw.includes(",")
        ? parseCsv(single.raw, ",").rows[0]
        : undefined
    const fields = alternate?.length === columns ? alternate : row
    width = Math.max(width, fields.length)
    if (width > 16384) problem = "电子表格不能超过 16384 列"
    return fields.map((cell, col) => {
      const ref = () => indexToColumn(col) + (index + 2)
      if (!problem && cell.raw.startsWith('"') && !/^"(?:[^"]|"")*"$/.test(cell.raw))
        problem = ref() + " 的双引号未正确闭合，请检查粘贴内容"
      if (!problem && cell.value.length > 32767) problem = ref() + " 超过单元格 32767 字符限制"
      return { text: cell.value, value: valueOfCell(cell.value, cell.raw) }
    })
  })
  return { rows, width, problem, delimiter: table.delimiter }
}

/** Quote text explicitly so the create endpoint preserves per-column overrides. */
export function sheetImportBody(rows: ReturnType<typeof sheetImport>["rows"], textColumns: readonly number[]) {
  const forced = new Set(textColumns)
  return rows
    .map((row) =>
      row
        .map((cell, col) =>
          typeof cell.value === "number" && !forced.has(col) ? cell.text : '"' + cell.text.replaceAll('"', '""') + '"',
        )
        .join(","),
    )
    .join("\n")
}
