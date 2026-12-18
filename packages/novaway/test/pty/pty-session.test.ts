import { describe, expect } from "bun:test"
import { Bus } from "../../src/bus"
import { Config } from "../../src/config/config"
import { Plugin } from "../../src/plugin"
import { Pty } from "../../src/pty"
import type { PtyID } from "../../src/pty/schema"
import { Effect, Layer, Queue } from "effect"
import { pollWithTimeout, testEffect } from "../lib/effect"
import { reloadInstance, TestInstance, testInstanceStoreLayer } from "../fixture/fixture"
import path from "node:path"

type PtyEvent = { type: "created" | "exited" | "deleted"; id: PtyID }

const it = testEffect(
  Pty.layer.pipe(
    Layer.provideMerge(testInstanceStoreLayer),
    Layer.provideMerge(Bus.layer),
    Layer.provideMerge(Config.defaultLayer),
    Layer.provideMerge(Plugin.defaultLayer),
  ),
)
const ptyTest = process.platform === "win32" ? it.instance.skip : it.instance

const subscribePtyEvents = Effect.fn("PtySessionTest.subscribePtyEvents")(function* () {
  const bus = yield* Bus.Service
  const events = yield* Queue.unbounded<PtyEvent>()

  const subscribe = <A>(effect: Effect.Effect<() => void, never, A>) =>
    Effect.acquireRelease(effect, (off) => Effect.sync(off))

  yield* subscribe(
    bus.subscribeCallback(Pty.Event.Created, (evt) => {
      Queue.offerUnsafe(events, { type: "created", id: evt.properties.info.id })
    }),
  )
  yield* subscribe(
    bus.subscribeCallback(Pty.Event.Exited, (evt) => {
      Queue.offerUnsafe(events, { type: "exited", id: evt.properties.id })
    }),
  )
  yield* subscribe(
    bus.subscribeCallback(Pty.Event.Deleted, (evt) => {
      Queue.offerUnsafe(events, { type: "deleted", id: evt.properties.id })
    }),
  )

  return events
})

const createPty = Effect.fn("PtySessionTest.createPty")(function* (input: Pty.CreateInput) {
  const pty = yield* Pty.Service
  return yield* Effect.acquireRelease(pty.create(input), (info) => pty.remove(info.id).pipe(Effect.ignore))
})

const waitForEvents = (events: Queue.Queue<PtyEvent>, id: PtyID, count: number) => {
  return Effect.gen(function* () {
    const picked: Array<PtyEvent["type"]> = []
    while (picked.length < count) {
      const evt = yield* Queue.take(events)
      if (evt.id === id) picked.push(evt.type)
    }
    return picked
  }).pipe(
    Effect.timeoutOrElse({
      duration: "5 seconds",
      orElse: () => Effect.fail(new Error("timeout waiting for pty events")),
    }),
  )
}

describe("pty", () => {
  const windows = process.platform === "win32" ? it.instance : it.instance.skip
  windows(
    "a Windows shell exits in order without closing the adjacent terminal",
    () =>
      Effect.gen(function* () {
        const pty = yield* Pty.Service
        const events = yield* subscribePtyEvents()
        const command = process.env.ComSpec ?? "cmd.exe"
        const first = yield* createPty({ command, args: ["/d", "/q"] })
        const second = yield* createPty({ command, args: ["/d", "/q"] })
        expect(yield* waitForEvents(events, first.id, 1)).toEqual(["created"])
        yield* pty.write(first.id, "exit\r")
        expect(yield* waitForEvents(events, first.id, 2)).toEqual(["exited", "deleted"])
        expect(yield* pty.get(first.id)).toBeUndefined()
        expect((yield* pty.get(second.id))?.status).toBe("running")
        yield* pty.write(second.id, "exit\r")
        expect(yield* waitForEvents(events, second.id, 2)).toEqual(["exited", "deleted"])
      }),
    { git: true },
  )
  for (const action of ["remove", "reload", "exit"] as const)
    windows(
      `Windows terminal ${action} stops detached children and preserves the replacement socket until teardown`,
      () =>
        Effect.gen(function* () {
          const pty = yield* Pty.Service
          const { directory } = yield* TestInstance
          const marker = Bun.file(path.join(directory, "leaf.pid"))
          yield* Effect.promise(() =>
            Bun.write(
              path.join(directory, "leaf.js"),
              "require('fs').writeFileSync('leaf.pid',String(process.pid));setTimeout(()=>{},20000)",
            ),
          )
          yield* Effect.promise(() =>
            Bun.write(
              path.join(directory, "parent.js"),
              "require('child_process').spawn(process.execPath,['leaf.js'],{stdio:'ignore',detached:true}).unref();" +
                "const timer=setInterval(()=>{if(require('fs').existsSync('finish'))clearInterval(timer)},25)",
            ),
          )
          const info = yield* createPty({ command: process.execPath, args: ["parent.js"], cwd: directory })
          const data = {}
          const closed: string[] = []
          const socket = (name: string) => ({ data, readyState: 1, send() {}, close: () => closed.push(name) })
          const old = yield* pty.connect(info.id, socket("old"))
          const replacement = socket("current")
          const recycled = yield* pty.connect(info.id, replacement)
          const current = yield* pty.connect(info.id, replacement)
          expect(current).toBeDefined()
          old?.onClose()
          recycled?.onClose()
          const pid = yield* pollWithTimeout(
            Effect.promise(async () => {
              const value = await marker.text().then(Number, () => 0)
              return Number.isSafeInteger(value) && value > 0 ? value : undefined
            }),
            "detached process did not start",
            "5 seconds",
          )
          if (action === "exit") {
            yield* Effect.promise(() => Bun.write(path.join(directory, "finish"), "exit"))
            yield* pollWithTimeout(
              Effect.sync(() => (closed.length ? true : undefined)),
              "terminal did not exit",
              "5 seconds",
            )
          } else if (action === "reload") yield* reloadInstance({ directory })
          else yield* pty.remove(info.id)
          expect(closed).toEqual(["current"])
          yield* pollWithTimeout(
            Effect.sync(() => {
              for (const id of [info.pid, pid]) {
                try {
                  process.kill(id, 0)
                  return undefined
                } catch (error) {
                  if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
                }
              }
              return true
            }),
            "terminal descendant survived removal",
            "5 seconds",
          )
        }),
      { git: true },
    )

  ptyTest(
    "publishes created, exited, deleted in order for a short-lived process",
    () =>
      Effect.gen(function* () {
        const events = yield* subscribePtyEvents()
        const info = yield* createPty({
          command: "/usr/bin/env",
          args: ["sh", "-c", "sleep 0.1"],
          title: "sleep",
        })

        expect(yield* waitForEvents(events, info.id, 3)).toEqual(["created", "exited", "deleted"])
      }),
    { git: true },
  )

  ptyTest(
    "publishes created, exited, deleted in order for /bin/sh + remove",
    () =>
      Effect.gen(function* () {
        const pty = yield* Pty.Service
        const events = yield* subscribePtyEvents()
        const info = yield* createPty({ command: "/bin/sh", title: "sh" })

        expect(yield* waitForEvents(events, info.id, 1)).toEqual(["created"])
        yield* pty.write(info.id, "exit\n")
        expect(yield* waitForEvents(events, info.id, 2)).toEqual(["exited", "deleted"])
        yield* pty.remove(info.id)
      }),
    { git: true },
  )
})
