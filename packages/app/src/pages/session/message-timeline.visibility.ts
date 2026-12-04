import type { AssistantMessage } from "@novaway/sdk/v2"

/** Compaction summaries remain in persisted conversation history but are not rendered as chat messages. */
export function visibleAssistantMessages(messages: AssistantMessage[]) {
  return messages.filter((message) => message.summary !== true)
}
