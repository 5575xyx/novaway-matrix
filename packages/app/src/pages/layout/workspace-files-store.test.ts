import { expect, test } from "bun:test"
import {
  aggregateDirectoryStatuses,
  changedSearchEntries,
  createDirectoryEntryMerger,
  createWorkspaceEntryCache,
  directoryStatusLabel,
  indexChangedSearchPaths,
  indexDeletedPaths,
  sameWorkspaceChanges,
  searchEntries,
  workspaceWatchPath,
} from "./workspace-files-store"

test("directory status aggregation retains each status and counts changed files", () => {
  expect(
    aggregateDirectoryStatuses([
      { file: "src/one.ts", status: "modified" },
      { file: "src/two.ts", status: "untracked" },
      { file: "src/nested/three.ts", status: "modified" },
      { file: "src\\windows\\file.ts", status: "added" },
      { file: "README.md", status: "deleted" },
    ]),
  ).toEqual(
    new Map([
      ["src", { modified: 2, untracked: 1, added: 1 }],
      ["src/nested", { modified: 1 }],
      ["src/windows", { added: 1 }],
    ]),
  )
})

test("workspace search results preserve file and directory types", () => {
  expect(searchEntries(["src/index.ts"], ["src/components"])).toEqual([
    { path: "src/index.ts", name: "index.ts", type: "file" },
    { path: "src/components", name: "components", type: "dir" },
  ])
})

test("workspace search results normalize Windows separators", () => {
  expect(searchEntries(["src\\index.ts"], ["src\\components"])).toEqual([
    { path: "src/index.ts", name: "index.ts", type: "file" },
    { path: "src/components", name: "components", type: "dir" },
  ])
})

test("workspace search results preserve mixed fuzzy ranking", () => {
  expect(
    searchEntries(["src/UserProfile.ts"], ["src/user", "src/users"], ["src/users", "src/UserProfile.ts", "src/user"]),
  ).toEqual([
    { path: "src/users", name: "users", type: "dir" },
    { path: "src/UserProfile.ts", name: "UserProfile.ts", type: "file" },
    { path: "src/user", name: "user", type: "dir" },
  ])
})

test("workspace search results append candidates missing from the mixed ranking", () => {
  expect(searchEntries(["src/index.ts"], ["src/components"], ["src/components"])).toEqual([
    { path: "src/components", name: "components", type: "dir" },
    { path: "src/index.ts", name: "index.ts", type: "file" },
  ])
})

test("changed-only search retains changed files and their parent directories", () => {
  const entries = searchEntries(["src/index.ts", "src/other.ts", "docs/readme.md"], ["src", "docs"])
  expect(changedSearchEntries(entries, indexChangedSearchPaths(["src/index.ts"]))).toEqual([
    { path: "src/index.ts", name: "index.ts", type: "file" },
    { path: "src", name: "src", type: "dir" },
  ])
})
test("watcher paths preserve workspace-relative targets on Windows and POSIX", () => {
  expect(workspaceWatchPath("C:\\Work\\App", "c:\\work\\app\\src\\new.ts")).toBe("src/new.ts")
  expect(workspaceWatchPath("/workspace/app/", "./src/new.ts")).toBe("src/new.ts")
  expect(workspaceWatchPath("/workspace/app", "/workspace/app/.git/index")).toBe(".git/index")
  expect(workspaceWatchPath("/workspace/app", "/workspace/app")).toBe("")
  expect(workspaceWatchPath("/workspace/app", "/workspace/application/new.ts")).toBeUndefined()
  expect(workspaceWatchPath("/workspace/app", "../outside.ts")).toBeUndefined()
})

test("unchanged file statuses survive fresh Git snapshots without invalidating the tree", () => {
  const previous = [{ file: "src/index.ts", status: "modified" }] as const
  const statsChanged = [{ ...previous[0], additions: 10 }]
  expect(sameWorkspaceChanges(previous, statsChanged)).toBe(true)
  expect(sameWorkspaceChanges(previous, [{ file: "src/index.ts", status: "deleted" }])).toBe(false)
  expect(sameWorkspaceChanges(previous, [{ file: "src/other.ts", status: "modified" }])).toBe(false)
  expect(sameWorkspaceChanges(previous, [])).toBe(false)
})

