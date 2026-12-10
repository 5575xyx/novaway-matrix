import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  findRevealRowIndex,
  indexStickyTreeRows,
  stickyTreeRows,
  resolveWorkspaceTreeDirectory,
  workspaceTreeArrowAction,
  workspaceDirectoryAncestors,
  workspaceTreeName,
} from "./workspace-file-tree-helpers"

describe("workspace file tree helpers", () => {
  test("routed workspace wins over its project root, including sandbox paths", () => {
    expect(resolveWorkspaceTreeDirectory("/repo/.sandboxes/task", "/repo")).toBe("/repo/.sandboxes/task")
    expect(resolveWorkspaceTreeDirectory("", "/repo")).toBe("/repo")
    expect(resolveWorkspaceTreeDirectory("", undefined)).toBe("")
  })

  test("ancestors include every parent directory, excluding the target", () => {
    expect(workspaceDirectoryAncestors("packages/app/src/index.ts")).toEqual([
      "packages",
      "packages/app",
      "packages/app/src",
    ])
    expect(workspaceDirectoryAncestors("AGENTS.md")).toEqual([])
    expect(workspaceDirectoryAncestors("a\\b\\c.ts")).toEqual(["a", "a/b"])
  })

  test("reveal index matches normal and compacted rows", () => {
    const rows = [
      { entry: { path: "docs" } },
      { entry: { path: "packages/app" }, compactedPaths: ["packages", "packages/app", "packages/app/src"] },
      { entry: { path: "AGENTS.md" } },
    ]
    expect(findRevealRowIndex(rows, "AGENTS.md")).toBe(2)
    expect(findRevealRowIndex(rows, "packages/app/src")).toBe(1)
    expect(findRevealRowIndex(rows, "packages/app/src/deep.ts")).toBe(-1)
    expect(findRevealRowIndex(rows, "missing.ts")).toBe(-1)
  })

  test("arrow keys follow tree expansion and parent-child navigation", () => {
    expect(workspaceTreeArrowAction({ key: "ArrowRight", isDirectory: true, expanded: false })).toBe("expand")
    expect(workspaceTreeArrowAction({ key: "ArrowRight", isDirectory: true, expanded: true })).toBe("focus-child")
    expect(workspaceTreeArrowAction({ key: "ArrowRight", isDirectory: false, expanded: false })).toBe("none")
    expect(workspaceTreeArrowAction({ key: "ArrowLeft", isDirectory: true, expanded: true })).toBe("collapse")
    expect(workspaceTreeArrowAction({ key: "ArrowLeft", isDirectory: true, expanded: false })).toBe("focus-parent")
    expect(workspaceTreeArrowAction({ key: "ArrowLeft", isDirectory: false, expanded: false })).toBe("focus-parent")
  })

  test("workspace name falls back when the directory is empty", () => {
    expect(workspaceTreeName("E:\\repo\\novaway-coder", "Files")).toBe("novaway-coder")
    expect(workspaceTreeName("/home/repo/", "Files")).toBe("repo")
    expect(workspaceTreeName("", "Files")).toBe("Files")
  })
})

test("sticky folders reuse ancestor links across long directory listings", () => {
  const rows = [
    { depth: 0, expanded: true },
    { depth: 1, expanded: true },
    ...Array.from({ length: 5_000 }, () => ({ depth: 2, expanded: false })),
    { depth: 0, expanded: true },
    { depth: 1, expanded: false },
  ]
  let checks = 0
  const index = indexStickyTreeRows(rows, (row) => {
    checks++
    return row.expanded
  })
  expect(stickyTreeRows(index, 0, 28)).toEqual([])
  expect(stickyTreeRows(index, 1_000 * 28, 28)).toEqual([0, 1])
  expect(stickyTreeRows(index, 4_900 * 28, 28)).toEqual([0, 1])
  expect(stickyTreeRows(index, 5_003 * 28, 28)).toEqual([5_002])
  expect(index.parent.slice(0, 4)).toEqual([-1, 0, 1, 1])
  for (const row of [0, 1, 2, 4_900, 5_000, 5_002, 5_003]) {
    const offset = row * 28
    const probe = Math.min(index.nearest.length - 1, Math.floor(offset / 28))
    const ancestorIndexes: number[] = []
    for (let current = index.nearest[probe]; current >= 0; current = index.parent[current])
      ancestorIndexes.push(current)
    ancestorIndexes.reverse()
    const expected = ancestorIndexes.filter((current, depth) => current * 28 <= offset + depth * 28 + 0.5)
    expect(stickyTreeRows(index, offset, 28)).toEqual(offset <= 0.5 ? [] : expected)
  }
  expect(checks).toBe(rows.length)
})

test("sticky visual ancestors are hidden from the accessibility tree to avoid duplicate tree items", () => {
  const source = readFileSync(join(import.meta.dir, "workspace-file-tree.tsx"), "utf8")
  expect(source).toContain('<div aria-hidden="true" class="pointer-events-none sticky top-0')
})
