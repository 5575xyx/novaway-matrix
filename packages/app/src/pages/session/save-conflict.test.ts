import { describe, expect, test } from "bun:test"
import { detectSaveConflict } from "./save-conflict"

describe("detectSaveConflict 保存冲突检测", () => {
  test("磁盘未变：不冲突", () => {
    expect(detectSaveConflict("a\nb", "a\nb", "a\nb\nc")).toBe(false)
  })

  test("磁盘被外部改过且与草稿不同：冲突", () => {
    expect(detectSaveConflict("a\nb", "a\nb\n外部", "a\nb\nc")).toBe(true)
  })

  test("磁盘被改但草稿恰好等于磁盘新内容：不冲突（写盘幂等）", () => {
    expect(detectSaveConflict("a\nb", "a\nb\n外部", "a\nb\n外部")).toBe(false)
  })

  test("空文件被其他程序写入后也必须检查冲突", () => {
    expect(detectSaveConflict("", "有内容", "草稿")).toBe(true)
    expect(detectSaveConflict("", "", "草稿")).toBe(false)
  })

  test("未知基线的恢复草稿不能无提示覆盖磁盘", () => {
    expect(detectSaveConflict(null, "磁盘", "草稿")).toBe(true)
    expect(detectSaveConflict(null, "相同", "相同")).toBe(false)
    expect(detectSaveConflict("旧内容", null, "草稿")).toBe(true)
  })
})
