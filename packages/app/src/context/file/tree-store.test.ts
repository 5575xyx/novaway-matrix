import { expect, test } from "bun:test"
import type { FileNode } from "@novaway/sdk/v2"
import { createFileTreeStore } from "./tree-store"

function node(path: string, type: FileNode["type"] = "directory"): FileNode {
  return { path, type, name: path.split("/").at(-1)!, absolute: "/repo/" + path, ignored: false }
}

test("removing a subtree aborts stale loads and keeps similarly named siblings", async () => {
  const pending = Promise.withResolvers<FileNode[]>()
  let removed = false
  let signal: AbortSignal | undefined
  const tree = createFileTreeStore({
    scope: () => "/repo",
    normalizeDir: (dir) => dir,
    list: async (dir, request) => {
      if (dir === "src") return removed ? [node("src/ab")] : [node("src/a"), node("src/ab")]
      if (dir === "src/a/sub") {
        signal = request
        return pending.promise
      }
      return [node(dir + "/sub")]
    },
    onError: (message) => {
      throw new Error(message)
    },
  })
  await tree.listDir("src")
  await tree.listDir("src/a")
  await tree.listDir("src/ab")
  const late = tree.listDir("src/a/sub")
  removed = true
  await tree.listDir("src", { force: true })
  expect(signal?.aborted).toBe(true)
  pending.resolve([node("src/a/sub/old.txt", "file")])
  await late
  expect(tree.dirState("src/a")).toBeUndefined()
  expect(tree.dirState("src/a/sub")).toBeUndefined()
  expect(tree.node("src/a/sub/old.txt")).toBeUndefined()
  expect(tree.children("src/ab")).toEqual([node("src/ab/sub")])
})

test("an old request cannot overwrite or detach a new request after returning to the same project", async () => {
  const first = Promise.withResolvers<FileNode[]>()
  const second = Promise.withResolvers<FileNode[]>()
  let calls = 0
  const tree = createFileTreeStore({
    scope: () => "/repo",
    normalizeDir: (dir) => dir,
    list: () => (++calls === 1 ? first.promise : second.promise),
    onError: (message) => {
      throw new Error(message)
    },
  })
  const stale = tree.listDir("")
  tree.reset()
  const fresh = tree.listDir("")
  first.resolve([node("old")])
  await stale
  expect(tree.children("")).toEqual([])
  expect(tree.listDir("")).toBe(fresh)
  second.resolve([node("new")])
  await fresh
  expect(tree.children("")).toEqual([node("new")])
  expect(calls).toBe(2)
})
