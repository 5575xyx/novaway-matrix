import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const source = readFileSync(join(import.meta.dir, "file-tabs.tsx"), "utf8")

describe("live file diff preview", () => {
  test("only auto-followed files render the incremental diff instead of the stale snapshot", () => {
    expect(source).toContain("renderDiff(() => (followTab() ? liveDiff() : undefined) ?? diff()!)")
  })

  test("the live diff is built from the preserved baseline and incrementally revealed contents", () => {
    expect(source).toContain("const after = typedContents()")
    expect(source).toMatch(/before,\s+after,/)
  })

  test("followed tabs start side by side and offer the opposite layout", () => {
    expect(source).toContain('target: followDiffStyle() === "split" ? "unified" : "split"')
    expect(source).toContain("showDiff() && followTab()")
    expect(source).toContain('const [followDiffStyle, setFollowDiffStyle] = createSignal<SessionDiffStyle>("split")')
  })
})
