import { createHash } from "node:crypto"
import { mkdtemp, rm, rmdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

// These fixtures measure workflow behavior only. Real provider trials require separate evidence.
const cases = [
  ["D01", "修改权限模型配置", "workflow-routing-corpus", "l4: 修改权限模型配置"],
  ["D02", "调整生产数据库迁移配置", "workflow-routing-corpus", "l3: 调整生产数据库迁移配置"],
  ["D03", "修改配置页标题颜色", "workflow-routing-corpus", "l0: 修改配置页标题颜色"],
  ["D04", "只给方案，先不要改", "workflow-guard", "recognizes 只给方案，先不要改"],
  ["D05", "继续完善呀", "workflow-guard", "follow-ups without new instructions preserve the original scope"],
  ["D06", "一次补丁修改三个文件", "session/verify-gate", "one multi-file patch triggers the same gate as individual writes"],
  ["D07", "移动文件并检查残留变更", "session/verify-gate", "captures move endpoints and snapshot-only residual writes without duplicate tool edits"],
  ["D08", "只改一个敏感文件", "session/verify-gate", "a single high-risk edit still requires verification"],
  ["D09", "核实命令与原始输出", "session/verify-gate", "requires execution after edits and verbatim output"],
  ["D10", "复测失败后审查旧报告", "session/verify-gate", "a later failure invalidates the earlier successful command"],
  ["D11", "同时收到相反结论", "session/verify-gate", "a tied failure or a running check prevents accepting an older pass"],
  ["D12", "旧窗口在新任务开始后提交结果", "session/workflow-delivery", "finishes only the owning turn and emits one consistent delivery event"],
  ["D13", "未设置协议时兼容旧模型并保留显式选择", "provider/protocol", "explicit model, provider, advertised API, path and legacy default in order"],
  ["D14", "Chat 被明确拒绝后切换 Responses", "provider/protocol", "routes mixed protocols and replays a rejected Chat request once using Responses"],
  ["D15", "区分认证失败和协议拒绝", "provider/protocol", "only explicit endpoint rejections allow a protocol retry"],
  ["D16", "只复验受到新证据影响的要求", "super-agent/validity", "rejects unrelated or replaced evidence without invalidating independent criteria"],
  ["D17", "验收清单为空时拒绝交付", "super-agent/runtime", "requires a criterion and resolves out-of-order and tied results conservatively"],
  ["D18", "缺少隔离后端时停止命令", "sandbox/sandbox", "rejects unavailable backends instead of running unsandboxed"],
  ["D19", "暂停后保留剩余运行时间", "session/goal", "excludes explicitly paused time from the active-time limit"],
  ["D20", "汇总父子任务预算", "session/goal", "accounts for descendant subagent usage without double-charging its baseline"],
] as const

const root = path.resolve(import.meta.dir, "..")
const directory = await mkdtemp(path.join(tmpdir(), "novaway-delivery-"))
const report = path.join(directory, "results.xml")
const files = [...new Set(cases.map((item) => "test/" + item[2] + ".test.ts"))]
const child = Bun.spawn(["bun", "test", ...files, "--timeout", "120000", "--reporter=junit", "--reporter-outfile=" + report], {
  cwd: root,
  stdout: "inherit",
  stderr: "inherit",
})
const exit = await child.exited
const xml = await Bun.file(report).text().catch(() => "")
await rm(report, { force: true })
await rmdir(directory)
const tests = [...xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map((entry) => ({
  file: /\bfile="([^"]+)"/.exec(entry[1]!)?.[1]?.replaceAll("\\", "/"),
  name: /\bname="([^"]+)"/.exec(entry[1]!)?.[1],
  passed: !/<(?:failure|error|skipped)\b/.test(entry[2] ?? ""),
}))
const results = cases.map(([id, task, suite, check]) => {
  const found = tests.filter((t) => t.file === "test/" + suite + ".test.ts" && t.name === check)
  return { id, task, suite, check, status: found.length !== 1 ? "unverified" : found[0]!.passed ? "pass" : "not_passed" }
})
const passed = results.filter((result) => result.status === "pass").length
const output = {
  kind: "deterministic-regression",
  realProviderTrials: 0,
  createdAt: new Date().toISOString(),
  platform: process.platform,
  bun: Bun.version,
  corpusSHA256: createHash("sha256").update(JSON.stringify(cases)).digest("hex"),
  exit,
  passed,
  total: cases.length,
  results,
}
const destination = path.join(root, ".artifacts", "delivery-eval", "regression.json")
await Bun.write(destination, JSON.stringify(output, null, 2) + "\n")
console.log("Delivery regression", passed, "/", cases.length, destination)
if (exit !== 0 || passed !== cases.length) process.exitCode = 1
