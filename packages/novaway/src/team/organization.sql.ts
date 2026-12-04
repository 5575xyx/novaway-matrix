import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import type { OrganizationState } from "./organization-state"

export const OrganizationTable = sqliteTable("organization", {
  scope: text().primaryKey(),
  state: text({ mode: "json" }).$type<OrganizationState>().notNull(),
})
