import { preloadVoiceModel } from "./voice-model-runtime"

export type VoiceModel = {
  id: string
  label: string
  summary: "tiny" | "small" | "turbo"
}

export const VOICE_MODELS: readonly VoiceModel[] = [
  {
    id: "Xenova/whisper-tiny",
    label: "Whisper Tiny",
    summary: "tiny",
  },
  {
    id: "Xenova/whisper-small",
    label: "Whisper Small",
    summary: "small",
  },
  {
    id: "onnx-community/whisper-large-v3-turbo",
    label: "Whisper Large v3 Turbo",
    summary: "turbo",
  },
] as const

const STORAGE_PREFIX = "novaway.voice.model.ready."

export function voiceModelReady(id: string) {
  try {
    return globalThis.localStorage?.getItem(STORAGE_PREFIX + id) === "1"
  } catch {
    return false
  }
}

export function markVoiceModelReady(id: string) {
  try {
    globalThis.localStorage?.setItem(STORAGE_PREFIX + id, "1")
  } catch {
    // Browser storage may be disabled; the Transformers cache still works.
  }
}

export type VoiceModelDownloadStatus = {
  state: "idle" | "downloading" | "ready" | "error"
  type: "status" | "error"
  status?: string
  progress?: number
  device?: "webgpu" | "wasm" | "native-gpu"
  message?: string
}

export async function downloadVoiceModel(id: string, onProgress: (status: VoiceModelDownloadStatus) => void) {
  onProgress({ state: "downloading", type: "status", status: "loading-model" })
  try {
    await preloadVoiceModel(id, (event) =>
      onProgress({
        state: event.type === "status" && event.status === "ready" ? "ready" : "downloading",
        ...event,
      }),
    )
    markVoiceModelReady(id)
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "模型下载失败"
    onProgress({ state: "error", type: "error", message })
    throw cause
  }
}
