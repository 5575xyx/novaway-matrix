import { beforeEach, describe, expect, test } from "bun:test"
import {
  clearDraft,
  createDraftScope,
  draftOf,
  flushDrafts,
  forgetEditorMemory,
  persistedDraftOf,
  persistedDrafts,
  rememberDraft,
  rememberScroll,
  rememberView,
  rememberViewMode,
  rememberZoom,
  resetEditorMemory,
  scrollOf,
  setDraftScope,
  viewModeOf,
  viewOf,
  zoomOf,
} from "./editor-memory"

/** 一个够用的 localStorage 替身（bun test 里默认没有）。 */
function fakeStorage() {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    clear: () => data.clear(),
    raw: data,
  }
}

const store = fakeStorage()
Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true })

beforeEach(() => {
  setDraftScope("/work/a")
  resetEditorMemory()
})

describe("编辑器记忆", () => {
  test("草稿按路径存取，取不到就是 undefined", () => {
    expect(draftOf("a.ts")).toBeUndefined()
    rememberDraft("a.ts", "半截代码")
    expect(draftOf("a.ts")).toBe("半截代码")
    expect(draftOf("b.ts")).toBeUndefined()
  })

  test("写盘成功后才清草稿；保存期间又敲的字不会被清掉", () => {
    rememberDraft("a.ts", "第一版")
    clearDraft("a.ts", "第一版")
    expect(draftOf("a.ts")).toBeUndefined()

    rememberDraft("a.ts", "第二版")
    // 保存的是旧快照：里面的草稿已经更新，不能删。
    clearDraft("a.ts", "第一版")
    expect(draftOf("a.ts")).toBe("第二版")

    clearDraft("a.ts")
    expect(draftOf("a.ts")).toBeUndefined()
  })

  test("光标 / 选区 / 滚动位置原样返回", () => {
    rememberView("a.ts", { selectionStart: 12, selectionEnd: 18, scrollTop: 240, scrollLeft: 40 })
    expect(viewOf("a.ts")).toEqual({ selectionStart: 12, selectionEnd: 18, scrollTop: 240, scrollLeft: 40 })
    expect(viewOf("b.ts")).toBeUndefined()
  })

  test("滚动位置单独记一份（富文本设计视图没有光标）", () => {
    rememberScroll("a.html", 320, 12)
    expect(scrollOf("a.html")).toEqual({ top: 320, left: 12 })
    expect(scrollOf("b.html")).toBeUndefined()
  })

  test("文件删除后三条记忆都清掉", () => {
    rememberDraft("a.ts", "x")
    rememberView("a.ts", { selectionStart: 0, selectionEnd: 0, scrollTop: 0, scrollLeft: 0 })
    rememberScroll("a.ts", 100)
    forgetEditorMemory("a.ts")
    expect(draftOf("a.ts")).toBeUndefined()
    expect(viewOf("a.ts")).toBeUndefined()
    expect(scrollOf("a.ts")).toBeUndefined()
  })

  test("容量按 LRU 收口，不会无限增长", () => {
    for (let index = 0; index < 60; index++) rememberDraft("f" + index, String(index))
    // 最老的那批被挤掉，最近的一定还在。
    expect(draftOf("f0")).toBeUndefined()
    expect(draftOf("f59")).toBe("59")
    expect(draftOf("f30")).toBe("30")
  })

  test("读一次会刷新热度，正在用的文件不会被挤掉", () => {
    for (let index = 0; index < 39; index++) rememberDraft("f" + index, String(index))
    // f0 被读一次 → 变成最新。
    expect(draftOf("f0")).toBe("0")
    for (let index = 40; index < 60; index++) rememberDraft("f" + index, String(index))
    expect(draftOf("f0")).toBe("0")
    expect(draftOf("f1")).toBeUndefined()
  })

  test("草稿会落盘，重启后还能恢复", () => {
    rememberDraft("a.ts", "没来得及保存的半截代码")
    flushDrafts()
    // 模拟重启：内存清空，落盘那份还在。
    resetEditorMemory(true)
    expect(draftOf("a.ts")).toBeUndefined()
    expect(persistedDraftOf("a.ts")).toBe("没来得及保存的半截代码")
    expect(persistedDrafts()).toContain("a.ts")
  })

  test("写盘成功后落盘草稿一起清掉", () => {
    rememberDraft("a.ts", "旧内容")
    flushDrafts()
    clearDraft("a.ts")
    resetEditorMemory(true)
    expect(persistedDraftOf("a.ts")).toBeUndefined()
    expect(persistedDrafts()).toEqual([])
  })

  test("不同工作区的同名文件不串草稿", () => {
    rememberDraft("src/a.ts", "工作区 A")
    flushDrafts()
    setDraftScope("/work/b")
    expect(persistedDraftOf("src/a.ts")).toBeUndefined()
    expect(persistedDrafts()).toEqual([])
    rememberDraft("src/a.ts", "工作区 B")
    flushDrafts()
    setDraftScope("/work/a")
    expect(persistedDraftOf("src/a.ts")).toBe("工作区 A")
  })

  test("超过 1 MB 的草稿不落盘（localStorage 塞不下）", () => {
    rememberDraft("big.ts", "x".repeat(1_000_001))
    flushDrafts()
    resetEditorMemory(true)
    expect(persistedDraftOf("big.ts")).toBeUndefined()
  })
})

