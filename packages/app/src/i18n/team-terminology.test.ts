import { describe, expect, test } from "bun:test"
import { dict as en } from "./en"
import { dict as zh } from "./zh"

const userFacingKeys = [
  "workbench.title",
  "workbench.hint",
  "workbench.manageHint",
  "workbench.teams",
  "workbench.experts",
  "workbench.empty",
  "team.members.directory",
  "expertCenter.team.fallback",
  "expertCenter.team.memberCount",
  "expertCenter.directory.allHint",
  "expertCenter.detail.quickStart",
  "expertCenter.directory.recommended",
  "expertCenter.state.working",
  "run.empty.auto.hint",
  "run.empty.auto.step1",
  "run.new.expert",
  "run.new.expertHint",
  "team.profiles.notFound",
  "team.run.tool.title",
  "team.run.tool.unknownExecutor",
  "team.run.tool.executor.expert",
  "team.run.tool.executor.team",
] as const

describe("employee and team terminology", () => {
  test("uses employee and team labels in the Chinese collaboration UI", () => {
    for (const key of userFacingKeys) expect(zh[key]).not.toContain("专家")
    expect(zh["workbench.title"]).toBe("AI 员工与团队")
    expect(zh["team.run.tool.executor.team"]).toBe("团队")
  })

  test("uses employee and team labels in the English collaboration UI", () => {
    for (const key of userFacingKeys) expect(en[key]).not.toMatch(/\bexperts?\b/i)
    expect(en["workbench.title"]).toBe("AI employees & teams")
    expect(en["team.run.tool.executor.team"]).toBe("team")
  })
})
