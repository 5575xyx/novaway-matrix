import { afterEach, describe, expect, test, vi } from "bun:test"
import { createOfficeEditorLifecycle } from "./office-editor-lifecycle"
import type { OfficeEditorContext } from "./office-editor-host"
import {
  confirmOfficeEditorClose,
  registerOfficeEditorSave,
  saveOfficeEditor,
  snapshotOfficeEditor,
} from "./office-editor-session"
import {
  attachOfficeEditor,
  detachOfficeEditor,
  disposeOfficeEditor,
  disposeOfficeEditorsForDirectory,
  officeEditorKey,
  officeTabKey,
  peekOfficeEditor,
  putOfficeEditor,
  reconcileOfficeEditors,
  registerKeepAliveCloseGuard,
  trimParked,
  type KeepAliveEntry,
} from "./office-editor-keepalive"

const DIR = "E:/keepalive-test"

function entry(path: string, tabPath = path, save: () => Promise<Uint8Array> = async () => new Uint8Array([2])) {
  let context!: OfficeEditorContext
  let disposed = 0
  const container = document.createElement("div")
  const session = createOfficeEditorLifecycle({
    context: { container, name: path, bytes: new Uint8Array([1]) },
    mount: async (ctx) => {
      context = ctx
      return { save, dispose: () => disposed++ }
    },
    write: async () => {},
    onDirty: () => {},
    onIdle: trimParked,
  })
  const e: KeepAliveEntry = {
    key: officeEditorKey(DIR, path),
    path,
    tabPath,
    base64: "AAE=",
    container,
    session,
    ready: session.ready,
    attached: false,
    bindings: { write: async () => {} },
  }
  return { e, context: () => context, disposed: () => disposed }
}

afterEach(() => disposeOfficeEditorsForDirectory(DIR))

