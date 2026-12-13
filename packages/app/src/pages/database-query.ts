import type { DatabaseQueryData } from "@novaway/sdk/v2"

export type DatabaseQueryRequest = Omit<NonNullable<DatabaseQueryData["body"]>, "offset"> & {
  directory?: string
  offset: number
}

export type DatabaseQueryTarget<Connection, Server> = {
  connection: Connection
  server: Server
  request: DatabaseQueryRequest
}

export function matchesDatabaseQueryTarget<Connection, Server>(
  target: DatabaseQueryTarget<Connection, Server>,
  current: { connection: Connection | undefined; server: Server; directory?: string },
) {
  return (
    target.connection === current.connection &&
    target.server === current.server &&
    target.request.directory === current.directory
  )
}

export function nextDatabaseQueryPage<Connection, Server>(
  target: DatabaseQueryTarget<Connection, Server>,
  size: number,
  direction: 1 | -1 = 1,
) {
  if (!target.request.readOnly || !Number.isSafeInteger(size) || size <= 0) return undefined
  const offset = target.request.offset + direction * size
  if (!Number.isSafeInteger(offset) || offset < 0) return undefined
  return { ...target, request: { ...target.request, offset } }
}

// Preview limits and offsets belong to the driver. Embedding a second limit
// suppresses SQL pagination and skips records in MongoDB.
export function databasePreviewQuery(type: string, table: string) {
  if (type === "mongodb") return `db.${table}.find({})`
  if (type === "redis") return `GET ${table}`
  const name = ["mysql", "mariadb", "starrocks", "doris", "clickhouse"].includes(type)
    ? "`" + table.replaceAll("`", "``") + "`"
    : type === "sqlserver"
      ? "[" + table.replaceAll("]", "]]") + "]"
      : '"' + table.replaceAll('"', '""') + '"'
  return `SELECT * FROM ${name}`
}
