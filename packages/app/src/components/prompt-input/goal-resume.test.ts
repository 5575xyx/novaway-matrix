import { describe, expect, test } from "bun:test"
import {
  goalNeedsRecovery,
  latestRecoverableGoal,
  goalResumeFailed,
  goalResumeStatusUnavailable,
  GOAL_RESUME_STATUS_FAILURE_LIMIT,
  goalResumeStarted,
  GOAL_RESUME_LEASE_RETRY_MS,
  shouldRetryGoalResume,
} from "./goal-resume"

describe("goal resume acknowledgement", () => {
  test("restores blocked goals without treating them as running", () => {
    const goal = { id: "blocked", title: "Waiting", status: "blocked", updatedAt: 3 }
    expect(latestRecoverableGoal([goal, { ...goal, status: "completed", updatedAt: 4 }])).toEqual(goal)
    expect(goalResumeStarted({ sessionBusy: false, goalStatus: goal.status })).toBe(false)
  })

  test("does not treat the pre-existing paused state as a successful resume", () => {
    expect(goalResumeStarted({ sessionBusy: false, goalStatus: "paused" })).toBe(false)
    expect(goalResumeStarted({ sessionBusy: false, goalStatus: "in_progress" })).toBe(false)
  })

  test("requires local session activity or terminal completion, not a stale in-progress row", () => {
    expect(goalResumeStarted({ sessionBusy: true, goalStatus: "paused" })).toBe(true)
    expect(goalResumeStarted({ sessionBusy: false, goalStatus: "in_progress" })).toBe(false)
    expect(goalResumeStarted({ sessionBusy: false, goalStatus: "completed" })).toBe(true)
  })

  test("offers recovery for an expired in-progress lease only when this server session is idle", () => {
    expect(goalNeedsRecovery({ goalStatus: "in_progress", runLeaseUntil: 9, sessionIdle: true, now: 10 })).toBe(true)
    expect(goalNeedsRecovery({ goalStatus: "in_progress", runLeaseUntil: 11, sessionIdle: true, now: 10 })).toBe(false)
    expect(goalNeedsRecovery({ goalStatus: "in_progress", runLeaseUntil: 9, sessionIdle: false, now: 10 })).toBe(false)
    expect(goalNeedsRecovery({ goalStatus: "paused", runLeaseUntil: 9, sessionIdle: true, now: 10 })).toBe(false)
  })

  test("restores the most recently updated active goal, including durable goals", () => {
    const paused = { id: "paused", title: "Paused", status: "paused", updatedAt: "2026-12-02T10:00:00.000Z" }
    const latest = { id: "latest", title: "Latest", status: "in_progress", updatedAt: "2026-12-02T11:00:00.000Z" }
    expect(
      latestRecoverableGoal([
        paused,
        latest,
        {
          id: "durable",
          title: "Durable",
          status: "in_progress",
          updatedAt: "2026-12-02T12:00:00.000Z",
          executionConfig: { mode: "durable" },
        },
        { id: "done", title: "Done", status: "completed", updatedAt: "2026-12-02T13:00:00.000Z" },
      ]),
    ).toEqual({
      id: "durable",
      title: "Durable",
      status: "in_progress",
      updatedAt: "2026-12-02T12:00:00.000Z",
      executionConfig: { mode: "durable" },
    })
  })
  test("fails fast on a session error unless the session actually became busy", () => {
    expect(goalResumeFailed({ sessionBusy: false, errorObserved: true })).toBe(true)
    expect(goalResumeFailed({ sessionBusy: true, errorObserved: true })).toBe(false)
    expect(goalResumeFailed({ sessionBusy: false, errorObserved: false })).toBe(false)
  })

  test("stops polling promptly when both recovery status endpoints are unavailable", () => {
    expect(goalResumeStatusUnavailable({ consecutiveFailures: GOAL_RESUME_STATUS_FAILURE_LIMIT - 1 })).toBe(false)
    expect(goalResumeStatusUnavailable({ consecutiveFailures: GOAL_RESUME_STATUS_FAILURE_LIMIT })).toBe(true)
  })

  test("retries once after an abandoned 60-second lease can expire", () => {
    expect(
      shouldRetryGoalResume({
        sessionBusy: false,
        goalStatus: "paused",
        elapsedMs: GOAL_RESUME_LEASE_RETRY_MS - 1,
        retried: false,
      }),
    ).toBe(false)
    expect(
      shouldRetryGoalResume({
        sessionBusy: false,
        goalStatus: "paused",
        elapsedMs: GOAL_RESUME_LEASE_RETRY_MS,
        retried: false,
      }),
    ).toBe(true)
    expect(
      shouldRetryGoalResume({
        sessionBusy: false,
        goalStatus: "in_progress",
        elapsedMs: GOAL_RESUME_LEASE_RETRY_MS,
        retried: false,
      }),
    ).toBe(true)
    expect(
      shouldRetryGoalResume({
        sessionBusy: true,
        goalStatus: "paused",
        elapsedMs: GOAL_RESUME_LEASE_RETRY_MS,
        retried: false,
      }),
    ).toBe(false)
    expect(
      shouldRetryGoalResume({
        sessionBusy: false,
        goalStatus: "paused",
        elapsedMs: GOAL_RESUME_LEASE_RETRY_MS,
        retried: true,
      }),
    ).toBe(false)
  })
})
