import { describe, expect, test } from "bun:test"
import { restoreTurnDeliveryLabels, shouldNotifyTeamRun, shouldNotifyTeamRunTransition } from "./notification.logic"

describe("team-run background notifications", () => {
  test("notifies once for every attention state edge", () => {
    for (const state of ["done", "partial", "failed", "awaiting_approval", "needs_review", "blocked"]) {
      expect(shouldNotifyTeamRun({ initialized: false, previous: "running", state })).toBe(false)
      expect(shouldNotifyTeamRun({ initialized: true, previous: "running", state })).toBe(true)
      expect(shouldNotifyTeamRun({ initialized: true, previous: state, state })).toBe(false)
    }
  })

  test("deduplicates an SSE state edge against the durable polling fallback", () => {
    expect(shouldNotifyTeamRunTransition({ from: "running", state: "done" })).toBe(true)
    expect(shouldNotifyTeamRunTransition({ from: "running", state: "done", lastNotifiedState: "done" })).toBe(false)
    expect(shouldNotifyTeamRunTransition({ from: "done", state: "running", lastNotifiedState: "done" })).toBe(false)
    expect(shouldNotifyTeamRunTransition({ from: "running", state: "done" })).toBe(true)
  })

  test("ignores non-attention progress states and unknown initial runs", () => {
    expect(shouldNotifyTeamRun({ initialized: true, state: "running" })).toBe(false)
    expect(shouldNotifyTeamRun({ initialized: true, state: "done" })).toBe(false)
    expect(shouldNotifyTeamRun({ initialized: true, previous: "planning", state: "working" })).toBe(false)
  })
})

describe("restoring persisted turn delivery labels", () => {
  test("restores only labels attached to each session's latest user turn", () => {
    const notifications = [
      {
        type: "turn-complete",
        directory: "C:/repo",
        session: "verified",
        time: 100,
        metadata: { turnID: "turn-2", deliveryKey: "delivery.verified" },
      },
      {
        type: "turn-complete",
        directory: "C:/repo",
        session: "errored",
        time: 100,
        metadata: { turnID: "turn-3", deliveryKey: "delivery.verified" },
      },
      {
        type: "error",
        directory: "C:/repo",
        session: "errored",
        time: 101,
      },
      {
        type: "turn-complete",
        directory: "C:/repo",
        session: "stale",
        metadata: { turnID: "old-turn", deliveryKey: "delivery.failed" },
      },
      {
        type: "turn-complete",
        directory: "C:/repo",
        session: "invalid",
        metadata: { turnID: "turn-1", deliveryKey: "delivery.injected" },
      },
      {
        type: "turn-complete",
        directory: "C:/other",
        session: "other-project",
        metadata: { turnID: "turn-1", deliveryKey: "delivery.failed" },
      },
      { type: "turn-complete", directory: "C:/repo", session: "legacy" },
    ]

    expect(
      restoreTurnDeliveryLabels({
        notifications,
        directory: "C:/repo",
        latestTurnBySession: new Map([
          ["verified", "turn-2"],
          ["errored", "turn-3"],
          ["stale", "new-turn"],
          ["invalid", "turn-1"],
          ["legacy", "turn-1"],
        ]),
        identity: (_directory, session) => session,
      }),
      ).toEqual({ verified: "delivery.verified" })
  })
})
