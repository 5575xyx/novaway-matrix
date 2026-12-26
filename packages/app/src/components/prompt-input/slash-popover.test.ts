import { describe, expect, test } from "bun:test"
import { slashCommand, slashIcon, slashIconColor } from "./slash-popover"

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

  test("common commands keep distinct stable icon colors", () => {
    const ids = [
      "workspace.toggle",
      "prompt.goal",
      "session.new",
      "session.undo",
      "session.redo",
      "session.revertTo",
      "session.compact",
      "session.fork",
      "preview.toggle",
      "custom.init",
      "custom.review",
    ]
    const colors = ids.map((id) =>
      slashIconColor({
        id,
        trigger: id,
        title: id,
        type: id.startsWith("custom.") ? "custom" : "builtin",
      }),
    )

    expect(new Set(colors).size).toBe(ids.length)
  })
})
