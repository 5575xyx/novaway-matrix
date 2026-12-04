import { expect, test } from "bun:test"
import { reconcileOrganizationExport, reconcileOrganizationRuntimeExport } from "../../src/team/organization-reconcile"

const manifest = {
  name: "com.novaway.agency-agents",
  version: "1.0.0",
  contributes: {
    agents: [
      {
        id: "academic-anthropologist",
        mode: "subagent",
        options: {
          displayName: "Researcher",
          agencyCategory: "academic",
          agencyPath: "academic/academic-anthropologist.md",
        },
      },
      { id: "agents-orchestrator", mode: "primary", options: { displayName: "Coordinator" } },
      {
        id: "specialized-model-qa",
        mode: "subagent",
        options: {
          displayName: "Researcher",
          agencyCategory: "specialized",
          agencyPath: "specialized/specialized-model-qa.md",
        },
      },
      {
        id: "godot-gameplay-scripter",
        mode: "subagent",
        options: {
          displayName: "Godot gameplay scripter",
          agencyCategory: "game-development",
          agencyPath: "game-development/godot/godot-gameplay-scripter.md",
        },
      },
    ],
  },
}
const exportRoster = {
  format: "novaway-organization-roster-v1" as const,
  revision: 7,
  rosterVersion: "current-version",
  total: 9,
  rows: [
    {
      id: "agent:agency-agents_academic-anthropologist",
      name: "Researcher",
      source: "custom" as const,
      platform: false,
      assignment: {},
    },
    {
      id: "agent:agency-agents_specialized-model-qa",
      name: "Researcher",
      source: "custom" as const,
      platform: false,
      assignment: { position: null },
    },
    {
      id: "agent:agency-agents_agents-orchestrator",
      name: "Coordinator",
      source: "custom" as const,
      platform: true,
      assignment: {},
    },
    {
      id: "agent:agency-agents_godot-gameplay-scripter",
      name: "Godot gameplay scripter",
      source: "custom" as const,
      platform: false,
      assignment: {},
    },
    {
      id: "agent:local-academic-anthropologist",
      name: "Researcher",
      source: "custom" as const,
      platform: false,
      assignment: {},
    },
    {
      id: "agent:academic/academic-anthropologist",
      name: "academic/academic-anthropologist",
      source: "custom" as const,
      platform: false,
      assignment: {},
    },
    {
      id: "agent:specialized/specialized-model-qa",
      name: "specialized/specialized-model-qa",
      source: "custom" as const,
      platform: false,
      assignment: {},
    },
    {
      id: "agent:game-development/godot/godot-gameplay-scripter",
      name: "game-development/godot/godot-gameplay-scripter",
      source: "custom" as const,
      platform: false,
      assignment: {},
    },
    {
      id: "agent:compaction",
      name: "Compaction",
      source: "built-in" as const,
      platform: true,
      assignment: {},
    },
  ],
}

test("reconciles exact stable IDs, reports missing counterparts, and never joins by display name", () => {
  const result = reconcileOrganizationExport(exportRoster, manifest)
  expect(result).toMatchObject({
    roster: { total: 9, revision: 7 },
    agency: { total: 4, version: "1.0.0" },
    reconciliation: {
      matched: 4,
      agencyOnly: 0,
      otherRoster: 5,
      otherRosterIDs: [
        "agent:local-academic-anthropologist",
        "agent:academic/academic-anthropologist",
        "agent:specialized/specialized-model-qa",
        "agent:game-development/godot/godot-gameplay-scripter",
        "agent:compaction",
      ],
      pairedAgencyIDs: [
        "agent:academic/academic-anthropologist",
        "agent:specialized/specialized-model-qa",
        "agent:game-development/godot/godot-gameplay-scripter",
      ],
    },
    summary: { suggested: 6, platform: 2, review: 1, manual: 0 },
  })
  expect(result.rows[0].proposal).toMatchObject({
    status: "suggested",
    proposed: { department: "research", position: "Researcher" },
  })
  expect(result.rows[1].proposal).toMatchObject({ status: "suggested", proposed: { department: "quality-risk" } })
  expect(result.rows[1].proposal.status === "suggested" ? result.rows[1].proposal.proposed : {}).not.toHaveProperty(
    "position",
  )
  expect(result.rows[2].proposal.status).toBe("platform")
  expect(result.rows[3].proposal.status).toBe("suggested")
  expect(result.rows[4].proposal.status).toBe("review")
  expect(result.rows[5]).toMatchObject({
    evidence: "paired-plugin-local-id-category-and-verified-source-path",
    pairedAgencyID: "agent:agency-agents_academic-anthropologist",
    proposal: { status: "suggested", proposed: { department: "research", position: "Researcher" } },
  })
  expect(result.rows[6]).toMatchObject({
    pairedAgencyID: "agent:agency-agents_specialized-model-qa",
    proposal: { status: "suggested", proposed: { department: "quality-risk" }, reason: "reviewed-stable-role" },
  })
  expect(result.rows[7]).toMatchObject({
    pairedAgencyID: "agent:agency-agents_godot-gameplay-scripter",
    proposal: { status: "suggested", proposed: { department: "games", position: "Godot gameplay scripter" } },
  })
  expect(result.rows[8].proposal.status).toBe("platform")
  expect(result.reconciliation.duplicateDisplayNames).toEqual(["Researcher"])
})

