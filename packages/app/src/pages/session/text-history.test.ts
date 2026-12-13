import { beforeEach, describe, expect, test } from "bun:test"
import {
  canRedoText,
  canUndoText,
  forgetTextHistory,
  redoText,
  recordTextChange,
  resetTextHistory,
  undoText,
} from "./text-history"

const snap = (text: string, anchor = 0, head = anchor) => ({ text, anchor, head })

beforeEach(() => resetTextHistory())

describe("文本撤销历史", () => {
  test("连续输入合并成一步，撤销回到这段输入之前", () => {
    const path = "/a.md"
    recordTextChange(path, snap("a", 1), snap("ab", 2), "typing", 1000)
    recordTextChange(path, snap("ab", 2), snap("abc", 3), "typing", 1100)
    recordTextChange(path, snap("abc", 3), snap("abcd", 4), "typing", 1200)
    expect(canUndoText(path)).toBe(true)
    expect(undoText(path, snap("abcd", 4))).toEqual(snap("a", 1))
    expect(canUndoText(path)).toBe(false)
  })

  test("停顿超过窗口就是新的一步", () => {
    const path = "/b.md"
    recordTextChange(path, snap("a", 1), snap("ab", 2), "typing", 1000)
    recordTextChange(path, snap("ab", 2), snap("abc", 3), "typing", 5000)
    expect(undoText(path, snap("abc", 3))).toEqual(snap("ab", 2))
    expect(undoText(path, snap("ab", 2))).toEqual(snap("a", 1))
  })

  test("撤销后可以重做，新的输入清空重做栈", () => {
    const path = "/c.md"
    recordTextChange(path, snap("a"), snap("b"), "command", 1)
    const undone = undoText(path, snap("b"))!
    expect(undone).toEqual(snap("a"))
    expect(canRedoText(path)).toBe(true)
    expect(redoText(path, snap("a"))).toEqual(snap("b"))
    expect(canRedoText(path)).toBe(false)

    undoText(path, snap("b"))
    recordTextChange(path, snap("a"), snap("c"), "command", 2)
    expect(canRedoText(path)).toBe(false)
  })

  test("不同文件的历史互不串线，忘记时单独清掉", () => {
    recordTextChange("/x.md", snap(""), snap("x"), "command", 1)
    recordTextChange("/y.md", snap(""), snap("y"), "command", 1)
    forgetTextHistory("/x.md")
    expect(canUndoText("/x.md")).toBe(false)
    expect(canUndoText("/y.md")).toBe(true)
  })

  test("没有变化的一步不记", () => {
    recordTextChange("/z.md", snap("a"), snap("a"), "typing", 1)
    expect(canUndoText("/z.md")).toBe(false)
  })
})

test("moving the caret or branching after undo starts a new typing group", () => {
  recordTextChange("a", snap("a", 1), snap("ab", 2), "typing", 100)
  recordTextChange("a", snap("ab", 0), snap("xab", 1), "typing", 120)
  expect(undoText("a", snap("xab", 1))).toEqual(snap("ab", 0))
  recordTextChange("a", snap("ab", 2), snap("abc", 3), "typing", 150)
  expect(canRedoText("a")).toBe(false)
  expect(undoText("a", snap("abc", 3))).toEqual(snap("ab", 2))
  expect(undoText("a", snap("ab", 2))).toEqual(snap("a", 1))
})

test("unused paths and empty undo attempts do not displace recently edited files", () => {
  for (let i = 0; i < 40; i++) recordTextChange(String(i), snap("a"), snap("b"))
  undoText("0", snap("b"))
  for (let i = 0; i < 100; i++) undoText(`missing${i}`, snap(""))
  expect(canUndoText("1")).toBe(true)
  recordTextChange("new", snap("before"), snap("after"))
  expect(canUndoText("1")).toBe(false)
  expect(redoText("0", snap("a"))).toEqual(snap("b"))
})

test("large snapshots share a budget across undo and redo and keep the nearest step", () => {
  const big = snap("x".repeat(7 * 1024 * 1024))
  const next = snap("y".repeat(7 * 1024 * 1024))
  recordTextChange("a", big, next)
  recordTextChange("a", next, snap("small"))
  expect(undoText("a", snap("small"))?.text === next.text).toBe(true)
  expect(canUndoText("a")).toBe(false)
  expect(redoText("a", next)).toEqual(snap("small"))
  for (const key of ["b", "c", "d", "e"]) recordTextChange(key, big, snap("small"))
  expect(canUndoText("a")).toBe(false)
  expect(canUndoText("b")).toBe(true)
  expect(canUndoText("e")).toBe(true)
})

test("the most recent 200 commands survive repeated undo and redo", () => {
  for (let i = 0; i < 300; i++) recordTextChange("a", snap(String(i)), snap(String(i + 1)))
  for (let i = 300; i > 100; i--) expect(undoText("a", snap(String(i)))?.text).toBe(String(i - 1))
  expect(canUndoText("a")).toBe(false)
  for (let i = 100; i < 300; i++) expect(redoText("a", snap(String(i)))?.text).toBe(String(i + 1))
  expect(canRedoText("a")).toBe(false)
})
