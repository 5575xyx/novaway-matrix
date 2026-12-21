type ScrollGeometry = Pick<HTMLElement, "clientHeight" | "scrollHeight" | "scrollTop" | "isConnected">

export function measureSessionScroll(
  target: ScrollGeometry,
  current: ScrollGeometry | undefined,
  following: boolean,
  geometry: Omit<ScrollGeometry, "isConnected"> = target,
) {
  if (following || target !== current || !target.isConnected) return
  const height = geometry.clientHeight
  const max = geometry.scrollHeight - height
  const distance = max - geometry.scrollTop
  const overflow = max > 1
  return { overflow, bottom: !overflow || distance <= 2, jump: overflow && distance > Math.max(400, height) }
}
