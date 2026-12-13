import { expect, spyOn, test } from "bun:test"
import { LarkChannel } from "@larksuiteoapi/node-sdk"
import { FeishuReplyClient } from "../../src/office/feishu"

test("a shared Feishu transport keeps workspace recipients separate across rebind and teardown", async () => {
  const connect = spyOn(LarkChannel.prototype, "connect").mockResolvedValue(undefined)
  const disconnect = spyOn(LarkChannel.prototype, "disconnect").mockResolvedValue(undefined)
  const first = new FeishuReplyClient()
  const second = new FeishuReplyClient()
  const options = { appId: "test-app", appSecret: "fixture", onMessage: () => {} }
  try {
    await first.start({ ...options, userId: "alice" })
    await second.start({ ...options, userId: "bob" })
    expect(connect).toHaveBeenCalledTimes(1)
    expect(first.userId).toBe("alice")
    expect(second.userId).toBe("bob")
    await first.start(options)
    expect(first.userId).toBeUndefined()
    first.setUserId("carol")
    expect(second.userId).toBe("bob")
    await first.start({ ...options, appSecret: "rotated", userId: "carol" })
    expect(connect).toHaveBeenCalledTimes(2)
    await second.stop()
    expect(disconnect).toHaveBeenCalledTimes(1)
    expect(first.isStarted).toBeTrue()
    await first.stop()
    expect(disconnect).toHaveBeenCalledTimes(2)
  } finally {
    await Promise.all([first.stop(), second.stop()])
    connect.mockRestore()
    disconnect.mockRestore()
  }
})
