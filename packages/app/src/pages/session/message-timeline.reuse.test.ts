import { expect, test } from "bun:test"
import { reuseKeyedRows } from "./message-timeline.reuse"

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
  const shortened = reconcile(before, [{ ...before[0]! }])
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
  const updated = reconcile(before, [{ ...before[0]! }, edit])
  expect(updated[0]).toBe(before[0])
  expect(updated[1]).toBe(edit)
  const reordered = reconcile(before, [{ ...before[1]! }, { ...before[0]! }])
  expect(reordered[0]).toBe(before[1])
  expect(reordered[1]).toBe(before[0])
})
