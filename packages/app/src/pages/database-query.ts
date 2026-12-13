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
) {
  if (!target.request.readOnly) return undefined
  return { ...target, request: { ...target.request, offset: target.request.offset + size } }
}
