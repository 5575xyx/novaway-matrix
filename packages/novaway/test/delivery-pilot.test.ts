import { expect, test } from "bun:test"
import path from "node:path"
import { checkTypes, pilots } from "../script/delivery-pilot"
import { tmpdir } from "./fixture/fixture"

test("ledger pilot exercises the public API and the real CLI error channel", async () => {
  await using project = await tmpdir()
  await Bun.write(path.join(project.path, "index.ts"), 'export { totals } from "./ledger"')
  await Bun.write(path.join(project.path, "ledger.ts"), [
    'export function totals(rows) {',
    '  if (!Array.isArray(rows)) throw new RangeError()',
    '  const seen = new Set(), sums = new Map()',
    '  for (const row of rows) {',
    '    if (typeof row?.id !== "string" || !row.id.trim() || typeof row.account !== "string" ||',
    '        !row.account.trim() || !Number.isSafeInteger(row.cents)) throw new RangeError()',
    '    if (seen.has(row.id)) continue',
    '    seen.add(row.id)',
    '    const value = (sums.get(row.account) ?? 0) + row.cents',
    '    if (!Number.isSafeInteger(value)) throw new RangeError()',
    '    sums.set(row.account, value)',
    '  }',
    '  return Array.from(sums, ([account, cents]) => ({ account, cents }))',
    '}',
  ].join("\n"))
  const cli = path.join(project.path, "cli.ts")
  const source = [
    'import { totals } from "./index"',
    'try { console.log(JSON.stringify(totals(JSON.parse(await Bun.stdin.text())))) }',
    'catch { console.error("INVALID"); process.exitCode = 2 }',
  ].join("\n")
  await Bun.write(cli, source)
  await pilots.ledger.check(project.path)
  await Bun.write(cli, source.replace("console.error", "console.log"))
  await expect(pilots.ledger.check(project.path)).rejects.toThrow()
}, 30_000)

test("pilot type review catches widened tuple fixtures even if the project excludes its tests", async () => {
  await using project = await tmpdir()
  const file = path.join(project.path, "ranges.test.ts")
  await Bun.write(path.join(project.path, "ranges.ts"), "export function merge(rows: [number, number][]) { return rows }")
  await Bun.write(path.join(project.path, "tsconfig.json"), '{"exclude":["*.test.ts"]}')
  const source = 'import { merge } from "./ranges"\nconst input = [[1, 2]]\nmerge(input)'
  await Bun.write(file, source)
  expect(await checkTypes("ranges", project.path)).toBe(false)
  await Bun.write(file, source.replace("const input", "const input: [number, number][]"))
  expect(await checkTypes("ranges", project.path)).toBe(true)
}, 30_000)

test("catalog pilot verifies the public type export independently from generated tests", async () => {
  await using project = await tmpdir()
  const entry = path.join(project.path, "index.ts")
  await Bun.write(path.join(project.path, "types.ts"), "export type Entry = { id: string; name: string; aliases?: string[] }")
  await Bun.write(path.join(project.path, "search.ts"),
    'import type { Entry } from "./types"\nexport function search(rows: Entry[], term: string) { return rows }')
  await Bun.write(path.join(project.path, "search.test.ts"), 'import { search } from "./index"\nsearch([], "")')
  await Bun.write(entry, 'export { search } from "./search"')
  expect(await checkTypes("catalog", project.path)).toBe(false)
  await Bun.write(entry, 'export { search } from "./search"\nexport type { Entry } from "./types"')
  expect(await checkTypes("catalog", project.path)).toBe(true)
}, 30_000)
