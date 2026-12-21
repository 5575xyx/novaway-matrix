// 「只打改动」的揭示：文件预览跟写时的打字机**只作用于新增的行**。
//
// 之前是把整篇新内容当成一条要逐字打出来的字符串（前缀增长）：未改动的行也
// 得跟着一个字一个字冒出来，而且打到一半时后面的内容全都还没出现 —— 在对照视图
// 里就是一大片"被删掉"的红块，用户看到的是"最底下一直在跳"。
//
// 这里改成按**这一笔写盘前后**的内容差定位新增行：未改动的行原样显示，
// 只有真正新写的行按预算逐字揭示。
//
// 为什么不用补丁（vcs 的 patch）：那份补丁是"相对 HEAD 的累计改动"。随着任务
// 推进，里面的新增行会越积越多，每次写盘都按它从头打一遍 —— 界面上就是整块
// 内容先消失再长回来，一直在闪。用前后两版内容的差异，才是"这一笔新写了什么"。

import { diffArrays } from "diff"

/** 相对上一版内容，`next` 里有哪些行是新写的（0 基，按新文件顺序）。 */
export function newLineIndexes(previous: string[], next: string[]): number[] | undefined {
  if (previous === next) return []
  let parts
  try {
    // 按"行数组"比较而不是按文本比较：文本 diff 会被末尾换行/合并段影响，
    // 把未改动的行也判成新增（于是整块都在打）。
    parts = diffArrays(previous, next, { maxEditLength: 256, timeout: 12 })
  } catch {
    return undefined
  }
  if (!parts) return undefined
  const result: number[] = []
  let line = 0
  for (const part of parts) {
    const count = part.count ?? 0
    if (part.removed) continue
    if (part.added) {
      for (let index = 0; index < count; index++) result.push(line + index)
      line += count
      continue
    }
    line += count
  }
  return result
}

/** 每次写入只定位一次新增行。逐帧拼接原文片段，保留空行占位和原始换行。 */
export function prepareReveal(target: string, lines: string[], added: ReadonlySet<number>) {
  const spans: { start: number; end: number; budget: number }[] = []
  let offset = 0
  let total = 0
  for (let index = 0; index < lines.length; index++) {
    const length = lines[index]!.length
    if (length && added.has(index)) {
      spans.push({ start: offset, end: offset + length, budget: total })
      total += length
    }
    offset += length + 1
  }

  return {
    total,
    frame(revealed: number) {
      if (revealed >= total) return target
      let result = ""
      let start = 0
      for (const span of spans) {
        if (revealed >= span.budget + span.end - span.start) continue
        result += target.slice(start, span.start + Math.max(0, revealed - span.budget))
        start = span.end
      }
      return result + target.slice(start)
    },
  }
}
