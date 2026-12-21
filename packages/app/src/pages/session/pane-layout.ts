export type SplitDirection = "right" | "below"
export type SplitEdge = SplitDirection | "left" | "above"

export function splitAxis(edge: SplitEdge): SplitDirection {
  return edge === "left" || edge === "right" ? "right" : "below"
}

export type PaneNode =
  | { kind: "group"; id: string }
  | { kind: "split"; direction: SplitDirection; ratio: number; first: PaneNode; second: PaneNode }

/** Equalize a single-axis run without changing pane order or identities. */
export function balancePaneRun(
  root: PaneNode,
  target: string,
  axis: SplitDirection,
  span: number,
  minimum: number,
  gap: number,
) {
  const contains = (node: PaneNode): boolean =>
    node.kind === "group" ? node.id === target : contains(node.first) || contains(node.second)
  if (!contains(root)) return
  const count = (node: PaneNode): number =>
    node.kind === "group" ? 1 : node.direction === axis ? count(node.first) + count(node.second) : Infinity
  const balance = (node: PaneNode, paneSpan: number): PaneNode => {
    if (node.kind === "group") return node
    const first = count(node.first)
    const branchSpan = (count: number) => count * paneSpan + (count - 1) * gap
    return {
      ...node,
      first: balance(node.first, paneSpan),
      second: balance(node.second, paneSpan),
      ratio: branchSpan(first) / (branchSpan(first + count(node.second)) - gap),
    }
  }
  const visit = (node: PaneNode, available: number): PaneNode | undefined => {
    if (node.kind !== "split") return
    const panes = count(node)
    if (available >= panes * minimum + (panes - 1) * gap) return balance(node, (available - (panes - 1) * gap) / panes)
    const first = contains(node.first)
    const branchSpan =
      node.direction === axis ? Math.max(0, available - gap) * (first ? node.ratio : 1 - node.ratio) : available
    const branch = visit(first ? node.first : node.second, branchSpan)
    if (!branch) return
    return first ? { ...node, first: branch } : { ...node, second: branch }
  }
  return visit(root, span)
}

type Group = { tabs: string[]; active: string | undefined }
export type PaneLayout = { root: PaneNode; groups: Record<string, Group>; focused: string }
export type PaneResize = { type: "resize"; path: ("first" | "second")[]; ratio: number }

export type PaneAction =
  | { type: "open"; group: string; tab: string; index?: number }
  | { type: "select" | "close"; group: string; tab: string }
  | { type: "focus"; group: string }
  | { type: "move"; tab: string; from: string; to: string; index: number }
  | {
      type: "split"
      tab: string
      from: string
      target: string
      group: string
      direction: SplitDirection
      before?: boolean
    }
  | PaneResize

export function dockPaneTab(layout: PaneLayout, tab: string, target: string, allowNew = false): PaneAction | undefined {
  if (!Object.hasOwn(layout.groups, target)) return
  const index = layout.groups[target].tabs.length
  const from = Object.keys(layout.groups).find((group) => layout.groups[group].tabs.includes(tab))
  if (from === target) return
  if (from) return { type: "move", from, to: target, tab, index }
  if (allowNew) return { type: "open", group: target, tab, index }
}

export function nextPaneGroupID(layout: PaneLayout, legacy: readonly string[], prefix: string) {
  const known = legacy.find((id) => !Object.hasOwn(layout.groups, id))
  if (known) return known
  let ordinal = legacy.length + 1
  while (Object.hasOwn(layout.groups, `${prefix}${ordinal}`)) ordinal += 1
  return `${prefix}${ordinal}`
}

export function createPaneLayout(id: string): PaneLayout {
  return { root: { kind: "group", id }, groups: { [id]: { tabs: [], active: undefined } }, focused: id }
}

function editGroup(
  node: PaneNode,
  id: string,
  replace: (leaf: PaneNode) => PaneNode | undefined,
): PaneNode | undefined {
  if (node.kind === "group") return node.id === id ? replace(node) : node
  const first = editGroup(node.first, id, replace)
  const second = editGroup(node.second, id, replace)
  if (!first || !second) return first ?? second
  return first === node.first && second === node.second ? node : { ...node, first, second }
}

function firstGroup(node: PaneNode): string {
  return node.kind === "group" ? node.id : firstGroup(node.first)
}

