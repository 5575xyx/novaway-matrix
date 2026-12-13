import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { isServer } from "solid-js/web"
import JSZip from "jszip"
import { createOfficeGrid } from "./office-data-grid"
import { csvFromRows, xlsxFromRows } from "./office-spreadsheet"

test("editing a missing cell preserves the row identity, gaps and prior export snapshot", async () => {
  const grid = createOfficeGrid([["A", "B", "C"], ["1"]])
  const before = grid.state.rows[1]
  grid.edit(1, 2, "first")
  const snapshot = grid.snapshot()
  grid.edit(1, 2, "second")
  expect(grid.state.rows[1]).toBe(before)
  expect(csvFromRows(snapshot)).toBe("A,B,C\r\n1,,first")
  expect(csvFromRows(grid.snapshot())).toBe("A,B,C\r\n1,,second")
  const file = await JSZip.loadAsync(await xlsxFromRows(snapshot))
  const xml = await file.file("xl/worksheets/sheet1.xml")?.async("string")
  expect(xml).toContain('r="C2"')
  expect(xml).toContain("first")
})

test.skipIf(isServer)("large sheets bound both dimensions and retain offscreen edits", () => {
  createRoot((dispose) => {
    const grid = createOfficeGrid(Array.from({ length: 10000 }, (_, i) => (i ? [String(i)] : Array(40).fill("title"))))
    expect(grid.rows.indices().length * grid.columns.indices().length).toBe(800)
    const initial = grid.rows.indices()
    grid.edit(1, 1, "before")
    expect(grid.rows.indices()).toBe(initial)
    grid.rows.next()
    grid.columns.next()
    expect(grid.rows.indices()[0]).toBe(50)
    expect(grid.columns.indices()[0]).toBe(16)
    grid.edit(50, 16, "after")
    const data = grid.snapshot()
    expect(data).toHaveLength(10000)
    expect(data[1]?.[1]).toBe("before")
    expect(data[50]?.[16]).toBe("after")
    grid.rows.jump(8792)
    expect(grid.rows.indices()).toContain(8791)
    grid.columns.jump(40)
    expect(grid.columns.indices().at(-1)).toBe(39)
    grid.columns.jump(41)
    expect(grid.columns.indices().at(-1)).toBe(39)
    grid.add()
    expect(grid.rows.indices()).toEqual([10000])
    grid.remove(10000)
    expect(grid.rows.indices().at(-1)).toBe(9999)
    grid.replace([["new"]])
    expect(grid.rows.indices()).toEqual([0])
    expect(grid.columns.indices()).toEqual([0])
    dispose()
  })
})
