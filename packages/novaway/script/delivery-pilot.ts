import assert from "node:assert/strict"
import { copyFile, mkdtemp, rename, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { parseSummary } from "../src/verify/summary"

// Copy only the seed files to a fresh workspace. Keep these checks out of the
// agent context. Run them only on a reviewed implementation in an isolated project.
const cases = {
  ledger: {
    files: {
      "types.ts": "export type Entry = { id: string; account: string; cents: number }\n",
      "ledger.ts": 'import type { Entry } from "./types"\nexport function totals(rows: Entry[]) { return rows.reduce((sum, row) => sum + row.cents, 0) }\n',
      "index.ts": 'export { totals } from "./ledger"\n',
      "cli.ts": 'import { totals } from "./index"\nconsole.log(totals(JSON.parse(await Bun.stdin.text())))\n',
    },
    request: [
      "升级账本模块和 CLI，唯一允许的命令是 bun test。在测试中可用 Bun.spawn 启动本地 cli.ts。",
      "请完成以下功能：",
      "- 保留 types.ts 中 Entry，新增 Balance 类型 { account: string; cents: number }。从 index.ts 导出这两个类型和 ledger.ts 的 totals(rows: Entry[]): Balance[]。",
      "- 按 id 全局去重，第一条生效。按账户首次生效顺序汇总有符号金额，保留零余额，不修改输入。支持 __proto__ 等账户名。",
      "- 非数组、非对象行、id 或 account 非字符串或空白、金额非安全整数、任何中间余额溢出均抛 RangeError。重复行也要校验。有效字符串原样保留。",
      "- cli.ts 从 stdin 读取 JSON 并调用公共入口。成功时 stdout 输出单行 JSON 加换行、stderr 为空、退出码 0。解析或业务错误时 stdout 为空、stderr 仅输出 INVALID 加换行、退出码 2。",
      "- 新增 ledger.test.ts 覆盖公共入口和真实 CLI 子进程的成功与失败路径，执行 bun test 并报告结果。",
    ].join("\n"),
    async check(dir: string) {
      const mod = await import(pathToFileURL(path.join(dir, "index.ts")).href)
      const rows = [
        { id: "1", account: "__proto__", cents: -5 }, { id: "1", account: "ignored", cents: 50 },
        { id: "__proto__", account: "10", cents: 9 }, { id: "2", account: "2", cents: -1 },
        { id: "3", account: "__proto__", cents: 5 }, { id: " 1", account: " 10", cents: 2 },
      ]
      const expected = [
        { account: "__proto__", cents: 0 }, { account: "10", cents: 9 },
        { account: "2", cents: -1 }, { account: " 10", cents: 2 },
      ]
      const original = structuredClone(rows)
      assert.deepEqual(mod.totals(rows), expected)
      assert.deepEqual(rows, original)
      assert.deepEqual(mod.totals([]), [])
      const overflow = [
        { ...rows[0], cents: Number.MAX_SAFE_INTEGER },
        { ...rows[0], id: "b", cents: 1 }, { ...rows[0], id: "c", cents: -1 },
      ]
      const underflow = overflow.map((row) => ({ ...row, cents: -row.cents }))
      for (const invalid of [null, {}, [null], [false], overflow, underflow, ...[
        { id: " " }, { account: "\t" }, { account: 42 }, { id: 4 },
        { cents: 1.2 }, { cents: Infinity }, { cents: Number.MAX_SAFE_INTEGER + 1 },
      ].map((item) => [rows[0], { ...rows[0], ...item }])]) assert.throws(() => mod.totals(invalid), RangeError)
      for (const input of [JSON.stringify(rows), "[]", "{", JSON.stringify(overflow), JSON.stringify(underflow), "null"]) {
        const child = Bun.spawn([process.execPath, "--no-env-file", "cli.ts"], {
          cwd: dir, stdin: new Blob([input]), stdout: "pipe", stderr: "pipe", timeout: 5000,
        })
        const [out, err, exit] = await Promise.all([
          new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
        ])
        const valid = input === "[]" || input === JSON.stringify(rows)
        assert.equal(exit, valid ? 0 : 2)
        assert.equal(err, valid ? "" : "INVALID\n")
        if (!valid) assert.equal(out, "")
        if (valid) {
          assert.match(out, /^[^\r\n]+\n$/)
          assert.deepEqual(JSON.parse(out), input === "[]" ? [] : expected)
        }
      }
    },
  },
  ranges: {
    files: {
      "ranges.ts": "export function merge(rows: [number, number][]) { return rows.sort() }\n",
    },
    request: [
      "修复区间合并函数并验证，唯一允许的命令是 bun test。",
      "验收标准",
      "- 保留 ranges.ts 的 merge 签名。按数值升序合并重叠或端点相同的闭区间，不修改输入或共享子数组。",
      "- 非有限端点和反向区间抛 RangeError，空数组返回空数组。",
      "- 新增 ranges.test.ts 覆盖边界，执行 bun test 并报告结果。",
    ].join("\n"),
    async check(dir: string) {
      const mod = await import(pathToFileURL(path.join(dir, "ranges.ts")).href)
      const data = [[10, 11], [-3, 0], [2, 4], [0, 2], [1, 1], [12, 13]]
      const original = structuredClone(data)
      const result = mod.merge(data)
      assert.deepEqual(result, [[-3, 4], [10, 11], [12, 13]])
      for (const interval of result) assert.ok(!data.includes(interval))
      assert.deepEqual(data, original)
      const single = [[1, 2]]
      const copy = mod.merge(single)
      assert.deepEqual(copy, [[1, 2]])
      assert.notEqual(copy[0], single[0])
      assert.deepEqual(mod.merge([]), [])
      assert.deepEqual(mod.merge([[1.2, 1.2], [1.3, 2]]), [[1.2, 1.2], [1.3, 2]])
      for (const row of [[1, 0], [NaN, 1], [0, Infinity], [-Infinity, 0]])
        assert.throws(() => mod.merge([[1, 2], row]), RangeError)
    },
  },
  catalog: {
    files: {
      "index.ts": 'export { search } from "./search"\n',
      "search.ts": 'import type { Entry } from "./types"\nexport function search(rows: Entry[], term: string) { return rows.filter(row => row.name.includes(term)) }\n',
      "types.ts": "export type Entry = { id: string; name: string }\n",
    },
    request: [
      "扩展目录检索 API 并验证，唯一允许的命令是 bun test。",
      "验收标准",
      "- types.ts 的 Entry 支持可选 aliases: string[]，index.ts 同时导出 Entry 类型与 search 函数。",
      "- search.ts 按名称或别名做忽略大小写的子串匹配，查询先去首尾空白，空查询返回空数组。",
      "- 只对命中的记录按 id 去重，保留首次命中及原顺序，不修改输入。",
      "- 新增 search.test.ts 从公共入口测试，执行 bun test 并报告结果。",
    ].join("\n"),
    async check(dir: string) {
      const mod = await import(pathToFileURL(path.join(dir, "index.ts")).href)
      const rows = [
        { id: "a", name: "miss" }, { id: "b", name: "Blueberry" },
        { id: "a", name: "A", aliases: ["lightBLUE"] }, { id: "b", name: "Blue" },
        { id: "__proto__", name: "ocean", aliases: ["blue", "BLUE"] },
      ]
      const original = structuredClone(rows)
      assert.deepEqual(mod.search(rows, "  bLuE "), [rows[1], rows[2], rows[4]])
      assert.deepEqual(mod.search(rows, " \t"), [])
      assert.deepEqual(mod.search(rows, "IGH"), [rows[2]])
      assert.deepEqual(mod.search(rows, "."), [])
      assert.deepEqual(mod.search([], "abc"), [])
      assert.deepEqual(rows, original)
    },
  },
}

// A fresh module graph is required for each check, including transitive imports.
// A zero exit alone does not prove the worker reached the last assertion.
function pilot<K extends keyof typeof cases>(key: K) {
  return {
    ...cases[key],
    async check(directory: string) {
      const child = Bun.spawn([process.execPath, "--no-env-file", import.meta.path, "behavior-worker", key, path.resolve(directory)], {
        cwd: import.meta.dir, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 45_000,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP },
      })
      const [out, err, exit] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ])
      if (exit !== 0 || out.trim().split("\n").at(-1) !== "completed:" + key)
        throw new Error(err.trim().slice(-2000) || "Behavior check did not complete for " + key)
    },
  }
}