describe("Office editor keep-alive cache", () => {
  test("detach parks the editor off-DOM without disposing; reattach reuses the same live instance", async () => {
    const { e, disposed } = entry("a.docx")
    await e.ready
    const firstParent = document.createElement("div")
    firstParent.appendChild(e.container)
    putOfficeEditor(e)
    e.attached = true

    detachOfficeEditor(e)
    expect(e.container.parentElement).toBeNull()
    expect(e.attached).toBe(false)
    expect(disposed()).toBe(0)
    expect(peekOfficeEditor(e.key)).toBe(e)

    // 切回来：挂到新的挂载点，仍是同一个实例，未重建。
    const secondParent = document.createElement("div")
    const cached = peekOfficeEditor(e.key)!
    secondParent.appendChild(cached.container)
    expect(cached).toBe(e)
    expect(cached.container.parentElement).toBe(secondParent)
    expect(disposed()).toBe(0)
  })

  test("dirty state survives a detach/reattach cycle", async () => {
    const { e, context } = entry("dirty.docx")
    await e.ready
    putOfficeEditor(e)
    context().onDirty(true)
    detachOfficeEditor(e)
    expect(peekOfficeEditor(e.key)!.session.dirty()).toBe(true)
  })

  test("a session reset preserves unsaved work until close is confirmed", async () => {
    const item = entry("unsaved-switch.docx")
    await item.e.ready
    putOfficeEditor(item.e)
    registerKeepAliveCloseGuard(item.e, async () => true)
    item.context().onDirty(true)
    detachOfficeEditor(item.e)
    reconcileOfficeEditors(DIR, new Set())
    expect(item.disposed()).toBe(0)
    expect(await confirmOfficeEditorClose(item.e.path, DIR)).toBe(true)
    reconcileOfficeEditors(DIR, new Set())
    expect(item.disposed()).toBe(1)
  })

  test("unsaved detached documents block reload and restart until saved or disposed", async () => {
    const { e, context } = entry("unsaved.docx")
    await e.ready
    putOfficeEditor(e)
    const canUnload = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))
    const canRestart = () => window.dispatchEvent(new Event("novaway:check-office-dirty", { cancelable: true }))
    expect(canUnload()).toBe(true)
    expect(canRestart()).toBe(true)

    context().onDirty(true)
    detachOfficeEditor(e)
    expect(canUnload()).toBe(false)
    expect(canRestart()).toBe(false)

    await e.session.save()
    expect(canUnload()).toBe(true)
    expect(canRestart()).toBe(true)

    context().onDirty(true)
    disposeOfficeEditor(e.key)
    expect(canUnload()).toBe(true)
    expect(canRestart()).toBe(true)
  })

  test("dispose releases the editor and unregisters its close guard", async () => {
    const { e, context, disposed } = entry("close.docx")
    await e.ready
    putOfficeEditor(e)
    let confirmed = 0
    registerKeepAliveCloseGuard(e, async () => {
      confirmed++
      return false
    })
    context().onDirty(true)
    expect(await confirmOfficeEditorClose("close.docx", DIR)).toBe(false)
    expect(confirmed).toBe(1)

    disposeOfficeEditor(e.key)
    expect(disposed()).toBe(1)
    expect(peekOfficeEditor(e.key)).toBeUndefined()
    // 守卫已注销：关闭不再拦截。
    expect(await confirmOfficeEditorClose("close.docx", DIR)).toBe(true)
    expect(confirmed).toBe(1)
  })

  test("close guard allows closing a clean editor without prompting", async () => {
    const { e } = entry("clean.docx")
    await e.ready
    putOfficeEditor(e)
    let confirmed = 0
    registerKeepAliveCloseGuard(e, async () => {
      confirmed++
      return false
    })
    expect(await confirmOfficeEditorClose("clean.docx", DIR)).toBe(true)
    expect(confirmed).toBe(0)
  })

  test("reconcile disposes only editors whose tab is no longer open", async () => {
    const a = entry("keep.docx")
    const b = entry("gone.docx")
    await Promise.all([a.e.ready, b.e.ready])
    putOfficeEditor(a.e)
    putOfficeEditor(b.e)
    reconcileOfficeEditors(DIR, new Set(["keep.docx"]))
    expect(peekOfficeEditor(a.e.key)).toBe(a.e)
    expect(peekOfficeEditor(b.e.key)).toBeUndefined()
    expect(b.disposed()).toBe(1)
    expect(a.disposed()).toBe(0)
  })

  test("reconcile aligns legacy editors by tab path, not the converted mount path", async () => {
    const { e, disposed } = entry("report-edited-123.docx", "report.doc")
    await e.ready
    putOfficeEditor(e)
    expect(officeTabKey(e)).toBe(officeEditorKey(DIR, "report.doc"))
    reconcileOfficeEditors(DIR, new Set(["report.doc"]))
    expect(peekOfficeEditor(e.key)).toBe(e)
    expect(disposed()).toBe(0)
    reconcileOfficeEditors(DIR, new Set())
    expect(disposed()).toBe(1)
  })

  test("putting a new editor for the same tab disposes the orphaned previous instance", async () => {
    const old = entry("legacy-edited-1.docx", "legacy.doc")
    const fresh = entry("legacy-edited-2.docx", "legacy.doc")
    await Promise.all([old.e.ready, fresh.e.ready])
    putOfficeEditor(old.e)
    putOfficeEditor(fresh.e)
    expect(old.disposed()).toBe(1)
    expect(peekOfficeEditor(old.e.key)).toBeUndefined()
    expect(peekOfficeEditor(fresh.e.key)).toBe(fresh.e)
  })
})

test("only three idle detached editors remain; dirty and visible editors stay alive", async () => {
  const visible = entry("visible.docx")
  const dirty = entry("unsaved.docx")
  const parked = Array.from({ length: 8 }, (_, i) => entry(`parked-${i}.docx`))
  for (const item of [visible, dirty, ...parked]) {
    await item.e.ready
    item.e.attached = true
    putOfficeEditor(item.e)
  }
  dirty.context().onDirty(true)
  detachOfficeEditor(dirty.e)
  for (const item of parked) detachOfficeEditor(item.e)
  expect(parked.map((item) => item.disposed())).toEqual([1, 1, 1, 1, 1, 0, 0, 0])
  expect(dirty.disposed()).toBe(0)
  expect(visible.disposed()).toBe(0)
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false)
})

