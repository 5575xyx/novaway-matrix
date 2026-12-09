import { describe, expect, test } from "bun:test"
import {
  isTeamRunReminder,
  teamRunReminder,
  teamRunReminderUnavailable,
  type TeamRunReminderItem,
} from "../../src/session/team-run-reminder"

const run = (over: Partial<TeamRunReminderItem> = {}): TeamRunReminderItem => ({
  id: "run_1",
  goal: "Check the release",
  state: "done",
  ...over,
})

describe("team run background reminders", () => {
  test("recognizes both persisted reminder variants for retry deduplication", () => {
    expect(isTeamRunReminder(teamRunReminderUnavailable())).toBe(true)
    expect(isTeamRunReminder(teamRunReminder([run()])!)).toBe(true)
    expect(isTeamRunReminder("ordinary user text mentioning team runs")).toBe(false)
  })

  test("formats exact run handles, bounds volume, and treats goal text as untrusted data", () => {
    const text = teamRunReminder([
      run({ id: "run<&>", goal: "Review <file> & tests" }),
      ...Array.from({ length: 6 }, (_, index) => run({ id: `run_${index}` })),
    ])
    expect(text).toContain("<run-id>run&lt;&amp;&gt;</run-id>")
    expect(text).toContain("<goal>Review &lt;file&gt; &amp; tests</goal>")
    expect(text?.match(/<team-run>/g)).toHaveLength(5)
    expect(text).toContain("inspect that exact run with team_run_status")
  })

  test("does not inject a reminder when the changed-run query is empty", () => {
    expect(teamRunReminder([])).toBeUndefined()
  })

  test("gives the model a safe recovery path when run lookup fails", () => {
    const text = teamRunReminderUnavailable()
    expect(text).toContain("<team-run-lookup-unavailable>")
    expect(text).toContain("team_run_status without runID")
    expect(text).toContain("ask which one instead of guessing")
    expect(text).toContain("no run state was verified")
  })
})
