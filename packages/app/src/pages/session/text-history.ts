/**
 * 文本编辑器的撤销历史（按文件路径分开）。
 *
 * 浏览器 textarea 自带撤销，但组件一卸载（切标签、切文件）栈就没了 ——
 * 「切走再切回来，撤销历史还在」在原生 textarea 上做不到。
 * 这里在内存里按路径记快照：切回来时把这一篇的历史接上，撤销仍然能一路退回去。
 *
 * 只记「有变化」的步骤；连续打字在 COALESCE_MS 内合并成一步，
 * 和编辑器的打字撤销手感一致（一次撤销退掉一小段，而不是一个字）。
 * 历史只活在当前会话里，不落盘：崩溃恢复靠的是草稿，不是撤销栈。
 */

export type TextSnapshot = {
  text: string
  /** 选区锚点（0 起字符偏移）。 */
  anchor: number
  /** 选区终点；和 anchor 相等就是光标。 */
  head: number
}

type Entry = TextSnapshot & { at: number; kind: "typing" | "command" }
type Slot = { undo: Entry[]; redo: Entry[]; chars: number; caret?: number }

// Count UTF-16 code units (not heap bytes). Keep a single large step when possible.
const FILES = 40
const FILE_CHARS = 12 * 1024 * 1024
const TOTAL_CHARS = 32 * 1024 * 1024

/** 每个文件最多记多少步，防止大文件把内存吃满。 */
const LIMIT = 200
/** 这一段时间内的连续输入合并成一步撤销。 */
const COALESCE_MS = 600

const slots = new Map<string, Slot>()

function retain(path: string, slot: Slot, newest: Entry[]) {
  // Preserve the closest undo/redo steps. Never skip across an evicted step.
  const opposite = newest === slot.undo ? slot.redo : slot.undo
  while (slot.chars > FILE_CHARS && newest.length + opposite.length > 1) {
    const stack = opposite.length ? opposite : newest
    slot.chars -= stack.shift()!.text.length
  }
  slots.delete(path)
  if (slot.chars > TOTAL_CHARS) return
  slots.set(path, slot)
  let total = 0
  for (const item of slots.values()) total += item.chars
  for (const [key, item] of slots) {
    if (slots.size <= FILES && total <= TOTAL_CHARS) break
    slots.delete(key)
    total -= item.chars
  }
}

/**
 * 记一步变更：把「变更前」压进撤销栈，清空重做栈。
 * 连续的输入（kind = "typing"）在时间窗口内合并，避免一次撤销只退一个字。
 */
export function recordTextChange(
  path: string,
  before: TextSnapshot,
  after: TextSnapshot,
  kind: "typing" | "command" = "command",
  now = Date.now(),
): void {
  if (before.text === after.text) return
  const slot: Slot = slots.get(path) ?? { undo: [], redo: [], chars: 0 }
  const last = slot.undo[slot.undo.length - 1]
  const merge =
    kind === "typing" &&
    slot.caret === before.anchor &&
    before.anchor === before.head &&
    !slot.redo.length &&
    last?.kind === "typing" &&
    now >= last.at &&
    now - last.at <= COALESCE_MS
  if (!merge) {
    slot.undo.push({ ...before, at: now, kind })
    slot.chars += before.text.length
    if (slot.undo.length > LIMIT) slot.chars -= slot.undo.shift()!.text.length
  } else {
    // 合并时只延后时间戳，快照仍是这段输入开始前的样子。
    last.at = now
  }
  slot.caret = after.anchor === after.head ? after.head : undefined
  for (const entry of slot.redo) slot.chars -= entry.text.length
  slot.redo.length = 0
  retain(path, slot, slot.undo)
}

/** 撤销：返回要恢复的快照，并把当前状态压进重做栈。 */
export function undoText(path: string, current: TextSnapshot, now = Date.now()): TextSnapshot | undefined {
  const slot = slots.get(path)
  if (!slot) return undefined
  const entry = slot.undo.pop()
  if (!entry) return undefined
  slot.redo.push({ ...current, at: now, kind: "command" })
  slot.chars += current.text.length - entry.text.length
  retain(path, slot, slot.redo)
  return { text: entry.text, anchor: entry.anchor, head: entry.head }
}

/** 重做：和撤销对称。 */
export function redoText(path: string, current: TextSnapshot, now = Date.now()): TextSnapshot | undefined {
  const slot = slots.get(path)
  if (!slot) return undefined
  const entry = slot.redo.pop()
  if (!entry) return undefined
  slot.undo.push({ ...current, at: now, kind: "command" })
  slot.chars += current.text.length - entry.text.length
  retain(path, slot, slot.undo)
  return { text: entry.text, anchor: entry.anchor, head: entry.head }
}

export function canUndoText(path: string): boolean {
  return (slots.get(path)?.undo.length ?? 0) > 0
}

export function canRedoText(path: string): boolean {
  return (slots.get(path)?.redo.length ?? 0) > 0
}

/** 关闭标签时调用：这个文件不再有编辑器实例，历史一起丢掉。 */
export function forgetTextHistory(path: string): void {
  slots.delete(path)
}

export function resetTextHistory(): void {
  slots.clear()
}
