import { describe, expect, test } from "bun:test"
import { slashCommand, slashIcon } from "./slash-popover"

describe("slash commands", () => {
  test("compact command uses the compression label and glyph", () => {
    const compact = slashCommand({
      id: "session.compact",
      trigger: "compact",
      title: "Compact session",
      description: "Summarize the session",
      type: "builtin",
    })

    expect(compact.title).toBe("压缩")
    expect(compact.description).toBe("压缩会话上下文，可补充摘要重点")
    expect(slashIcon(compact)).toBe("compress")
  })
})
