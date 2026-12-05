import type { MessageV2 } from "./message-v2"

export function latestUser(messages: MessageV2.WithParts[]) {
  return messages.findLast(
    (message) =>
      message.info.role === "user" && message.parts.some((part) => part.type !== "text" || part.synthetic !== true),
  )
}

export * as SessionTurn from "./turn"
