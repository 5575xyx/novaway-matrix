import { expect, test } from "bun:test"
import type { Session } from "@novaway/sdk/v2/client"
import { archivedRows, type ArchiveFilter } from "./archive-model"
const now = 1800000000000
const filter: ArchiveFilter = { query: "", days: 0, order: "newest", directory: "" }
const row = (id: string, archived?: number): Session => ({
  id,
  slug: id,
  directory: "E:/Design",
  scope: "project",
  title: "Report " + id,
  projectID: "project",
  version: "1",
  time: { created: 0, updated: 1, archived },
})
test("archive time controls sorting and zero is an archived timestamp", () => {
  const records = [row("10", 0), row("2", now), row("active"), { ...row("child", now), parentID: "2" }]
  expect(archivedRows(records, filter).map((s) => s.id)).toEqual(["2", "10"])
  expect(archivedRows(records, { ...filter, order: "oldest" }).map((s) => s.id)).toEqual(["10", "2"])
  expect(archivedRows(records, { ...filter, order: "byName" }).map((s) => s.id)).toEqual(["2", "10"])
})
test("archive search combines normalized title, workspace, id and date range", () => {
  const records = [
    row("1", now - 7 * 86400000),
    row("2", now - 7 * 86400000 - 1),
    { ...row("3", now), directory: "E:/Design2" },
  ]
  const result = archivedRows(
    records,
    { ...filter, query: "ＲＥＰＯＲＴ design", days: 7, directory: "E:/Design" },
    now,
  )
  expect(result.map((s) => s.id)).toEqual(["1"])
})
