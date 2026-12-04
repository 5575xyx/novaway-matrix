import { Effect } from "effect"
import * as InstanceState from "@/effect/instance-state"
import { eq } from "drizzle-orm"
import { Database } from "@/storage/db"
import { OrganizationTable } from "./organization.sql"
import { applyOrganizationBatch, emptyOrganization, saveDepartment, undoOrganizationBatch } from "./organization-state"

export const organizationScope = Effect.gen(function* () {
  const instance = yield* InstanceState.context
  return JSON.stringify([yield* InstanceState.workspaceID, instance.directory])
})

export function readOrganization(scope: string) {
  return (
    Database.use((db) => db.select().from(OrganizationTable).where(eq(OrganizationTable.scope, scope)).get()?.state) ??
    emptyOrganization()
  )
}

export function changeOrganization(
  scope: string,
  command:
    | { type: "department"; revision: number; department: Parameters<typeof saveDepartment>[2] }
    | { type: "apply"; batch: Parameters<typeof applyOrganizationBatch>[1] }
    | { type: "undo"; batchID: string },
) {
  return Database.transaction(
    (tx) => {
      const current =
        tx.select().from(OrganizationTable).where(eq(OrganizationTable.scope, scope)).get()?.state ??
        emptyOrganization()
      const result =
        command.type === "department"
          ? saveDepartment(current, command.revision, command.department)
          : command.type === "apply"
            ? applyOrganizationBatch(current, command.batch)
            : undoOrganizationBatch(current, command.batchID)
      if ("state" in result && result.state !== current) {
        tx.insert(OrganizationTable)
          .values({ scope, state: result.state })
          .onConflictDoUpdate({ target: OrganizationTable.scope, set: { state: result.state } })
          .run()
      }
      return result
    },
    { behavior: "immediate" },
  )
}
