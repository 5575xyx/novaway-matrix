export function pluginFrameIdentity(pluginID: string, source: string | undefined) {
  return source ? JSON.stringify([pluginID, source]) : undefined
}

export function pluginFrameIsCurrent(
  loaded: string | undefined,
  expected: string | undefined,
  current: string | undefined,
) {
  return !!current && loaded === expected && expected === current
}

export function sendPluginViewInit(
  frame: { postMessage(message: unknown, targetOrigin: "*"): void } | undefined,
  loaded: string | undefined,
  expected: string | undefined,
  current: string | undefined,
  message: unknown,
) {
  if (!frame || !pluginFrameIsCurrent(loaded, expected, current)) return false
  frame.postMessage(message, "*")
  return true
}
