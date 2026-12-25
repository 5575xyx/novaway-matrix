import { describe, expect, test } from "bun:test"
import {
  normalizeTeamRunState,
  teamRunApprovalLabelKey,
  teamRunAssignmentDetails,
  teamRunAssignmentLabelKey,
  teamRunAssignmentProgress,
  teamRunDisplayState,
  teamRunExecutor,
  teamRunIsActive,
  teamRunIsTerminal,
  teamRunIsWaitingForUser,
  teamRunLatestAssignments,
  teamRunNeedsAttention,
  teamRunNeedsSyncAttention,
  teamRunPollDelay,
  teamRunPolicy,
  teamRunPolicyLabelKey,
  teamRunPhaseLabelKey,
  teamRunStateLabelKey,
  teamRunStatus,
} from "./team-run-tool.logic"

describe("team run chat summary", () => {
  test("normalizes historical and terminal states for the collapsed row", () => {
    expect(normalizeTeamRunState("waiting_approval")).toBe("awaiting_approval")
    expect(normalizeTeamRunState("completed")).toBe("done")
    expect(normalizeTeamRunState("pending")).toBe("queued")
    expect(normalizeTeamRunState("not-a-state")).toBe("unknown")
    for (const state of ["completed", "partial", "failed", "exceeded", "cancelled"]) {
      expect(teamRunIsTerminal(state)).toBe(true)
    }
    expect(teamRunIsTerminal("needs_review")).toBe(false)
    expect(teamRunIsTerminal("running")).toBe(false)
  })

  test("distinguishes an approved receipt from real execution and delivery", () => {
    expect(teamRunDisplayState({ toolStatus: "completed" })).toBe("unknown")
    expect(teamRunDisplayState({ run: { state: "running" }, metadataState: "running" })).toBe("queued")
    expect(teamRunDisplayState({ run: { state: "running", phase: "executing" } })).toBe("running")
    expect(teamRunDisplayState({ run: { state: "paused" }, metadataState: "running" })).toBe("paused")
    expect(teamRunDisplayState({ run: { state: "blocked" }, metadataState: "running" })).toBe("blocked")
    expect(teamRunDisplayState({ run: { state: "partial" }, toolStatus: "completed" })).toBe("partial")
  })

  test("marks a failed or abandoned team run as an error instead of completed", () => {
    expect(teamRunStatus("queued", "pending")).toBe("running")
    expect(teamRunStatus("planning", undefined)).toBe("running")
    expect(teamRunStatus("running", "running")).toBe("running")
    for (const state of ["failed", "exceeded", "cancelled"]) {
      expect(teamRunStatus(state, "completed")).toBe("error")
    }
    expect(teamRunStatus("done", "completed")).toBe("completed")
    expect(teamRunStatus("partial", "completed")).toBe("completed")
    expect(teamRunStatus("awaiting_approval", "completed")).toBe("completed")
    expect(teamRunStatus("unknown", "completed")).toBe("completed")
    expect(teamRunStatus("unknown", "error")).toBe("error")
  })

  test("maps internal team phases and assignment statuses to localized labels", () => {
    expect(teamRunPhaseLabelKey("verify-merged")).toBe("team.run.tool.phase.verify-merged")
    expect(teamRunPhaseLabelKey("unexpected-internal-phase")).toBe("team.run.tool.phase.other")
    expect(teamRunAssignmentLabelKey("needs_review")).toBe("team.run.tool.assignment.needs_review")
    expect(teamRunAssignmentLabelKey("unexpected-status")).toBe("team.run.tool.assignment.other")
  })

  test("extracts bounded employee report and independent verification details", () => {
    expect(
      teamRunAssignmentDetails(
        {
          summary: "  Completed the requested change.  ",
          blockers: [{ reason: "The integration test still fails." }, { kind: "unknown" }, "  Missing evidence  "],
        },
        { outcome: "needs_review", reason: "Please inspect the generated migration." },
      ),
    ).toEqual({
      summary: "Completed the requested change.",
      verificationOutcome: "needs_review",
      verificationSummary: "Please inspect the generated migration.",
      blockers: 3,
      blockerDetails: ["The integration test still fails.", "Missing evidence"],
    })
    expect(teamRunAssignmentDetails({ summary: "x".repeat(300) }, { outcome: "unknown" })).toEqual({
      summary: `${"x".repeat(240)}…`,
      verificationOutcome: "",
      verificationSummary: "",
      blockers: 0,
      blockerDetails: [],
    })
    expect(teamRunAssignmentDetails("not an object", [])).toEqual({
      summary: "",
      verificationOutcome: "",
      verificationSummary: "",
      blockers: 0,
      blockerDetails: [],
    })
  })

  test("keeps only the latest attempt for each logical task and orders recent work first", () => {
    expect(
      teamRunLatestAssignments([
        { id: "a1", taskID: "task-a", attempt: 1, status: "failed", updatedAt: 10 },
        { id: "b1", taskID: "task-b", attempt: 1, status: "running", updatedAt: 30 },
        { id: "a2", taskID: "task-a", attempt: 2, status: "succeeded", updatedAt: 20 },
      ]).map((item) => item.id),
    ).toEqual(["b1", "a2"])
  })

  test("summarizes delegated task completion and items needing attention", () => {
    expect(
      teamRunAssignmentProgress([
        { taskID: "task-a", attempt: 1, status: "failed", updatedAt: 10 },
        { taskID: "task-a", attempt: 2, status: "succeeded", updatedAt: 20 },
        { taskID: "task-b", attempt: 1, status: "running", updatedAt: 10 },
        { taskID: "task-c", attempt: 1, status: "blocked", updatedAt: 10 },
        { taskID: "task-d", attempt: 1, status: "needs_review", updatedAt: 10 },
      ]),
    ).toEqual({ total: 4, done: 1, attention: 2, percent: 25 })
    expect(teamRunAssignmentProgress([])).toEqual({ total: 0, done: 0, attention: 0, percent: 0 })
  })

  test("keeps single experts distinct from reusable expert teams", () => {
    expect(teamRunExecutor({ expert: "researcher" })).toBe("expert")
    expect(teamRunExecutor({ team: "release-team" })).toBe("team")
    expect(teamRunExecutor({ expert: "", team: "release-team" })).toBe("team")
  })

  test("defaults to a conservative read-only policy before run metadata arrives", () => {
    expect(teamRunPolicy({})).toBe("read-only")
    expect(teamRunPolicy({ allowWrites: true })).toBe("write")
    expect(teamRunPolicy({ allowWrites: true, readOnly: true })).toBe("read-only")
    expect(teamRunPolicyLabelKey("read-only")).toBe("team.run.tool.policy.readOnly")
    expect(teamRunPolicyLabelKey("write")).toBe("team.run.tool.policy.write")
  })

  test("treats queued dispatches as active work until a terminal state is reached", () => {
    expect(["queued", "planning", "running"].every(teamRunIsActive)).toBe(true)
    expect(["awaiting_approval", "paused", "done", "failed"].some(teamRunIsActive)).toBe(false)
  })

  test("polls actively only while visible and backs off safely across every run state", () => {
    for (const state of ["queued", "planning", "running"]) {
      expect(teamRunPollDelay(state, true, 0)).toBe(2_500)
      expect(teamRunPollDelay(state, true, 0, false)).toBe(30_000)
    }
    for (const state of ["awaiting_approval", "needs_review", "paused", "blocked"]) {
      expect(teamRunPollDelay(state, true, 0)).toBe(15_000)
      expect(teamRunPollDelay(state, true, 0, false)).toBe(60_000)
    }
    for (const state of ["done", "partial", "failed", "exceeded", "cancelled"]) {
      expect(teamRunPollDelay(state, true, 0)).toBeUndefined()
      // A tool receipt is not authoritative; keep reconciling until the run snapshot arrives.
      expect(teamRunPollDelay(state, false, 0)).toBe(5_000)
      expect(teamRunPollDelay(state, false, 0, false)).toBe(30_000)
    }
    expect(teamRunPollDelay("running", true, 1)).toBe(5_000)
    expect(teamRunPollDelay("running", true, 2)).toBe(10_000)
    expect(teamRunPollDelay("running", true, 8)).toBe(30_000)
    expect(teamRunPollDelay("running", true, 1, false)).toBe(30_000)
  })

  test("keeps interrupted, partial, and user-actionable runs visible", () => {
    for (const state of ["awaiting_approval", "needs_review", "paused", "blocked", "partial", "failed", "exceeded"]) {
      expect(teamRunNeedsAttention(state)).toBe(true)
    }
    for (const state of ["queued", "planning", "running", "done", "cancelled", "unknown"]) {
      expect(teamRunNeedsAttention(state)).toBe(false)
    }
  })

  test("expands a run when its authoritative progress cannot be synchronized", () => {
    expect(teamRunNeedsSyncAttention("run-1", "unavailable")).toBe(true)
    expect(teamRunNeedsSyncAttention("run-1", "stale")).toBe(true)
    expect(teamRunNeedsSyncAttention("", "unavailable")).toBe(false)
    expect(teamRunNeedsSyncAttention("run-1", "ready")).toBe(false)
  })

  test("surfaces the approval boundary without treating review as completion", () => {
    expect(teamRunIsWaitingForUser("waiting_for_approval")).toBe(true)
    expect(teamRunApprovalLabelKey({ state: "awaiting_approval", policy: "write" })).toBe(
      "team.run.tool.approval.waiting",
    )
    expect(teamRunApprovalLabelKey({ state: "needs_review", policy: "write" })).toBe("team.run.tool.approval.review")
    expect(teamRunApprovalLabelKey({ state: "running", policy: "read-only" })).toBe("team.run.tool.approval.auto")
    expect(teamRunStateLabelKey("partial")).toBe("team.run.tool.state.partial")
  })
})
