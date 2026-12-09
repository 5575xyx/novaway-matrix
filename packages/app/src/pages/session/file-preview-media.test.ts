import { describe, expect, it } from "bun:test"
import { getFileMediaPreviewFormat } from "./file-preview-media"

describe("file media preview format", () => {
  it("recognizes supported audio and video paths case-insensitively", () => {
    expect(getFileMediaPreviewFormat("clips/demo.MP4")).toEqual({ kind: "video", mimeType: "video/mp4" })
    expect(getFileMediaPreviewFormat("audio\\voice.FLAC")).toEqual({ kind: "audio", mimeType: "audio/flac" })
  })

  it("ignores paths without a supported media extension", () => {
    expect(getFileMediaPreviewFormat(undefined)).toBeUndefined()
    expect(getFileMediaPreviewFormat("clips/demo.txt")).toBeUndefined()
  })
})
