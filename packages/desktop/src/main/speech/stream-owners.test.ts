import { expect, test } from "bun:test"
import { EventEmitter } from "node:events"
import { createSpeechCache, createStreamOwners } from "./stream-owners"

class WindowOwner extends EventEmitter {
  isCrashed() {
    return false
  }
  isDestroyed() {
    return false
  }
}

function fixture() {
  const owner = new WindowOwner()
  const session = {
    resets: 0,
    resetStream() {
      this.resets++
    },
  }
  const streams = createStreamOwners<string, typeof session>()
  const start = () => streams.start("model", owner, session, async () => {})
  return { owner, session, streams, start }
}

test("another window cannot restart, feed or stop a live model", async () => {
  const f = fixture()
  const other = new WindowOwner()
  await f.start()
  expect(() => f.streams.available("model")).toThrow("正在听写")
  await expect(f.streams.start("model", other, f.session, async () => {})).rejects.toThrow("正在听写")
  for (const finish of [true, false]) {
    await expect(f.streams.use("model", other, finish, async () => "foreign")).rejects.toThrow("当前窗口")
  }
  expect(f.session.resets).toBe(0)
  expect(await f.streams.use("model", f.owner, true, async () => "original")).toBe("original")
  expect(f.owner.eventNames()).toEqual([])
  await f.streams.start("model", other, f.session, async () => {})
  f.streams.dispose()
  expect(other.eventNames()).toEqual([])
})

test("window teardown during native startup resets the late stream once", async () => {
  const f = fixture()
  const gate = Promise.withResolvers<void>()
  const opening = f.streams.start("model", f.owner, f.session, () => gate.promise)
  f.owner.emit("destroyed")
  gate.resolve()
  await expect(opening).rejects.toThrow("窗口已关闭")
  expect(f.session.resets).toBe(1)
  expect(f.owner.eventNames()).toEqual([])
})

test("navigation, crash and teardown remove all listeners across repeated recordings", async () => {
  const f = fixture()
  for (let i = 0; i < 1000; i++) {
    await f.start()
    f.owner.emit(["did-navigate", "render-process-gone", "destroyed"][i % 3])
  }
  expect(f.session.resets).toBe(1000)
  expect(f.owner.eventNames()).toEqual([])
})

test("native failures free the model for another attempt", async () => {
  const f = fixture()
  const fail = async () => {
    throw new Error("failed")
  }
  await expect(f.streams.start("model", f.owner, f.session, fail)).rejects.toThrow("failed")
  for (const finish of [false, true]) {
    await f.start()
    await expect(f.streams.use("model", f.owner, finish, fail)).rejects.toThrow("failed")
  }
  expect(f.session.resets).toBe(3)
  expect(f.owner.eventNames()).toEqual([])
})

test("idle sweep keeps queued and streaming models, releases unused models and reloads on demand", async () => {
  const f = fixture()
  let time = 0
  let queued = true
  const released: string[] = []
  const cache = createSpeechCache<string, { dispose(): void }>(
    (id) => f.streams.has(id) || (id === "batch" && queued),
    () => time,
  )
  const get = (id: string) =>
    cache.get(id, () => ({
      dispose() {
        released.push(id)
      },
    }))
  const model = get("model")
  get("batch")
  get("idle")
  await f.start()
  time = 300_000
  cache.sweep()
  expect(released).toEqual(["idle"])
  expect(get("model")).toBe(model)
  queued = false
  cache.touch("batch")
  await f.streams.use("model", f.owner, true, async () => {})
  cache.touch("model")
  time += 299_999
  cache.sweep()
  expect(released).toEqual(["idle"])
  time++
  cache.sweep()
  expect(released).toEqual(["idle", "model", "batch"])
  expect(get("model")).not.toBe(model)
  cache.dispose()
  cache.dispose()
  expect(released).toEqual(["idle", "model", "batch", "model"])
})
