import { expect, test } from "bun:test"
import {
  chatGroups,
  chatTabGroup,
  hasOpenChatTabs,
  measureChatPanes,
  openSplitChat,
  restoreChatPaneLayout,
  seedChatLayout,
} from "./chat-pane-layout"
import { updatePaneLayout } from "./pane-layout"

test("chat split migrates the old pair and preserves independent selected tabs", () => {
  const initial = seedChatLayout("a", { id: "b", direction: "below", ratio: 0.7 })
  const [first, second] = chatGroups(initial)
  expect(initial.root).toMatchObject({ kind: "split", direction: "below", ratio: 1 - 0.7 })
  const next = updatePaneLayout(initial, { type: "open", group: second, tab: "c" })
  expect(next.groups[first].active).toBe("a")
  expect(next.groups[second]).toEqual({ tabs: ["b", "c"], active: "c" })
  expect(chatTabGroup(next, "a")).toBe(first)
  expect(chatTabGroup(next, "b")).toBe(second)
})

test("closing the last chat tab leaves no chat and should return to the new-session route", () => {
  const initial = seedChatLayout("only-session")
  expect(hasOpenChatTabs(initial)).toBe(true)
  const closed = updatePaneLayout(initial, { type: "close", group: chatGroups(initial)[0], tab: "only-session" })
  expect(hasOpenChatTabs(closed)).toBe(false)
})

test("splits a specific leaf, restores a mixed tree and collapses only the empty branch", () => {
  const initial = openSplitChat(seedChatLayout("a"), "b", "right")
  const [first, second] = chatGroups(initial)
  const next = openSplitChat(initial, "c", "below", second)
  const third = chatGroups(next)[2]
  expect(next.root).toMatchObject({ direction: "right", second: { direction: "below" } })
  expect(next.groups[third].active).toBe("c")
  expect(restoreChatPaneLayout(next)).toEqual(next)
  const fourth = openSplitChat(next, "d", "below", first)
  expect(chatGroups(fourth)).toHaveLength(4)
  const fifth = openSplitChat(fourth, "e", "right")
  expect(chatTabGroup(fifth, "e")).toBe("chat-group-5")
  expect(restoreChatPaneLayout(fifth)).toEqual(fifth)
  const closed = updatePaneLayout(next, { type: "close", group: third, tab: "c" })
  expect(chatGroups(closed)).toEqual([first, second])
  expect(closed.root).toEqual(initial.root)
})

test("restoring a corrupt group retains existing chats and removes duplicates and dangling focus", () => {
  const layout = openSplitChat(seedChatLayout("a"), "b", "right")
  const [first, second] = chatGroups(layout)
  const restored = restoreChatPaneLayout({
    ...layout,
    focused: "missing",
    groups: {
      [first]: { tabs: ["a", "a", null], active: "missing" },
      [second]: { tabs: ["a", "b"], active: "a" },
    },
  })
  expect(restored?.focused).toBe(first)
  expect(restored?.groups).toEqual({ [first]: { tabs: ["a"], active: "a" }, [second]: { tabs: ["b"], active: "b" } })
  expect(restoreChatPaneLayout({ root: { kind: "group", id: "bad" }, groups: {} })).toBeUndefined()
})

test("nested resize leaves the outer divider unchanged and keeps pane geometry aligned", () => {
  const initial = openSplitChat(seedChatLayout("a"), "b", "right")
  const [first, second] = chatGroups(initial)
  const mixed = openSplitChat(initial, "c", "below", second)
  const third = chatGroups(mixed)[2]
  const resized = updatePaneLayout(mixed, { type: "resize", path: ["second"], ratio: 0.25 })
  const geometry = measureChatPanes(resized.root, 1004, 812)
  expect(geometry.groups[first]).toEqual({ x: 0, y: 0, width: 500, height: 812 })
  expect(geometry.groups[second]).toEqual({ x: 504, y: 0, width: 500, height: 200 })
  expect(geometry.groups[third]).toEqual({ x: 504, y: 212, width: 500, height: 600 })
  expect(geometry.dividers.map((divider) => divider.path)).toEqual([[], ["second"]])
})