function removeTab(layout: PaneLayout, id: string, tab: string): PaneLayout {
  const group = layout.groups[id]
  const index = group.tabs.indexOf(tab)
  const tabs = group.tabs.filter((item) => item !== tab)
  if (tabs.length || layout.root.kind === "group") {
    const active = group.active === tab ? (tabs[index] ?? tabs[index - 1]) : group.active
    return { ...layout, groups: { ...layout.groups, [id]: { tabs, active } } }
  }
  const root = editGroup(layout.root, id, () => undefined) ?? layout.root
  const groups = { ...layout.groups }
  delete groups[id]
  return { root, groups, focused: layout.focused === id ? firstGroup(root) : layout.focused }
}

function resize(node: PaneNode, path: ("first" | "second")[], ratio: number): PaneNode {
  if (node.kind === "group") return node
  if (!path.length) return node.ratio === ratio ? node : { ...node, ratio }
  const branch = path[0]
  const child = resize(node[branch], path.slice(1), ratio)
  return child === node[branch] ? node : { ...node, [branch]: child }
}

export function updatePaneLayout(layout: PaneLayout, action: PaneAction, maxGroups = 2): PaneLayout {
  if (action.type === "resize") {
    if (!Number.isFinite(action.ratio)) return layout
    const root = resize(layout.root, action.path, Math.max(0.15, Math.min(0.85, action.ratio)))
    return root === layout.root ? layout : { ...layout, root }
  }
  if (action.type === "split") {
    const source = Object.hasOwn(layout.groups, action.from) ? layout.groups[action.from] : undefined
    const split = (target: PaneNode): PaneNode => {
      const moved = { kind: "group", id: action.group } as const
      return {
        kind: "split",
        direction: action.direction,
        ratio: 0.5,
        first: action.before ? moved : target,
        second: action.before ? target : moved,
      }
    }
    if (source?.tabs.length === 1 && source.tabs[0] === action.tab && action.group === action.from) {
      if (action.target === action.from || !Object.hasOwn(layout.groups, action.target)) return layout
      const detached = editGroup(layout.root, action.from, () => undefined)
      if (!detached) return layout
      const root = editGroup(detached, action.target, split)
      return root ? { ...layout, root, focused: action.from } : layout
    }
    if (
      !source?.tabs.includes(action.tab) ||
      !Object.hasOwn(layout.groups, action.target) ||
      Object.hasOwn(layout.groups, action.group) ||
      (action.from === action.target && source.tabs.length === 1) ||
      Object.keys(layout.groups).length + (source.tabs.length === 1 ? 0 : 1) > maxGroups
    )
      return layout
    const root = editGroup(layout.root, action.target, split) ?? layout.root
    return removeTab(
      {
        root,
        groups: { ...layout.groups, [action.group]: { tabs: [action.tab], active: action.tab } },
        focused: action.group,
      },
      action.from,
      action.tab,
    )
  }
  if (action.type === "move") {
    if (!Object.hasOwn(layout.groups, action.from) || !Object.hasOwn(layout.groups, action.to)) return layout
    if (!layout.groups[action.from].tabs.includes(action.tab) || !Number.isInteger(action.index)) return layout
    const target = layout.groups[action.to]
    const tabs = target.tabs.filter((tab) => tab !== action.tab)
    tabs.splice(Math.max(0, Math.min(tabs.length, action.index)), 0, action.tab)
    const moved = {
      ...layout,
      groups: { ...layout.groups, [action.to]: { tabs, active: action.tab } },
      focused: action.to,
    }
    return action.from === action.to ? moved : removeTab(moved, action.from, action.tab)
  }
  if (!Object.hasOwn(layout.groups, action.group)) return layout
  if (action.type === "focus") return { ...layout, focused: action.group }
  const group = layout.groups[action.group]
  if (action.type === "close")
    return group.tabs.includes(action.tab) ? removeTab(layout, action.group, action.tab) : layout
  if (action.type === "select" && !group.tabs.includes(action.tab)) return layout
  if (
    action.type === "open" &&
    Object.values(layout.groups).some((item) => item !== group && item.tabs.includes(action.tab))
  )
    return layout
  const index = action.type === "open" ? (action.index ?? group.tabs.length) : group.tabs.length
  if (!Number.isInteger(index)) return layout
  const position = Math.max(0, Math.min(group.tabs.length, index))
  const tabs = group.tabs.includes(action.tab)
    ? group.tabs
    : [...group.tabs.slice(0, position), action.tab, ...group.tabs.slice(position)]
  return {
    ...layout,
    groups: { ...layout.groups, [action.group]: { tabs, active: action.tab } },
    focused: action.group,
  }
}