test("idle expiry frees only clean editors still parked and resets on reattachment", async () => {
  const clean = entry("idle.xlsx")
  const dirty = entry("dirty.docx")
  const reused = entry("reused.docx")
  const items = [clean, dirty, reused]
  await Promise.all(items.map((item) => item.e.ready))
  vi.useFakeTimers()
  try {
    for (const item of items) {
      putOfficeEditor(item.e)
      detachOfficeEditor(item.e)
    }
    dirty.context().onDirty(true)
    vi.advanceTimersByTime(299999)
    expect(clean.disposed()).toBe(0)
    attachOfficeEditor(reused.e)
    vi.advanceTimersByTime(1)
    expect(items.map((item) => item.disposed())).toEqual([1, 0, 0])
    detachOfficeEditor(reused.e)
    vi.advanceTimersByTime(300000)
    expect(items.map((item) => item.disposed())).toEqual([1, 0, 1])
  } finally {
    vi.useRealTimers()
  }
})

test("oversized clean editors release their resources when parked", async () => {
  const item = entry("huge.xlsx")
  await item.e.ready
  item.e.base64 = "A".repeat(32 * 1024 * 1024 + 4)
  putOfficeEditor(item.e)
  detachOfficeEditor(item.e)
  expect(item.disposed()).toBe(1)
  expect(peekOfficeEditor(item.e.key)).toBeUndefined()
})

test("same relative paths retain independent editors and close guards in separate directories", async () => {
  const a = entry("same.docx")
  const b = entry("same.docx")
  const other = DIR + "-other"
  b.e.key = officeEditorKey(other, b.e.path)
  try {
    for (const item of [a, b]) {
      await item.e.ready
      registerKeepAliveCloseGuard(item.e, async () => false)
      putOfficeEditor(item.e)
    }
    a.context().onDirty(true)
    expect(a.disposed()).toBe(0)
    expect(await confirmOfficeEditorClose(a.e.path, DIR)).toBe(false)
    expect(await confirmOfficeEditorClose(b.e.path, other)).toBe(true)
  } finally {
    disposeOfficeEditorsForDirectory(other)
  }
})

test("failed mounts are removed even after detach without invalidating a replacement", async () => {
  const item = entry("failed.docx")
  await item.e.ready
  item.e.ready = Promise.reject(new Error("mount failed"))
  putOfficeEditor(item.e)
  detachOfficeEditor(item.e)
  await expect(item.e.ready).rejects.toThrow("mount failed")
  expect(peekOfficeEditor(item.e.key)).toBeUndefined()
  expect(item.disposed()).toBe(1)
  const stale = entry("same.docx")
  const next = entry("same.docx")
  stale.e.ready = Promise.reject(new Error("late"))
  putOfficeEditor(stale.e)
  putOfficeEditor(next.e)
  await expect(stale.e.ready).rejects.toThrow("late")
  expect(peekOfficeEditor(next.e.key)).toBe(next.e)
})

test("parking a busy editor defers eviction until Save As has returned its bytes", async () => {
  const gate = Promise.withResolvers<Uint8Array>()
  const item = entry("busy.pdf", "busy.pdf", () => gate.promise)
  await item.e.ready
  item.e.base64 = "A".repeat(32 * 1024 * 1024 + 4)
  putOfficeEditor(item.e)
  const pending = item.e.session.snapshot()
  detachOfficeEditor(item.e)
  expect(item.disposed()).toBe(0)
  gate.resolve(new Uint8Array([42]))
  expect(await pending).toEqual(new Uint8Array([42]))
  expect(item.disposed()).toBe(1)
})

test("legacy Save and Save As target the converted editor for the requested workspace only", async () => {
  const left = entry("report-1.docx", "report.doc", async () => new Uint8Array([1]))
  const right = entry("report-2.docx", "report.doc", async () => new Uint8Array([2]))
  const other = DIR + "-other"
  right.e.key = officeEditorKey(other, right.e.path)
  const cleanup = [left, right].map(({ e }) =>
    registerOfficeEditorSave(officeTabKey(e), e.session.save, () => e.session.snapshot()),
  )
  try {
    await Promise.all([left.e.ready, right.e.ready])
    left.context().onDirty(true)
    right.context().onDirty(true)
    expect(await snapshotOfficeEditor(officeEditorKey(other, "report.doc"))).toEqual(new Uint8Array([2]))
    expect(await saveOfficeEditor(officeEditorKey(DIR, "report.doc"))).toBe(true)
    expect(left.e.session.dirty()).toBe(false)
    expect(right.e.session.dirty()).toBe(true)
  } finally {
    for (const unregister of cleanup) unregister()
    left.e.session.dispose()
    right.e.session.dispose()
  }
})
