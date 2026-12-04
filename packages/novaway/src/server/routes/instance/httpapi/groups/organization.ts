import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiError, OpenApi } from "effect/unstable/httpapi"
import { WorkspaceRoutingQuery } from "../middleware/workspace-routing"

const Patch = Schema.Struct({
  department: Schema.optional(Schema.NullOr(Schema.String)),
  position: Schema.optional(Schema.NullOr(Schema.String)),
})
const Department = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  archived: Schema.Boolean,
  parentId: Schema.optional(Schema.String),
})
const Revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const root = "/settings/organization"
const Mutation = Schema.Struct({ changed: Schema.Number, revision: Revision })
export class OrganizationWriteConflict extends Schema.ErrorClass<OrganizationWriteConflict>(
  "OrganizationWriteConflict",
)(
  {
    reason: Schema.Literals([
      "stale",
      "batch-id",
      "unknown-batch",
      "undo-conflict",
      "department-in-use",
      "roster-changed",
    ]),
    ids: Schema.Array(Schema.String),
  },
  { httpApiStatus: 409 },
) {}
const errors = [OrganizationWriteConflict, HttpApiError.BadRequest] as const

export const organizationEndpoints = [
  HttpApiEndpoint.get("organizationRoster", root, {
    query: WorkspaceRoutingQuery,
    success: Schema.Struct({
      revision: Revision,
      rosterVersion: Schema.String,
      departmentHierarchy: Schema.optional(Schema.Boolean),
      departments: Schema.Array(Department),
      rows: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          source: Schema.Literals(["built-in", "custom"]),
          platform: Schema.Boolean,
          assignment: Patch,
          suggestion: Schema.optional(
            Schema.Struct({
              status: Schema.Literals(["suggested", "manual", "review", "platform"]),
              reason: Schema.String,
              proposed: Schema.optional(Patch),
            }),
          ),
        }),
      ),
      batches: Schema.Array(Schema.Struct({ id: Schema.String, undone: Schema.Boolean, count: Schema.Number })),
      orphanAssignments: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String, assignment: Patch }))),
    }),
  }).annotateMerge(OpenApi.annotations({ identifier: "settings.organization.roster" })),
  HttpApiEndpoint.put("organizationDepartment", `${root}/department`, {
    query: WorkspaceRoutingQuery,
    payload: Schema.Struct({ revision: Revision, department: Department }),
    success: Mutation,
    error: errors,
  }).annotateMerge(OpenApi.annotations({ identifier: "settings.organization.department" })),
  HttpApiEndpoint.post("organizationApply", `${root}/batch`, {
    query: WorkspaceRoutingQuery,
    payload: Schema.Struct({
      revision: Revision,
      rosterVersion: Schema.String,
      batchID: Schema.String,
      suggestionLocale: Schema.optional(Schema.Literals(["zh", "en"])),
      edits: Schema.Array(Schema.Struct({ id: Schema.String, patch: Patch })),
    }),
    success: Mutation,
    error: errors,
  }).annotateMerge(OpenApi.annotations({ identifier: "settings.organization.apply" })),
  HttpApiEndpoint.post("organizationUndo", `${root}/batch/:batchID/undo`, {
    query: WorkspaceRoutingQuery,
    params: { batchID: Schema.String },
    success: Mutation,
    error: errors,
  }).annotateMerge(OpenApi.annotations({ identifier: "settings.organization.undo" })),
] as const
