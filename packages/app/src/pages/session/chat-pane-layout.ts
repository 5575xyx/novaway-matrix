import {
  balancePaneRun,
  nextPaneGroupID,
  createPaneLayout,
  updatePaneLayout,
  type PaneLayout,
  type PaneNode,
  type SplitDirection,
  type SplitEdge,
  splitAxis,
} from "./pane-layout"

export const CHAT_FIRST_GROUP = "chat-first"
export const CHAT_SECOND_GROUP = "chat-second"
const COLUMN_GAP = 4
export const TOOL_PANE_GAP = 5
const ROW_GAP = 12
const COMPACT_COLUMN_WIDTH = 288
const COMPACT_ROW_HEIGHT = 180
const groupIDs = [CHAT_FIRST_GROUP, CHAT_SECOND_GROUP, "chat-third", "chat-fourth"]
export type ChatPath = ("first" | "second")[]
type Box = { x: number; y: number; width: number; height: number }

export function chatLeaves(node: PaneNode): string[] {
  return node.kind === "group" ? [node.id] : [...chatLeaves(node.first), ...chatLeaves(node.second)]
}

export function chatGroups(layout: PaneLayout) {
  return chatLeaves(layout.root)
}

export function chatTabGroup(layout: PaneLayout, id: string) {
  return chatGroups(layout).find((group) => layout.groups[group].tabs.includes(id))
}

export function hasOpenChatTabs(layout: PaneLayout) {
  return chatGroups(layout).some((group) => layout.groups[group].tabs.length > 0)
}

export function seedChatLayout(routeID: string, legacy?: { id: string; direction: SplitDirection; ratio: number }) {
  const layout = updatePaneLayout(createPaneLayout(CHAT_FIRST_GROUP), {
    type: "open",
    group: CHAT_FIRST_GROUP,
    tab: routeID,
  })
  if (!legacy || legacy.id === routeID) return layout
  return updatePaneLayout(openSplitChat(layout, legacy.id, legacy.direction), {
    type: "resize",
    path: [],
    ratio: 1 - legacy.ratio,
  })
}

export function openSplitChat(
  layout: PaneLayout,
  id: string,
  edge: SplitEdge,
  target = layout.focused,
  redistributeSpan?: number,
) {
  if (!Object.hasOwn(layout.groups, target)) return layout
  const from = chatTabGroup(layout, id)
  const single = from && layout.groups[from].tabs.length === 1
  if (single && from === target) return layout
  const group = single ? from : nextPaneGroupID(layout, groupIDs, "chat-group-")
  const opened = from ? layout : updatePaneLayout(layout, { type: "open", group: target, tab: id })
  const next = updatePaneLayout(
    opened,
    {
      type: "split",
      from: from ?? target,
      target,
      tab: id,
      group,
      direction: splitAxis(edge),
      before: edge === "left" || edge === "above",
    },
    Infinity,
  )
  if (redistributeSpan === undefined || next === opened) return next
  const axis = splitAxis(edge)
  const root = balancePaneRun(
    next.root,
    group,
    axis,
    redistributeSpan,
    axis === "right" ? COMPACT_COLUMN_WIDTH : COMPACT_ROW_HEIGHT,
    axis === "right" ? COLUMN_GAP : ROW_GAP,
  )
  return root ? { ...next, root } : layout
}

export function orientChatSplit(layout: PaneLayout, group: string, direction: SplitDirection): PaneLayout {
  const orient = (node: PaneNode): PaneNode => {
    if (node.kind === "group") return node
    if ([node.first, node.second].some((child) => child.kind === "group" && child.id === group))
      return node.direction === direction ? node : { ...node, direction }
    const first = orient(node.first)
    const second = orient(node.second)
    return first === node.first && second === node.second ? node : { ...node, first, second }
  }
  const root = orient(layout.root)
  return root === layout.root ? layout : { ...layout, root }
}

export function measureChatPanes(root: PaneNode, width: number, height: number, compact = false) {
  const groups: Record<string, Box> = {}
  const dividers: (Box & { direction: SplitDirection; ratio: number; path: ChatPath; span: number })[] = []
  const visit = (node: PaneNode, box: Box, path: ChatPath) => {
    if (node.kind === "group") {
      groups[node.id] = box
      return
    }
    const right = node.direction === "right"
    const gap = compact ? TOOL_PANE_GAP : right ? COLUMN_GAP : ROW_GAP
    const span = Math.max(0, (right ? box.width : box.height) - gap)
    const first = span * node.ratio
    const second = span - first
    dividers.push({
      x: box.x + (right ? first : 0),
      y: box.y + (right ? 0 : first + (compact ? 0 : 4)),
      width: right ? (compact ? TOOL_PANE_GAP : COLUMN_GAP) : box.width,
      height: right ? box.height : compact ? TOOL_PANE_GAP : 4,
      direction: node.direction,
      ratio: node.ratio,
      path,
      span,
    })
    visit(node.first, { ...box, ...(right ? { width: first } : { height: first }) }, [...path, "first"])
    visit(
      node.second,
      right ? { ...box, x: box.x + first + gap, width: second } : { ...box, y: box.y + first + gap, height: second },
      [...path, "second"],
    )
  }
  visit(root, { x: 0, y: 0, width, height }, [])
  return { groups, dividers }
}

export function restoreChatPaneLayout(
  raw: unknown,
  ids: readonly string[] = groupIDs,
  dynamicID = /^chat-group-[1-9]\d*$/,
): PaneLayout | undefined {
  if (typeof raw !== "object" || !raw || !("root" in raw) || !("groups" in raw)) return
  const data = raw as Partial<PaneLayout>
  if (!data.groups || typeof data.groups !== "object") return
  const groups: PaneLayout["groups"] = {}
  const seen = new Set<string>()
  const visited = new WeakSet<PaneNode>()
  const visit = (node: PaneNode | undefined): PaneNode | undefined => {
    if (!node || typeof node !== "object" || visited.has(node)) return
    visited.add(node)
    if (node.kind === "group") {
      if (
        typeof node.id !== "string" ||
        (!ids.includes(node.id) && !dynamicID.test(node.id)) ||
        Object.hasOwn(groups, node.id)
      )
        return
      const group = data.groups?.[node.id]
      const tabs = (Array.isArray(group?.tabs) ? group.tabs : []).filter((tab) => {
        if (typeof tab !== "string" || !tab || seen.has(tab)) return false
        seen.add(tab)
        return true
      })
      if (!tabs.length && data.root?.kind === "split") return
      groups[node.id] = { tabs, active: group?.active && tabs.includes(group.active) ? group.active : tabs[0] }
      return { kind: "group", id: node.id }
    }
    if (node.kind !== "split") return
    const first = visit(node.first)
    const second = visit(node.second)
    if (!first || !second) return first ?? second
    return {
      kind: "split",
      first,
      second,
      direction: node.direction === "below" ? "below" : "right",
      ratio: Number.isFinite(node.ratio) && node.ratio > 0 && node.ratio < 1 ? node.ratio : 0.5,
    }
  }
  const root = visit(data.root)
  if (!root) return
  const focused = data.focused && Object.hasOwn(groups, data.focused) ? data.focused : chatLeaves(root)[0]
  return { root, groups, focused }
}
