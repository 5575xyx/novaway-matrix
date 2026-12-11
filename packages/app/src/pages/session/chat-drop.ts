import type { SplitEdge } from "./pane-layout"

export const CHAT_SESSION_DRAG = "application/x-novaway-session"

export function chatDropCandidates(
  rect: Pick<DOMRect, "right" | "bottom" | "width" | "height">,
  x: number,
  y: number,
): { edge: SplitEdge; fitsLocally: boolean }[] {
  const left = x - (rect.right - rect.width)
  const above = y - (rect.bottom - rect.height)
  const right = rect.right - x
  const below = rect.bottom - y
  if (Math.min(left, above, right, below) < 0) return []
  const edges = [
    { edge: "below", distance: below, span: rect.height, minimum: 360 },
    { edge: "right", distance: right, span: rect.width, minimum: 640 },
    { edge: "above", distance: above, span: rect.height, minimum: 360 },
    { edge: "left", distance: left, span: rect.width, minimum: 640 },
  ] as const
  return edges
    .filter((item) => item.distance <= Math.min(90, item.span / 4))
    .sort((a, b) => a.distance - b.distance)
    .map((item) => ({ edge: item.edge, fitsLocally: item.span >= item.minimum }))
}
