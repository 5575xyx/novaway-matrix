import { expect, test } from "bun:test"
import { NativeVoiceRuntime } from "./native-voice-runtime"
import { LocalVoiceRuntime } from "./local-voice-runtime"

function fixture() {
  const restore: (() => void)[] = []
  const replace = (target: object, key: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(target, key)
    Object.defineProperty(target, key, { configurable: true, value })
    restore.push(() => {
      if (previous) Object.defineProperty(target, key, previous)
      else Reflect.deleteProperty(target, key)
    })
  }
  const calls: string[] = []
  const microphone = Promise.withResolvers<void>()
  const firstFeed = Promise.withResolvers<void>()
  const feeding = Promise.withResolvers<void>()
  const final = Promise.withResolvers<void>()
  const port: {
    onmessage?: (event: { data: { type: string; pcm?: ArrayBuffer } }) => void
    postMessage: (message: { type: string }) => void
  } = { postMessage: () => port.onmessage?.({ data: { type: "flushed" } }) }
  const api = {
    startNativeSpeechStream: async () => {
      calls.push("start")
      return { streaming: true, device: { name: "fixture" } }
    },
    feedNativeSpeechStream: async (_id: string, pcm: Float32Array) => {
      calls.push(`feed:${pcm[0]}`)
      feeding.resolve()
      await firstFeed.promise
      return { full: "partial" }
    },
    stopNativeSpeechStream: async () => {
      calls.push("finalize")
      return { text: "done" }
    },
  }
  replace(window, "api", api)
  replace(navigator, "mediaDevices", {
    getUserMedia: async () => {
      await microphone.promise
      return { getTracks: () => [{ stop: () => calls.push("release") }] }
    },
  })
  replace(globalThis, "Worker", () => {
    throw new Error("unexpected worker startup")
  })
  replace(
    globalThis,
    "AudioContext",
    class {
      constructor() {
        calls.push("context")
      }
      audioWorklet = { addModule: async () => {} }
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} }
      }
      createGain() {
        return { gain: { value: 1 }, connect() {} }
      }
      async resume() {}
      async close() {
        calls.push("close")
      }
    },
  )
  replace(
    globalThis,
    "AudioWorkletNode",
    class {
      port = port
      connect() {}
      disconnect() {}
    },
  )
  return {
    calls,
    port,
    microphone,
    firstFeed,
    feeding,
    final,
    api,
    audio: (value: number) => port.onmessage?.({ data: { type: "audio", pcm: new Float32Array([value]).buffer } }),
    options: {
      model: "fixture",
      language: "",
      onEvent: (event: { type: string }) => {
        if (event.type === "final") final.resolve()
      },
    },
    [Symbol.dispose]() {
      for (const reset of restore.reverse()) reset()
    },
  }
}

for (const Runtime of [NativeVoiceRuntime, LocalVoiceRuntime]) {
  test(`${Runtime.name} releases a late permission grant without starting capture`, async () => {
    using f = fixture()
    const runtime = new Runtime(f.options)
    const pending = runtime.start()
    runtime.stop()
    f.microphone.resolve()
    await pending
    expect(f.calls).toEqual(["release"])
  })
}

test("native stop releases the mic immediately and drains all queued samples before finalizing", async () => {
  using f = fixture()
  const runtime = new NativeVoiceRuntime(f.options)
  f.microphone.resolve()
  await runtime.start()
  f.audio(1)
  await f.feeding.promise
  f.audio(2)
  runtime.stop()
  f.audio(3)
  expect(f.calls).toEqual(["context", "start", "feed:1", "release", "close"])
  f.firstFeed.resolve()
  await f.final.promise
  expect(f.calls.slice(5)).toEqual(["feed:2", "finalize"])
})

test("a native stream that finishes opening after stop is finalized once", async () => {
  using f = fixture()
  const opening = Promise.withResolvers<void>()
  const ready = Promise.withResolvers<void>()
  f.api.startNativeSpeechStream = async () => {
    opening.resolve()
    await ready.promise
    return { streaming: true, device: { name: "fixture" } }
  }
  const runtime = new NativeVoiceRuntime(f.options)
  f.microphone.resolve()
  const start = runtime.start()
  await opening.promise
  runtime.stop()
  ready.resolve()
  await start
  await f.final.promise
  expect(f.calls).toEqual(["context", "release", "close", "finalize"])
})

test("worklet flush delivers the last short frame before native finalization", async () => {
  using f = fixture()
  const runtime = new NativeVoiceRuntime(f.options)
  f.microphone.resolve()
  await runtime.start()
  f.port.postMessage = (message) => expect(message.type).toBe("flush")
  runtime.stop()
  expect(f.calls).toEqual(["context", "start", "release"])
  f.audio(9)
  f.port.onmessage?.({ data: { type: "flushed" } })
  f.audio(10)
  f.firstFeed.resolve()
  await f.final.promise
  expect(f.calls).toEqual(["context", "start", "release", "close", "feed:9", "finalize"])
})

test("slow native recognition stops capture at five seconds of pending samples and drains exactly once", async () => {
  using f = fixture()
  const runtime = new NativeVoiceRuntime(f.options)
  f.microphone.resolve()
  await runtime.start()
  for (let frame = 0; frame < 60; frame++) {
    f.port.onmessage?.({ data: { type: "audio", pcm: new Float32Array(1600).buffer } })
  }
  expect(f.calls).toContain("release")
  f.firstFeed.resolve()
  await f.final.promise
  expect(f.calls.filter((call) => call.startsWith("feed:"))).toHaveLength(50)
  expect(f.calls.at(-1)).toBe("finalize")
})

test("batch recognition finalizes one bounded recording instead of accumulating indefinitely", async () => {
  using f = fixture()
  f.api.startNativeSpeechStream = async () => ({ streaming: false, device: { name: "fixture" } })
  const lengths: number[] = []
  Object.assign(f.api, {
    transcribeNativeSpeech: async (_id: string, pcm: Float32Array) => {
      lengths.push(pcm.length)
      return { text: "done" }
    },
  })
  const runtime = new NativeVoiceRuntime(f.options)
  f.microphone.resolve()
  await runtime.start()
  for (let frame = 0; frame < 320; frame++) {
    f.port.onmessage?.({ data: { type: "audio", pcm: new Float32Array(1600).buffer } })
  }
  await f.final.promise
  expect(lengths).toEqual([480000])
  expect(f.calls).toContain("release")
})
