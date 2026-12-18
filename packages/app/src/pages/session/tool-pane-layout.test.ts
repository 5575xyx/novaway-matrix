import { measureChatPanes } from "./chat-pane-layout"
import { describe, expect, test } from "bun:test"
import { mergeToolPanes, restoreToolPanes, seedToolPanes, splitToolPane, toolTabGroup } from "./tool-pane-layout"
import { updatePaneLayout } from "./pane-layout"

const tabs = ["preview", "browser", "terminal", "office", "review"]

describe("tool split tree", () => {
  test("migrates old groups with their order, focus and divider ratio", () => {
    const tree = seedToolPanes(
      tabs,
      "preview",
      ["terminal", "browser"],
      { tab: "browser", axis: "right", ratio: 0.3 },
      "secondary",
    )
    expect(tree.groups.secondary).toEqual({ tabs: ["terminal", "browser"], active: "browser" })
    expect(tree.focused).toBe("secondary")
    expect(tree.root).toMatchObject({ kind: "split", direction: "right", ratio: 0.7 })
  })

  test("nests four live groups, resizes one branch and restores it", () => {
    const first = splitToolPane(seedToolPanes(tabs, "preview", []), "browser", "primary", "right")
    const second = splitToolPane(first, "terminal", "primary", "below")
    const third = splitToolPane(second, "office", "secondary", "below")
    expect(Object.keys(third.groups)).toHaveLength(4)
    const fifth = splitToolPane(third, "review", "primary", "below")
    expect(toolTabGroup(fifth, "review")).toBe("tool-group-5")
    expect(restoreToolPanes(fifth, tabs, "review")).toEqual(fifth)
    const repositioned = splitToolPane(third, "office", "third", "right")
    expect(Object.keys(repositioned.groups)).toHaveLength(4)
    expect(repositioned.root).toMatchObject({ first: { second: { direction: "right" } }, second: { kind: "group" } })
    const resized = updatePaneLayout(third, { type: "resize", path: ["second"], ratio: 0.65 })
    expect(resized.root).toMatchObject({
      direction: "right",
      ratio: 0.5,
      first: { direction: "below", ratio: 0.5 },
      second: { direction: "below", ratio: 0.65 },
    })
    expect(restoreToolPanes(JSON.parse(JSON.stringify(resized)), tabs, "office")).toEqual(resized)
    const moved = updatePaneLayout(resized, { type: "move", tab: "office", from: "fourth", to: "primary", index: 1 })
    expect(moved.root).toMatchObject({ second: { kind: "group", id: "secondary" } })
    expect(toolTabGroup(moved, "office")).toBe("primary")
    expect(moved.groups.secondary.active).toBe("browser")
  })

  test("merges only the selected branch and retains its tabs", () => {
    const first = splitToolPane(seedToolPanes(tabs, "preview", []), "browser", "primary", "right")
    const next = splitToolPane(first, "terminal", "primary", "below")
    if (next.root.kind !== "split") throw new Error("Expected two levels of splits")
    const merged = mergeToolPanes(next, next.root.first)
    expect(merged.root).toEqual(first.root)
    expect(merged.groups.primary.tabs).toEqual(["preview", "office", "review", "terminal"])
    expect(merged.groups.secondary).toEqual(first.groups.secondary)
  })

  test("merging a branch preserves the selected tool and does not steal outside focus", () => {
    const split = splitToolPane(seedToolPanes(tabs, "preview", []), "browser", "primary", "right")
    const nested = splitToolPane(split, "terminal", "primary", "below")
    const populated = updatePaneLayout(nested, { type: "move", from: "primary", to: "third", tab: "review", index: 1 })
    const selected = updatePaneLayout(populated, { type: "select", group: "third", tab: "terminal" })
    if (selected.root.kind !== "split") throw new Error("Expected nested split")
    const branch = selected.root.first
    const merged = mergeToolPanes(selected, branch)
    expect(merged.focused).toBe("primary")
    expect(merged.groups.primary.active).toBe("terminal")
    const outside = updatePaneLayout(selected, { type: "focus", group: "secondary" })
    const outsideMerged = mergeToolPanes(outside, branch)
    expect(outsideMerged.focused).toBe("secondary")
    expect(outsideMerged.groups.primary.active).toBe(selected.groups.primary.active)
    expect(outsideMerged.groups.secondary.active).toBe("browser")
  })

  test("left and above insert the moved group before the target", () => {
    const initial = seedToolPanes(tabs, "preview", [])
    const left = splitToolPane(initial, "browser", "primary", "left")
    expect(left.root).toMatchObject({ direction: "right", first: { id: "secondary" }, second: { id: "primary" } })
    const above = splitToolPane(left, "browser", "primary", "above")
    expect(above.root).toMatchObject({ direction: "below", first: { id: "secondary" }, second: { id: "primary" } })
    expect(above.groups).toEqual(left.groups)
    expect(above.focused).toBe("secondary")
  })
})

for (const axis of ["right", "below"] as const) {
  test(`redistributes a narrow tool pane to make four panes along ${axis}`, () => {
    const span = axis === "right" ? 1000 : 680
    const minimum = axis === "right" ? 240 : 160
    const seed = seedToolPanes(tabs, "preview", [])
    const pair = splitToolPane(seed, "browser", "primary", axis)
    const three = splitToolPane(pair, "terminal", "secondary", axis, span)
    expect(splitToolPane(three, "office", "third", axis, 4 * minimum + 14)).toBe(three)
    const four = splitToolPane(three, "office", "third", axis, span)
    expect(toolTabGroup(four, "office")).toBe("fourth")
    const boxes = measureChatPanes(four.root, span, span, true).groups
    for (const box of Object.values(boxes)) {
      expect(axis === "right" ? box.width : box.height).toBeCloseTo((span - 15) / 4)
    }
    expect(splitToolPane(four, "review", "fourth", axis, 5 * minimum + 19)).toBe(four)
    const five = splitToolPane(four, "review", "fourth", axis, 5 * minimum + 20)
    expect(toolTabGroup(five, "review")).toBe("tool-group-5")
    expect(restoreToolPanes(five, tabs, "review")).toEqual(five)
    const mixed = splitToolPane(pair, "terminal", "secondary", axis === "right" ? "below" : "right")
    expect(splitToolPane(mixed, "office", "third", axis, 4 * minimum)).toBe(mixed)
    const expanded = splitToolPane(mixed, "office", "third", axis, span)
    expect(toolTabGroup(expanded, "office")).toBe("fourth")
    if (mixed.root.kind !== "split" || expanded.root.kind !== "split")
      throw new Error("Expected both roots to stay split")
    expect(expanded.root.ratio).toBe(mixed.root.ratio)
    expect(expanded.root.first).toBe(mixed.root.first)
    expect(restoreToolPanes(expanded, tabs, "office")).toEqual(expanded)
  })
}
