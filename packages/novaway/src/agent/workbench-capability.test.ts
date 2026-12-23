import { describe, expect, test } from "bun:test"
import {
  canUseTask,
  describeDispatchTarget,
  searchDispatchTargets,
  workbenchDispatchTargets,
} from "./workbench-capability"

const agent = (name: string, mode: "primary" | "subagent" | "all", options: Record<string, unknown> = {}) => ({
  name,
  mode,
  options,
  permission: [],
})

describe("workbenchDispatchTargets", () => {
  const businessCapability = {
    group: "office",
    id: "spreadsheet",
    name: "Excel 电子表格",
    whenToUse: "整理明细\n核对金额",
    keywords: ["对账", "Excel", "对账"],
    tools: ["office_document_create"],
    skills: ["office-suite_office-copilot"],
    outputs: ["XLSX"],
    sideEffects: ["新建项目文件"],
  }
  const sheet = agent("office-suite_spreadsheet", "subagent", { businessCapability })

  test("discovers a specialist by its keywords, format and resources independently of any surface", () => {
    const targets = workbenchDispatchTargets(
      [{ ...agent("analysis", "subagent"), description: "Excel data analysis, XLSX" }, sheet],
      "creova",
      [],
    )
    for (const query of ["对账", "EXCEL", "xlsx", "office-suite_office-copilot", "office_document_create", "文件"]) {
      expect(searchDispatchTargets(targets, query)[0]?.agent.name).toBe(sheet.name)
    }
    const target = searchDispatchTargets(targets, "spreadsheet")[0]!
    expect(target.capability?.keywords).toEqual(["对账", "Excel"])
    const description = describeDispatchTarget(target)
    expect(description).toContain("Marketplace capability specialist")
    expect(description).toContain("整理明细 核对金额")
    expect(description).toContain("XLSX")
    expect(description).toContain("新建项目文件")
    expect(description).not.toContain("\n")
  })

  test("declarations cannot grant missing, disabled, excluded or denied dependencies", () => {
    const tools = new Set(["skill", "office_document_create"])
    const skills = new Set(businessCapability.skills)
    expect(workbenchDispatchTargets([sheet], "creova", [], { tools, skills })).toHaveLength(1)
    for (const resources of [
      { tools: new Set<string>() },
      { skills: new Set<string>() },
      { overrides: { office_document_create: false } },
      { primaryOnly: ["office_document_create"] },
      { session: [{ permission: "edit", pattern: "*", action: "deny" as const }] },
      {
        caller: {
          ...agent("caller", "primary"),
          permission: [{ permission: "edit", pattern: "*", action: "deny" as const }],
        },
      },
      { session: [{ permission: "skill", pattern: "office-suite_*", action: "deny" as const }] },
    ])
      expect(workbenchDispatchTargets([sheet], "creova", [], resources)).toEqual([])
    for (const worker of [
      { ...sheet, tools: ["read"] },
      { ...sheet, disallowedTools: ["skill"] },
      { ...sheet, permission: [{ permission: "skill", pattern: "*", action: "deny" as const }] },
    ])
      expect(workbenchDispatchTargets([worker], "creova", [], { tools, skills })).toEqual([])
  })

  test("allows a read-only capability and keeps path-specific decisions with the file tool", () => {
    const read = agent("reader", "subagent", {
      businessCapability: { ...businessCapability, tools: ["office_document_read"] },
    })
    const session = [{ permission: "edit", pattern: "*", action: "deny" as const }]
    expect(workbenchDispatchTargets([sheet, read], "creova", [], { session }).map((item) => item.agent.name)).toEqual([
      "reader",
    ])
    expect(
      workbenchDispatchTargets([sheet], "creova", [], { session: [{ ...session[0], pattern: "secret/*" }] }),
    ).toHaveLength(1)
    expect(
      workbenchDispatchTargets([read], "creova", [], { session: [{ ...session[0], permission: "read" }] }),
    ).toEqual([])
  })

  test("rejects broken declarations even if the agent also has old coordinator metadata", () => {
    for (const value of [
      null,
      [],
      {},
      { ...businessCapability, tools: "fake" },
      { ...businessCapability, name: "  " },
    ]) {
      const options = { businessCapability: value, modeGroup: "office", workbench: { id: "zen" } }
      const agents = [agent("test", "primary", options), agent("worker", "subagent", options)]
      expect(workbenchDispatchTargets(agents, "creova", [])).toEqual([])
    }
  })

  test("exposes only workbench coordinators and regular subagents to Creova", () => {
    const targets = workbenchDispatchTargets(
      [
        agent("creova", "primary"),
        agent("office-document", "primary", { modeGroup: "office", workbench: { id: "office" } }),
        agent("office-ppt", "primary", { modeGroup: "office" }),
        agent("other-primary", "primary", { modeGroup: "other" }),
        agent("explore", "subagent"),
        agent("build", "all"),
        { ...agent("hidden-office", "primary", { modeGroup: "office", workbench: { id: "hidden" } }), hidden: true },
      ],
      "creova",
      [],
    )

    expect(targets.map((item) => item.agent.name)).toEqual(["office-document", "explore", "build"])
    expect(targets[0]?.capability).toMatchObject({ group: "office", id: "office" })
  })

  test("does not expose a primary agent whose workbench metadata is malformed", () => {
    const targets = workbenchDispatchTargets(
      [
        agent("broken", "primary", { modeGroup: "office", workbench: [] }),
        agent("orphan", "primary", { modeGroup: "office" }),
        agent("no-id", "primary", { modeGroup: "office", workbench: {} }),
      ],
      "creova",
      [],
    )
    expect(targets).toEqual([])
  })

  test("respects the effective task permission and won't advertise the caller", () => {
    const options = { modeGroup: "office", workbench: { id: "zen", name: "Office" } }
    const targets = workbenchDispatchTargets(
      [
        agent("caller", "primary", options),
        agent("denied", "primary", options),
        agent("ask-first", "primary", options),
      ],
      "caller",
      [
        { permission: "task", pattern: "denied", action: "deny" },
        { permission: "task", pattern: "ask-first", action: "ask" },
      ],
    )
    expect(targets.map((item) => item.agent.name)).toEqual(["ask-first"])
    expect(canUseTask(agent("caller", "primary"), {}, { task: false })).toBe(false)
  })
})
