import { describe, expect, test } from "bun:test"
import { createDocument } from "../../src/office/create"
import { readXlsxDocument, xlsxEngine } from "../../src/office/engine/xlsx"
import { sheetImport, sheetImportBody } from "../../src/office/sheet-import"

describe("Excel 粘贴与汇总", () => {
  test("CSV 处理带逗号的名称、跨行备注、双引号和大编号", async () => {
    const body =
      '\uFEFF名称,金额,编号,备注\r\n"上海,公司",125.50,00123,"已""签""\r\n收到"\r\n乙,-5,123456789012345678,=A3'
    const parsed = sheetImport(body)
    expect(parsed.problem).toBe("")
    expect(parsed.width).toBe(4)
    const encoded = sheetImportBody(parsed.rows, [])
    const book = await readXlsxDocument(createDocument("客户.xlsx", { body: encoded }).bytes)
    const cells = book.sheets[0]!.cells
    expect(Object.fromEntries(cells.map((cell) => [cell.ref, cell.value]))).toMatchObject({
      A3: "上海,公司",
      B3: 125.5,
      C3: "00123",
      D3: '已"签"\n收到',
      B4: -5,
      C4: "123456789012345678",
      D4: "=A3",
    })
    expect(cells.every((cell) => !cell.formula)).toBe(true)
  })

  test("制表符分列保留逗号和空列，按列强制文本时保留小数位", () => {
    const data = sheetImport("名称\t金额\t备注\t工号\n甲,乙,丙\t0.0000001\t\t120.00")
    const updated = sheetImport(sheetImportBody(data.rows, [3]))
    expect(updated.rows[1]?.map((cell) => cell.value)).toEqual(["甲,乙,丙", 0.0000001, "", "120.00"])
  })

  test("错误定位到实际单元格，避免将后续行合并进未闭合的引号", () => {
    const body = '名称,金额\n甲,"12\n乙,34'
    expect(sheetImport(body).problem).toContain("B3")
    expect(() => createDocument("损坏.xlsx", { body })).toThrow("B3")
  })

  test("保存重开后按数值汇总，忽略引用中的文本编号与空白，保留直接运算", async () => {
    const { bytes } = createDocument("月报.xlsx", { body: '金额\n120.50\n-10.25\n00123\n"100"\n\n0' })
    const state = await readXlsxDocument(bytes)
    const formulas = [
      "SUM(A2:A8)",
      "AVERAGE(A2:A8)",
      "COUNT(A2:A8)",
      "MAX(A2:A8)",
      "MIN(A2:A8)",
      "SUM(A5,A6,A7,A3)",
      "SUM(A3*2,A4)",
      "COUNTA(A2:A8)",
    ]
    const result = await xlsxEngine.apply(
      state,
      formulas.map((formula, col) => ({
        op: "setCellValue" as const,
        sheet: "Sheet1",
        ref: { row: 8, col },
        value: { formula },
      })),
      bytes,
    )
    if (!result.ok) throw new Error(result.error.message)
    const reopened = await readXlsxDocument(result.data.bytes)
    const cells = reopened.sheets[0]!.cells.filter((cell) => cell.formula)
    expect(cells.map((cell) => cell.formula)).toEqual(formulas)
    expect(cells.map((cell) => cell.value)).toEqual([110.25, 36.75, 3, 120.5, -10.25, 120.5, 230.75, 6])
  })
})
