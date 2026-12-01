import { describe, expect, it } from "bun:test"
import { encodeScrcpyKey, encodeScrcpyTap, encodeScrcpyText } from "./scrcpy-control-protocol"

describe("Scrcpy control messages", () => {
  it("encodes touch down/up with display coordinates", () => {
    const message = encodeScrcpyTap(12, 34, 1080, 2400)
    expect(message).toHaveLength(64)
    expect(message.readUInt8(0)).toBe(2)
    expect(message.readUInt8(1)).toBe(0)
    expect(message.readInt32BE(10)).toBe(12)
    expect(message.readInt32BE(14)).toBe(34)
    expect(message.readUInt16BE(18)).toBe(1080)
    expect(message.readUInt16BE(20)).toBe(2400)
    expect(message.readUInt8(33)).toBe(1)
  })

  it("encodes key down and up", () => {
    const message = encodeScrcpyKey(4)
    expect(message).toHaveLength(28)
    expect(message.readUInt8(0)).toBe(0)
    expect(message.readInt32BE(2)).toBe(4)
    expect(message.readUInt8(14)).toBe(0)
    expect(message.readUInt8(15)).toBe(1)
  })

  it("splits unicode text on 300-byte message boundaries", () => {
    const messages = encodeScrcpyText("你".repeat(101))
    expect(messages).toHaveLength(2)
    expect(messages[0].readUInt32BE(1)).toBe(300)
    expect(messages[1].readUInt32BE(1)).toBe(3)
  })
})
