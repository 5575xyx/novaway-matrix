// Batch models reprocess their entire input. End a dictation at one Whisper window
// rather than silently dropping older speech or growing inference cost indefinitely.
export const batchSamples = 30 * 16_000
export const backlogSamples = 5 * 16_000

// The port preserves FIFO order. Keep accepting buffered audio until the worklet
// acknowledges the flush, but never wait indefinitely for a suspended audio graph.
export function flushVoiceCapture(capture: AudioWorkletNode | undefined, done: () => void) {
  if (!capture) return done()
  const port = capture.port
  const receive = port.onmessage
  const finish = () => {
    clearTimeout(timer)
    port.onmessage = null
    done()
  }
  const timer = setTimeout(finish, 350)
  port.onmessage = (event) => {
    if (event.data.type === "flushed") return finish()
    if (event.data.type === "audio") receive?.call(port, event)
  }
  port.postMessage({ type: "flush" })
}

// Grow preview spacing with the recording so long utterances don't repeatedly
// re-run inference over almost identical input. The final pass is never delayed.
export function previewDue(total: number, previous: number) {
  return total - previous >= Math.max(24_000, Math.floor(previous / 4))
}
