/**
 * Office 编辑器保活缓存。
 *
 * 右栏用 keyed Show 承载文件标签：切标签会整块卸载 FileTabContent，连带把
 * OfficeEditorHost 卸载。若卸载即 dispose，切回来就要重新加载（用户看到的转圈）。
 *
 * 这里把「已挂载的编辑器」按 目录+路径 缓存下来：切走时只把编辑器的 DOM 容器
 * 摘到文档外（React root / worker / 撤销栈都还在），切回来直接挂回，不再重建。
 * 关闭标签或磁盘内容变化时释放；超出缓存预算时只淘汰离屏、空闲且没有改动的实例。
 *
 * 缓存与渲染解耦：即便切到「工作区文件」宿主再切回 Office，编辑器也还在。
 */
import type { createOfficeEditorLifecycle } from "./office-editor-lifecycle"
import { officeEditorKey, registerOfficeEditorCloseGuard, registerOfficeEditorDirty } from "./office-editor-session"

type Session = ReturnType<typeof createOfficeEditorLifecycle>

/** 编辑器回调的可变绑定：切回来时换成当前面板的闭包，避免脏状态写到旧面板。 */
export type OfficeEditorBindings = {
  onDirty?: (dirty: boolean) => void
  write: (bytes: Uint8Array, expectedBaselineSha256?: string) => Promise<void>
  beforeSave?: (baseline: Uint8Array) => Promise<string | false>
}

export type KeepAliveEntry = {
  recovery?: ReturnType<typeof import("./office-recovery").createOfficeRecovery>
  /** 缓存键：目录 + 挂载路径（旧格式转换后的现代副本路径）。 */
  key: string
  /** 编辑器实际挂载的路径（保存/读回按它定位）。 */
  path: string
  /** 标签路径：关闭守卫与回收按它对齐（旧格式这里是原始 .doc/.xls 路径）。 */
  tabPath: string
  /** 挂载时的文件 base64：磁盘变了且无未保存改动时据此判定需要重建。 */
  base64: string
  /** 编辑器自己的 DOM 容器；摘挂只移动它，不动 React root。 */
  container: HTMLDivElement
  session: Session
  ready: Promise<boolean>
  bindings: OfficeEditorBindings
  attached: boolean
  unregisterGuard?: () => void
  unregisterDirty?: () => void
}

const cache = new Map<string, KeepAliveEntry>()
const confirmedClose = new WeakSet<KeepAliveEntry>()

// Only charge parked, replaceable editors. Base64 size estimates input pressure, not DOM/worker heap.
const PARKED_LIMIT = 3
const PARKED_CHARS = 32 * 1024 * 1024
const idleTimers = new Map<KeepAliveEntry, ReturnType<typeof setTimeout>>()

function cancelIdle(entry: KeepAliveEntry) {
  clearTimeout(idleTimers.get(entry))
  idleTimers.delete(entry)
}

export function attachOfficeEditor(entry: KeepAliveEntry) {
  cancelIdle(entry)
  entry.attached = true
}

function releaseWhenIdle(entry: KeepAliveEntry) {
  cancelIdle(entry)
  const timer = setTimeout(() => {
    idleTimers.delete(entry)
    if (cache.get(entry.key) !== entry || entry.attached || entry.session.dirty()) return
    if (entry.session.busy()) return releaseWhenIdle(entry)
    disposeEntry(entry.key, entry)
  }, 5 * 60_000)
  idleTimers.set(entry, timer)
}

export function trimParked() {
  let count = 0
  let chars = 0
  for (const entry of [...cache.values()].reverse()) {
    if (entry.attached || entry.session.dirty() || entry.session.busy()) continue
    if (count >= PARKED_LIMIT || chars + entry.base64.length > PARKED_CHARS) {
      disposeEntry(entry.key, entry)
      continue
    }
    count++
    chars += entry.base64.length
  }
}

export { officeEditorKey }

// Legacy files mount a converted copy, but commands and guards address the original tab.
export function officeTabKey(entry: KeepAliveEntry) {
  return officeEditorKey(entry.key.split("\0", 1)[0], entry.tabPath)
}

export function peekOfficeEditor(key: string) {
  return cache.get(key)
}

/** 放入缓存；同键或同标签的旧实例先释放，避免遗留孤儿编辑器。 */
export function putOfficeEditor(entry: KeepAliveEntry) {
  for (const [key, existing] of cache) {
    if (existing === entry) continue
    if (key === entry.key || officeTabKey(existing) === officeTabKey(entry)) disposeEntry(key, existing)
  }
  entry.unregisterDirty ??= registerOfficeEditorDirty(entry.session.dirty)
  cache.set(entry.key, entry)
  // A failed mount must not stay cached after switching tabs or dispose a newer generation.
  void entry.ready.catch(() => {
    if (cache.get(entry.key) === entry) disposeEntry(entry.key, entry)
  })
}

/** 切走：把容器摘到文档外，清掉脏回调，但保留编辑器实例。 */
export function detachOfficeEditor(entry: KeepAliveEntry) {
  entry.attached = false
  entry.bindings.onDirty = undefined
  entry.container.remove()
  if (cache.get(entry.key) !== entry) return
  cache.delete(entry.key)
  cache.set(entry.key, entry)
  releaseWhenIdle(entry)
  trimParked()
}

function disposeEntry(key: string, entry: KeepAliveEntry) {
  cancelIdle(entry)
  if (cache.get(key) === entry) cache.delete(key)
  entry.unregisterGuard?.()
  entry.unregisterDirty?.()
  entry.unregisterDirty = undefined
  entry.session.dispose()
  entry.container.remove()
}

/** 关闭标签 / 磁盘变更：真正释放编辑器。 */
export function disposeOfficeEditor(key: string) {
  const entry = cache.get(key)
  if (!entry) return
  disposeEntry(key, entry)
}

/** 回收：标签集合里已不存在的编辑器全部释放（覆盖 ×、关闭其它、命令关闭等所有路径）。 */
export function reconcileOfficeEditors(directory: string, openTabPaths: ReadonlySet<string>) {
  for (const [key, entry] of cache) {
    if (!key.startsWith(`${directory}\u0000`)) continue
    if (openTabPaths.has(entry.tabPath)) {
      confirmedClose.delete(entry)
      continue
    }
    // A session switch removes tabs without asking the user to discard edits.
    if (!confirmedClose.has(entry) && (entry.session.dirty() || entry.session.busy())) continue
    disposeEntry(key, entry)
  }
}

/** 目录/会话 teardown：释放该目录下的全部编辑器。 */
export function disposeOfficeEditorsForDirectory(directory: string) {
  for (const [key, entry] of cache) {
    if (key.startsWith(`${directory}\u0000`)) disposeEntry(key, entry)
  }
}

/** 注册一个常驻关闭守卫：读缓存实例的脏状态，标签 inactive 时也能拦截关闭。 */
export function registerKeepAliveCloseGuard(entry: KeepAliveEntry, confirm: () => Promise<boolean>) {
  entry.unregisterGuard = registerOfficeEditorCloseGuard(officeTabKey(entry), () => {
    if (!entry.session.dirty()) return Promise.resolve(true)
    return confirm().then((allow) => {
      if (allow) confirmedClose.add(entry)
      return allow
    })
  })
}
