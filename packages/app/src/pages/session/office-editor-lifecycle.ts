import type { OfficeEditor, OfficeEditorContext, OfficeEditorMount } from "./office-editor-host"

/** One immutable file/mount generation. Never read reactive path/write callbacks after awaiting. */
export function createOfficeEditorLifecycle(options: {
  context: Omit<OfficeEditorContext, "signal" | "onDirty" | "onSaveRequest">
  mount: OfficeEditorMount
  recovered?: Uint8Array
  recovery?: Pick<ReturnType<typeof import("./office-recovery").createOfficeRecovery>, "schedule" | "clear" | "dispose">
  beforeSave?: (baseline: Uint8Array) => Promise<string | false | undefined>
  validate?: (source: Uint8Array, output: Uint8Array, signal: AbortSignal) => Promise<void>
  write: (bytes: Uint8Array, baseline?: string) => Promise<void>
  onDirty: (dirty: boolean) => void
  onIdle?: () => void
}) {
  const controller = new AbortController()
  let editor: OfficeEditor | undefined
  let baseline = options.context.bytes.slice()
  let dirty = false
  let revision = 0
  let saving: Promise<void> | undefined
  let serializedSnapshot: { bytes: Uint8Array; revision: number } | undefined
  let serializing = false
  let checkpoint: Promise<void> | undefined
  let restored = !!options.recovered

  const capture = async () => {
    const current = editor
    if (!current || !dirty || controller.signal.aborted) return
    if (saving || serializing) {
      options.recovery?.schedule(capture)
      return
    }
    const pending = serialize(current)
    checkpoint = pending.then(
      () => undefined,
      () => undefined,
    )
    try {
      const snapshot = await pending
      if (controller.signal.aborted || !dirty) return
      if (revision !== snapshot.revision) {
        options.recovery?.schedule(capture)
        return
      }
      return { bytes: snapshot.bytes, baseline }
    } finally {
      checkpoint = undefined
      options.onIdle?.()
    }
  }

  const changeDirty = (value: boolean) => {
    if (controller.signal.aborted) return
    if (value) {
      revision++
      serializedSnapshot = undefined
    }
    if (value && !serializing) options.recovery?.schedule(capture)
    if (!value && dirty) options.recovery?.clear()
    dirty = value
    options.onDirty(value)
  }

  const serialize = async (current: OfficeEditor) => {
    if (serializing) throw new Error("正在生成 Office 文件，请稍后重试。")
    serializing = true
    try {
      // A synchronous draft flush is part of this snapshot. Later edits may not be.
      const pending = current.save()
      const version = revision
      const bytes = await pending
      if (!bytes.byteLength) throw new Error("编辑器生成了空文件，已停止保存。")
      return { bytes, revision: version }
    } finally {
      serializing = false
    }
  }

  function requestSave() {
    return serializing ? Promise.resolve() : save()
  }

  const performSave = async () => {
    if (checkpoint) await checkpoint
    const current = editor
    if (!current || !dirty || controller.signal.aborted) return
    const token = options.beforeSave ? await options.beforeSave(baseline.slice()) : undefined
    if (token === false || controller.signal.aborted) return
    const snapshot = serializedSnapshot?.revision === revision ? serializedSnapshot : await serialize(current)
    serializedSnapshot = undefined
    if (controller.signal.aborted) return
    if (snapshot.revision !== revision) throw new Error("生成文件期间文档有新修改，未覆盖原文件，请重新保存。")
    const bytes = snapshot.bytes
    const version = snapshot.revision
    if (options.validate) {
      await options.validate(baseline, bytes, controller.signal)
      if (controller.signal.aborted) return
      if (revision !== version) throw new Error("核对期间文档有新修改，未覆盖原文件，请重新保存。")
    }
    await options.write(bytes, token)
    if (controller.signal.aborted) return
    baseline = bytes.slice()
    restored = false
    // Edits made during disk IO still need saving; do not reset their undo baseline.
    if (revision !== version) return
    await current.markSaved?.(bytes)
    if (controller.signal.aborted || revision !== version) return
    changeDirty(false)
  }

  const save = (): Promise<void> => {
    if (saving) return saving
    saving = performSave().finally(() => {
      saving = undefined
      options.onIdle?.()
    })
    return saving
  }

  const ready = (async () => {
    const mounted = await options.mount({
      ...options.context,
      bytes: options.recovered ?? options.context.bytes,
      signal: controller.signal,
      // Serializers may announce a clean document before the host has written a byte.
      onDirty: (value) => {
        if (!value && (serializing || saving || restored)) return
        changeDirty(value)
      },
      onSaveRequest: requestSave,
    })
    if (controller.signal.aborted) {
      mounted.dispose()
      return false
    }
    editor = mounted
    if (restored) {
      dirty = true
      options.onDirty(true)
    }
    return true
  })().catch((error: unknown) => {
    controller.abort()
    throw error
  })

  return {
    ready,
    save,
    async snapshot() {
      if (checkpoint) await checkpoint
      const current = editor
      if (!current || controller.signal.aborted) return undefined
      try {
        if (saving) throw new Error("正在保存原文件，请稍后再另存副本。")
        const snapshot = await serialize(current)
        if (controller.signal.aborted) return undefined
        // Only an unsaved document can reuse the snapshot on a subsequent Save.
        if (snapshot.revision !== revision) throw new Error("生成副本期间文档有新修改，请重新另存副本。")
        if (dirty) serializedSnapshot = { bytes: snapshot.bytes.slice(), revision }
        return snapshot.bytes
      } finally {
        if (!serializing && !saving) options.onIdle?.()
      }
    },
    dirty: () => dirty,
    busy: () => !!saving || serializing,
    assistant: {
      async reference() {
        return editor?.assistant?.reference() ?? null
      },
    },
    dispose() {
      if (controller.signal.aborted) return
      controller.abort()
      options.recovery?.dispose()
      serializedSnapshot = undefined
      editor?.dispose()
      editor = undefined
    },
  }
}
