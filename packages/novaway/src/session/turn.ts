import type { MessageV2 } from "./message-v2"

export function replayOf(message: MessageV2.WithParts) {
  if (
    message.info.role !== "user" ||
    message.parts.some((part) => part.type === "text" && !part.synthetic && !part.ignored)
  )
    return undefined
  for (const part of message.parts) {
    if (part.type !== "text" || !part.synthetic || part.metadata?.compactionReplayMessage !== message.info.id) continue
    const source = part.metadata.compactionReplayOf
    if (typeof source === "string" && source < message.info.id) return source
  }
  return undefined
}

export function isUserTurn(message: MessageV2.WithParts) {
  return (
    message.info.role === "user" &&
    !replayOf(message) &&
    message.parts.some((part) => (part.type === "text" ? !part.synthetic && !part.ignored : part.type !== "compaction"))
  )
}

export function latestUser(messages: MessageV2.WithParts[]) {
  return messages.reduce<MessageV2.WithParts | undefined>(
    (latest, message) => (isUserTurn(message) && (!latest || message.info.id > latest.info.id) ? message : latest),
    undefined,
  )
}

export function autoContinuation(message: MessageV2.WithParts) {
  return (
    message.info.role === "user" &&
    !isUserTurn(message) &&
    message.parts.some((part) => part.type === "text" && part.synthetic && part.metadata?.compaction_continue === true)
  )
}

// Persisted history is newest first. Only bridge an intact automatic compaction
// sequence. Neither generated summaries nor pending continuations prove delivery.
export function assistantRounds(history: Iterable<MessageV2.WithParts>, purpose: "verification" | "recovery") {
  const rounds: MessageV2.WithParts[] = []
  const stream = Iterator.from(history)
  for (const message of stream) {
    if (message.info.role === "assistant") {
      if (message.info.summary) break
      rounds.push(message)
      if (purpose === "recovery" && rounds.length === 6) break
      continue
    }
    if (!autoContinuation(message) || (purpose === "verification" && !rounds.length)) break
    const summary = stream.next().value
    if (
      summary?.info.role !== "assistant" ||
      !summary.info.summary ||
      summary.info.finish !== "stop" ||
      summary.info.error
    )
      break
    const request = stream.next().value
    if (
      request?.info.role !== "user" ||
      request.info.id !== summary.info.parentID ||
      isUserTurn(request) ||
      !request.parts.some((part) => part.type === "compaction" && part.auto)
    )
      break
  }
  return rounds.reverse()
}

export * as SessionTurn from "./turn"
