import { expect, test } from "bun:test"
import { runInNewContext } from "node:vm"

const source = await Bun.file(new URL("./voice-capture.worklet.js", import.meta.url)).text()

for (const rate of [16000, 44100, 48000]) {
  test(`voice worklet preserves resampling phase and flushes the tail exactly once at ${rate} Hz`, () => {
    const output: number[] = []
    const events: string[] = []
    const port = {
      onmessage: (_event: { data: { type: string } }) => {},
      postMessage: (event: { type: string; pcm?: ArrayBuffer }) => {
        events.push(event.type)
        if (event.pcm) output.push(...new Float32Array(event.pcm))
      },
    }
    type Processor = { process: (inputs: Float32Array[][]) => boolean }
    const processor: Processor = runInNewContext(source, {
      sampleRate: rate,
      AudioWorkletProcessor: class {
        port = port
      },
      registerProcessor: (_name: string, Type: new () => Processor) => new Type(),
    })
    const input = Float32Array.from({ length: 12937 }, (_, index) => index)
    for (let i = 0; i < input.length; i += 128) processor.process([[input.subarray(i, i + 128)]])
    port.onmessage({ data: { type: "flush" } })
    port.onmessage({ data: { type: "flush" } })
    expect(processor.process([[input]])).toBe(false)
    expect(events.at(-1)).toBe("flushed")
    expect(events.filter((e) => e === "flushed")).toHaveLength(1)
    expect(output).toHaveLength(Math.ceil((input.length * 16000) / rate))
    const error = output.reduce(
      (max, value, i) => Math.max(max, Math.abs(value - Math.min(input.length - 1, (i * rate) / 16000))),
      0,
    )
    expect(error).toBeLessThan(0.001)
  })
}
