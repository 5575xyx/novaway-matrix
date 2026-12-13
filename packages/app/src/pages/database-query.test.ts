import { expect, test } from "bun:test"
import { databasePreviewQuery, matchesDatabaseQueryTarget, nextDatabaseQueryPage } from "./database-query"

const connection = { id: "connection-a" }
const server = { name: "local" }
const target = {
  connection,
  server,
  request: { directory: "/a", connectionID: connection.id, database: "example", sql: "SELECT 1", offset: 0 },
}

test("a confirmation is invalid after the connection, server, or workspace changes", () => {
  const current = { connection, server, directory: "/a" }
  expect(matchesDatabaseQueryTarget(target, current)).toBe(true)
  expect(matchesDatabaseQueryTarget(target, { ...current, connection: { ...connection } })).toBe(false)
  expect(matchesDatabaseQueryTarget(target, { ...current, server: { name: "other" } })).toBe(false)
  expect(matchesDatabaseQueryTarget(target, { ...current, directory: "/b" })).toBe(false)
})

test("pagination never replays a manual query, and a preview keeps its original target and SQL", () => {
  expect(nextDatabaseQueryPage(target, 200)).toBeUndefined()
  const preview = { ...target, request: { ...target.request, readOnly: true } }
  expect(nextDatabaseQueryPage(preview, 200)).toEqual({ ...preview, request: { ...preview.request, offset: 200 } })
  expect(preview.request.offset).toBe(0)
})

test("preview pages move in both directions without underflow or replaying manual SQL", () => {
  const preview = { ...target, request: { ...target.request, readOnly: true } }
  const second = nextDatabaseQueryPage(preview, 200)!
  expect(nextDatabaseQueryPage(second, 200, -1)).toEqual(preview)
  expect(nextDatabaseQueryPage(preview, 200, -1)).toBeUndefined()
  expect(nextDatabaseQueryPage(target, 200, -1)).toBeUndefined()
  expect(nextDatabaseQueryPage(preview, 0)).toBeUndefined()
})

test("preview queries leave the entire page window to the driver", () => {
  expect(databasePreviewQuery("sqlite", 'my "table"')).toBe('SELECT * FROM "my ""table"""')
  expect(databasePreviewQuery("mysql", "order")).toBe("SELECT * FROM `order`")
  expect(databasePreviewQuery("sqlserver", "a]b")).toBe("SELECT * FROM [a]]b]")
  expect(databasePreviewQuery("oracle", "ITEMS")).toBe('SELECT * FROM "ITEMS"')
  expect(databasePreviewQuery("mongodb", "items")).toBe("db.items.find({})")
  expect(databasePreviewQuery("redis", "items")).toBe("GET items")
})
