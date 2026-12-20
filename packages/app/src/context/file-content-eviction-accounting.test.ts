import { afterEach, describe, expect, test } from "bun:test"
import { createFileContentCache, getFileContentBytesTotal, getFileContentEntryCount } from "./file/content-cache"

const pinned = new Set<string>()
const evicted: string[] = []
const cache = createFileContentCache(
  (path) => pinned.has(path),
  (path) => evicted.push(path),
)

describe("file content eviction accounting", () => {
  afterEach(() => {
    cache.clear()
    pinned.clear()
    evicted.length = 0
  })

  test("same paths in different panes share the budget but evict only their owner", () => {
    const other = createFileContentCache(
      () => false,
      (file) => evicted.push("other/" + file),
    )
    try {
      pinned.add("notes.md")
      cache.touch("notes.md", 12 * 1024 * 1024)
      other.touch("notes.md", 12 * 1024 * 1024)
      other.trim("notes.md")
      expect(getFileContentEntryCount()).toBe(2)
      cache.trim()
      expect(evicted).toEqual(["other/notes.md"])
      expect(getFileContentBytesTotal()).toBe(12 * 1024 * 1024)
      other.clear()
      expect(getFileContentEntryCount()).toBe(1)
    } finally {
      other.clear()
    }
  })

  test("repeated pane teardown preserves existing entries and bounds tracked files", () => {
    const retained = new Set<string>()
    const main = createFileContentCache(
      () => false,
      (path) => retained.delete(path),
    )
    try {
      for (let i = 0; i < 2000; i++) {
        const file = String(i)
        main.touch(file, 1024 * 1024)
        retained.add(file)
        main.trim(file)
        const side = createFileContentCache(
          () => false,
          () => {},
        )
        side.touch(file, 1)
        side.clear()
      }
      expect(retained.size).toBe(20)
      expect(getFileContentEntryCount()).toBe(20)
      expect(getFileContentBytesTotal()).toBe(20 * 1024 * 1024)
    } finally {
      main.clear()
    }
  })

  test("updates byte totals incrementally for set, overwrite, remove, and reset", () => {
    cache.touch("a", 10)
    cache.touch("b", 15)
    expect(getFileContentBytesTotal()).toBe(25)
    expect(getFileContentEntryCount()).toBe(2)

    cache.touch("a", 5)
    expect(getFileContentBytesTotal()).toBe(20)
    expect(getFileContentEntryCount()).toBe(2)

    cache.touch("a")
    expect(getFileContentBytesTotal()).toBe(20)

    cache.remove("b")
    expect(getFileContentBytesTotal()).toBe(5)
    expect(getFileContentEntryCount()).toBe(1)

    cache.clear()
    expect(getFileContentBytesTotal()).toBe(0)
    expect(getFileContentEntryCount()).toBe(0)
  })

  test("evicts by entry cap using LRU order", () => {
    for (const i of Array.from({ length: 41 }, (_, n) => n)) {
      cache.touch(`f-${i}`, 1)
    }

    cache.trim()

    expect(evicted).toEqual(["f-0"])
    expect(getFileContentEntryCount()).toBe(40)
    expect(getFileContentBytesTotal()).toBe(40)
  })

  test("unloaded tabs cannot mask closed content over the byte cap", () => {
    cache.touch("open", 16 * 1024 * 1024)
    cache.touch("closed", 8 * 1024 * 1024)
    pinned.add("open").add("pending")
    cache.trim()
    expect(evicted).toEqual(["closed"])
    expect(getFileContentBytesTotal()).toBe(16 * 1024 * 1024)
  })

  test("evicts by byte cap while preserving protected entries", () => {
    const chunk = 8 * 1024 * 1024
    cache.touch("a", chunk)
    cache.touch("b", chunk)
    cache.touch("c", chunk)

    pinned.add("a")
    cache.trim()

    expect(evicted).toEqual(["b"])
    expect(getFileContentEntryCount()).toBe(2)
    expect(getFileContentBytesTotal()).toBe(chunk * 2)
  })
})