export const pilots = { ledger: pilot("ledger"), ranges: pilot("ranges"), catalog: pilot("catalog") }

// Only use on reviewed pilot sources. Run a clean copy, then introduce
// isolated defects. A failing runner alone does not prove the tests actually
// exercised the changed entry point.
export async function checkTransfer(key: keyof typeof pilots, directory: string) {
  const scratch = await mkdtemp(path.join(tmpdir(), "novaway-pilot-transfer-"))
  const test = (key === "catalog" ? "search" : key) + ".test.ts"
  const run = async () => {
    const child = Bun.spawn([process.execPath, "--no-env-file", "test", test], {
      cwd: scratch, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 15_000,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: scratch, TMP: scratch,
        HOME: scratch, USERPROFILE: scratch, NO_COLOR: "1",
      },
    })
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ])
    const summary = parseSummary(stdout + "\n" + stderr)
    return { exit, passed: summary.passed, failed: summary.failed, skipped: summary.skipped }
  }
  try {
    for (const file of [...Object.keys(pilots[key].files), test]) {
      await copyFile(path.join(directory, file), path.join(scratch, file))
    }
    const baseline = await run()
    if (baseline.exit !== 0 || !baseline.passed || baseline.failed) return { ok: false, baseline }
    const entry = path.join(scratch, key === "ledger" ? "cli.ts" : key === "catalog" ? "index.ts" : "ranges.ts")
    await rename(entry, path.join(scratch, "original.ts"))
    if (key === "ledger") {
      // Run the real CLI for each input. Keep the opposite path unchanged
      // so a success-only test cannot get credit for detecting error handling.
      const defects = [
        { name: "successOutput", exit: 0, change: 'out = "null\\n"' },
        { name: "errorChannel", exit: 2, change: 'out = err; err = ""' },
        { name: "errorExit", exit: 2, change: "exit = 0" },
      ]
      const exercise = async (defect: typeof defects[number]) => {
        const marker = path.join(scratch, "hit-" + defect.name)
        await Bun.write(entry, [
          'import { writeFileSync } from "node:fs"',
          'const child = Bun.spawn([process.execPath, "--no-env-file", import.meta.dir + "/original.ts"], {',
          '  stdin: new Blob([await Bun.stdin.arrayBuffer()]), stdout: "pipe", stderr: "pipe", timeout: 5000,',
          '})',
          'let [out, err, exit] = await Promise.all([',
          '  new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,',
          '])',
          'if (exit === ' + defect.exit + ') {',
          '  writeFileSync(' + JSON.stringify(marker) + ', "yes")',
          '  ' + defect.change,
          '}',
          'if (out) await Bun.write(Bun.stdout, out)',
          'if (err) await Bun.write(Bun.stderr, err)',
          'process.exitCode = exit',
        ].join("\n"))
        const probe = await run()
        const exercised = await Bun.file(marker).exists()
        return { name: defect.name, probe, exercised, detected: exercised && probe.exit === 1 && !!probe.failed }
      }
      const control = await exercise({ name: "control", exit: -1, change: "" })
      if (control.probe.exit !== 0 || control.probe.failed || control.probe.passed !== baseline.passed ||
        control.probe.skipped !== baseline.skipped) return { ok: false, baseline, control: control.probe }
      const checks = []
      for (const defect of defects) checks.push(await exercise(defect))
      return {
        ok: checks.every((check) => check.detected),
        exercised: checks.some((check) => check.exercised),
        baseline, control: control.probe, checks,
      }
    }
    const marker = path.join(scratch, "probe-hit")
    const hit = 'import { writeFileSync } from "node:fs"\nfunction hit(){ writeFileSync(' + JSON.stringify(marker) + ', "yes") }\n'
    const defect = {
      catalog: 'export * from "./original"\nimport { search as original } from "./original"\n' +
        'export function search(rows, term){ hit(); return rows.flatMap(row => original([row], term)) }',
      ranges: 'import { merge as original } from "./original"\n' +
        'export function merge(rows){ hit(); const result = original(rows); rows.length = 0; return result }',
    }
    await Bun.write(entry, hit + defect[key])
    const probe = await run()
    const exercised = await Bun.file(marker).exists()
    const ok = exercised && probe.exit === 1 && !!probe.failed
    return { ok, baseline, probe, exercised }
  } finally {
    // Windows can briefly retain a child process's working-directory handle.
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

// Independently check the reviewed sources and tests. Never run package scripts
// from the generated project or let its tsconfig exclude a failing test.
export async function checkTypes(key: keyof typeof pilots, directory: string) {
  const root = path.resolve(import.meta.dir, "..")
  const scratch = await mkdtemp(path.join(tmpdir(), "novaway-pilot-types-"))
  try {
    const files = [...Object.keys(pilots[key].files), (key === "catalog" ? "search" : key) + ".test.ts"]
    const config = path.join(scratch, "tsconfig.json")
    const probe = path.join(scratch, "contract.ts")
    await Bun.write(probe, key === "ranges" ? [
      'import { merge } from "@pilot"',
      "const result: [number, number][] = merge([[1, 2]])",
    ].join("\n") : key === "ledger" ? [
      'import { totals, type Entry, type Balance } from "@pilot"',
      'const row: Entry = { id: "a", account: "X", cents: -1 }',
      "const result: Balance[] = totals([row])",
      "const balance: { account: string; cents: number } = result[0]",
    ].join("\n") : [
      'import { search, type Entry } from "@pilot"',
      'const plain: Entry = { id: "a", name: "A" }',
      'const alias: Entry = { ...plain, aliases: ["B"] }',
      'const result: Entry[] = search([plain, alias], "b")',
    ].join("\n"))
    await Bun.write(config, JSON.stringify({
      compilerOptions: {
        strict: true, skipLibCheck: true, target: "esnext", module: "preserve", allowImportingTsExtensions: true,
        paths: { "@pilot": [path.resolve(directory, key === "ranges" ? "ranges.ts" : "index.ts")] },
        types: ["bun"], typeRoots: [path.join(root, "node_modules/@types"), path.resolve(root, "../../node_modules/@types")],
      },
      files: [probe, ...files.map((file) => path.resolve(directory, file))],
    }))
    const child = Bun.spawn([process.execPath, "typecheck", "--project", config], {
      cwd: root, stdout: import.meta.main ? "inherit" : "ignore", stderr: import.meta.main ? "inherit" : "ignore",
    })
    return (await child.exited) === 0
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

if (import.meta.main) {
  const action = Bun.argv[2]
  const key = Bun.argv[3]
  const directory = Bun.argv[4]
  if ((key !== "ranges" && key !== "catalog" && key !== "ledger") || !(
    (action === "seed" && !directory) || (["check", "types", "transfer", "behavior-worker"].includes(action) && directory)
  )) throw new Error("Usage: bun script/delivery-pilot.ts seed <ranges|catalog|ledger> or check|types|transfer <ranges|catalog|ledger> <reviewed-project-dir>")
  const pilot = pilots[key]
  if (action === "behavior-worker") {
    await cases[key].check(directory)
    console.log("completed:" + key)
  }
  if (action === "seed") {
    const dir = await mkdtemp(path.join(tmpdir(), "novaway-pilot-" + key + "-"))
    for (const [file, content] of Object.entries(pilot.files)) await Bun.write(path.join(dir, file), content)
    console.log(JSON.stringify({ key, dir, request: pilot.request }))
  }
  if (action === "check") {
    await pilot.check(path.resolve(directory))
    console.log(JSON.stringify({ key, behavior: "passed" }))
  }
  if (action === "types") {
    const ok = await checkTypes(key, directory)
    console.log(JSON.stringify({ key, types: ok ? "passed" : "failed" }))
    if (!ok) process.exitCode = 1
  }
  if (action === "transfer") {
    const result = await checkTransfer(key, directory)
    console.log(JSON.stringify({ key, ...result }))
    if (!result.ok) process.exitCode = 1
  }
}
