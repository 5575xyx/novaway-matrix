import { createHash } from "node:crypto"
import { mkdtemp, rm, rmdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

// These fixtures measure workflow behavior only. Real provider trials require separate evidence.
const cases = [
  ["D01", "修改权限模型配置", "workflow-routing-corpus", "l4: 修改权限模型配置"],
  ["D02", "调整生产数据库迁移配置", "workflow-routing-corpus", "l4: 调整生产数据库迁移配置"],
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
  ["D21", "拒绝中断或跨请求复用通过报告", "session/verify-gate", "only a completed final verifier response can authorize delivery"],
  ["D22", "不要跳过验证", "session/verify-gate", "negated or quoted verification waivers never bypass the gate"],
  ["D23", "区分追加要求与单纯催促", "workflow-guard", "new constraints preserve prior scope but require fresh verification"],
  ["D24", "区分任务成功与有证据的自主交付", "delivery-trial", "verified autonomous delivery excludes prompting, missing evidence and failed recovery"],
  ["D25", "长日志下保留任务要求与最终测试结果", "session/goal-evidence", "large tool logs retain the user request, summary and final test outcome"],
  ["D26", "阻止重复失败的同一命令", "session/tool-recovery", "repeated command failures ignore cosmetic descriptions but allow changed execution inputs"],
  ["D27", "纠错后允许继续", "session/tool-recovery", "success, changed errors, partial writes and user interventions break the failure streak"],
  ["D28", "反复无视纠错建议时暂停", "session/tool-recovery", "two consecutive refusals exhaust the guard only for the same operation"],
  ["D29", "验证耗时变化不代表故障已改变", "session/tool-recovery", "verification duration alone is not progress even when a failing suite exits zero"],
  ["D30", "续接清单且不覆盖原轮记录", "session/todo", "copies an unfinished checklist once without duplicating goal rows or changing the source"],
  ["D31", "验收期间追加待办阻止误交付", "session/goal", "automatic completion rechecks open goal items and excludes cancelled work from progress"],
  ["D32", "只列清单不自动执行", "workflow-guard", "recognizes 只列出待办清单"],
  ["D33", "目标逐项关联独立验证证据", "session/verify-gate", "each goal criterion requires its own current check and matching execution"],
  ["D34", "复核过程中修改目标使旧结论失效", "session/goal", "a changed goal definition invalidates completion during review without losing its lease"],
  ["D35", "裁判引用必须匹配最新有效执行结果", "session/verify-gate", "judge quotes must come from the latest successful execution or a text-only deliverable"],
  ["D36", "识别明确验收清单并忽略代码示例", "session/verify-gate", "only explicitly listed acceptance criteria bind a normal request"],
  ["D37", "截图验收忽略否定与引用示例", "session/verify-gate", "screenshot review ignores negation and quoted examples"],
  ["D38", "截图验收匹配最新工具图片和报告引用", "session/verify-gate", "screenshot review requires a fresh cited image from a capture tool"],
  ["D39", "区分视口、溢出要求与无关素材", "session/verify-gate", "screenshot review binds explicit dimensions and overflow without binding unrelated assets"],
  ["D40", "逐尺寸核对实测视口和溢出", "session/verify-gate", "every viewport needs a fresh screenshot with matching measured layout"],
  ["D41", "小改动保留已启动的验证并在修复后重新核验", "session/verify-gate", "small edits cannot discard a started review or reuse it after a repair"],
  ["D42", "部分完成不能覆盖未解决的失败", "session/verify-gate", "a partial report cannot erase an unresolved failure"],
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
