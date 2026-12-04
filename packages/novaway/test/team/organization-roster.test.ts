import { expect, test } from "bun:test"
import {
  agencyOrganizationEvidence,
  pairedAgencyOrganizationEvidence,
  previewOrganizationRoster,
  verifiedRoleExceptions,
} from "../../src/team/organization-roster"

test("preserves complete compound categories and original position evidence", () => {
  expect(
    previewOrganizationRoster(
      [
        { id: "agent:1", name: "Same name", categories: [" Paid-Media "], position: "Ads specialist" },
        { id: "agent:2", name: "Same name", categories: ["project-management"] },
        { id: "agent:3", name: "Game designer", categories: ["game-development"] },
      ],
      new Map(),
    ),
  ).toEqual([
    {
      id: "agent:1",
      name: "Same name",
      status: "suggested",
      proposed: { department: "market-growth", position: "Ads specialist" },
      reason: "verified-source-category",
    },
    {
      id: "agent:2",
      name: "Same name",
      status: "suggested",
      proposed: { department: "operations-delivery" },
      reason: "verified-source-category",
    },
    {
      id: "agent:3",
      name: "Game designer",
      status: "suggested",
      proposed: { department: "games" },
      reason: "verified-source-category",
    },
  ])
})

test("reviews unknown or conflicting evidence, and keeps platform and manual decisions separate", () => {
  const results = previewOrganizationRoster(
    [
      { id: "agent:1", name: "Researcher", categories: ["academic", "sales"] },
      { id: "agent:2", name: "Engineer", categories: ["specialized"] },
      { id: "agent:3", name: "Compaction", platform: true, categories: ["engineering"] },
      {
        id: "agent:4",
        name: "Reviewer",
        categories: ["engineering"],
        manual: { department: null, position: "Reviewer" },
      },
      { id: "agent:5", name: "Auditor", categories: ["engineering"], manual: { position: null } },
    ],
    new Map([
      ["agent:4", { department: "quality-risk", position: "Audit", reason: "Verified job" }],
      ["agent:5", { department: "quality-risk", position: "Audit", reason: "Verified job" }],
    ]),
  )
  expect(results.map((row) => row.status)).toEqual(["review", "review", "platform", "manual", "suggested"])
  expect(results[4]).toMatchObject({ proposed: { department: "quality-risk" }, reason: "Verified job" })
  expect(Object.keys(results[4].status === "suggested" ? results[4].proposed : {})).toEqual(["department"])
})

test("fails closed on duplicate or blank identities", () => {
  expect(() => previewOrganizationRoster([{ id: "", name: "Unknown" }], new Map())).toThrow()
  expect(() =>
    previewOrganizationRoster(
      [
        { id: "agent:1", name: "First" },
        { id: "agent:1", name: "Second" },
      ],
      new Map(),
    ),
  ).toThrow()
})

test.each([200, 1_000])("accounts for every identity in a %i-row roster without changing input", (size) => {
  const rows = Array.from({ length: size }, (_, index) => ({
    id: `agent:${index}`,
    name: `Employee ${index}`,
    categories: [index % 2 === 0 ? "academic" : "specialized"],
  }))
  const original = structuredClone(rows)
  const preview = previewOrganizationRoster(rows, new Map())
  expect(preview.map((row) => row.id)).toEqual(rows.map((row) => row.id))
  expect(preview.filter((row) => row.status === "suggested")).toHaveLength(size / 2)
  expect(preview.filter((row) => row.status === "review")).toHaveLength(size / 2)
  expect(rows).toEqual(original)
})

test("Agency evidence is based on registry identity and the full source path", () => {
  const input = {
    pluginID: "agency-agents",
    localName: "paid-media-specialist",
    mode: "subagent",
    category: "paid-media",
    path: "paid-media/paid-media-specialist.md",
    displayName: "Ads specialist",
  }
  expect(agencyOrganizationEvidence(input)).toEqual({ categories: ["paid-media"], position: "Ads specialist" })
  expect(agencyOrganizationEvidence({ ...input, pluginID: "other-plugin" })).toBeUndefined()
  expect(agencyOrganizationEvidence({ ...input, category: "paid" })).toBeUndefined()
  expect(agencyOrganizationEvidence({ ...input, path: "other/paid-media-specialist.md" })).toBeUndefined()
  expect(
    agencyOrganizationEvidence({ ...input, path: "paid-media/specialists/paid-media-specialist.md" }),
  ).toMatchObject({ categories: ["paid-media"] })
  expect(agencyOrganizationEvidence({ ...input, path: "paid-media/../paid-media-specialist.md" })).toBeUndefined()
  expect(agencyOrganizationEvidence({ ...input, localName: "agents-orchestrator", mode: "primary" })).toEqual({
    platform: true,
  })
})

