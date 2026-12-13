import { createMemo } from "solid-js"
import { createStore, produce, unwrap } from "solid-js/store"
import type { OfficeSpreadsheetCell } from "./office-spreadsheet"

const pageRows = 50
const pageColumns = 16
type Row = OfficeSpreadsheetCell[]
const width = (rows: Row[]) => rows.reduce((max, row) => Math.max(max, row.length), 1)

export function createOfficeGrid(initial: Row[]) {
  const [state, set] = createStore({ rows: initial, width: width(initial), row: 0, column: 0, revision: 0 })
  const page = (count: () => number, axis: "row" | "column", size: number) => {
    const start = () => state[axis] * size
    const end = () => Math.min(start() + size, count())
    const indices = createMemo(() => Array.from({ length: end() - start() }, (_, i) => start() + i))
    return {
      indices,
      start,
      end,
      count,
      jump(position: number) {
        if (!Number.isInteger(position) || position < 1 || position > count()) return
        set(axis, Math.floor((position - 1) / size))
      },
      previous: () => set(axis, (value) => Math.max(0, value - 1)),
      next: () => {
        if (end() < count()) set(axis, (value) => value + 1)
      },
    }
  }
  const rows = page(() => state.rows.length, "row", pageRows)
  const columns = page(() => state.width, "column", pageColumns)
  return {
    state,
    rows,
    columns,
    snapshot: () => unwrap(state.rows).map((row) => row.slice()),
    edit(index: number, column: number, value: string) {
      set(
        produce((draft) => {
          const row = draft.rows[index]!
          while (row.length < column) row.push("")
          row[column] = value
          draft.revision++
        }),
      )
    },
    replace(data: Row[]) {
      set({ rows: data, width: width(data), row: 0, column: 0, revision: state.revision + 1 })
    },
    add() {
      set(
        produce((draft) => {
          draft.row = Math.floor(draft.rows.length / pageRows)
          draft.rows.push(Array.from({ length: draft.width }, () => ""))
          draft.revision++
        }),
      )
    },
    remove(index: number) {
      set(
        produce((draft) => {
          draft.rows.splice(index, 1)
          if (draft.row && draft.row * pageRows >= draft.rows.length) draft.row--
          draft.revision++
        }),
      )
    },
  }
}
