import {
  agencyOrganizationEvidence,
  previewOrganizationRoster,
  verifiedRoleExceptions,
  type RosterEvidence,
} from "./organization-roster"

type AgencyManifest = {
  name: string
  version: string
  contributes: { agents: readonly { id: string; mode: string; options?: Record<string, unknown> }[] }
}
export type RuntimeRoster = {
  format: "novaway-runtime-agent-roster-v1"
  exportedAt: string
  runtimeTotal: number
  agents: readonly {
    id: string
    name: string
    mode: string
    native: boolean
    hidden: boolean
    displayName?: string
    agencyCategory?: string
    agencyPath?: string
  }[]
}
type ExportedOrganization = {
  format: "novaway-organization-roster-v1"
  revision: number
  rosterVersion: string
  total: number
  batches?: readonly { id: string; undone: boolean; count: number }[]
  rows: readonly {
    id: string
    name: string
    source: "built-in" | "custom"
    platform: boolean
    assignment: { department?: string | null; position?: string | null }
  }[]
}

export function reconcileOrganizationExport(roster: ExportedOrganization, manifest: AgencyManifest) {
  if (roster.format !== "novaway-organization-roster-v1" || roster.total !== roster.rows.length)
    throw new Error("Invalid or incomplete organization export")
  const ids = new Set<string>()
  for (const row of roster.rows) {
    if (!row.id.trim() || ids.has(row.id)) throw new Error(`Missing or duplicate roster identity: ${row.id}`)
    ids.add(row.id)
  }
  const agencyRows: RosterEvidence[] = manifest.contributes.agents.map((agent) => {
    const displayName = agent.options?.displayName
    return {
      id: `agent:agency-agents_${agent.id}`,
      name: typeof displayName === "string" && displayName.trim() ? displayName.trim() : agent.id,
      ...agencyOrganizationEvidence({
        pluginID: "agency-agents",
        localName: agent.id,
        mode: agent.mode,
        category: agent.options?.agencyCategory,
        path: agent.options?.agencyPath,
        displayName,
      }),
    }
  })
  const agencyByID = new Map(agencyRows.map((row) => [row.id, row]))
  const agencyByLocalName = new Map(agencyRows.map((row) => [row.id.slice("agent:agency-agents_".length), row]))
  const agencyPathByLocalName = new Map(
    manifest.contributes.agents.flatMap((agent) =>
      typeof agent.options?.agencyPath === "string" ? [[agent.id, agent.options.agencyPath] as const] : [],
    ),
  )
  const pairedAgencyByID = new Map<string, RosterEvidence>()
  for (const row of roster.rows) {
    if (!row.id.startsWith("agent:") || !row.id.includes("/")) continue
    const relativePath = row.id.slice("agent:".length)
    const localName = relativePath.split("/").at(-1)!
    const agency = agencyByLocalName.get(localName)
    const agencyPath = agencyPathByLocalName.get(localName)?.replaceAll("\\", "/")
    if (agency?.categories?.length === 1 && agencyPath === `${relativePath}.md`) pairedAgencyByID.set(row.id, agency)
  }
  const input = roster.rows.map((row) => {
    const agency = agencyByID.get(row.id) ?? pairedAgencyByID.get(row.id)
    return {
      id: row.id,
      name: row.name,
      ...(agency?.categories ? { categories: agency.categories } : {}),
      ...(agency?.position ? { position: agency.position } : {}),
      ...(row.platform || agency?.platform ? { platform: true } : {}),
      manual: row.assignment,
    }
  })
  const exceptions = verifiedRoleExceptions(input)
  for (const [id, agency] of pairedAgencyByID) {
    const source = exceptions.get(agency.id)
    if (source) exceptions.set(id, source)
  }
  const proposals = previewOrganizationRoster(input, exceptions)
  const rosterIDs = new Set(roster.rows.map((row) => row.id))
  const matched = roster.rows.flatMap((row) => (agencyByID.has(row.id) ? [row.id] : []))
  const agencyOnly = agencyRows.flatMap((row) => (rosterIDs.has(row.id) ? [] : [row.id]))
  const otherRosterRows = roster.rows.flatMap((row) => (agencyByID.has(row.id) ? [] : [row.id]))
  return {
    roster: {
      total: roster.total,
      revision: roster.revision,
      rosterVersion: roster.rosterVersion,
      batches: roster.batches ?? null,
    },
    agency: { source: manifest.name, version: manifest.version, total: agencyRows.length },
    reconciliation: {
      matched: matched.length,
      agencyOnly: agencyOnly.length,
      otherRoster: otherRosterRows.length,
      duplicateDisplayNames: [...new Set(agencyRows.map((row) => row.name))].filter(
        (name) => agencyRows.filter((row) => row.name === name).length > 1,
      ),
      agencyOnlyIDs: agencyOnly,
      otherRosterIDs: otherRosterRows,
      pairedAgencyIDs: [...pairedAgencyByID.keys()],
    },
    summary: proposals.reduce((counts, row) => ({ ...counts, [row.status]: counts[row.status] + 1 }), {
      manual: 0,
      suggested: 0,
      review: 0,
      platform: 0,
    }),
    rows: roster.rows.map((row, index) => ({
      ...row,
      proposal: proposals[index],
      ...(pairedAgencyByID.has(row.id) ? { pairedAgencyID: pairedAgencyByID.get(row.id)!.id } : {}),
      evidence: agencyByID.has(row.id)
        ? "verified-agency-id-and-source-path"
        : pairedAgencyByID.has(row.id)
          ? "paired-plugin-local-id-category-and-verified-source-path"
          : "no-matching-agency-manifest-entry",
    })),
  }
}

export function reconcileOrganizationRuntimeExport(roster: ExportedOrganization, runtime: RuntimeRoster) {
  if (runtime.runtimeTotal !== runtime.agents.length) throw new Error("Invalid or incomplete runtime export")
  const runtimeIDs = new Set(runtime.agents.map((agent) => agent.id))
  if (runtimeIDs.size !== runtime.agents.length || runtime.agents.some((agent) => !agent.id.trim()))
    throw new Error("Missing or duplicate runtime identity")
  const prefix = "agent:agency-agents_"
  const result = reconcileOrganizationExport(roster, {
    name: "runtime-export-derived-agency-agents",
    version: "unknown-from-runtime-export",
    contributes: {
      agents: runtime.agents.flatMap((agent) =>
        agent.id.startsWith(prefix)
          ? [
              {
                id: agent.id.slice(prefix.length),
                mode: agent.mode,
                options: {
                  displayName: agent.displayName,
                  agencyCategory: agent.agencyCategory,
                  agencyPath: agent.agencyPath,
                },
              },
            ]
          : [],
      ),
    },
  })
  const organizationIDs = new Set(roster.rows.map((row) => row.id))
  return {
    ...result,
    runtime: {
      exportedAt: runtime.exportedAt,
      total: runtime.runtimeTotal,
      matched: runtime.agents.filter((agent) => organizationIDs.has(agent.id)).length,
      runtimeOnlyIDs: runtime.agents.flatMap((agent) => (organizationIDs.has(agent.id) ? [] : [agent.id])),
      organizationOnlyIDs: roster.rows.flatMap((row) => (runtimeIDs.has(row.id) ? [] : [row.id])),
    },
  }
}