test("retains batch evidence without mistaking old exports for an empty batch history", () => {
  expect(reconcileOrganizationExport(exportRoster, manifest).roster.batches).toBeNull()
  const batches = [{ id: "known-batch", undone: true, count: 149 }]
  expect(reconcileOrganizationExport({ ...exportRoster, batches }, manifest).roster.batches).toEqual(batches)
  expect(reconcileOrganizationExport({ ...exportRoster, batches: [] }, manifest).roster.batches).toEqual([])
})

test("rejects incomplete exports and duplicate stable identities", () => {
  expect(() => reconcileOrganizationExport({ ...exportRoster, total: 3 }, manifest)).toThrow("incomplete")
  expect(() =>
    reconcileOrganizationExport(
      { ...exportRoster, rows: [...exportRoster.rows, exportRoster.rows[0]], total: 10 },
      manifest,
    ),
  ).toThrow("duplicate")
})

test("reconciles runtime exports by stable ID and reports exact missing counterparts", () => {
  const runtime = {
    format: "novaway-runtime-agent-roster-v1" as const,
    exportedAt: "2026-12-02T14:00:45.329Z",
    runtimeTotal: 10,
    agents: [
      {
        id: "agent:agency-agents_academic-anthropologist",
        name: "academic-anthropologist",
        mode: "subagent",
        native: false,
        hidden: false,
        displayName: "Researcher",
        agencyCategory: "academic",
        agencyPath: "academic/academic-anthropologist.md",
      },
      {
        id: "agent:agency-agents_specialized-model-qa",
        name: "specialized-model-qa",
        mode: "subagent",
        native: false,
        hidden: false,
        displayName: "Researcher",
        agencyCategory: "specialized",
        agencyPath: "specialized/specialized-model-qa.md",
      },
      {
        id: "agent:agency-agents_agents-orchestrator",
        name: "agents-orchestrator",
        mode: "primary",
        native: false,
        hidden: false,
        displayName: "Coordinator",
      },
      {
        id: "agent:local-academic-anthropologist",
        name: "local-academic-anthropologist",
        mode: "all",
        native: false,
        hidden: false,
      },
      {
        id: "agent:academic/academic-anthropologist",
        name: "academic/academic-anthropologist",
        mode: "all",
        native: false,
        hidden: false,
      },
      {
        id: "agent:specialized/specialized-model-qa",
        name: "specialized/specialized-model-qa",
        mode: "all",
        native: false,
        hidden: false,
      },
      {
        id: "agent:agency-agents_godot-gameplay-scripter",
        name: "godot-gameplay-scripter",
        mode: "subagent",
        native: false,
        hidden: false,
        displayName: "Godot gameplay scripter",
        agencyCategory: "game-development",
        agencyPath: "game-development/godot/godot-gameplay-scripter.md",
      },
      {
        id: "agent:game-development/godot/godot-gameplay-scripter",
        name: "game-development/godot/godot-gameplay-scripter",
        mode: "all",
        native: false,
        hidden: false,
      },
      { id: "agent:compaction", name: "compaction", mode: "primary", native: true, hidden: true },
      { id: "agent:coordinator", name: "coordinator", mode: "primary", native: true, hidden: false },
    ],
  }
  const result = reconcileOrganizationRuntimeExport(exportRoster, runtime)
  expect(result.runtime).toEqual({
    exportedAt: runtime.exportedAt,
    total: 10,
    matched: 9,
    runtimeOnlyIDs: ["agent:coordinator"],
    organizationOnlyIDs: [],
  })
  expect(result.reconciliation).toMatchObject({
    matched: 4,
    agencyOnly: 0,
    otherRoster: 5,
    pairedAgencyIDs: [
      "agent:academic/academic-anthropologist",
      "agent:specialized/specialized-model-qa",
      "agent:game-development/godot/godot-gameplay-scripter",
    ],
  })
  expect(result.rows[5].proposal.status).toBe("suggested")
  expect(result.rows[6].proposal.status).toBe("suggested")
  expect(result.rows[7].proposal.status).toBe("suggested")
  expect(result.rows[8].proposal.status).toBe("platform")
})