test("changed-only search preserves rank and matches only exact files and ancestor folders", () => {
  const changed = indexChangedSearchPaths(Array.from({ length: 5_000 }, (_, index) => `src\\nested\\file-${index}.ts`))
  const entries = searchEntries(
    ["src/nested/file-4999.ts", "src/nested/file-5000.ts"],
    ["src", "src/nested", "src/nest", "src-backup"],
    ["src/nest", "src/nested/file-4999.ts", "src", "src/nested"],
  )
  expect(changedSearchEntries(entries, changed).map((entry) => entry.path)).toEqual([
    "src/nested/file-4999.ts",
    "src",
    "src/nested",
  ])
})

test("deleted paths are indexed only under their direct parent directory", () => {
  expect(
    indexDeletedPaths(
      new Map([
        ["README.md", "deleted"],
        ["src\\old.ts", "deleted"],
        ["src/nested/deeper.ts", "deleted"],
        ["src/current.ts", "modified"],
      ]),
    ),
  ).toEqual(
    new Map([
      ["", ["README.md"]],
      ["src", ["src/old.ts"]],
      ["src/nested", ["src/nested/deeper.ts"]],
    ]),
  )
})

test("directory rows reuse sorting across unrelated updates and refresh when their contents change", () => {
  const merge = createDirectoryEntryMerger((path) => ({ type: "file", path, name: path.split("/").at(-1)! }))
  const entries = searchEntries(["src/z.ts"], ["src/nested"])
  const rows = merge(entries, ["src/a.ts", "src/Z.ts"])
  expect(rows.map((entry) => entry.path)).toEqual(["src/nested", "src/a.ts", "src/z.ts"])
  const noDeletedPaths = merge(entries, [])
  expect(noDeletedPaths.map((entry) => entry.path)).toEqual(["src/nested", "src/z.ts"])
  expect(merge(entries, [])).toBe(noDeletedPaths)
  const unrelatedEntries = searchEntries(["other/file.ts"], [])
  merge(unrelatedEntries, ["other/deleted.ts"])
  expect(merge(entries, ["src/a.ts", "src/Z.ts"]).map((entry) => entry.path)).toEqual(rows.map((entry) => entry.path))
  expect(merge(searchEntries(["src/new.ts"], []), []).map((entry) => entry.path)).toEqual(["src/new.ts"])
})

test("workspace search ranking ignores duplicate and unknown ranked paths without dropping results", () => {
  expect(searchEntries(["a.ts", "b.ts"], [], ["a.ts", "a.ts", "missing.ts"])).toEqual([
    { path: "a.ts", name: "a.ts", type: "file" },
    { path: "b.ts", name: "b.ts", type: "file" },
  ])
})

test("stable workspace entries update changed metadata while reusing unchanged rows", () => {
  const entry = createWorkspaceEntryCache()
  const original = entry("file", "src\\index.ts", "index.ts")
  expect(entry("file", "src/index.ts", "index.ts")).toBe(original)
  expect(entry("file", "src/index.ts", "index.ts")).toBe(original)
  const renamed = entry("file", "src/index.ts", "main.ts")
  expect(renamed).not.toBe(original)
  expect(renamed).toEqual({ path: "src/index.ts", name: "main.ts", type: "file", ignored: false })
  expect(entry("dir", "src/index.ts", "main.ts")).not.toBe(renamed)
  const oldest = entry("file", "src/oldest.ts", "oldest.ts")
  for (let index = 0; index < 4_097; index++) entry("file", `generated/${index}.ts`, `${index}.ts`)
  expect(entry("file", "src/oldest.ts", "oldest.ts")).not.toBe(oldest)
})

test("workspace search ranking normalizes Windows paths before candidate lookup", () => {
  expect(searchEntries(["src\\index.ts"], [], ["src\\index.ts"])).toEqual([
    { path: "src/index.ts", name: "index.ts", type: "file" },
  ])
})

test("directory status labels use stable priority and cache by counts identity", () => {
  const counts = { untracked: 3, deleted: 1, modified: 2 } as const
  const label = directoryStatusLabel(counts)
  expect(label).toBe("M 2, D 1, U 3")
  expect(directoryStatusLabel(counts)).toBe(label)
  expect(directoryStatusLabel({})).toBe("")
})
