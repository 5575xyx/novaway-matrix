import { describe, expect, test } from "bun:test"
import { terminalWriter } from "./terminal-writer"

describe("terminalWriter", () => {
  test("destroying a terminal releases waiters and prevents late writes after disposal", () => {
    const tasks: VoidFunction[] = []
    const writes: string[] = []
    const writer = terminalWriter(
      (data, done) => {
        writes.push(data)
        done?.()
      },
      (fn) => fn(),
      (fn) => tasks.push(fn),
    )
    writer.push("x".repeat(65536))
    let settled = 0
    writer.flush(() => settled++)
    writer.stop()
    writer.stop()
    writer.push("late")
    for (const task of tasks) task()
    expect(writes).toHaveLength(1)
    expect(settled).toBe(1)
  })

  test("yields between large writes and flushes once after the entire ordered stream", () => {
    const writes: string[] = []
    const tasks: VoidFunction[] = []
    const writer = terminalWriter(
      (data, done) => {
        writes.push(data)
        done?.()
      },
      (fn) => fn(),
      (fn) => tasks.push(fn),
    )
    const input = "a".repeat(32767) + "🚀中文".repeat(20000)
    writer.push(input)
    writer.push("end")
    let flushed = 0
    writer.flush(() => flushed++)
    expect(flushed).toBe(0)
    expect(writes).toHaveLength(1)
    while (tasks.length) tasks.shift()!()
    expect(writes.every((data) => data.length <= 32768 && !/[\ud800-\udbff]$/.test(data))).toBe(true)
    expect(writes.join("")).toBe(input + "end")
    expect(flushed).toBe(1)
  })

  test("drains many small chunks without losing data while a write is in progress", async () => {
    const writes: string[] = []
    const writer = terminalWriter((data, done) => {
      writes.push(data)
      queueMicrotask(() => done?.())
    })
    writer.push("start")
    await Promise.resolve()
    const chunks = Array.from({ length: 20000 }, (_, i) => i + "\n")
    for (const chunk of chunks) writer.push(chunk)
    await new Promise<void>((resolve) => writer.flush(resolve))
    expect(writes.join("")).toBe("start" + chunks.join(""))
    expect(Math.max(...writes.map((s) => s.length))).toBeLessThanOrEqual(32768)
  })

  test("buffers and flushes once per schedule", () => {
    const calls: string[] = []
    const scheduled: VoidFunction[] = []
    const writer = terminalWriter(
      (data, done) => {
        calls.push(data)
        done?.()
      },
      (flush) => scheduled.push(flush),
    )

    writer.push("a")
    writer.push("b")
    writer.push("c")

    expect(calls).toEqual([])
    expect(scheduled).toHaveLength(1)

    scheduled[0]?.()
    expect(calls).toEqual(["abc"])
  })

  test("flush is a no-op when empty", () => {
    const calls: string[] = []
    const writer = terminalWriter(
      (data, done) => {
        calls.push(data)
        done?.()
      },
      (flush) => flush(),
    )
    writer.flush()
    expect(calls).toEqual([])
  })

  test("flush waits for pending write completion", () => {
    const calls: string[] = []
    let done: VoidFunction | undefined
    const writer = terminalWriter(
      (data, finish) => {
        calls.push(data)
        done = finish
      },
      (flush) => flush(),
    )

    writer.push("a")

    let settled = false
    writer.flush(() => {
      settled = true
    })

    expect(calls).toEqual(["a"])
    expect(settled).toBe(false)

    done?.()
    expect(settled).toBe(true)
  })
})
