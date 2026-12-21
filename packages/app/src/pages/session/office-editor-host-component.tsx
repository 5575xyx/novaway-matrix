/**
 * Office Editor Host 组件（SolidJS 侧）。
 *
 * 负责 Lexora 式编辑器在 NovaWay 文件面板里的完整生命周期：
 *  - 把 base64 解码成字节，交给编辑器挂载到独立 DOM 容器；
 *  - 监听 dirty 回调，联动面板的未保存状态；
 *  - 保存时走 `office.document.save`（整字节写回原路径）；
 *  - 切走标签时只把编辑器摘到文档外保活，切回来直接挂回，不重新加载；
 *  - 真正关闭标签或磁盘变更时才 dispose，释放 React root / worker / 资源。
 *
 * 编辑器本身是 React/Univer 等，Solid 不直接嵌 React 组件 —— 这里只提供
 * 一个挂载点，由编辑器工厂在自己的 root 里挂载，互不污染。
 */
import { createEffect, createSignal, onCleanup, on, onMount, Show } from "solid-js"
import { Portal } from "solid-js/web"
import { useDialog } from "@novaway/ui/context/dialog"
import { useLanguage } from "@/context/language"
import { useSDK } from "@/context/sdk"
import { ConfirmDialog } from "@/components/dialog-confirm"
import { officeEditorMountFor } from "./office-editor-host"
import { runSheetTask } from "./office-sheet-task"
import { createOfficeEditorLifecycle } from "./office-editor-lifecycle"
import { bytesToBase64, documentBytesSha256 } from "./office-preview-utils"
import { createOfficeRecovery, previousBackup, removeBackup, type OfficeBackup } from "./office-recovery"
import { createStore } from "solid-js/store"
import { registerOfficeEditorSave } from "./office-editor-session"
import {
  detachOfficeEditor,
  disposeOfficeEditor,
  officeEditorKey,
  officeTabKey,
  peekOfficeEditor,
  attachOfficeEditor,
  putOfficeEditor,
  trimParked,
  registerKeepAliveCloseGuard,
  type KeepAliveEntry,
} from "./office-editor-keepalive"

