import { describe, expect, test } from "bun:test"
import { TeamSelection } from "@/context/team-selection"
import { assertSessionUpdateSucceeded, teamModeCurrentSelection, teamModeDefault } from "./team-mode-select.logic"

describe("team mode persistence", () => {
  test("switching away from a pending employee clears the previous selection", () => {
    const directory = "/repo/pending-employee"
    for (const mode of ["selected", "auto", "off"] as const) {
      TeamSelection.setPending(directory, { mode: "selected", employeeID: "researcher", teamIDs: [] })
      const teamIDs = mode === "selected" ? ["research"] : []
      TeamSelection.setPending(directory, { mode, teamIDs })
      expect(TeamSelection.pending(directory)).toEqual({ mode, teamIDs })
    }
    TeamSelection.clearPending(directory)
  })

  test("defaults new sessions to on-demand collaboration only when orchestration is enabled", () => {
    expect(teamModeDefault(true)).toBe("auto")
    expect(teamModeDefault(false)).toBe("off")
  })

  test("never carries an optimistic team selection across session navigation", () => {
    const stored = { mode: "off" as const, teamIDs: [] }
    const optimistic = { sessionID: "session-a", value: { mode: "selected" as const, teamIDs: ["team-a"] } }
    expect(teamModeCurrentSelection({ sessionID: "session-a", optimistic, stored })).toEqual(optimistic.value)
    expect(teamModeCurrentSelection({ sessionID: "session-b", optimistic, stored })).toBe(stored)
  })

  test("accepts a successful session update response", () => {
    expect(() => assertSessionUpdateSucceeded({ data: { id: "session-1" } })).not.toThrow()
  })

  test("surfaces API errors returned in the response instead of only thrown errors", () => {
    const error = new Error("Session not found")
    expect(() => assertSessionUpdateSucceeded({ error })).toThrow(error)
  })

  test("rejects an empty response so optimistic selection can be rolled back", () => {
    expect(() => assertSessionUpdateSucceeded({})).toThrow("Session update returned no data")
  })

  test("waits for the latest queued session selection update", async () => {
    const first = Promise.withResolvers<boolean>()
    const latest = Promise.withResolvers<boolean>()
    TeamSelection.trackSessionUpdate("/repo", "session-queue", first.promise)
    let finished = false
    const waiting = TeamSelection.waitForSessionUpdate("/repo", "session-queue").then((result) => {
      finished = true
      return result
    })
    TeamSelection.trackSessionUpdate("/repo", "session-queue", latest.promise)

    first.resolve(true)
    await Promise.resolve()
    expect(finished).toBe(false)
    latest.resolve(true)
    expect(await waiting).toBe(true)
  })

  test("does not let a prompt proceed when the latest session selection failed to save", async () => {
    const failed = TeamSelection.trackSessionUpdate("/repo", "session-failed", Promise.resolve(false))
    await failed
    expect(await TeamSelection.waitForSessionUpdate("/repo", "session-failed")).toBe(false)
    expect(await TeamSelection.waitForSessionUpdate("/repo", "session-failed")).toBe(false)
  })

  test("ignores an earlier failed selection when a newer selection succeeds", async () => {
    const failed = TeamSelection.trackSessionUpdate("/repo", "session-superseded", Promise.resolve(false))
    await failed
    const latest = TeamSelection.trackSessionUpdate("/repo", "session-superseded", Promise.resolve(true))
    await latest
    expect(await TeamSelection.waitForSessionUpdate("/repo", "session-superseded")).toBe(true)
  })

  test("all concurrent prompt submissions observe the same failed save", async () => {
    const failed = Promise.withResolvers<boolean>()
    TeamSelection.trackSessionUpdate("/repo", "session-concurrent-failure", failed.promise)
    const first = TeamSelection.waitForSessionUpdate("/repo", "session-concurrent-failure")
    const second = TeamSelection.waitForSessionUpdate("/repo", "session-concurrent-failure")

    failed.resolve(false)
    expect(await Promise.all([first, second])).toEqual([false, false])
  })

  test("continues waiting when an in-flight failed selection is superseded", async () => {
    const first = Promise.withResolvers<boolean>()
    const latest = Promise.withResolvers<boolean>()
    TeamSelection.trackSessionUpdate("/repo", "session-race", first.promise)
    const waiting = TeamSelection.waitForSessionUpdate("/repo", "session-race")
    TeamSelection.trackSessionUpdate("/repo", "session-race", latest.promise)

    first.resolve(false)
    latest.resolve(true)
    expect(await waiting).toBe(true)
  })

  test("treats rejected selection persistence as a failed update", async () => {
    TeamSelection.trackSessionUpdate("/repo", "session-rejected", Promise.reject(new Error("offline")))
    expect(await TeamSelection.waitForSessionUpdate("/repo", "session-rejected")).toBe(false)
  })
})
