import { expect, test } from "bun:test"
import { createRoot, createMemo, createSignal } from "solid-js"
import { isServer } from "solid-js/web"
import { createRowIndex, findTimelinePart, reuseKeyedRows } from "./message-timeline.reuse"

type Row = { id: string; text: string }
const reconcile = (before: Row[], next: Row[]) =>
  reuseKeyedRows(
    before,
    next,
    (row) => row.id,
    (a, b) => a.text === b.text,
  )

test("reuses the list only when every row and the length are unchanged", () => {
  const before = [
    { id: "a", text: "a" },
    { id: "b", text: "b" },
  ]
  expect(
    reconcile(
      before,
      before.map((row) => ({ ...row })),
    ),
  ).toBe(before)
  const shortened = reconcile(before, [{ ...before[0] }])
  expect(shortened).toHaveLength(1)
  expect(shortened[0]).toBe(before[0])
  expect(reconcile(before, [])).toEqual([])
  expect(before).toHaveLength(2)
})

test("preserves unchanged rows by key but retains changed content at the same position", () => {
  const before = [
    { id: "a", text: "a" },
    { id: "b", text: "b" },
  ]
  const edit = { id: "b", text: "new text" }
  const updated = reconcile(before, [{ ...before[0] }, edit])
  expect(updated[0]).toBe(before[0])
  expect(updated[1]).toBe(edit)
  const reordered = reconcile(before, [{ ...before[1] }, { ...before[0] }])
  expect(reordered[0]).toBe(before[1])
  expect(reordered[1]).toBe(before[0])
})

test("streaming updates to a 10k-row history reuse the index and only key the changed row", () => {
  let calls = 0
  const index = createRowIndex((row: Row) => {
    calls++
    return row.id
  })
  const rows = Array.from({ length: 10000 }, (_, i) => ({ id: String(i), text: "old" }))
  const first = index(rows)
  const next = rows.slice()
  next[9998] = { id: "9998", text: "streaming" }
  calls = 0
  const refreshed = index(next)
  expect(refreshed).toBe(first)
  expect(calls).toBe(1)
  expect(next[refreshed.positions.get("9998")!]?.text).toBe("streaming")
  const appended = index([...next, { id: "new", text: "next" }])
  expect(appended.positions.get("new")).toBe(10000)
  expect(first.keys.length).toBe(10000)
  expect(first.positions.has("new")).toBe(false)
})

test("history pagination, removal, reordering and duplicate keys preserve Map lookup semantics", () => {
  const index = createRowIndex((row: Row) => row.id)
  for (const ids of ["abc", "zabc", "zbc", "cbz", "cbc", "cba", "", "d"]) {
    const rows = Array.from(ids).map((id, i) => ({ id, text: String(i) }))
    const result = index(rows)
    expect(result.keys).toEqual([...new Set(ids)])
    for (const key of result.keys) expect(result.positions.get(key)).toBe(ids.lastIndexOf(key))
  }
})

test("insertion before a shared footer avoids rekeying historical rows", () => {
  const rows = Array.from({ length: 5000 }, (_, i) => ({ id: String(i), text: "same" }))
  const next = [...rows.slice(0, -1), { id: "new", text: "reply" }, rows.at(-1)!]
  let calls = 0
  const result = reuseKeyedRows(
    rows,
    next,
    (row) => {
      calls++
      return row.id
    },
    (a, b) => a.text === b.text,
  )
  expect(result.at(-1)).toBe(rows.at(-1))
  expect(result.at(-2)?.id).toBe("new")
  expect(calls).toBeLessThan(5)
})

test("large tool groups use ordered lookup while legacy unsorted parts still resolve", () => {
  let reads = 0
  const parts = Array.from({ length: 4096 }, (_, i) => ({
    get id() {
      reads++
      return String(i).padStart(4, "0")
    },
  }))
  expect(findTimelinePart(parts, "4095")).toBe(parts.at(-1))
  expect(reads).toBeLessThan(16)
  parts.reverse()
  expect(findTimelinePart(parts, "4095")).toBe(parts[0])
  expect(findTimelinePart(parts, "missing")).toBeUndefined()
  expect(findTimelinePart([], "missing")).toBeUndefined()
})

test.skipIf(isServer)("a stable virtualizer index still publishes streaming text and tracks later removals", () => {
  createRoot((dispose) => {
    const [rows, setRows] = createSignal([
      { id: "a", text: "first" },
      { id: "b", text: "old" },
    ])
    const build = createRowIndex((row: Row) => row.id)
    const index = createMemo(() => build(rows()))
    let updates = 0
    const keys = createMemo(() => {
      updates++
      return index().keys
    })
    const selected = createMemo(() => {
      const position = index().positions.get("b")
      return position === undefined ? undefined : rows()[position]?.text
    })
    expect(selected()).toBe("old")
    setRows([rows()[0], { id: "b", text: "new" }])
    expect(selected()).toBe("new")
    expect(keys()).toEqual(["a", "b"])
    expect(updates).toBe(1)
    setRows([rows()[0]])
    expect(selected()).toBeUndefined()
    setRows([{ id: "b", text: "restored" }, rows()[0]])
    expect(selected()).toBe("restored")
    expect(keys()).toEqual(["b", "a"])
    dispose()
  })
})
