import { createMemo } from "solid-js"

type ResponseTime = { time: { created: number; completed?: number } }
type TurnTime = { start?: number; end?: number }

// Keep timing dependencies inside the mapArray owner of each turn. Reading a
// session-wide map here would invalidate every folded turn on each completion.
export function createTurnTime(created: () => number, responses: () => readonly ResponseTime[]) {
  return createMemo<TurnTime>(
    () => {
      const messages = responses()
      if (!messages.length) return {}
      let start = created()
      let end: number | undefined
      for (const message of messages) {
        const time = message.time
        if (typeof time.created === "number") start = Math.min(start, time.created)
        if (typeof time.completed === "number") end = end === undefined ? time.completed : Math.max(end, time.completed)
      }
      return { start, end }
    },
    {},
    { equals: (a, b) => a.start === b.start && a.end === b.end },
  )
}