test("paired Agency evidence requires exact identity path and never inherits platform roles", () => {
  const input = {
    id: "academic/academic-anthropologist",
    pluginID: "agency-agents",
    localName: "academic-anthropologist",
    mode: "subagent",
    category: "academic",
    path: "academic/academic-anthropologist.md",
    displayName: "人类学研究员",
  }
  expect(pairedAgencyOrganizationEvidence(input)).toEqual({
    categories: ["academic"],
    position: "人类学研究员",
  })
  expect(pairedAgencyOrganizationEvidence({ ...input, path: "academic/other.md" })).toBeUndefined()
  expect(pairedAgencyOrganizationEvidence({ ...input, localName: "other" })).toBeUndefined()
  expect(pairedAgencyOrganizationEvidence({ ...input, pluginID: "other-plugin" })).toBeUndefined()
  expect(
    pairedAgencyOrganizationEvidence({
      ...input,
      id: "specialized/agents-orchestrator",
      localName: "agents-orchestrator",
      mode: "primary",
      category: "specialized",
      path: "specialized/agents-orchestrator.md",
    }),
  ).toBeUndefined()
})

test("paired runtime identities receive only audited Agency role exceptions", () => {
  const source = {
    pluginID: "agency-agents",
    localName: "specialized-model-qa",
    mode: "subagent",
    category: "specialized",
    path: "specialized/specialized-model-qa.md",
    displayName: "Model QA",
  }
  const direct = {
    id: "agent:agency-agents_specialized-model-qa",
    name: "Model QA",
    ...agencyOrganizationEvidence(source),
  }
  const paired = {
    id: "agent:specialized/specialized-model-qa",
    name: "Model QA",
    ...pairedAgencyOrganizationEvidence({ ...source, id: "specialized/specialized-model-qa" }),
  }
  const rows = [direct, paired]
  const exceptions = verifiedRoleExceptions(rows, new Map([[paired.id, direct.id]]))
  expect(previewOrganizationRoster(rows, exceptions)).toMatchObject([
    { id: direct.id, status: "suggested", reason: "reviewed-stable-role", proposed: { department: "quality-risk" } },
    { id: paired.id, status: "suggested", reason: "reviewed-stable-role", proposed: { department: "quality-risk" } },
  ])
})

test("audited specialty exceptions apply only to verified stable IDs and preserve manual fields", () => {
  const id = "agent:agency-agents_specialized-model-qa"
  const rows = [
    { id, name: "Model QA", categories: ["specialized"], position: "Model QA", manual: { position: null } },
    { id: "agent:local-model-qa", name: "Model QA", categories: ["specialized"] },
  ]
  expect(previewOrganizationRoster(rows, verifiedRoleExceptions(rows))).toMatchObject([
    { id, status: "suggested", reason: "reviewed-stable-role", proposed: { department: "quality-risk" } },
    { id: "agent:local-model-qa", status: "review" },
  ])
  expect(verifiedRoleExceptions([{ id, name: "Model QA" }]).size).toBe(0)
  expect(
    verifiedRoleExceptions(rows, new Map([["agent:quality/specialized-model-qa", id]])).get(
      "agent:quality/specialized-model-qa",
    ),
  ).toEqual({ department: "quality-risk", reason: "reviewed-stable-role" })
})

test("reviews installed employee roles by exact source ID and preserves category checks", () => {
  const rows = [
    {
      id: "agent:agency-agents_agentic-identity-trust",
      name: "Agentic Identity & Trust Architect",
      categories: ["specialized"],
      position: "Agentic Identity & Trust Architect",
    },
    {
      id: "agent:agency-agents_xr-interface-architect",
      name: "XR Interface Architect",
      categories: ["spatial-computing"],
      position: "XR Interface Architect",
    },
    { id: "agent:office-suite_office-design", name: "视觉设计" },
    { id: "agent:operations-suite_pulse-orchestrator", name: "运营主智能体" },
    { id: "agent:explore", name: "Explore" },
    { id: "agent:creova", name: "Creova" },
  ]
  const exceptions = verifiedRoleExceptions(rows)
  expect(exceptions.size).toBe(5)
  expect(
    verifiedRoleExceptions([
      { id: "agent:agency-agents_xr-interface-architect", name: "Wrong category", categories: ["specialized"] },
    ]).size,
  ).toBe(0)
  expect(previewOrganizationRoster(rows, exceptions)).toMatchObject([
    { id: rows[0].id, status: "suggested", proposed: { department: "engineering" } },
    { id: rows[1].id, status: "suggested", proposed: { department: "product-design" } },
    { id: rows[2].id, status: "suggested", proposed: { department: "product-design", position: "视觉设计" } },
    { id: rows[3].id, status: "suggested", proposed: { department: "operations-delivery" } },
    { id: rows[4].id, status: "suggested", proposed: { department: "research" } },
    { id: rows[5].id, status: "review" },
  ])
})
