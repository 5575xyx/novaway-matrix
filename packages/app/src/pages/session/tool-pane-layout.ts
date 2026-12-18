import { restoreChatPaneLayout, TOOL_PANE_GAP } from "./chat-pane-layout"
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

const TOOL_GROUPS = ["primary", "secondary", "third", "fourth"] as const
export type ToolGroup = string

export function toolTabGroup(layout: PaneLayout, tab: string) {
  return toolPaneLeaves(layout.root).find((id) => layout.groups[id]?.tabs.includes(tab))
}

export function restoreToolPanes(raw: unknown, tabs: string[], active: string | null) {
  const restored = restoreChatPaneLayout(raw, TOOL_GROUPS, /^tool-group-[1-9]\d*$/)
  if (!restored) return
  return syncToolPanes(restored, tabs, active)
}

export function syncToolPanes(layout: PaneLayout, tabs: string[], active: string | null, target = layout.focused) {
  const pruned = Object.entries(layout.groups).reduce(
    (next, [group, pane]) =>
      pane.tabs.reduce(
        (next, tab) => (tabs.includes(tab) ? next : updatePaneLayout(next, { type: "close", group, tab })),
        next,
      ),
    layout,
  )
  return tabs.reduce((next, tab) => {
    if (toolTabGroup(next, tab)) return next
    const group = next.groups[target] ? target : next.focused
    const opened = updatePaneLayout(next, { type: "open", group, tab })
    return tab === active || !next.groups[group].active
      ? opened
      : {
          ...opened,
          focused: next.focused,
          groups: { ...opened.groups, [group]: { ...opened.groups[group], active: next.groups[group].active } },
        }
  }, pruned)
}

export function seedToolPanes(
  tabs: string[],
  active: string | null,
  other: string[],
  secondary?: {
    tab: string
    axis: "right" | "below"
    ratio: number
  },
  focused?: string,
): PaneLayout {
  const primary = tabs.filter((tab) => !other.includes(tab))
  const first = { tabs: primary, active: active && primary.includes(active) ? active : primary[0] }
  if (!secondary || !other.length || !primary.length)
    return { ...createPaneLayout("primary"), groups: { primary: { tabs, active: active ?? tabs[0] } } }
  return {
    root: {
      kind: "split",
      direction: secondary.axis,
      ratio: 1 - secondary.ratio,
      first: { kind: "group", id: "primary" },
      second: { kind: "group", id: "secondary" },
    },
    groups: { primary: first, secondary: { tabs: other, active: secondary.tab } },
    focused: focused === "secondary" ? "secondary" : "primary",
  }
}

export function toolPaneLeaves(node: PaneNode): ToolGroup[] {
  if (node.kind === "group") return [node.id]
  return [...toolPaneLeaves(node.first), ...toolPaneLeaves(node.second)]
}

export function mergeToolPanes(layout: PaneLayout, branch: PaneNode) {
  if (branch.kind === "group") return layout
  const ids = toolPaneLeaves(branch)
  const target = ids[0]
  const merged = ids.slice(1).reduce(
    (next, from) =>
      layout.groups[from].tabs.reduce(
        (next, tab) =>
          updatePaneLayout(next, {
            type: "move",
            from,
            to: target,
            tab,
            index: next.groups[target].tabs.length,
          }),
        next,
      ),
    layout,
  )
  // Moving tabs activates each one in turn. Restore the visible tab instead of
  // letting the last appended tab steal selection (or focus from another branch).
  const focusedInside = ids.some((id) => id === layout.focused)
  const active = layout.groups[focusedInside ? layout.focused : target].active
  const selected = active ? updatePaneLayout(merged, { type: "select", group: target, tab: active }) : merged
  return focusedInside ? selected : updatePaneLayout(selected, { type: "focus", group: layout.focused })
}

export function splitToolPane(
  layout: PaneLayout,
  tab: string,
  target: ToolGroup,
  edge: SplitEdge,
  redistributeSpan?: number,
) {
  const from = toolTabGroup(layout, tab)
  if (!from) return layout
  const group = layout.groups[from].tabs.length === 1 ? from : nextPaneGroupID(layout, TOOL_GROUPS, "tool-group-")
  const direction = splitAxis(edge)
  const next = updatePaneLayout(
    layout,
    {
      type: "split",
      tab,
      from,
      target,
      group,
      direction,
      before: edge === "left" || edge === "above",
    },
    Infinity,
  )
  if (redistributeSpan === undefined || next === layout) return next
  const root = balancePaneRun(
    next.root,
    group,
    direction,
    redistributeSpan,
    direction === "right" ? 240 : 160,
    TOOL_PANE_GAP,
  )
  return root ? { ...next, root } : layout
}

export function nearestToolSplit(node: PaneNode, group: string): PaneNode | undefined {
  if (node.kind === "group") return
  if ([node.first, node.second].some((child) => child.kind === "group" && child.id === group)) return node
  return nearestToolSplit(node.first, group) ?? nearestToolSplit(node.second, group)
}

export function orientToolSplit(layout: PaneLayout, branch: PaneNode, direction: SplitDirection): PaneLayout {
  const visit = (node: PaneNode): PaneNode => {
    if (node.kind === "group") return node
    if (node === branch) return node.direction === direction ? node : { ...node, direction }
    const first = visit(node.first)
    const second = visit(node.second)
    return first === node.first && second === node.second ? node : { ...node, first, second }
  }
  const root = visit(layout.root)
  return root === layout.root ? layout : { ...layout, root }
}
