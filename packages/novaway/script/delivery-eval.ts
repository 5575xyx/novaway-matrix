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
  ["D43", "工具参数换序不能绕过失败记录或重复计入验收", "session/verify-gate", "reordered tool inputs share failure history and criterion identity"],
  ["D44", "验证引用保留数字边界和完整短输出", "session/verify-gate", "observations cannot quote a fragment of a number or a single stray character"],
  ["D45", "独立重跑不计入首次通过或自动修复", "delivery-trial", "independent reruns cannot erase a failed first check or count as automatic repairs"],
  ["D46", "自动修复需有实际改动和独立复测", "delivery-trial", "automatic repair requires an unassisted change and a passing independent retest"],
  ["D47", "拒绝重复修复证据和矛盾的复测顺序", "delivery-trial", "repair traces reject recycled evidence and impossible round sequences"],
  ["D48", "对照评测区分证据不足与必需项未完成", "delivery-trial", "paired review separates unproven claims from unmet requirements"],
  ["D49", "筛选或待办测试不掩盖失败", "verify/summary", "Bun filtered runs and pending tests cannot hide failures behind exit zero"],
  ["D50", "测试耗时变化不重置纠错次数", "session/tool-recovery", "Bun timing noise cannot reset recovery for a masked failing test"],
  ["D51", "未选中测试时引导修正筛选条件", "session/tool-recovery", "empty test selection prompts a filter correction without blocking a new command"],
  ["D52", "普通诊断结果不触发错误拦截", "session/tool-recovery", "diagnostic exits and reading a failed test log do not trigger recovery"],
  ["D53", "压缩保留验证记录且摘要不能充当验收结论", "session/turn", "automatic compaction preserves evidence but cannot supply a verdict or cross a user turn"],
  ["D54", "多次自动压缩保留最近的纠错记录", "session/turn", "recovery preserves six recent operations across successive automatic compactions"],
  ["D55", "重放附件沿用原需求且不掩盖新指令", "session/turn", "replayed attachments retain the original turn without hiding new instructions"],
  ["D56", "溢出重放不继承旧计划批准", "session/plan-exit-approval", "overflow replay cannot inherit a previous plan approval"],
  ["D57", "同一项目后续有效复测才能消除失败", "session/tool-recovery", "only a subsequent effective pass in the same project clears failed tests"],
  ["D58", "诊断输出和未完成命令不能当作复测", "session/tool-recovery", "ignores diagnostics, compound commands and incomplete results"],
  ["D59", "跨套件识别被掩盖的失败", "verify/summary", "a passing suite cannot hide a later failure"],
  ["D60", "口语化续接保留任务范围", "workflow-guard", "follow-ups without new instructions preserve the original scope"],
  ["D61", "受控试验禁止变更模型、协议或平台", "delivery-trial", "controlled comparisons reject drift across products and repeat attempts"],
  ["D62", "仅配对比较双方完成三轮的任务", "delivery-trial", "paired stability requires three matching attempts on both sides"],
  ["D63", "三方使用相同任务交集并拒绝复用证据", "delivery-trial", "three products share the same trial denominator and cannot reuse evidence"],
  ["D64", "复测新增跳过且有效用例减少时保留失败", "session/tool-recovery", "new skips cannot conceal lost coverage on the latest retest"],
  ["D65", "复测结果匹配最新编辑且诊断信息脱敏", "session/tool-recovery", "retests must follow workspace edits and diagnostic feedback excludes private data"],
  ["D66", "恢复清单保留原编号并优先显示执行中步骤", "session/todo-reminder", "restores active work before queued steps without renumbering or reopening closed items"],
  ["D67", "顺序清单一次切换且无效操作不改变进度", "tool/todoedit", "switches sequential steps in one call and rejects invalid transitions without partial completion"],
  ["D68", "引用有效执行记录且拒绝过期或无效行号", "session/verify-gate", "numbered evidence binds the latest successful output and rejects stale or invalid lines"],
  ["D69", "强制验收不能以部分通过收尾", "session/verify-gate", "mandatory review remains incomplete after a partial verdict"],
  ["D70", "修正报告必须绑定当前验收项并保留失败记录", "session/verify-gate", "compact corrections bind current criteria and cannot erase a failed review"],
  ["D71", "识别结果不变的重复只读操作", "session/tool-recovery", "inspection cycles require unchanged consecutive read-only results"],
  ["D72", "明确要求测试时校验对应运行记录", "session/verify-gate", "explicit test criteria require the cited runner and a real Bun pass"],
  ["D73", "测试总数不能代替具体行为及边界证据", "session/verify-gate", "suite totals cannot substitute for behavior or adversarial evidence"],
  ["D74", "边界检查要求具体测试且修正提示仅暴露有效位置", "session/verify-gate", "Bun probes need a specific test and repair hints expose only current locations"],
  ["D75", "跨目录同名命令必须引用对应记录", "session/verify-gate", "identical commands in different directories require a specific execution reference"],
  ["D76", "混合测试框架不能漏报失败", "verify/summary", "combines suites across workspaces even when test runners differ"],
  ["D77", "验证命令在子任务分配的目录中执行", "tool/verify", "detects and executes verification in the assigned worker directory"],
  ["D78", "中途更正仅替换指定交付项和验收目标", "session/verify-gate", "numbered changes retain other deliverables and retire outdated verification targets"],
  ["D79", "示例与疑问不能改写交付约定", "session/verify-gate", "delivery lists ignore examples, questions and quoted revisions"],
  ["D80", "减少用例或新增跳过不能作为自修复学习证据", "session/learning", "skill extraction counts only the current turn and requires a matching successful recovery"],
  ["D81", "实测回归：在派发前识别只读限制与测试命令冲突", "tool/task", "verification flags conflicting static and execution requests before dispatch"],
  ["D82", "超长项目资料保留架构、近期决策、记忆和当前计划", "context/project-context", "long project notes preserve architecture, recent decisions, memory and the active plan"],
  ["D83", "实测回归：读取文件后仍保留失败诊断并区分修复后的复测", "session/tool-recovery", "inspection after a failed test keeps the diagnostic until a repair"],
  ["D84", "实测回归：区分 TypeScript 测试运行结果与类型正确性", "session/verify-gate", "TypeScript test delivery checks fixtures without granting permission to run a compiler"],
  ["D85", "试点检查器不允许排除类型错误的测试", "delivery-pilot", "pilot type review catches widened tuple fixtures even if the project excludes its tests"],
  ["D86", "试点检查器独立验证公共类型导出", "delivery-pilot", "catalog pilot verifies the public type export independently from generated tests"],
  ["D87", "独立验收只复用有效复测的证据编号", "session/verify-gate", "verifier excludes skipped failures from reusable references until an effective rerun"],
  ["D88", "实际运行 Bun 验证失败、跳过和修复三个阶段", "session/tool-recovery", "real Bun output distinguishes a skipped failure from a repaired case"],
  ["D89", "账本公共接口与命令行进程分别验收", "delivery-pilot", "ledger pilot exercises the public API and the real CLI error channel"],
  ["D90", "写入后提示类型风险且排除同名局部变量", "tool/type-hints", "TypeScript hints distinguish Map and Bun pipes from shadowed bindings and comments"],
  ["D91", "错误工具参数不污染后续模型请求", "session/message-v2", "malformed tool arguments cannot poison subsequent provider requests"],
  ["D92", "长计划恢复当前工作和末尾集成验收，停滞时展示后续待办", "session/todo-reminder", "long plans retain active criteria and later integration checks within a bounded preview"],
  ["D93", "要求拒绝纯空白时，不接受只检查长度或金额溢出的证据", "session/verify-gate", "explicit blank rejection cannot pass on an unrelated overflow check"],
  ["D94", "验收提示只定位最新判空条件，不泄露源码", "session/verify-gate", "reviewers get current blank condition locations without source disclosure"],
  ["D95", "历史中断不能覆盖后续有效验收，仍在运行的验收继续阻塞", "session/verify-gate", "interrupted reviewers keep their original place when a later review succeeds"],
  ["D96", "口语多项请求和后续补充保留验收范围", "session/verify-gate", "direct requests preserve multiple deliverables and follow-up constraints"],
  ["D97", "重新规划时区分过时待办和未关联的要求", "session/todo-reminder", "replanning distinguishes outdated tasks from missing current requirements"],
  ["D98", "有同范围复测进展时才能追加返修机会", "session/tool-recovery", "extra repair requires a fresh comparable retest with fewer failures"],
  ["D99", "自动学习需要原失败用例实际通过", "session/learning", "automatic learning needs the original named failure to pass again"],
  ["D100", "技能反馈排除跳过及缺失具名复测的假恢复", "session/learning", "only compares matching foreground tests around one skill with a current baseline"],
  ["D101", "并发复测按结束时间排序并检查期间的编辑", "session/tool-recovery", "overlapping retests use the last completion and respect intervening edits"],
  ["D102", "独立验收不能隐去失败测试或以无关用例替代", "session/verify-gate", "a report cannot omit failed tests or substitute an unrelated passing case"],
  ["D103", "复测后及时提示未修复项，不跨用户轮次或暴露命令", "session/tool-recovery", "immediate feedback flags incomplete repairs without disclosing commands or crossing turns"],
  ["D104", "创建或续用隔离工作区失败时禁止退回共享目录", "tool/task", "requested isolation never silently dispatches into a shared directory"],
  ["D105", "分叉与续用子任务在同一独立 Git 工作区写入", "tool/task", "isolated forks and resumes use the child worktree for relative writes"],
  ["D106", "集成重试保留未提交改动和其他目录", "team/integration", "integration retries preserve pending edits and unrelated directories"],
  ["D107", "拒绝合并验收后移动的分支", "team/integration", "a moved integration branch cannot substitute a different commit after review"],
  ["D108", "团队验收缺一项也不能宣布全部完成", "team/verification-pure", "one unresolved requirement prevents completion even with nine passes"],
  ["D109", "返工后记录最新集成提交并重新验收", "team/orchestrator", "a failed merged verification sends exactly the responsible team back once"],
  ["D110", "跨目录子任务验收必须引用交付目录证据", "session/verify-gate", "separate worker evidence must cite the destination workspace"],
  ["D111", "集成验收过程中工作区改变必须阻止交付", "team/orchestrator", "a workspace changed during merged review invalidates the integration"],
  ["D112", "首次自主验收保留缺测并排除人工返修", "delivery-trial", "planned autonomous first pass keeps missing runs and excludes assisted recovery"],
  ["D113", "Codex 对照每轮只接受 GPT-6 Luna", "delivery-trial", "Codex comparisons require Luna even on repeat attempts"],
  ["D114", "受限终端只展示可公开且明确允许的测试命令", "session/shell-guidance", "shell choices respect overrides and never narrow open permissions"],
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
  file: /\bfile="([^"]+)"/.exec(entry[1])?.[1]?.replaceAll("\\", "/"),
  name: /\bname="([^"]+)"/.exec(entry[1])?.[1],
  passed: !/<(?:failure|error|skipped)\b/.test(entry[2] ?? ""),
}))
const results = cases.map(([id, task, suite, check]) => {
  const found = tests.filter((t) => t.file === "test/" + suite + ".test.ts" && t.name === check)
  return { id, task, suite, check, status: found.length !== 1 ? "unverified" : found[0].passed ? "pass" : "not_passed" }
})
const passed = results.filter((result) => result.status === "pass").length
const ok = exit === 0 && passed === cases.length
const output = {
  ok,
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
console.log("Delivery regression", ok ? "PASS" : "FAILED", passed, "/", cases.length, "mapped cases, suite exit", exit, destination)
if (!ok) process.exitCode = 1
