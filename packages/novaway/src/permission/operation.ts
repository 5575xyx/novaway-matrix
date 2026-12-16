import { createHash } from "node:crypto"
import { PermissionID } from "./schema"

// Stable across process restarts. Keep raw command arguments out of public IDs.
export function operationPermissionID(input: {
  sessionID: string
  operationID: string
  directory: string
  taskInput: unknown
  permission: string
  patterns: readonly string[]
  metadata: unknown
}) {
  const data = JSON.stringify(input, (_, value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
      : value,
  )
  return PermissionID.make("per_op_v1_" + createHash("sha256").update(data).digest("hex"))
}

export function isOperationPermission(id?: PermissionID) {
  return id !== undefined && String(id).startsWith("per_op_v1_")
}
