import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Session } from "@/session/session"
import { MessageID } from "@/session/schema"
import * as WorkflowPolicy from "@/workflow/policy"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.mergeAll(Session.defaultLayer, WorkflowPolicy.layer))

it.instance("finishes only the owning turn and emits one consistent delivery event", () =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const policy = yield* WorkflowPolicy.Service
    const session = yield* sessions.create({ title: "Delivery" })
    const first = { sessionID: session.id, turnID: MessageID.ascending(), text: "修改权限模型配置" }
    yield* policy.beginTurn(first)
    expect(yield* policy.finishTurn(first)).toMatchObject({ phase: "blocked", deliveryStatus: "blocked" })
    const second = { ...first, turnID: MessageID.ascending() }
    const next = yield* policy.beginTurn(second)
    expect(next.revision).toBeGreaterThan(0)
    expect(yield* policy.finishTurn(first)).toBeUndefined()
    expect(yield* policy.setVerification({ ...first, status: "passed" })).toBeUndefined()
    for (const patch of [{ phase: "completed" }, { verificationStatus: "passed" }, { route: "l0" }] as const) {
      expect(yield* Effect.flip(policy.updateState({
        sessionID: session.id,
        expectedRevision: next.revision!,
        patch,
      }))).toBeInstanceOf(Error)
    }
    expect(yield* policy.get(session.id)).toEqual(next)
    yield* policy.setVerification({ ...second, status: "passed" })
    const done = yield* policy.finishTurn(second)
    expect(done).toMatchObject({ phase: "completed", deliveryStatus: "completed" })
    expect(yield* policy.finishTurn(second)).toEqual(done)
    const events = yield* policy.events(session.id)
    expect(events.filter((event) => event.type === "delivery.changed")).toHaveLength(2)
  }),
)
