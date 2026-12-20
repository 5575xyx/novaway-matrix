import { Ghostty, Terminal } from "ghostty-web"
import { SerializeAddon } from "../src/addons/serialize"
import { nextTerminalTask } from "../src/utils/terminal-writer"

const term = new Terminal({ cols: 120, rows: 35, scrollback: 10_000, ghostty: await Ghostty.load() })
const addon = new SerializeAddon()
term.loadAddon(addon)
const container = document.createElement("div")
document.body.appendChild(container)
term.open(container)

try {
  const history = "\x1b[32mBUILD\x1b[0m compiling file sample.ts\r\n".repeat(4000)
  await new Promise<void>((resolve) => term.write(history, resolve))
  for (let run = 1; run <= 5; run++) {
    const begin = performance.now()
    const expected = addon.serialize()
    const start = performance.now()
    let previous = start
    const slices: number[] = []
    const actual = await addon.serializeAsync(new AbortController().signal, async () => {
      slices.push(performance.now() - previous)
      await new Promise<void>(nextTerminalTask)
      previous = performance.now()
    })
    const end = performance.now()
    slices.push(end - previous)
    if (actual !== expected) throw new Error("Terminal snapshots differ")
    console.info({
      run,
      syncMs: start - begin,
      elapsedMs: end - start,
      maxSliceMs: Math.max(...slices),
      slices: slices.length,
    })
  }
} finally {
  term.dispose()
  container.remove()
}
