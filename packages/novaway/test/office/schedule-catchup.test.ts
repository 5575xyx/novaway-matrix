import { expect, test } from "bun:test"
import path from "node:path"
import { mkdir, readdir, rmdir } from "node:fs/promises"
import { tmpdir } from "../fixture/fixture"
import { matchingOfficeRun, claimSchedule, recoverOfficeRuns, savePlatform, type OfficeRun, type OfficeSchedule } from "../../src/office/platform"

function schedule(): OfficeSchedule {
  return {
    id: "daily", title: "report", scene: "automation", prompt: "report", connectors: [],
    browser: { enabled: false }, trigger: { type: "interval", minutes: 10 }, status: "active",
    nextRunAt: 1000, createdAt: 0, updatedAt: 0,
  }
}

function running(): OfficeRun {
  return { id: "run", scheduleId: "daily", startedAt: 500, status: "running", logs: [] }
}

test("overdue schedules coalesce into one claim without fabricated successes", () => {
  const task = schedule()
  const now = 86_400_000
  const runs: OfficeRun[] = []
  expect(claimSchedule(task, runs, 999)).toBeFalse()
  expect(claimSchedule(task, [running()], now)).toBeFalse()
  expect(task.nextRunAt).toBe(1000)
  expect(claimSchedule(task, runs, now)).toBeTrue()
  expect(task.nextRunAt).toBe(now + 600_000)
  expect(claimSchedule(task, runs, now)).toBeFalse()
  expect(runs).toEqual([])
})

test("interrupted records pause only their own schedules and recover once", () => {
  const task = schedule()
  const other = { ...schedule(), id: "other" }
  const run = running()
  const completed = { ...running(), status: "completed" as const, scheduleId: other.id }
  expect(recoverOfficeRuns([run, completed], [task, other], 2000)).toBe(1)
  expect(run.status).toBe("error")
  expect(run.error).toContain("未确认")
  expect(claimSchedule(task, [run], 3000)).toBeFalse()
  expect(other.status).toBe("active")
  expect(recoverOfficeRuns([run], [task], 4000)).toBe(0)
  expect(run.completedAt).toBe(2000)
  expect(run.logs).toHaveLength(1)
})

test("atomic snapshots preserve order and recover after a failed replacement", async () => {
  await using tmp = await tmpdir()
  const file = path.join(tmp.path, "platform.json")
  await mkdir(file)
  await expect(savePlatform(file, {})).rejects.toThrow()
  await rmdir(file)
  const data = { n: 0 }
  await Promise.all(Array.from({ length: 20 }, (_, n) => {
    data.n = n
    const saved = savePlatform(file, data)
    data.n = -1
    return saved
  }))
  expect(await Bun.file(file).json()).toEqual({ n: 19 })
  expect((await readdir(tmp.path)).filter((name) => name.endsWith(".tmp"))).toEqual([])
})


test("concurrent manual schedule requests reuse active runs, not finished or unrelated ones", () => {
  const run = running()
  expect(matchingOfficeRun([run], "schedule", "daily", {})).toBe(run)
  expect(matchingOfficeRun([run], "schedule", "other", {})).toBeUndefined()
  expect(matchingOfficeRun([run], "workflow", "daily", {})).toBeUndefined()
  run.status = "completed"
  expect(matchingOfficeRun([run], "schedule", "daily", {})).toBeUndefined()
})

test("only identical workflow inputs coalesce, independent of field order", () => {
  const run = { ...running(), scheduleId: undefined, workflowId: "report", inputValues: { a: "1", b: "2" } }
  expect(matchingOfficeRun([run], "workflow", "report", { b: "2", a: "1" })).toBe(run)
  expect(matchingOfficeRun([run], "workflow", "report", { a: "1" })).toBeUndefined()
  expect(matchingOfficeRun([run], "workflow", "report", { a: "1", b: "3" })).toBeUndefined()
})
