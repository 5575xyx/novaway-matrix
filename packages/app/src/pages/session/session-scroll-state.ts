type ScrollGeometry = Pick<HTMLElement, "clientHeight" | "scrollHeight" | "scrollTop" | "isConnected">

export function measureSessionScroll(
  target: ScrollGeometry,
  current: ScrollGeometry | undefined,
  following: boolean,
) {
  if (following || target !== current || !target.isConnected) return
  const height = target.clientHeight
  const max = target.scrollHeight - height
  const distance = max - target.scrollTop
  const overflow = max > 1
  return { overflow, bottom: !overflow || distance <= 2, jump: overflow && distance > Math.max(400, height) }
}
