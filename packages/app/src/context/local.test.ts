import { describe, expect, test } from "bun:test"
import { visibleAgentList, workspaceAgent } from "./local-agent"

const agents = [
  { name: "creova", mode: "primary", options: {} },
  { name: "office-ppt", mode: "primary", options: { modeGroup: "office" } },
  { name: "office-document", mode: "primary", options: { modeGroup: "office", workbench: { id: "zen" } } },
  { name: "explore", mode: "subagent", options: {} },
  { name: "hidden", mode: "primary", hidden: true, options: {} },
] as const

describe("visibleAgentList", () => {
  test("exposes all visible primary agents regardless of workbench metadata", () => {
    expect(visibleAgentList(agents).map((agent) => agent.name)).toEqual([
      "creova",
      "office-ppt",
      "office-document",
    ])
  })

  test("restoring a legacy mode, deactivation and reactivation keep the project entry on Creova", () => {
    const available = visibleAgentList(agents).reverse()
    for (const saved of [undefined, "office-document", "office-ppt", "removed"]) {
      expect(workspaceAgent(available, saved)?.name).toBe("creova")
      expect(workspaceAgent([agents[0]], saved)?.name).toBe("creova")
    }
  })

  test("keeps an explicitly selected ordinary agent and handles a disabled Creova", () => {
    const custom = { name: "my-assistant", mode: "primary" }
    expect(workspaceAgent([custom, ...agents], custom.name)).toBe(custom)
    expect(workspaceAgent([custom])).toBe(custom)
    expect(workspaceAgent([])).toBeUndefined()
  })
})
