import { expect, test } from "bun:test"
import { Effect } from "effect"
import { typeHints } from "../../src/tool/type-hints"

test("TypeScript hints distinguish Map and Bun pipes from shadowed bindings and comments", async () => {
  const inspect = async (text: string, file = "input.ts") => {
    const warnings: string[] = []
    await Effect.runPromise(typeHints(file, text, warnings))
    return warnings
  }
  const map = "const sums = new Map<string, number>()\n"
  const proc = 'const child = Bun.spawn(["bun", "cli.ts"])\n'
  const issues = await inspect(map + proc + 'const x = sums.get("a") + 1\nconst output = child.stdout.text()')
  expect(issues).toHaveLength(2)
  expect(issues[0]).toContain("line 3")
  expect(issues[1]).toContain("new Response")
  expect(await inspect(map + proc + [
    'const x = (sums.get("a") ?? 0) + 1',
    'function count(sums) { return sums.get("a") + 1 }',
    'function read(child) { return child.stderr.text() }',
    '// child.stdout.text()',
    'const output = new Response(child.stdout).text()',
  ].join("\n"))).toEqual([])
  expect(await inspect(proc + "child.stdout.text()", "notes.md")).toEqual([])
  expect(await inspect(proc + "child.stdout.text()" + " ".repeat(128_000))).toEqual([])
  expect((await inspect("export type Row = {}\nexport type Row = {}")).join(" ")).toContain("TS2300")
  expect(await inspect('import type { Entry } from "./types"\nexport type Rows = Entry[]')).toEqual([])
  expect(await inspect("export interface Entry { id: string }\nexport interface Entry { account: string }")).toEqual([])
  expect((await inspect("export const value = ;")).join(" ")).toContain("TS1109")
})
