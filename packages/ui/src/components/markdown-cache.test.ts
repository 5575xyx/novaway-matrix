import { expect, test } from "bun:test"
import { createMarkdownCache } from "./markdown-cache"

test("highlighted HTML is evicted by size, preserving recently used entries", () => {
  const cache = createMarkdownCache(4, 6)
  cache.set("a", "1", "aa")
  cache.set("b", "1", "bbbb")
  expect(cache.get("a", "1")).toBe("aa")
  cache.set("c", "1", "ccc")
  expect(cache.get("b", "1")).toBeUndefined()
  expect(cache.get("a", "1")).toBe("aa")
  cache.set("c", "2", "cccc")
  expect(cache.get("a", "1")).toBe("aa")
  expect(cache.get("c", "1")).toBeUndefined()
  expect(cache.get("c", "2")).toBe("cccc")
  cache.set("c", "3", "oversized")
  expect(cache.get("c", "3")).toBeUndefined()
  expect(cache.get("a", "1")).toBe("aa")
})

test("small entries still respect the count limit", () => {
  const cache = createMarkdownCache(1)
  cache.set("a", "1", "a")
  cache.set("b", "1", "b")
  expect(cache.get("a", "1")).toBeUndefined()
  expect(cache.get("b", "1")).toBe("b")
})
