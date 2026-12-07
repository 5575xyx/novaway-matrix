import type { MessageV2 } from "./message-v2"

export function isUserTurn(message: MessageV2.WithParts) {
  return (
    message.info.role === "user" &&
    message.parts.some((part) => (part.type === "text" ? !part.synthetic && !part.ignored : part.type !== "compaction"))
  )
}

export function latestUser(messages: MessageV2.WithParts[]) {
  return messages.reduce<MessageV2.WithParts | undefined>(
    (latest, message) => (isUserTurn(message) && (!latest || message.info.id > latest.info.id) ? message : latest),
    undefined,
  )
}

export * as SessionTurn from "./turn"
