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
    expect(source).toContain("before,\n        after,")
    expect(source).toContain("const [followDiffStyle, setFollowDiffStyle] = createSignal<SessionDiffStyle>(\"unified\")")
  })
})
