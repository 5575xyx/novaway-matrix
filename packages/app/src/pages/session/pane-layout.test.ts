import { describe, expect, test } from "bun:test"
import { createPaneLayout, dockPaneTab, updatePaneLayout } from "./pane-layout"

const workspace = () =>
  updatePaneLayout(updatePaneLayout(createPaneLayout("main"), { type: "open", group: "main", tab: "files" }), {
    type: "open",
    group: "main",
    tab: "browser",
  })

const split = (direction: "right" | "below") =>
  updatePaneLayout(workspace(), {
    type: "split",
    tab: "browser",
    from: "main",
    target: "main",
    group: "other",
    direction,
  })

describe("pane layout", () => {
  test.each(["right", "below"] as const)(
    "splitting %s moves the same tab into an independently active group",
    (direction) => {
      const layout = split(direction)
      expect(layout.root).toEqual({
        kind: "split",
        direction,
        ratio: 0.5,
        first: { kind: "group", id: "main" },
        second: { kind: "group", id: "other" },
      })
      const next = updatePaneLayout(layout, { type: "open", group: "main", tab: "terminal" })
      expect(next.groups.main.active).toBe("terminal")
      expect(next.groups.other).toEqual({ tabs: ["browser"], active: "browser" })
      expect(next.focused).toBe("main")
      expect(updatePaneLayout(next, { type: "focus", group: "other" }).groups).toBe(next.groups)
    },
  )

  test("reorders, merges and collapses the empty source", () => {
    const layout = split("right")
    const merged = updatePaneLayout(layout, { type: "move", tab: "browser", from: "other", to: "main", index: 0 })
    expect(merged.root).toEqual({ kind: "group", id: "main" })
    expect(merged.groups).toEqual({ main: { tabs: ["browser", "files"], active: "browser" } })
    const reordered = updatePaneLayout(merged, { type: "move", tab: "browser", from: "main", to: "main", index: 1 })
    expect(reordered.groups.main.tabs).toEqual(["files", "browser"])
  })

  test("closing a split focuses the surviving group; the last group can show an empty state", () => {
    const layout = split("below")
    const closed = updatePaneLayout(layout, { type: "close", group: "other", tab: "browser" })
    expect(closed.focused).toBe("main")
    expect(updatePaneLayout(closed, { type: "close", group: "main", tab: "files" })).toEqual(createPaneLayout("main"))
  })

  test("updates only a requested split and clamps its ratio", () => {
    const layout = split("below")
    expect(updatePaneLayout(layout, { type: "resize", path: [], ratio: 1 }).root).toMatchObject({ ratio: 0.85 })
    expect(updatePaneLayout(layout, { type: "resize", path: ["first"], ratio: 0.4 })).toBe(layout)
    expect(updatePaneLayout(layout, { type: "resize", path: [], ratio: Infinity })).toBe(layout)
  })

  test("rejects invalid drops, duplicates, and splits beyond the limit", () => {
    const layout = updatePaneLayout(split("right"), { type: "open", group: "main", tab: "terminal" })
    expect(
      updatePaneLayout(layout, {
        type: "split",
        tab: "terminal",
        from: "main",
        target: "other",
        group: "third",
        direction: "right",
      }),
    ).toBe(layout)
    expect(
      updatePaneLayout(layout, {
        type: "split",
        tab: "browser",
        from: "other",
        target: "other",
        group: "third",
        direction: "right",
      }),
    ).toBe(layout)
    expect(updatePaneLayout(layout, { type: "open", group: "main", tab: "browser" })).toBe(layout)
    expect(updatePaneLayout(layout, { type: "move", tab: "terminal", from: "main", to: "missing", index: 0 })).toBe(
      layout,
    )
    expect(updatePaneLayout(layout, { type: "select", group: "other", tab: "terminal" })).toBe(layout)
  })
})

test("opens a dragged sidebar session at its requested insertion index", () => {
  const start = updatePaneLayout(createPaneLayout("main"), { type: "open", group: "main", tab: "existing" })
  const next = updatePaneLayout(start, { type: "open", group: "main", tab: "incoming", index: 0 })
  expect(next.groups.main).toEqual({ tabs: ["incoming", "existing"], active: "incoming" })
})

test("docking at the center appends the tab and collapses only an emptied source", () => {
  const two = split("right")
  expect(dockPaneTab(two, "browser", "other")).toBeUndefined()
  expect(dockPaneTab(two, "browser", "missing")).toBeUndefined()
  expect(dockPaneTab(two, "terminal", "main")).toBeUndefined()
  expect(dockPaneTab(two, "terminal", "main", true)).toEqual({ type: "open", group: "main", tab: "terminal", index: 1 })
  const added = updatePaneLayout(two, { type: "open", group: "other", tab: "terminal" })
  const moved = updatePaneLayout(added, dockPaneTab(added, "browser", "main")!)
  expect(moved.root).toBe(added.root)
  expect(moved.groups.main).toEqual({ tabs: ["files", "browser"], active: "browser" })
  expect(moved.groups.other).toEqual({ tabs: ["terminal"], active: "terminal" })
  const collapsed = updatePaneLayout(moved, dockPaneTab(moved, "terminal", "main")!)
  expect(collapsed.root).toEqual({ kind: "group", id: "main" })
  expect(collapsed.groups.main.tabs).toEqual(["files", "browser", "terminal"])
})
