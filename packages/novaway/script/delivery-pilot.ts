import assert from "node:assert/strict"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"

// Copy only the seed files to a fresh workspace. Keep these checks out of the
// agent context. Run them only on a reviewed implementation in an isolated project.
export const pilots = {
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
      result[1][0] = 99
      assert.deepEqual(data, original)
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

if (import.meta.main) {
  const action = Bun.argv[2]
  const key = Bun.argv[3]
  const directory = Bun.argv[4]
  if ((key !== "ranges" && key !== "catalog") || !(
    (action === "seed" && !directory) || (action === "check" && directory)
  )) throw new Error("Usage: bun script/delivery-pilot.ts seed <ranges|catalog> or check <ranges|catalog> <reviewed-project-dir>")
  const pilot = pilots[key]
  if (action === "seed") {
    const dir = await mkdtemp(path.join(tmpdir(), "novaway-pilot-" + key + "-"))
    for (const [file, content] of Object.entries(pilot.files)) await Bun.write(path.join(dir, file), content)
    console.log(JSON.stringify({ key, dir, request: pilot.request }))
  }
  if (action === "check") {
    await pilot.check(path.resolve(directory))
    console.log(JSON.stringify({ key, behavior: "passed" }))
  }
}
