import { expect, test } from "bun:test"
import { ModelID, ProviderID } from "../../src/provider/schema"
import type { MessageV2 } from "../../src/session/message-v2"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { SessionTurn } from "../../src/session/turn"

const sessionID = SessionID.make("ses_compaction")
const model = { modelID: ModelID.make("test"), providerID: ProviderID.make("test") }
function user() {
  const info: MessageV2.User = {
    role: "user",
    id: MessageID.ascending(),
    sessionID,
    agent: "build",
    model,
    time: { created: 1 },
  }
  return { info, part: { sessionID, messageID: info.id, id: PartID.ascending() } }
}

function assistant(parentID: MessageID, summary = false): MessageV2.WithParts {
  return {
    info: {
      role: "assistant",
      id: MessageID.ascending(),
      sessionID,
      parentID,
      ...model,
      summary,
      finish: "stop",
      agent: "build",
      mode: "build",
      path: { root: ".", cwd: "." },
      time: { created: 1, completed: 2 },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    parts: [],
  }
}

function compact(auto = true) {
  const request = user()
  const summary = assistant(request.info.id, true)
  const next = user()
  const parts: MessageV2.Part[] = [
    { ...next.part, type: "text", text: "Continue", synthetic: true, metadata: { compaction_continue: true } },
  ]
  const messages: MessageV2.WithParts[] = [
    { info: next.info, parts },
    summary,
    { info: request.info, parts: [{ ...request.part, type: "compaction", auto }] },
  ]
  return messages
}

test("automatic compaction preserves evidence but cannot supply a verdict or cross a user turn", () => {
  const owner = user()
  const previous = assistant(owner.info.id)
  const bridge = compact()
  const final = assistant(bridge[0].info.id)
  const review = (...items: MessageV2.WithParts[]) => SessionTurn.assistantRounds(items, "verification")
  expect(review(final, ...bridge, previous)).toEqual([previous, final])
  expect(review(...bridge, previous)).toEqual([])
  expect(review(bridge[1], previous)).toEqual([])
  expect(review(final, ...compact(false), previous)).toEqual([final])
  expect(review(final, bridge[0], bridge[1], compact()[2], previous)).toEqual([final])
  const input: MessageV2.WithParts = { info: owner.info, parts: [{ ...owner.part, type: "text", text: "new task" }] }
  expect(review(final, ...bridge, input, previous)).toEqual([final])
})

test("recovery preserves four recent operations across successive automatic compactions", () => {
  const owner = user()
  const rounds = Array.from({ length: 5 }, () => assistant(owner.info.id))
  const history = [...compact(), rounds[4], ...compact(), ...rounds.slice(0, 4).reverse()]
  expect(SessionTurn.assistantRounds(history, "recovery")).toEqual(rounds.slice(1))
  expect(SessionTurn.assistantRounds([...compact(false), ...rounds], "recovery")).toEqual([])
})

test("replayed attachments retain the original turn without hiding new instructions", () => {
  const source = user()
  const copied = user()
  const marker = { compactionReplayOf: source.info.id, compactionReplayMessage: copied.info.id }
  const message: MessageV2.WithParts = {
    info: copied.info,
    parts: [
      { ...copied.part, type: "text", synthetic: true, text: "request", metadata: marker },
      { ...copied.part, id: PartID.ascending(), type: "file", mime: "text/plain", url: "file:///note.txt" },
    ],
  }
  expect(SessionTurn.replayOf(message)).toBe(source.info.id)
  expect(SessionTurn.isUserTurn(message)).toBe(false)
  expect(SessionTurn.isUserTurn({ ...message, info: user().info })).toBe(true)
  message.parts.push({ ...copied.part, id: PartID.ascending(), type: "text", text: "new instructions" })
  expect(SessionTurn.isUserTurn(message)).toBe(true)
})
