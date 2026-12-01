import { describe, expect, it } from "bun:test"
import { getAvcCodecString } from "./android-emulator-codec"

describe("getAvcCodecString", () => {
  it("reads profile, compatibility and level from an Annex-B SPS", () => {
    expect(getAvcCodecString(new Uint8Array([0, 0, 0, 1, 0x67, 0x64, 0x00, 0x28, 0xaa]))).toBe("avc1.640028")
  })

  it("reads an AVCDecoderConfigurationRecord", () => {
    expect(getAvcCodecString(new Uint8Array([1, 0x42, 0xe0, 0x1f, 0xff]))).toBe("avc1.42e01f")
  })

  it("returns undefined when there is no SPS", () => {
    expect(getAvcCodecString(new Uint8Array([0, 0, 0, 1, 0x68, 0x11, 0x22, 0x33]))).toBeUndefined()
  })
})
