import { expect, test, mock } from "bun:test"
import { pluginFrameIdentity, pluginFrameIsCurrent, sendPluginViewInit } from "./plugin-view-bridge"

test("plugin view init data is scoped to the loaded plugin and URL generation", () => {
  const oldFrame = pluginFrameIdentity("plugin-a", "https://a.example/view")
  const nextFrame = pluginFrameIdentity("plugin-b", "https://b.example/view")
  const postMessage = mock((_message: unknown, _target: string) => {})
  const target = { postMessage: (message: unknown, _target: "*") => postMessage(message, "*") }

  expect(sendPluginViewInit(target, undefined, oldFrame, oldFrame, { secret: "a" })).toBe(false)
  expect(sendPluginViewInit(target, oldFrame, oldFrame, nextFrame, { secret: "b" })).toBe(false)
  expect(postMessage).not.toHaveBeenCalled()
  expect(sendPluginViewInit(target, nextFrame, nextFrame, nextFrame, { secret: "b" })).toBe(true)
  expect(postMessage).toHaveBeenCalledTimes(1)
  expect(postMessage.mock.calls[0]?.[0]).toEqual({ secret: "b" })
})

test("stale frames cannot send actions after their plugin source changes", () => {
  const oldFrame = pluginFrameIdentity("plugin-a", "https://a.example/view")
  const nextFrame = pluginFrameIdentity("plugin-a", "https://a.example/v2")
  expect(pluginFrameIsCurrent(oldFrame, oldFrame, oldFrame)).toBe(true)
  expect(pluginFrameIsCurrent(oldFrame, oldFrame, nextFrame)).toBe(false)
  expect(pluginFrameIsCurrent(undefined, nextFrame, nextFrame)).toBe(false)
})
