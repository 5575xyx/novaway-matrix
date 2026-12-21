import { describe, expect, test } from "bun:test"
import { newLineIndexes as diffLines, prepareReveal } from "./typing-additions"

const newLineIndexes = (a: string, b: string) => diffLines(a.split("\n"), b.split("\n"))
const prepare = (text: string, added: number[]) => prepareReveal(text, text.split("\n"), new Set(added))

const previous = "a\nb\nc"
const next = "a\nB\nc\nd"

describe("newLineIndexes", () => {
  test("只把新写/改写的行算进来", () => {
    // 第二行被改写、末尾多一行：新文件里的 1 和 3 是新写的。
    expect(newLineIndexes(previous, next)).toEqual([1, 3])
  })

  test("没有变化时为空", () => {
    expect(newLineIndexes(next, next)).toEqual([])
  })

  test("纯追加", () => {
    expect(newLineIndexes("a", "a\nb")).toEqual([1])
  })

  test("纯删除不产生新增行", () => {
    expect(newLineIndexes("a\nb\nc", "a\nc")).toEqual([])
  })
})

describe("prepareReveal", () => {
  const after = "a\nB\nc\nd"

  const plan = prepare(after, [1, 3])
  test("未改动行始终完整，新增行在预算内逐字出现", () => {
    // 预算 0：新增行还没开始，以空行占位（不删行，版面才不会跳）。
    expect(plan.frame(0)).toBe("a\n\nc\n")
    // 预算 1：第二行的 "B" 打完，末尾的新增行还是空行。
    expect(plan.frame(1)).toBe("a\nB\nc\n")
    // 预算 2：全部打完。
    expect(plan.frame(2)).toBe("a\nB\nc\nd")
  })

  test("没有新增行时原样返回", () => {
    expect(prepare(after, []).frame(0)).toBe(after)
  })

  test("总预算等于新增字符数", () => {
    expect(plan.total).toBe(2)
  })
})

test("连续写入合并后的行号可以乱序，空行与未修改行保持原位", () => {
  const text = "ab\n\nkeep\r\ncde\n"
  const plan = prepare(text, [3, 1, 0, 99])
  expect(plan.total).toBe(5)
  expect(plan.frame(3)).toBe("ab\n\nkeep\r\nc\n")
  expect(plan.frame(0)).toBe("\n\nkeep\r\n\n")
  expect(plan.frame(5)).toBe(text)
})

test("超过行编辑预算时退出动画", () => {
  expect(diffLines(["old"], Array(300).fill("new"))).toBeUndefined()
})
