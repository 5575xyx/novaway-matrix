import { Schema } from "effect"
import { reconcileOrganizationExport, reconcileOrganizationRuntimeExport } from "../src/team/organization-reconcile"

const row = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  source: Schema.Literals(["built-in", "custom"]),
  platform: Schema.Boolean,
  assignment: Schema.Struct({
    department: Schema.optional(Schema.NullOr(Schema.String)),
    position: Schema.optional(Schema.NullOr(Schema.String)),
  }),
})
const rosterSchema = Schema.Struct({
  format: Schema.Literal("novaway-organization-roster-v1"),
  revision: Schema.Number,
  rosterVersion: Schema.String,
  total: Schema.Number,
  departments: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, archived: Schema.Boolean })),
  rows: Schema.Array(row),
  batches: Schema.optional(
    Schema.Array(Schema.Struct({ id: Schema.String, undone: Schema.Boolean, count: Schema.Int })),
  ),
})
const runtimeSchema = Schema.Struct({
  format: Schema.Literal("novaway-runtime-agent-roster-v1"),
  exportedAt: Schema.String,
  runtimeTotal: Schema.Int,
  agents: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      mode: Schema.String,
      native: Schema.Boolean,
      hidden: Schema.Boolean,
      displayName: Schema.optional(Schema.String),
      agencyCategory: Schema.optional(Schema.String),
      agencyPath: Schema.optional(Schema.String),
    }),
  ),
})
const manifestSchema = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  contributes: Schema.Struct({
    agents: Schema.Array(
      Schema.Struct({ id: Schema.String, mode: Schema.String, options: Schema.Record(Schema.String, Schema.Unknown) }),
    ),
  }),
})
const rosterPath = Bun.argv[2]
const manifestPath = Bun.argv[3]
if (!rosterPath || !manifestPath)
  throw new Error(
    "Usage: bun packages/novaway/script/organization-reconcile.ts <novaway-organization-roster.json> <verified-plugin.json>",
  )
const roster = Schema.decodeUnknownSync(rosterSchema)(await Bun.file(rosterPath).json())
const source = await Bun.file(manifestPath).json()
const result =
  source && typeof source === "object" && "format" in source && source.format === "novaway-runtime-agent-roster-v1"
    ? reconcileOrganizationRuntimeExport(roster, Schema.decodeUnknownSync(runtimeSchema)(source))
    : reconcileOrganizationExport(roster, Schema.decodeUnknownSync(manifestSchema)(source))
console.log(JSON.stringify(result, null, 2))
