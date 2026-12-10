// Derived from stablyai/orca Scrcpy v2.4 control protocol (MIT), adapted for NovaWay.
// Wire fields are big-endian, matching the pinned Scrcpy server's ByteBuffer protocol.
const INJECT_KEYCODE = 0
const INJECT_TEXT = 1
const INJECT_TOUCH_EVENT = 2
const POINTER_ID_GENERIC_FINGER = BigInt.asUintN(64, -2n)
const BUTTON_PRIMARY = 1

export function encodeScrcpyTap(x: number, y: number, width: number, height: number): Buffer {
  const down = encodeScrcpyTouchEvent("down", x, y, width, height)
  const up = encodeScrcpyTouchEvent("up", x, y, width, height)
  return Buffer.concat([down, up])
}

export function encodeScrcpyTouchEvent(
  action: "down" | "move" | "up",
  x: number,
  y: number,
  width: number,
  height: number,
): Buffer {
  const code = action === "down" ? 0 : action === "up" ? 1 : 2
  const bytes = Buffer.alloc(32)
  bytes.writeUInt8(INJECT_TOUCH_EVENT, 0)
  bytes.writeUInt8(code, 1)
  bytes.writeBigUInt64BE(POINTER_ID_GENERIC_FINGER, 2)
  bytes.writeInt32BE(x, 10)
  bytes.writeInt32BE(y, 14)
  bytes.writeUInt16BE(width, 18)
  bytes.writeUInt16BE(height, 20)
  bytes.writeUInt16BE(action === "up" ? 0 : 0xffff, 22)
  bytes.writeUInt32BE(BUTTON_PRIMARY, 24)
  bytes.writeUInt32BE(action === "up" ? 0 : BUTTON_PRIMARY, 28)
  return bytes
}

export function encodeScrcpyKey(keycode: number): Buffer {
  const encode = (action: number) => {
    const bytes = Buffer.alloc(14)
    bytes.writeUInt8(INJECT_KEYCODE, 0)
    bytes.writeUInt8(action, 1)
    bytes.writeInt32BE(keycode, 2)
    return bytes
  }
  return Buffer.concat([encode(0), encode(1)])
}

export function encodeScrcpyText(text: string): Buffer[] {
  const chunks: Buffer[] = []
  let part = ""
  let size = 0
  for (const character of text) {
    const bytes = Buffer.byteLength(character, "utf8")
    if (size + bytes > 300 && part) {
      chunks.push(encodeTextPacket(part))
      part = ""
      size = 0
    }
    part += character
    size += bytes
  }
  if (part) chunks.push(encodeTextPacket(part))
  return chunks
}

function encodeTextPacket(text: string): Buffer {
  const payload = Buffer.from(text, "utf8")
  const message = Buffer.alloc(5 + payload.length)
  message.writeUInt8(INJECT_TEXT, 0)
  message.writeUInt32BE(payload.length, 1)
  payload.copy(message, 5)
  return message
}
