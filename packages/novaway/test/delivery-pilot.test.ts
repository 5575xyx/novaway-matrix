import { expect, test } from "bun:test"
import path from "node:path"
import { checkTransfer, checkTypes, pilots } from "../script/delivery-pilot"
import { tmpdir } from "./fixture/fixture"

test("behavior reruns reload transitive changes and require completed checks", async () => {
  await using project = await tmpdir()
  const source = path.join(project.path, "search.ts")
  const correct = [
    "export function search(rows, term) {",
    "  const query = term.trim().toLowerCase(), seen = new Set()",
    "  return rows.filter(row => query && [row.name, ...(row.aliases ?? [])].some(value =>",
    "    value.toLowerCase().includes(query)) && !seen.has(row.id) && seen.add(row.id))",
    "}",
  ].join("\n")
  await Bun.write(path.join(project.path, "index.ts"), pilots.catalog.files["index.ts"])
  await Bun.write(source, correct)
  await pilots.catalog.check(project.path)
  await Bun.write(source, "export function search() { return [] }")
  await expect(pilots.catalog.check(project.path)).rejects.toThrow()
  await Bun.write(source, correct)
  await pilots.catalog.check(project.path)
  await Bun.write(source, "export function search() { process.exit(0) }")
  await expect(pilots.catalog.check(project.path)).rejects.toThrow()
}, 30_000)

test("relocated CLI tests must exercise the copy and reject a broken entry", async () => {
  await using project = await tmpdir()
  for (const [name, source] of Object.entries(pilots.ledger.files)) await Bun.write(path.join(project.path, name), source)
  const test = path.join(project.path, "ledger.test.ts")
  const source = (entry: string) => [
    'import { expect, test } from "bun:test"',
    'test("CLI", async () => {',
    '  const child = Bun.spawn([process.execPath, ' + entry + '], { stdin: new Blob(["[]"]) })',
    '  expect(await child.exited).toBe(0)',
    '})',
  ].join("\n")
  await Bun.write(test, source(JSON.stringify(path.join(project.path, "cli.ts"))))
  expect(await checkTransfer("ledger", project.path)).toMatchObject({ ok: false, exercised: false })
  await Bun.write(test, source('"cli.ts"'))
  expect(await checkTransfer("ledger", project.path)).toMatchObject({ ok: false, exercised: true })
  expect(await Bun.file(path.join(project.path, "cli.ts")).text()).toBe(pilots.ledger.files["cli.ts"])
}, 30_000)

test("ledger transfer checks successful output and both error signals independently", async () => {
  await using project = await tmpdir()
  for (const [name, source] of Object.entries(pilots.ledger.files)) await Bun.write(path.join(project.path, name), source)
  await Bun.write(path.join(project.path, "cli.ts"), [
    'try { console.log(JSON.stringify(JSON.parse(await Bun.stdin.text()))) }',
    'catch { console.error("INVALID"); process.exitCode = 2 }',
  ].join("\n"))
  const file = path.join(project.path, "ledger.test.ts")
  const source = [
    'import { expect, test } from "bun:test"',
    'test("CLI success and failure", async () => {',
    '  for (const input of ["[]", "{"]) {',
    '    const child = Bun.spawn([process.execPath, "cli.ts"], { stdin: new Blob([input]), stdout: "pipe", stderr: "pipe" })',
    '    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])',
    '    if (input === "[]") expect(out).toBe("[]\\n")',
    '    if (input === "{") expect(err).toBe("INVALID\\n")',
    '    if (input === "{") expect(code).toBe(2)',
    '  }',
    '})',
  ].join("\n")
  await Bun.write(file, source.replace("expect(code).toBe(2)", "void code"))
  expect(await checkTransfer("ledger", project.path)).toMatchObject({
    ok: false, checks: [
      { name: "successOutput", detected: true },
      { name: "errorChannel", detected: true },
      { name: "errorExit", exercised: true, detected: false },
    ],
  })
  await Bun.write(file, source)
  expect(await checkTransfer("ledger", project.path)).toMatchObject({ ok: true, exercised: true })
}, 30_000)

test("catalog transfer distinguishes duplicate hits from a duplicate with one match", async () => {
  await using project = await tmpdir()
  for (const [name, source] of Object.entries(pilots.catalog.files)) await Bun.write(path.join(project.path, name), source)
  await Bun.write(path.join(project.path, "search.ts"), [
    "export function search(rows, term) {",
    "  const seen = new Set()",
    "  return rows.filter(r => r.name.includes(term) && !seen.has(r.id) && seen.add(r.id))",
    "}",
  ].join("\n"))
  const sample = [
    'import { expect, test } from "bun:test"',
    'import { search } from "./index"',
    'test("dedup", () => expect(search([{id:1,name:"no"},{id:1,name:"yes"}], "yes")).toHaveLength(1))',
  ].join("\n")
  const test = path.join(project.path, "search.test.ts")
  await Bun.write(test, sample)
  expect(await checkTransfer("catalog", project.path)).toMatchObject({ ok: false, exercised: true })
  await Bun.write(test, sample.replace('"no"', '"yes again"'))
  expect(await checkTransfer("catalog", project.path)).toMatchObject({ ok: true, exercised: true })
}, 30_000)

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
