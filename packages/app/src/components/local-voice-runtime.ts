import { batchSamples, flushVoiceCapture } from "./voice-capture"

export type LocalVoiceRuntimeEvent =
  | { type: "status"; status: string; device?: "webgpu" | "wasm"; progress?: number }
  | { type: "partial"; text: string }
  | { type: "final"; text: string }
  | { type: "level"; level: number }
  | { type: "error"; message: string }

export type LocalVoiceRuntimeOptions = {
  model: string
  language: string
  onEvent: (event: LocalVoiceRuntimeEvent) => void
  silenceStopMs?: number
}

/**
 * Browser-local Whisper runtime.
 * AudioWorklet produces 16 kHz mono PCM and a module worker owns model
 * loading/inference. Transformers.js uses the browser Cache API for ONNX
 * weights, tries WebGPU first, and falls back to WASM/CPU.
 */
export class LocalVoiceRuntime {
  private readonly options: LocalVoiceRuntimeOptions
  private stream?: MediaStream
  private context?: AudioContext
  private source?: MediaStreamAudioSourceNode
  private capture?: AudioWorkletNode
  private worker?: Worker
  private bufferedSamples = 0
  private limitReached = false
  private stopping = false
  private disposed = false
  private heardVoice = false
  private lastVoiceAt = 0
  private silenceTimer?: ReturnType<typeof setInterval>

  constructor(options: LocalVoiceRuntimeOptions) {
    this.options = options
  }

  async start() {
    this.heardVoice = false
    this.lastVoiceAt = 0
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined" || typeof Worker === "undefined") {
      throw new Error("当前浏览器不支持 AudioWorklet 本地语音运行时")
    }
    this.options.onEvent({ type: "status", status: "requesting-microphone" })
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    if (this.stopping || this.disposed) {
      stream.getTracks().forEach((track) => track.stop())
      return
    }
    this.stream = stream
    this.context = new AudioContext({ latencyHint: "interactive", sampleRate: 16_000 })
    await this.context.audioWorklet.addModule(new URL("./voice-capture.worklet.js", import.meta.url))
    if (this.stopping || this.disposed) {
      this.dispose()
      return
    }

    this.worker = new Worker(new URL("./voice-stt.worker.ts", import.meta.url), { type: "module" })
    this.worker.onerror = () => {
      if (this.disposed) return
      this.dispose()
      this.options.onEvent({ type: "error", message: "本地语音运行时意外停止，请重试" })
    }
    this.worker.onmessage = (event: MessageEvent<LocalVoiceRuntimeEvent>) => {
      if (this.disposed) return
      this.options.onEvent(event.data)
      if (event.data.type === "final" || event.data.type === "error") this.dispose()
    }
    this.worker.postMessage({ type: "start", model: this.options.model, language: this.options.language })

    this.source = this.context.createMediaStreamSource(this.stream)
    this.capture = new AudioWorkletNode(this.context, "novaway-voice-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: "explicit",
      channelInterpretation: "speakers",
    })
    this.capture.port.onmessage = (
      event: MessageEvent<{ type: "audio"; pcm: ArrayBuffer } | { type: "level"; level: number }>,
    ) => {
      if (this.disposed || this.limitReached) return
      if (event.data.type === "level") {
        if (event.data.level >= 0.015) {
          this.heardVoice = true
          this.lastVoiceAt = performance.now()
        }
        this.options.onEvent(event.data)
        return
      }
      if (!this.worker) return
      this.bufferedSamples += event.data.pcm.byteLength / Float32Array.BYTES_PER_ELEMENT
      this.worker.postMessage({ type: "audio", pcm: event.data.pcm }, [event.data.pcm])
      if (this.bufferedSamples >= batchSamples) {
        this.limitReached = true
        this.options.onEvent({ type: "status", status: "batch-limit" })
        this.stop()
      }
    }
    this.source.connect(this.capture)
    const silence = this.context.createGain()
    silence.gain.value = 0
    this.capture.connect(silence)
    silence.connect(this.context.destination)
    await this.context.resume()
    if (this.stopping || this.disposed) return
    const silenceStopMs = this.options.silenceStopMs
    if (silenceStopMs && silenceStopMs > 0) {
      this.silenceTimer = setInterval(() => {
        if (
          this.heardVoice &&
          performance.now() - this.lastVoiceAt >= silenceStopMs &&
          !this.stopping &&
          !this.disposed
        ) {
          this.stop()
        }
      }, 200)
    }
  }

  stop() {
    if (this.disposed || this.stopping) return !!this.worker
    this.stopping = true
    if (this.silenceTimer) clearInterval(this.silenceTimer)
    this.silenceTimer = undefined
    this.source?.disconnect()
    this.stream?.getTracks().forEach((track) => track.stop())
    this.source = undefined
    this.stream = undefined
    flushVoiceCapture(this.capture, () => {
      if (this.disposed) return
      this.capture?.disconnect()
      void this.context?.close()
      this.context = undefined
      this.capture = undefined
      this.worker?.postMessage({ type: "stop" })
    })
    return !!this.worker
  }

  private dispose() {
    if (this.disposed) return
    this.disposed = true
    if (this.silenceTimer) clearInterval(this.silenceTimer)
    this.silenceTimer = undefined
    this.source?.disconnect()
    if (this.capture) this.capture.port.onmessage = null
    this.capture?.disconnect()
    this.stream?.getTracks().forEach((track) => track.stop())
    void this.context?.close()
    this.worker?.terminate()
    this.worker = undefined
    this.source = undefined
    this.capture = undefined
    this.stream = undefined
    this.context = undefined
  }
}