describe("视图状态记忆", () => {
  test("每个文件记住自己的视图模式", () => {
    rememberViewMode("/work/a/notes.md", "source")
    rememberViewMode("/work/a/data.csv", "text")
    expect(viewModeOf("/work/a/notes.md")).toBe("source")
    expect(viewModeOf("/work/a/data.csv")).toBe("text")
    expect(viewModeOf("/work/a/other.md")).toBeUndefined()
  })

  test("缩放只接受正数", () => {
    rememberZoom("/work/a/deck.pptx", 1.5)
    expect(zoomOf("/work/a/deck.pptx")).toBe(1.5)
    rememberZoom("/work/a/deck.pptx", 0)
    rememberZoom("/work/a/deck.pptx", Number.NaN)
    expect(zoomOf("/work/a/deck.pptx")).toBe(1.5)
  })

  test("忘记一个文件时视图和缩放一起清掉", () => {
    rememberViewMode("/work/a/deck.pptx", "source")
    rememberZoom("/work/a/deck.pptx", 2)
    forgetEditorMemory("/work/a/deck.pptx")
    expect(viewModeOf("/work/a/deck.pptx")).toBeUndefined()
    expect(zoomOf("/work/a/deck.pptx")).toBeUndefined()
  })
})

test("concurrent editors and late save callbacks stay bound to their original workspace", () => {
  const a = createDraftScope("/work/a/")
  const b = createDraftScope("/work/b")
  const path = "notes.md"
  a.remember(path, "first")
  expect(b.read(path)).toBeUndefined()
  b.remember(path, "second")
  setDraftScope("/unrelated")
  flushDrafts()
  expect(a.persisted(path)).toBe("first")
  expect(b.persisted(path)).toBe("second")
  expect(a.key(path)).not.toBe(b.key(path))
  a.clear(path, "first")
  expect(a.persisted(path)).toBeUndefined()
  expect(b.read(path)).toBe("second")
  expect(b.persisted(path)).toBe("second")
})

test("eviction before the debounce flush persists the last edit instead of deleting it", () => {
  const editor = createDraftScope("/work/a")
  editor.remember("first", "old")
  flushDrafts()
  editor.remember("first", "new")
  for (let i = 0; i < 50; i++) editor.remember(String(i), String(i))
  flushDrafts()
  expect(editor.read("first")).toBeUndefined()
  editor.clear("first", "old")
  expect(editor.persisted("first")).toBe("new")
  editor.clear("first", "new")
  expect(editor.persisted("first")).toBeUndefined()
})

test("tab changes preserve the original baseline, but recovery never stores a second copy of the file", () => {
  const editor = createDraftScope("/work/a")
  editor.remember("a", "edited", "original")
  flushDrafts()
  expect(createDraftScope("/work/a").baseline("a")).toBe("original")
  expect([...store.raw.values()]).toEqual(["edited"])
  resetEditorMemory(true)
  expect(editor.baseline("a")).toBeNull()
  expect(editor.persisted("a")).toBe("edited")
})

test("failed snapshots survive LRU pressure and veto restart until explicitly resolved", () => {
  const scope = createDraftScope("/work/a")
  const canLeave = (name: string) => window.dispatchEvent(new Event(name, { cancelable: true }))
  scope.remember("important", "x".repeat(1_000_001), "original")
  expect(canLeave("novaway:check-office-dirty")).toBe(false)
  for (let i = 0; i < 45; i++) scope.remember(String(i), "small")
  expect(canLeave("beforeunload")).toBe(false)
  expect(scope.baseline("important")).toBe("original")
  expect(scope.read("important")?.length).toBe(1_000_001)
  scope.clear("important", "stale")
  expect(canLeave("novaway:check-office-dirty")).toBe(false)
  scope.clear("important")
  expect(canLeave("beforeunload")).toBe(true)
  expect(canLeave("novaway:check-office-dirty")).toBe(true)
})

test("a final synchronous snapshot does not show an unnecessary quit warning", () => {
  rememberDraft("final", "last edit")
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true)
  expect(persistedDraftOf("final")).toBe("last edit")
})

test("late save and discard preserve another window's newer local backup", () => {
  const editor = createDraftScope("/shared")
  for (const path of ["save", "discard"]) {
    editor.remember(path, "mine")
    flushDrafts()
    store.setItem(editor.key(path), "other window")
    editor.clear(path, path === "save" ? "mine" : undefined)
    expect(editor.read(path)).toBeUndefined()
    expect(editor.persisted(path)).toBe("other window")
  }
})

test("save before debounce removes the previous owned snapshot, including restored empty text", () => {
  const editor = createDraftScope("/shared")
  editor.remember("a", "")
  flushDrafts()
  resetEditorMemory(true)
  editor.restore("a", editor.persisted("a")!, "local")
  editor.remember("a", "first edit")
  editor.remember("a", "saved")
  editor.clear("a", "saved")
  flushDrafts()
  expect(editor.persisted("a")).toBeUndefined()
})
