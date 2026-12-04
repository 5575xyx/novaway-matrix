import { Schema } from "effect"
import {
  agencyOrganizationEvidence,
  previewOrganizationRoster,
  type RosterException,
  verifiedRoleExceptions,
} from "../src/team/organization-roster"

const field = Schema.optional(Schema.NullOr(Schema.String))
const assignment = { department: field, position: field }
const snapshot = Schema.Struct({
  rows: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      platform: Schema.optional(Schema.Boolean),
      categories: Schema.optional(Schema.Array(Schema.String)),
      position: Schema.optional(Schema.String),
      manual: Schema.optional(Schema.Struct(assignment)),
    }),
  ),
  exceptions: Schema.optional(Schema.Record(Schema.String, Schema.Struct({ ...assignment, reason: Schema.String }))),
})

const agencyManifest = Schema.Struct({
  name: Schema.Literals(["agency-agents", "com.novaway.agency-agents"]),
  version: Schema.String,
  contributes: Schema.Struct({
    agents: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        mode: Schema.String,
        options: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
      }),
    ),
  }),
})
const fromManifest = Bun.argv[2] === "--agency-manifest"
const input = Bun.argv[fromManifest ? 3 : 2]
if (!input)
  throw new Error("Usage: bun script/organization-preview.ts <verified-roster.json> | --agency-manifest <plugin.json>")
const raw = await Bun.file(input).json()
const evidence = fromManifest ? undefined : Schema.decodeUnknownSync(snapshot)(raw)
const manifest = fromManifest ? Schema.decodeUnknownSync(agencyManifest)(raw) : undefined
const records =
  manifest?.contributes.agents.map((agent) => {
    const name = agent.options?.displayName
    return {
      id: `agent:agency-agents_${agent.id}`,
      name: typeof name === "string" && name.trim() ? name.trim() : agent.id,
      ...agencyOrganizationEvidence({
        pluginID: "agency-agents",
        localName: agent.id,
        mode: agent.mode,
        category: agent.options?.agencyCategory,
        path: agent.options?.agencyPath,
        displayName: name,
      }),
    }
  }) ??
  evidence?.rows ??
  []
const exceptions = new Map<string, RosterException>([
  ...verifiedRoleExceptions(records),
  ...Object.entries(evidence?.exceptions ?? {}),
])
const rows = previewOrganizationRoster(records, exceptions)
const counts = { manual: 0, suggested: 0, review: 0, platform: 0 }
for (const row of rows) counts[row.status]++
console.log(
  JSON.stringify(
    { ...(manifest ? { source: manifest.name, version: manifest.version } : {}), total: rows.length, counts, rows },
    null,
    2,
  ),
)