test("a singleton chat can move as a whole group without changing the group count", () => {
  const first = openSplitChat(seedChatLayout("a"), "b", "right")
  const [a, b] = chatGroups(first)
  const third = openSplitChat(first, "c", "below", b)
  const fourth = openSplitChat(third, "d", "below", a)
  const moved = openSplitChat(fourth, "b", "above", a)
  expect(chatGroups(moved)).toHaveLength(4)
  expect(moved.groups).toEqual(fourth.groups)
  expect(moved.root).not.toEqual(fourth.root)
  expect(moved.focused).toBe(b)
  expect(openSplitChat(moved, "b", "right", b)).toBe(moved)
  expect(chatGroups(openSplitChat(moved, "e", "right", a))).toHaveLength(5)
})

test("a narrow column can accept a fourth chat by sharing the row width", () => {
  const pair = openSplitChat(seedChatLayout("a"), "b", "right")
  const three = openSplitChat(pair, "c", "right", chatGroups(pair)[1], 1200)
  const target = chatGroups(three)[1]
  expect(measureChatPanes(three.root, 1200, 800).groups[target].width).toBeLessThan(640)
  expect(openSplitChat(three, "d", "right", target, 1163)).toBe(three)
  const four = openSplitChat(three, "d", "right", target, 1200)
  expect(chatGroups(four).map((group) => four.groups[group].active)).toEqual(["a", "b", "d", "c"])
  for (const box of Object.values(measureChatPanes(four.root, 1200, 800).groups)) expect(box.width).toBeCloseTo(297)
  expect(restoreChatPaneLayout(four)).toEqual(four)
  expect(openSplitChat(four, "e", "right", target, 1455)).toBe(four)
  const five = openSplitChat(four, "e", "right", target, 1500)
  expect(chatTabGroup(five, "e")).toBe("chat-group-5")
  expect(restoreChatPaneLayout(five)).toEqual(five)
  const deep = Array.from({ length: 8 }, (_, index) => `extra-${index}`).reduce(
    (layout, id) => openSplitChat(layout, id, "right"),
    five,
  )
  expect(chatGroups(deep)).toHaveLength(13)
  expect(restoreChatPaneLayout(deep)).toEqual(deep)
  const mixed = openSplitChat(pair, "c", "below", chatGroups(pair)[1])
  const mixedTarget = chatGroups(mixed)[1]
  expect(openSplitChat(mixed, "d", "right", mixedTarget, 1100)).toBe(mixed)
  const expanded = openSplitChat(mixed, "d", "right", mixedTarget, 1200)
  expect(chatGroups(expanded)).toHaveLength(4)
  if (mixed.root.kind !== "split" || expanded.root.kind !== "split")
    throw new Error("Expected both roots to stay split")
  expect(expanded.root.ratio).toBe(mixed.root.ratio)
  expect(expanded.root.first).toBe(mixed.root.first)
  const boxes = measureChatPanes(expanded.root, 1200, 800).groups
  expect(boxes[mixedTarget].width).toBeCloseTo(297)
  expect(boxes[chatTabGroup(expanded, "d")!].width).toBeCloseTo(297)
})

test("three columns can share the top of a mixed chat layout without resizing its bottom", () => {
  const stacked = openSplitChat(seedChatLayout("a"), "bottom", "below")
  const top = chatTabGroup(stacked, "a")!
  const twoColumns = openSplitChat(stacked, "b", "right", top)
  const thirdColumn = openSplitChat(twoColumns, "c", "right", top, 1000)
  const before = measureChatPanes(twoColumns.root, 1000, 800).groups
  const after = measureChatPanes(thirdColumn.root, 1000, 800).groups
  const bottom = chatTabGroup(thirdColumn, "bottom")!
  expect(after[bottom]).toEqual(before[bottom])
  for (const id of ["a", "b", "c"]) expect(after[chatTabGroup(thirdColumn, id)!].width).toBeCloseTo((1000 - 8) / 3)
})
