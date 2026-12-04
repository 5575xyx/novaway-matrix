import { describe, expect, test } from "bun:test"
import type { AssistantMessage } from "@novaway/sdk/v2"
import { visibleAssistantMessages } from "./message-timeline.visibility"

describe("visibleAssistantMessages", () => {
  test("hides persisted compaction summaries without mutating conversation history", () => {
    const final = { id: "final", role: "assistant", summary: false } as AssistantMessage
    const summary = { id: "summary", role: "assistant", summary: true } as AssistantMessage
    const history = [summary, final]

    expect(visibleAssistantMessages(history)).toEqual([final])
    expect(history).toEqual([summary, final])
  })
})