export function OfficeEditorHost(props: {
  /** 文件路径（工作区相对），保存与读回按它定位。 */
  path: string
  /** 文件 base64（含编码），打开时解码成编辑器初始字节。 */
  base64: string
  /** dirty 联动：面板据此显示未保存指示。 */
  onDirty?: (dirty: boolean) => void
  /** 选中正文、单元格或幻灯片元素后，交给当前会话作为引用。 */
  onQuoteSelection?: (text: string, source?: string, comment?: string) => void
  /** 保存前校验磁盘当前字节是否仍与编辑器基线一致。 */
  beforeSave?: (baselineBytes: Uint8Array, targetPath?: string) => Promise<string | false>
  /** 宿主注入的写盘通道：编辑器不直接写本地文件。 */
  writeBytes?: (bytes: Uint8Array, expectedBaselineSha256?: string, targetPath?: string) => Promise<void>
  /** 关闭守卫/回收对齐的标签路径（旧格式转换编辑时是原始文件路径）。 */
  closeGuardPath?: string
}) {
  const sdk = useSDK()
  const dialog = useDialog()
  const language = useLanguage()
  let root: HTMLDivElement | undefined
  let mountPoint: HTMLDivElement | undefined
  const [quoteSelection, setQuoteSelection] = createSignal<{
    text: string
    source?: string
    x: number
    y: number
    bottom: number
  }>()
  const [quoteComment, setQuoteComment] = createSignal("")
  const [attempt, setAttempt] = createSignal(0)
  const [failed, setFailed] = createSignal<string | undefined>()
  const [loading, setLoading] = createSignal(true)
  let active: KeepAliveEntry | undefined
  const [backup, setBackup] = createStore({
    candidate: undefined as OfficeBackup | undefined,
    matches: false,
    warning: "",
    status: undefined as (() => string) | undefined,
  })
  let restore: OfficeBackup | undefined
  const inspectBackup = async (entry: KeepAliveEntry, scope: string) => {
    if (!entry.recovery) return
    const item = await previousBackup(scope, entry.recovery.id)
    if (active !== entry || !item) return
    const hash = await documentBytesSha256(base64ToBytesCompat(entry.base64))
    if (active === entry) setBackup({ candidate: item, matches: hash === item.baseline })
  }
  const downloadVersion = (bytes: Uint8Array, label: string) => {
    const link = document.createElement("a")
    link.href = URL.createObjectURL(new Blob([bytes as BlobPart]))
    link.download = (props.path.split(/[\\/]/).pop() ?? props.path).replace(/(\.[^.]+)$/, "-" + label + "$1")
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  const [modified, setModified] = createSignal(false)
  const [externalChange, setExternalChange] = createSignal(false)
  let unregisterSave: (() => void) | undefined

  onMount(() => {
    // The native Office toolbar captures on demand. Only PDF uses the floating menu.
    if (!props.onQuoteSelection) return
    const readQuoteSelection = async (event?: PointerEvent | KeyboardEvent) => {
      const target = event?.target
      if (!(target instanceof Node) || !mountPoint?.contains(target)) return

      const browserSelection = window.getSelection()
      const range = browserSelection && browserSelection.rangeCount > 0 ? browserSelection.getRangeAt(0) : undefined
      const selectedNode = range?.commonAncestorContainer
      const browserInsideEditor = !!selectedNode && mountPoint.contains(selectedNode)
      const browserText = browserInsideEditor ? browserSelection?.toString().trim() : ""
      const rect =
        browserInsideEditor && range && !browserSelection?.isCollapsed ? range.getBoundingClientRect() : undefined

      const owner = active
      if (!owner) return
      let reference: Awaited<ReturnType<NonNullable<KeepAliveEntry["session"]["assistant"]>["reference"]>>
      try {
        reference = (await owner.session.assistant.reference()) ?? null
      } catch {
        reference = null
      }
      if (active !== owner) return
      const text = reference?.text?.trim() || browserText
      if (!text) return

      const x = rect && rect.width > 0 ? rect.left + rect.width / 2 : event instanceof PointerEvent ? event.clientX : 0
      const y = rect && rect.height > 0 ? rect.top : event instanceof PointerEvent ? event.clientY : 0
      const bottom = rect && rect.height > 0 ? rect.bottom : y
      setQuoteComment("")
      setQuoteSelection({ text, source: reference?.label, x, y, bottom })
    }

    const onPointerUp = (event: PointerEvent) => {
      window.setTimeout(() => void readQuoteSelection(event), 0)
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setQuoteSelection(undefined)
        return
      }
      if (event.shiftKey || event.key.startsWith("Arrow")) {
        window.setTimeout(() => void readQuoteSelection(event), 0)
      }
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest("[data-office-selection-menu]")) return
      if (!(target instanceof Node) || !root?.contains(target)) setQuoteSelection(undefined)
    }

    document.addEventListener("pointerup", onPointerUp)
    document.addEventListener("pointerdown", onPointerDown)
    document.addEventListener("keyup", onKeyUp)
    onCleanup(() => {
      document.removeEventListener("pointerup", onPointerUp)
      document.removeEventListener("pointerdown", onPointerDown)
      document.removeEventListener("keyup", onKeyUp)
    })
  })

  // 把当前面板的闭包绑到缓存实例上：切回来时换成当前面板的闭包，避免脏状态写到旧面板。
  const bind = (entry: KeepAliveEntry) => {
    const client = sdk.client
    const directory = sdk.directory
    const write = props.writeBytes
    const check = props.beforeSave
    entry.bindings.onDirty = (dirty) => {
      setModified(dirty)
      if (!dirty) setExternalChange(false)
      props.onDirty?.(dirty)
    }
    entry.bindings.beforeSave = check ? (baseline) => check(baseline, entry.path) : undefined
    entry.bindings.write = async (bytes, expectedBaselineSha256) => {
      if (sdk.directory !== directory || sdk.client !== client) throw new Error("工作区已切换，已停止保存。")
      if (write) return write(bytes, expectedBaselineSha256, entry.path)
      const result = await client.office.document.save({
        directory,
        path: entry.path,
        contentBase64: bytesToBase64(bytes),
        ...(expectedBaselineSha256 ? { expectedBaselineSha256 } : {}),
      })
      if (result.error) throw new Error("Office 文档保存失败，请重试。")
    }
  }

  const attach = (entry: KeepAliveEntry) => {
    active = entry
    attachOfficeEditor(entry)
    bind(entry)
    setModified(entry.session.dirty())
    setExternalChange(!!entry.recovery && entry.session.dirty() && entry.base64 !== props.base64)
    setBackup({ candidate: undefined, matches: false, warning: "", status: entry.recovery?.status })
    if (!entry.session.dirty() && !restore) {
      void inspectBackup(entry, JSON.stringify([sdk.url, entry.key])).catch(() => {
        if (active === entry) setBackup("warning", "无法读取本地恢复副本，请及时手动保存。")
      })
    }
    restore = undefined
    mountPoint?.appendChild(entry.container)
    unregisterSave?.()
    unregisterSave = registerOfficeEditorSave(
      officeTabKey(entry),
      entry.session.save,
      () => entry.session.snapshot(),
      async () => {
        const field = document.activeElement
        if (field instanceof HTMLTextAreaElement && entry.container.contains(field) && field.closest(".notes-pane")) {
          return { text: field.value.slice(field.selectionStart, field.selectionEnd), label: "演讲者备注" }
        }
        return entry.session.assistant.reference()
      },
    )
    props.onDirty?.(entry.session.dirty())
    setLoading(true)
    void entry.ready.then(
      (mounted) => {
        if (active === entry && mounted) setLoading(false)
      },
      (error: unknown) => {
        if (active !== entry) return
        active = undefined
        unregisterSave?.()
        unregisterSave = undefined
        setFailed(error instanceof Error ? error.message : String(error))
        setLoading(false)
      },
    )
  }

  createEffect(
    on(
      () => [sdk.directory, props.path, props.base64, attempt()] as const,
      ([directory, path, base64]) => {
        const key = officeEditorKey(directory, path)
        // 有未保存改动时，磁盘刷新也不重建：保住用户正在编辑的内容。
        if (active && active.key === key && active.session.dirty()) {
          bind(active)
          setExternalChange(!!active.recovery && active.base64 !== base64)
          return
        }
        // 本实例上一次挂的编辑器先摘走保活（base64/路径变化才会走到这里）。
        if (active) {
          detachOfficeEditor(active)
          active = undefined
        }
        unregisterSave?.()
        unregisterSave = undefined
        setFailed(undefined)

        const cached = peekOfficeEditor(key)
        // 命中缓存且字节一致，或缓存里还有未保存改动：直接挂回，不重新加载。
        if (cached && (cached.base64 === base64 || cached.session.dirty())) {
          attach(cached)
          return
        }
        // 字节变了且无未保存改动：旧实例作废，按新字节重建。
        if (cached) disposeOfficeEditor(key)

        const mount = officeEditorMountFor(path)
        if (!mount || !mountPoint) {
          setFailed("此格式没有可用的原生编辑器，请使用只读预览或转换导出。")
          setLoading(false)
          return
        }
        setLoading(true)
        const container = document.createElement("div")
        container.className = "h-full w-full"
        const entry: KeepAliveEntry = {
          recovery:
            /\.(docx|xlsx|pptx)$/i.test(path) && (!props.closeGuardPath || props.closeGuardPath === path)
              ? createOfficeRecovery(JSON.stringify([sdk.url, key]), restore)
              : undefined,
          key,
          path,
          tabPath: props.closeGuardPath ?? path,
          base64,
          container,
          attached: false,
          bindings: {
            write: async () => {
              throw new Error("Office 编辑器写盘通道尚未绑定")
            },
          },
          session: undefined!,
          ready: undefined!,
        }
        const session = createOfficeEditorLifecycle({
          recovery: entry.recovery,
          recovered: restore?.bytes,
          context: { container, bytes: base64ToBytesCompat(base64), name: path.split("/").pop() ?? path },
          mount,
          beforeSave: (baseline) => entry.bindings.beforeSave?.(baseline) ?? Promise.resolve(undefined),
          validate: async (source, output, signal) => {
            if (/\.pdf$/i.test(path)) return
            const result = await runSheetTask({ kind: "check", source, output }, signal)
            if (result.kind !== "checked") throw new Error("无法核对 Office 文档，未覆盖原文件。")
            if (result.problem)
              throw new Error(`${result.problem}未覆盖原文件。可另存副本保留编辑内容，但副本可能不含原有功能。`)
          },
          write: async (bytes, expected) => {
            await entry.bindings.write(bytes, expected)
            if (entry.recovery) entry.base64 = bytesToBase64(bytes)
            if (active === entry) setExternalChange(false)
          },
          onDirty: (dirty) => entry.bindings.onDirty?.(dirty),
          onIdle: () => {
            if (!entry.attached) trimParked()
          },
        })
        entry.session = session
        entry.ready = session.ready
        const name = path.split(/[\\/]/).pop() ?? path
        registerKeepAliveCloseGuard(
          entry,
          () =>
            new Promise<boolean>((resolve) => {
              let settled = false
              const finish = (allow: boolean) => {
                if (settled) return
                settled = true
                resolve(allow)
              }
              void dialog.show(() => (
                <ConfirmDialog
                  open
                  title="文档尚未保存"
                  description={`“${name}”有未保存的更改。关闭后这些更改将丢失。`}
                  confirmText="仍然关闭"
                  variant="danger"
                  onConfirm={() => {
                    entry.recovery?.clear()
                    finish(true)
                  }}
                  onClose={() => {
                    dialog.close()
                    finish(false)
                  }}
                />
              ))
            }),
        )
        putOfficeEditor(entry)
        attach(entry)
      },
    ),
  )

  onCleanup(() => {
    unregisterSave?.()
    unregisterSave = undefined
    // 切走标签：摘到文档外保活，不 dispose。关闭/回收由缓存层负责。
    if (active) {
      detachOfficeEditor(active)
      active = undefined
    }
  })

  const addQuoteToConversation = () => {
    const current = quoteSelection()
    if (!current || !current.text.trim()) return
    const comment = quoteComment().trim()
    setQuoteSelection(undefined)
    setQuoteComment("")
    props.onQuoteSelection?.(current.text, current.source, comment || undefined)
  }

  return (
    <div ref={root} class="relative flex h-full min-h-0 flex-col">
      <Show when={externalChange() && modified()}>
        <div
          role="alert"
          class="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2 text-ui-sm"
        >
          <span class="min-w-40 flex-1">原文件已更新。当前编辑内容已保留，请先对照版本再保存。</span>
          <button
            class="nw-panel-action"
            onClick={() => downloadVersion(base64ToBytesCompat(props.base64), "磁盘版本")}
          >
            下载磁盘版本
          </button>
        </div>
      </Show>
      <Show when={backup.warning || backup.status?.()}>
        <div role="status" class="shrink-0 border-b border-border px-3 py-1 text-ui-xs text-foreground-subtle">
          {backup.warning || backup.status?.()}
        </div>
      </Show>
      <Show when={backup.candidate}>
        {(item) => (
          <div class="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2 text-ui-sm">
            <span class="flex-1 min-w-40">
              发现 {new Date(item().time).toLocaleString()} 的本地草稿。
              {backup.matches ? "恢复后需手动保存。" : "原文件已变化，请下载副本对照。"}
            </span>
            <Show when={backup.matches && !modified()}>
              <button
                class="nw-panel-action"
                disabled={loading()}
                onClick={() => {
                  if (!active || active.session.dirty() || active.session.busy()) return
                  restore = item()
                  disposeOfficeEditor(active.key)
                  active = undefined
                  setAttempt((value) => value + 1)
                }}
              >
                恢复到编辑器
              </button>
            </Show>
            <button class="nw-panel-action" onClick={() => downloadVersion(item().bytes, "恢复副本")}>
              下载草稿
            </button>
            <button
              class="nw-panel-action"
              onClick={() => {
                const value = item()
                void dialog.show(() => (
                  <ConfirmDialog
                    open
                    variant="danger"
                    title="删除本地草稿？"
                    description="仅删除这份恢复副本，原文件保持不变。"
                    confirmText="删除草稿"
                    onClose={() => dialog.close()}
                    onConfirm={() => {
                      void removeBackup(value)
                        .then(() => {
                          if (backup.candidate?.id === value.id) setBackup("candidate", undefined)
                        })
                        .catch(() => setBackup("warning", "删除草稿失败，请重试。"))
                    }}
                  />
                ))
              }}
            >
              删除草稿
            </button>
          </div>
        )}
      </Show>
      {loading() && (
        <div class="absolute inset-0 z-10 flex items-center justify-center px-6 text-12-regular text-foreground-subtle">
          正在打开 {props.path.split("/").pop()} …
        </div>
      )}
      {failed() && (
        <div
          class="absolute inset-0 z-10 flex items-center justify-center px-6 text-12-regular text-critical-base"
          role="alert"
        >
          {failed()}
          <button type="button" class="ml-3 shrink-0 underline" onClick={() => setAttempt((value) => value + 1)}>
            重新加载
          </button>
        </div>
      )}
      {/* 加载/失败期间隐藏编辑器半成品 UI，就绪后整体呈现；visibility 保留布局供编辑器测量。 */}
      <div
        ref={mountPoint}
        class="min-h-0 flex-1"
        classList={{ invisible: loading() || !!failed() }}
        data-office-editor-host=""
      />
      <Show when={quoteSelection()}>
        {(selection) => (
          <Portal>
            <div
              data-office-selection-menu
              class="fixed z-50 w-[280px] rounded-lg border border-border bg-popover p-2 text-ui-sm text-foreground shadow-[var(--shadow-md)]"
              style={{
                left: `${Math.max(12, Math.min(window.innerWidth - 292, selection().x - 140))}px`,
                top: `${selection().y - 150 >= 12 ? selection().y - 150 : selection().bottom + 8}px`,
              }}
              onMouseDown={(event) => {
                const target = event.target
                if (!(target instanceof Element) || !target.closest("textarea, button")) event.preventDefault()
              }}
            >
              <Show when={selection().source}>
                <div class="mb-1 truncate text-11-regular text-foreground-subtle">{selection().source}</div>
              </Show>
              <textarea
                ref={(element) => {
                  requestAnimationFrame(() => element.focus())
                }}
                value={quoteComment()}
                rows={3}
                class="mb-1.5 block w-full resize-none rounded-md border border-border bg-background px-2 py-1.5 text-12-regular text-foreground outline-none placeholder:text-foreground-subtlest focus:border-interactive-base"
                placeholder="评论这部分需要怎么修改"
                aria-label="评论这部分需要怎么修改"
                onInput={(event) => setQuoteComment(event.currentTarget.value)}
              />
              <button
                type="button"
                data-action="office-selection-add-to-task"
                class="w-full rounded-md bg-interactive-base px-3 py-1.5 text-12-medium text-background transition-colors hover:bg-interactive-hover"
                aria-label={language.t("session.selection.addToTask")}
                onClick={addQuoteToConversation}
              >
                {language.t("session.selection.addToTask")}
              </button>
            </div>
          </Portal>
        )}
      </Show>
    </div>
  )
}

/** 解码 base64：浏览器 atob 分块，避免大文件爆栈。 */
function base64ToBytesCompat(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}
