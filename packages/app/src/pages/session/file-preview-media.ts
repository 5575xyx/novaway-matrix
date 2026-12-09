export type FileMediaPreviewKind = "audio" | "video"

const MEDIA_PREVIEW_FORMATS: Readonly<Record<string, { kind: FileMediaPreviewKind; mimeType: string }>> = {
  mp4: { kind: "video", mimeType: "video/mp4" },
  mov: { kind: "video", mimeType: "video/quicktime" },
  webm: { kind: "video", mimeType: "video/webm" },
  m4v: { kind: "video", mimeType: "video/x-m4v" },
  mp3: { kind: "audio", mimeType: "audio/mpeg" },
  wav: { kind: "audio", mimeType: "audio/wav" },
  m4a: { kind: "audio", mimeType: "audio/mp4" },
  ogg: { kind: "audio", mimeType: "audio/ogg" },
  opus: { kind: "audio", mimeType: "audio/opus" },
  flac: { kind: "audio", mimeType: "audio/flac" },
  weba: { kind: "audio", mimeType: "audio/webm" },
}

export const FILE_MEDIA_PREVIEW_MAX_BYTES = 8 * 1024 * 1024

export function getFileMediaPreviewFormat(path: string | undefined) {
  if (!path) return undefined
  const extension = path.replace(/\\/g, "/").toLowerCase().split("/").at(-1)?.split(".").at(-1)
  return extension ? MEDIA_PREVIEW_FORMATS[extension] : undefined
}

export function fileMediaPreviewSource(url: string | undefined) {
  return url || undefined
}
