import { describe, expect, test } from "bun:test"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"
import { duplicateReview, goalCriteria, rejectsBlank, requestContract, requestCriteria, screenshotReview } from "../../src/session/goal-criteria"
import { refinesTaskScope } from "../../src/workflow/guard"

test("direct requests preserve multiple deliverables and follow-up constraints", () => {
  const first = "帮我新增订单导出，同时保留筛选条件，运行 bun test。"
  const initial = requestCriteria("r", first)
  expect(initial.map((item) => item.text)).toEqual(["帮我新增订单导出", "保留筛选条件", "运行 bun test"])
  const revised = requestContract("v2", [first, "第2项改为保留排序条件", "另外还要支持空列表", "继续"])
  expect(revised.criteria.map((item) => item.text)).toEqual([
    "帮我新增订单导出", "保留排序条件", "运行 bun test", "另外还要支持空列表",
  ])
  expect(revised.criteria[0].id).not.toBe(initial[0].id)
  expect(requestCriteria("r", "Add export and keep filters, then run tests").map((item) => item.text))
    .toEqual(["Add export", "keep filters", "run tests"])
  for (const text of [
    "帮我新增订单导出，同时保留筛选条件吗？", "新增示例：修改账户，删除订单", "请修改标题，或者删除按钮",
    "请修改导出，不要创建并删除文件", "> 新增订单，删除购物车", "修改说明为“新增订单，删除购物车”",
    "Add export if possible and run tests", "修复合并更新逻辑", "修复 `add and remove`",
  ]) expect(requestCriteria("r", text)).toEqual([])
})

test("numbered changes retain other deliverables and retire outdated verification targets", () => {
  const initial = "请完成以下功能：\n1. 导出订单\n2. 请截图验收 390x844\n3. 运行 bun test"
  const change = "请把第2项改为请截图验收 1280x900"
  const turns = [initial, change, "第3项改为运行 npm test", "补充要求：检查空订单", "继续"]
  expect(refinesTaskScope(change)).toBe(true)
  const current = requestContract("r3", turns)
  expect(current.criteria.map((item) => item.text)).toEqual(["导出订单", "请截图验收 1280x900", "运行 npm test", "检查空订单"])
  expect(current.screenshot?.viewports).toEqual(["1280x900"])
  expect(current.criteria[0].id).not.toBe(requestCriteria("r1", initial)[0].id)
  expect(requestContract("r3", turns.slice(0, -1))).toEqual(current)
  const reduced = requestContract("r4", [...turns, "取消第2项验收要求"])
  expect(reduced.screenshot).toBeUndefined()
  expect(reduced.criteria.map((item) => item.text)).toEqual(["导出订单", "运行 npm test", "检查空订单"])
  expect(requestContract("r5", [initial, "第5项改为另一个目标"]).unresolved).toEqual([5])
  expect(requestContract("r5", [initial, "第5项改为请截图验收 1280x900"]).screenshot?.viewports).toEqual(["390x844"])
})

test("batch revisions use the original positions and retire cancelled screenshot and command checks", () => {
  const initial = "验收标准：\n1. 请截图验收 390x844\n2. 导出\n3. 运行 bun test\n4. 保留排序"
  for (const change of [
    "取消第1项要求；第3项改为运行 npm test，第2项改为搜索",
    "第2项改为搜索\r\n取消第1项要求\r\n第3项改为运行 npm test",
    "Remove requirement 1; replace criterion 3 with 运行 npm test; change requirement 2 to 搜索",
  ]) {
    expect(refinesTaskScope(change)).toBe(true)
    const result = requestContract("v2", [initial, change, "继续"])
    expect(result.criteria.map((item) => item.text)).toEqual(["搜索", "运行 npm test", "保留排序"])
    expect(result.screenshot).toBeUndefined()
    expect(result.unresolved).toEqual([])
    expect(requestContract("v3", [initial, change, "第2项改为运行 bun test"]).criteria[1].text).toBe("运行 bun test")
  }
})

test("independent invalid amendments survive unrelated edits and conflicting replacements", () => {
  const turns = ["验收标准：\n1. 登录\n2. 注册", "第8项改为搜索；第9项改为导出", "第1项改为登出"]
  expect(requestContract("a", turns).unresolved).toEqual([8, 9])
  expect(requestContract("b", [...turns, "第2项改为搜索"]).unresolved).toEqual([9])
  const conflict = requestContract("c", [turns[0], "第1项改为导出；第1项改为导入"])
  expect(conflict.unresolved).toEqual([1])
  expect(conflict.criteria[0].text).toBe("登录")
  const removals = [turns[0], "取消第9项要求", "取消第1项要求"]
  expect(requestContract("d", removals).unresolved).toEqual([9])
  for (const withdrawal of ["撤回第9项待确认修改", "Withdraw pending change to criterion 9"]) {
    expect(refinesTaskScope(withdrawal)).toBe(true)
    const resolved = requestContract("e", [...removals, withdrawal])
    expect(resolved.unresolved).toEqual([])
    expect(resolved.criteria.map((item) => item.text)).toEqual(["注册"])
  }
  for (const text of ["第1项改为搜索\n> 取消第2项要求", "第1项改为登录；第2项改为注册吗？", "示例：第1项改为登录；取消第2项要求"])
    expect(refinesTaskScope(text)).toBe(false)
})

test("delivery lists ignore examples, questions and quoted revisions", () => {
  const original = "Please implement the following features:\n- Login\n- Logout"
  const turns = [original, "> Remove requirement 2", "~~~\n第1项改为退款\n~~~", "第2项改为导出吗？"]
  for (const turn of turns.slice(1)) expect(refinesTaskScope(turn)).toBe(false)
  expect(requestContract("r", turns).criteria.map((item) => item.text)).toEqual(["Login", "Logout"])
  expect(requestContract("r", [original, "Replace requirement 2 with Sign out"]).criteria[1].text).toBe("Sign out")
  expect(requestCriteria("r", "示例：请实现以下功能：\n- 退款\n验收要求：是否支持退款？")).toEqual([])
})

test("screenshot review ignores negation and quoted examples", () => {
  for (const text of ["请截图验收", "更新布局，附上截图", "Verify with a screenshot"]) expect(screenshotReview(text)).toBeDefined()
  for (const text of ["无需截图验证", "不用提供截图", "Do not take a screenshot", "> 请截图", "~~~\n截图验收\n~~~", "实现截图功能"]) {
    expect(screenshotReview(text)).toBeUndefined()
  }
})

test("only explicitly listed acceptance criteria bind a normal request", () => {
  const text = [
    "Steps:", "- investigate", "> Acceptance criteria:", "> - example",
    "```md", "验收条件：", "- ignore this", "```",
    "## 验收标准：", "1. 登录成功", "2、过期时拒绝",
    "Notes:", "- unrelated", "**Acceptance criteria:**", "- [ ] Check logout",
  ].join("\r\n")
  const criteria = requestCriteria("r1", text)
  expect(criteria.map((item) => item.text)).toEqual(["登录成功", "过期时拒绝", "Check logout"])
  expect(requestCriteria("r1", text)).toEqual(criteria)
  expect(requestCriteria("r2", text)[0].id).not.toBe(criteria[0].id)
  expect(requestCriteria("r1", "This is an example of acceptance criteria:\n- do not bind")).toEqual([])
})
import {
  collectEdits,
  deliveryTarget,
  evidenceRef,
  currentEvidenceRefs,
  reviewTemplate,
  reviewLocations,
  reviewEvidence,
  evaluateVerificationGate,
  judgeCriterionIssues,
  isNonTrivial,
  parseVerificationReport,
  verifyRecordedChecks,
  observeVerification,
  skipRequested,
  type EditRecord,
} from "../../src/session/verify-gate"

const REPORT = (verdict: string) =>
  [
    "### Check: login returns a session cookie",
    "- **Command run:** `bun test auth`",
    "- **Output observed:** `3 pass, 0 fail`",
    "- **Result:** PASS",
    "",
    "### Check: expired token is rejected",
    "- **Command run:** `bun test auth:expired`",
    "- **Output observed:** `401 Unauthorized`",
    "- **Result:** PASS",
    "",
    "### Adversarial probe: replay the cookie after logout",
    "- **Command run:** `bun test auth:replay`",
    "- **Output observed:** `rejected after logout`",
    "- **Result:** PASS",
    "",
    `VERDICT: ${verdict}`,
  ].join("\n")

describe("parseVerificationReport", () => {
  for (const result of ["PARTIAL", "FAIL", "", "PASS\n- **Result:** FAIL\n- **Result:** PASS"]) {
    test("rejects inconsistent checks and probes: " + result, () => {
      const lines = REPORT("PASS").split("\n")
      for (const [i, line] of lines.entries()) {
        if (!line.startsWith("- **Result:")) continue
        const changed = lines.with(i, result ? "- **Result:** " + result : "")
        expect(parseVerificationReport(changed.join("\n")).verdict).toBe("UNVERIFIED")
      }
    })
  }

  test("rejects conflicting final verdicts", () => {
    expect(parseVerificationReport(REPORT("FAIL") + "\nVERDICT: PASS").verdict).toBe("UNVERIFIED")
  })
  test("accepts a fully evidenced PASS with a probe", () => {
    const report = parseVerificationReport(REPORT("PASS"))
    expect(report.verdict).toBe("PASS")
    expect(report.checks).toHaveLength(3)
    expect(report.adversarialProbes).toBe(1)
    expect(report.violations).toEqual([])
  })

  test("parses multi-line fenced evidence", () => {
    const report = parseVerificationReport(
      [
        "### Check: build succeeds",
        "- **Command run:**",
        "  ```",
        "  bun run build",
        "  ```",
        "- **Output observed:**",
        "  ```",
        "  built in 1.2s",
        "  ```",
        "- **Result:** PASS",
        "",
        "### Adversarial probe: malformed input",
        "- **Command run:** `printf '{{' | bun run parse`",
        "- **Output observed:** `exit 1, no crash`",
        "- **Result:** PASS",
        "VERDICT: PASS",
      ].join("\n"),
    )
    expect(report.verdict).toBe("PASS")
    expect(report.checks[0]?.commandRun).toBe("bun run build")
    expect(report.checks[0]?.outputObserved).toBe("built in 1.2s")
  })

  test("rejects PASS without observed output", () => {
    const report = parseVerificationReport(
      [
        "### Check: it works",
        "- **Command run:** `bun test`",
        "- **Result:** PASS",
        "",
        "### Adversarial probe: try to break it",
        "- **Command run:** `bun test bad`",
        "- **Output observed:** `ok`",
        "- **Result:** PASS",
        "VERDICT: PASS",
      ].join("\n"),
    )
    expect(report.verdict).toBe("UNVERIFIED")
    expect(report.violations.join("\n")).toContain("it works")
  })

  test("rejects PASS with no independent check or probe", () => {
    const report = parseVerificationReport("Everything looks good.\n\nVERDICT: PASS")
    expect(report.verdict).toBe("UNVERIFIED")
    expect(report.violations).toContain("PASS without any `### Check:` entry")
    expect(report.violations).toContain("PASS without an adversarial probe")
  })

  test("rejects a missing verdict line", () => {
    const report = parseVerificationReport(
      "### Check: it works\n- **Command run:** `bun test`\n- **Output observed:** `ok`",
    )
    expect(report.verdict).toBe("UNVERIFIED")
    expect(report.violations[0]).toContain("VERDICT")
  })

  test("accepts translated field labels but requires the English VERDICT line", () => {
    const report = parseVerificationReport(
      [
        "### 检查: 登录返回 cookie",
        "- **执行的命令:** `bun test auth`",
        "- **观察到的输出:** `3 pass`",
        "- **结果:** PASS",
        "### 对抗性验证: 退出后重放 cookie",
        "- **执行的命令:** `bun test auth:replay`",
        "- **观察到的输出:** `rejected`",
        "- **结果:** PASS",
        "VERDICT: PASS",
      ].join("\n"),
    )
    expect(report.verdict).toBe("PASS")
    expect(report.adversarialProbes).toBe(1)
  })

  test("keeps FAIL and PARTIAL as declared", () => {
    expect(parseVerificationReport("VERDICT: FAIL").verdict).toBe("FAIL")
    expect(parseVerificationReport("VERDICT: PARTIAL").verdict).toBe("PARTIAL")
  })
})

type MsgPart = Parameters<typeof collectEdits>[0][number]["parts"][number]

const msg = (parts: MsgPart[], role = "assistant") => ({ info: { role }, parts })

describe("verification evidence", () => {
  const recorded = parseVerificationReport(REPORT("PASS")).checks.map((item) => ({
    type: "tool",
    tool: "bash",
    state: {
      input: { command: item.commandRun },
      status: "completed",
      output: item.outputObserved,
      time: { start: 11, end: 12 },
      metadata: { exit: 0 },
    },
  }))
  const image = { mime: "image/png", url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=" }

  test("verification report correction can reuse tools but not discard failures or stale evidence", () => {
    const reply = (text: string) => ({
      info: { role: "assistant", time: { created: 13, completed: 14 }, finish: "stop" },
      parts: [{ type: "text", text }],
    })
    const check = (prior: string, since = 10) =>
      observeVerification([msg(recorded), reply(prior), reply(REPORT("PASS"))], false, since).verdict
    expect(check("VERDICT: PASS")).toBe("PASS")
    expect(check("VERDICT: PASS", 13)).toBe("UNVERIFIED")
    expect(check("### Check: login\nResult: FAIL\nVERDICT: PASS")).toBe("FAIL")
    expect(check("VERDICT: PARTIAL")).not.toBe("PASS")
  })

  test("compact corrections bind current criteria and cannot erase a failed review", () => {
    const criteria = ["login", "logout"].map((text, i) => ({ id: `C${i + 1}-0123456789ab`, text }))
    const run = { ...recorded[0], state: { ...recorded[0].state, output: "login passed\nlogout passed\nexpired token rejected" } }
    const ref = evidenceRef(run)!
    const submission = [
      "EVIDENCE", `${criteria[0].id} ${ref} L1`, `${criteria[1].id} ${ref} L2`,
      `PROBE ${ref} L3 expired token`, "VERDICT: PASS",
    ].join("\n")
    const reply = (text: string) => ({
      info: { role: "assistant", time: { created: 13, completed: 14 }, finish: "stop" },
      parts: [{ type: "text", text }],
    })
    const review = (text: string, prior = "VERDICT: PASS", since = 10) =>
      observeVerification([msg([run]), reply(prior), reply(text)], false, since, 0, criteria).verdict
    expect(review(submission)).toBe("PASS")
    expect(review(submission.replace("VERDICT", "\nVERDICT"))).toBe("PASS")
    expect(review("Checked both paths.\n" + submission)).toBe("PASS")
    expect(review(submission.slice("EVIDENCE\n".length))).toBe("PASS")
    expect(review("### Check: failed\nResult: FAIL\n" + submission)).not.toBe("PASS")
    expect(review(submission, "VERDICT: FAIL")).not.toBe("PASS")
    expect(review(submission, "### Check: error\nResult: FAIL\nVERDICT: PASS")).not.toBe("PASS")
    expect(review(submission, "VERDICT: PARTIAL")).not.toBe("PASS")
    expect(review(submission, "", 13)).toBe("UNVERIFIED")
    for (const bad of [
      submission.replace("C1-", "C2-"), submission.replace("0123456789ab", "0123456789ac"),
      submission.replace("L2", "L1"), submission.replace("L3", "L2"), submission.replace("L1", "L9"),
      submission.replace("L1", "L1 passed"), submission.replace(ref, "REF-000000000000"),
      submission.replace("PROBE", "OTHER"), submission.replace("PROBE", "extra\nPROBE"),
      submission.replace("expired token", ref + " L2 expired token"),
    ]) expect(review(bad)).toBe("UNVERIFIED")
  })

  test("a report cannot omit failed tests or substitute an unrelated passing case", () => {
    const run = (output: string, start: number, exit: number, cwd = "team-private") => ({
      ...recorded[0], state: { ...recorded[0].state, input: { command: "bun test sensitive.test.ts", cwd },
        output, time: { start, end: start + 1 }, metadata: { exit } },
    })
    const failed = run("(fail) private refund\n0 pass\n1 fail", 13, 1)
    const replaced = run("(pass) other\n1 pass\n0 fail", 16, 0)
    const verify = (...parts: MsgPart[]) => verifyRecordedChecks(REPORT("PASS"), [msg([...recorded, ...parts])], 10)
    for (const report of [verify(failed), verify(replaced, failed),
      verify(failed, run("(pass) private refund\n1 pass\n0 fail", 16, 0, "other"))]) {
      expect(report.verdict).toBe("UNVERIFIED")
      expect(report.violations.join(" ")).toContain("Unresolved test failures")
      expect(report.violations.join(" ")).not.toMatch(/private|sensitive/)
    }
    expect(verify(failed, replaced, run("(pass) private refund\n1 pass\n0 fail", 19, 0)).verdict).toBe("PASS")
    expect(verify(run("command unavailable", 13, 1)).verdict).toBe("PASS")
    expect(verify(run("1 fail\n0 pass", 2, 1)).verdict).toBe("PASS")
  })

  test("verifier excludes skipped failures from reusable references until an effective rerun", () => {
    const check = (output: string, start: number) => ({ ...recorded[0], state: {
      ...recorded[0].state, input: { command: "bun test" }, output, time: { start, end: start + 1 },
    } })
    const failed = check("(fail) refund [2.01ms]\n2 pass\n1 fail", 11)
    const skipped = check("(skip) refund\n3 pass\n1 skip\n0 fail", 15)
    const passed = check("(pass) refund\n4 pass\n0 fail", 19)
    const log = { ...passed, state: { ...passed.state, input: { command: "cat old.log" } } }
    expect(reviewLocations([msg([log])])).toEqual([])
    for (const order of [[skipped, failed], [failed, skipped]]) {
      expect(currentEvidenceRefs([msg(order)]).size).toBe(0)
      expect(reviewLocations([msg(order)])).toEqual([])
      expect(reviewLocations([msg([...order, passed])])).toEqual([evidenceRef(passed) + " 测试通过数所在行 L2"])
    }
  })
  test("separate worker evidence must cite the destination workspace", () => {
    const root = path.resolve("project")
    const edits = [{ path: "src/title.ts", at: 10, tool: "write" }]
    const target = deliveryTarget(root, edits, "不要合并重复数据")
    expect(target?.files.has(path.join("src", "title.ts"))).toBe(true)
    expect(deliveryTarget(root, edits, "只在独立工作区交付，不要合并")).toBeUndefined()
    const scope = requestContract("v2", ["验收标准：\n1. 只在独立工作区交付\n2. 更新标题", "第一点改为在目标项目验收"])
    expect(deliveryTarget(root, edits, scope.activeText)?.files).toEqual(target?.files)
    const criteria = goalCriteria({ id: "target", title: "deliver", successCriteria: ["Update the title"] })
    const check = (filePath: string, workdir?: string, command = "bun test") => {
      const read = { type: "tool", tool: "read", state: {
        input: { filePath }, status: "completed", time: { start: 11, end: 12 },
        output: '1: export const title = "new"\n2: test("edge case", check)',
      } }
      const run = { ...recorded[0], state: {
        ...recorded[0].state, input: { command, workdir: workdir ?? root }, output: "(pass) updated title\n1 pass\n0 fail",
      } }
      return verifyRecordedChecks([
        "EVIDENCE", criteria[0].id + " " + evidenceRef(workdir ? run : read) + " L1",
        "PROBE " + evidenceRef(read) + " L2 edge case", "VERDICT: PASS",
      ].join("\n"), [{ info: { role: "assistant", path: { cwd: root } }, parts: [read, run] }], 10, criteria, undefined, target).verdict
    }
    expect(check("src/title.ts")).toBe("PASS")
    expect(check("other.ts", root)).toBe("PASS")
    expect(check("other.ts", "src")).toBe("PASS")
    expect(check("other.ts")).toBe("UNVERIFIED")
    expect(check("../project-worker/src/title.ts")).toBe("UNVERIFIED")
    expect(check("other.ts", "../project-worker")).toBe("UNVERIFIED")
    expect(check("other.ts", "worker")).toBe("UNVERIFIED")
    expect(check("other.ts", root, "bun test ../project-worker/title.test.ts")).toBe("UNVERIFIED")
  })
  test("CLI review challenges a cited checkout-bound test without blocking unrelated criteria", () => {
    const check = (text: string, launchLine?: number) => {
      const criteria = goalCriteria({ id: "r", title: "tool", successCriteria: [text] })
      const read = { type: "tool", tool: "read", state: {
        metadata: { launchLine },
        input: { filePath: "tool.test.ts" }, status: "completed", time: { start: 11, end: 12 },
        output: '1: const child = Bun.spawn(args)\n2: test("exits on invalid input", check)',
      } }
      return verifyRecordedChecks([
        "EVIDENCE", criteria[0].id + " " + evidenceRef(read) + " L1",
        "PROBE " + evidenceRef(read) + " L2 boundary", "VERDICT: PASS",
      ].join("\n"), [msg([read])], 10, criteria).verdict
    }
    expect(check("CLI 入口测试", 3)).toBe("UNVERIFIED")
    expect(check("CLI 入口测试")).toBe("PASS")
    expect(check("校验简单输入", 3)).toBe("PASS")
    expect(duplicateReview("保留首次命中，按 ID 去重")).toContain("都满足")
    expect(duplicateReview("do not deduplicate")).toBeUndefined()
    expect(duplicateReview("原样保留，不要去重")).toBeUndefined()
  })
  test("explicit blank rejection cannot pass on an unrelated overflow check", () => {
    const rule = "账号非字符串或空白、金额非整数、任何中间余额溢出均抛 RangeError。有效字符串原样保留。"
    for (const text of [rule, "不允许空白字符串", "reject whitespace-only input"]) expect(rejectsBlank(text)).toBe(true)
    for (const text of ["允许空白字符串", "保留空白", "do not reject blank strings", "空白处报表"]) expect(rejectsBlank(text)).toBe(false)
    const criteria = goalCriteria({ id: "r", title: "input", successCriteria: [rule, "执行 bun test 并报告结果"] })
    const run = { ...recorded[0], state: { ...recorded[0].state, input: { command: "bun test" }, output: "10 pass\n0 fail" } }
    const check = (line: string, typeErrors: number[] = []) => {
      const read = { type: "tool", tool: "read", state: {
        metadata: { typeErrors },
        input: { filePath: "validation.ts" }, status: "completed", time: { start: 11, end: 12 },
        output: "1: " + line + '\n2: test("throws on overflow", check)',
      } }
      return verifyRecordedChecks([
        "EVIDENCE", criteria[0].id + " " + evidenceRef(read) + " L1",
        criteria[1].id + " " + evidenceRef(run) + " L1",
        "PROBE " + evidenceRef(read) + " L2 overflow", "VERDICT: PASS",
      ].join("\n"), [msg([read, run])], 10, criteria).verdict
    }
    expect(check('if (value.length === 0) throw new RangeError()')).toBe("UNVERIFIED")
    expect(check('// if (!value.trim()) throw new RangeError()')).toBe("UNVERIFIED")
    expect(check('return value.trim()')).toBe("UNVERIFIED")
    expect(check('expect(value.trim().length).toBe(0)')).toBe("UNVERIFIED")
    expect(check('expect(() => parse("  ")).not.toThrow()')).toBe("UNVERIFIED")
    expect(check('if (!value.trim()) throw new RangeError()')).toBe("PASS")
    expect(check('const blank = value.trim() === ""')).toBe("PASS")
    expect(check('value.trim().length === 0')).toBe("PASS")
    expect(check('if (!value.trim()) throw new RangeError()', [2300])).toBe("UNVERIFIED")
    expect(check('expect(() => parse("  ")).toThrow(RangeError)')).toBe("PASS")
  })
  test("reviewers get current blank condition locations without source disclosure", () => {
    const read = { type: "tool", tool: "read", state: {
      input: { filePath: "private.ts" }, status: "completed", time: { start: 11, end: 12 },
      output: '17: return value.trim()\n18: if (!secret.trim()) throw new RangeError()\n19: // if (!value.trim())',
    } }
    expect(reviewLocations([msg([read])])).toEqual([evidenceRef(read) + " 待核对的空白判定行 L2"])
    const newer = { ...read, state: { ...read.state, output: "17: return value", time: { start: 13, end: 14 } } }
    expect(reviewLocations([msg([read, newer])])).toEqual([])
  })
  test("Bun probes need a specific test and repair hints expose only current locations", () => {
    const criteria = goalCriteria({ id: "r", title: "ranges", successCriteria: ["执行 bun test"] })
    const read = { type: "tool", tool: "read", state: {
      input: { filePath: "private.ts" }, status: "completed", time: { start: 11, end: 12 },
      output: '1: return sorted\n2: test("private name", () => {\n3: expect(merge([])).toEqual([])',
    } }
    const run = { ...recorded[0], state: { ...recorded[0].state, input: { command: "bun test" }, output: "7 pass\n0 fail" } }
    const history = [msg([read, run])]
    const verify = (line: number) => verifyRecordedChecks([
      "EVIDENCE", `${criteria[0].id} ${evidenceRef(run)} L1`,
      `PROBE ${evidenceRef(read)} L${line} empty input`, "VERDICT: PASS",
    ].join("\n"), history, 10, criteria).verdict
    expect(verify(1)).toBe("UNVERIFIED")
    expect(verify(2)).toBe("PASS")
    expect(verify(3)).toBe("PASS")
    expect(reviewLocations(history)).toEqual([
      evidenceRef(run) + " 测试通过数所在行 L1", evidenceRef(read) + " 测试名称所在行 L2",
    ])
    const newer = { ...read, state: { ...read.state, status: "error", time: { start: 13, end: 14 } } }
    expect(reviewLocations([msg([read, newer])])).toEqual([])
  })

  test("suite totals cannot substitute for behavior or adversarial evidence", () => {
    const criteria = goalCriteria({ id: "r", title: "ranges", successCriteria: ["保留输入", "执行 bun test"] })
    const run = { ...recorded[0], state: { ...recorded[0].state, input: { command: "bun test" },
      output: "8 pass\n0 fail\n27 expect() calls\nRan 8 tests across 1 file. [27.00ms]\n(pass) keeps original\n(pass) rejects NaN" } }
    const ref = evidenceRef(run)
    const verify = (feature: number, probe: number) => verifyRecordedChecks([
      "EVIDENCE", `${criteria[0].id} ${ref} L${feature}`, `${criteria[1].id} ${ref} L4`,
      `PROBE ${ref} L${probe} invalid endpoint`, "VERDICT: PASS",
    ].join("\n"), [msg([run])], 10, criteria).verdict
    expect(verify(5, 6)).toBe("PASS")
    expect(verify(1, 3)).toBe("UNVERIFIED")
    expect(verify(2, 6)).toBe("UNVERIFIED")
    expect(verify(5, 3)).toBe("UNVERIFIED")
  })

  test("one revised criterion needs every named command with its current arguments", () => {
    const commands = ["bun test a.test.ts b.test.ts", 'bun test -t "skip, retry and recover"']
    const runs = commands.map((command) => ({ ...recorded[0], state: {
      ...recorded[0].state, input: { command }, output: "3 pass\n0 fail\n(pass) rejects invalid input",
    } }))
    for (const change of [
      "第1项改为运行 " + commands[0] + "，运行 `" + commands[1] + "`",
      "Replace requirement 1 with Run " + commands.join(" and "),
    ]) {
      const criteria = requestContract("new", ["验收标准：\n1. 运行 npm test", change]).criteria
      const id = criteria[0].id
      expect(reviewTemplate(criteria).split("\n").filter((line) => line.startsWith(id))).toHaveLength(2)
      const verify = (parts: typeof runs) => verifyRecordedChecks([
        "EVIDENCE", ...parts.map((part) => id + " " + evidenceRef(part) + " L1"),
        "PROBE " + evidenceRef(parts[0]) + " L3 rejects invalid input", "VERDICT: PASS",
      ].join("\n"), [msg(parts)], 10, criteria).verdict
      expect(verify(runs)).toBe("PASS")
      expect(verify([runs[0]])).toBe("UNVERIFIED")
      expect(verify([runs[0], runs[0]])).toBe("UNVERIFIED")
      for (const command of ["bun test a.test.ts", "npm test", "bun test -t other", 'bun test -t "skip,  retry and recover"']) {
        expect(verify([runs[0], { ...runs[1], state: { ...runs[1].state, input: { command } } }])).toBe("UNVERIFIED")
      }
    }
    for (const text of ["Run bun test and do not run npm test", "运行 bun test 和 bun test", "不要运行 npm test，运行 bun test"]) {
      expect(reviewTemplate([{ id: "C1", text }]).split("\n")).toHaveLength(4)
    }
  })

  test("real identical Bun commands must pass in each requested package", async () => {
    await using dir = await tmpdir()
    const runs = await Promise.all(["packages/app", "packages/core", "other/core"].map(async (workdir) => {
      const cwd = path.join(dir.path, workdir)
      await Bun.write(path.join(cwd, "entry.test.ts"), [
        'import { test, expect } from "bun:test"',
        'test("rejects empty input", () => expect(() => JSON.parse("")).toThrow())',
      ].join("\n"))
      const start = Date.now()
      const child = Bun.spawn([process.execPath, "test"], { cwd, stdout: "pipe", stderr: "pipe" })
      const [stdout, stderr, exit] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ])
      expect(exit).toBe(0)
      return { type: "tool", tool: "bash", state: {
        status: "completed", input: { command: "bun test", workdir: cwd }, output: stdout + stderr,
        metadata: { exit }, time: { start, end: Date.now() },
      } }
    }))
    const cite = (i: number, needle: string) => evidenceRef(runs[i]) + " L" +
      (runs[i].state.output.split("\n").findIndex((line) => line.includes(needle)) + 1)
    for (const text of [
      "在 packages/app 运行 bun test，并在 `packages/core` 下运行 `bun test`",
      "Run `bun test` in packages/app and run bun test in packages/core.",
      "In packages/app run bun test and in packages/core run bun test",
    ]) {
      const criteria = requestContract("v1", ["验收标准：\n1. " + text]).criteria
      const id = criteria[0].id
      const history = [{ info: { role: "assistant", path: { cwd: dir.path } }, parts: runs }]
      const hints = reviewEvidence(history, criteria).locations
      expect(hints.find((line) => line.startsWith(evidenceRef(runs[1])!))).toContain(id + " 第2条测试命令")
      expect(hints.find((line) => line.startsWith(evidenceRef(runs[2])!))).not.toContain(id)
      expect(hints.join(" ")).not.toContain(dir.path)
      expect(reviewTemplate(criteria).split("\n").filter((line) => line.startsWith(id))).toHaveLength(2)
      const verify = (i: number) => verifyRecordedChecks([
        "EVIDENCE", id + " " + cite(0, "1 pass"), id + " " + cite(i, "1 pass"),
        "PROBE " + cite(0, "rejects empty input") + " rejects empty input", "VERDICT: PASS",
      ].join("\n"), history, 0, criteria).verdict
      expect(verify(1)).toBe("PASS")
      expect(verify(0)).toBe("UNVERIFIED")
      expect(verify(2)).toBe("UNVERIFIED")
    }
  }, 30_000)

  test("real independent Bun commands cannot substitute one suite for another after revision", async () => {
    await using dir = await tmpdir()
    const criteria = requestContract("v2", [
      "验收标准：\n1. 运行 bun test legacy.test.ts",
      "第1项改为运行 `bun test catalog.test.ts` 和 `bun test ledger.test.ts`",
    ]).criteria
    const runs = await Promise.all(["catalog", "ledger", "legacy"].map(async (name) => {
      const file = name + ".test.ts"
      await Bun.write(path.join(dir.path, file), [
        'import { test, expect } from "bun:test"',
        'test("rejects empty input", () => expect(() => JSON.parse("")).toThrow())',
      ].join("\n"))
      const start = Date.now()
      const child = Bun.spawn([process.execPath, "test", file], { cwd: dir.path, stdout: "pipe", stderr: "pipe" })
      const [stdout, stderr, exit] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ])
      expect(exit).toBe(0)
      const output = stdout + stderr
      const state = { status: "completed", input: { command: "bun test " + file, workdir: dir.path },
        output, metadata: { exit }, time: { start, end: Date.now() } }
      return { type: "tool", tool: "bash", state }
    }))
    const line = (index: number, match: string) => evidenceRef(runs[index]) + " L" +
      (runs[index].state.output.split("\n").findIndex((value) => value.includes(match)) + 1)
    const verify = (index: number) => verifyRecordedChecks([
      "EVIDENCE", criteria[0].id + " " + line(0, "1 pass"), criteria[0].id + " " + line(index, "1 pass"),
      "PROBE " + line(0, "rejects empty input") + " rejects empty input", "VERDICT: PASS",
    ].join("\n"), [msg(runs)], 0, criteria).verdict
    expect(verify(1)).toBe("PASS")
    expect(verify(2)).toBe("UNVERIFIED")
  }, 30_000)

  test("verified totals survive a truncated tail without replacing a behavioral probe", () => {
    const criteria = [{ id: "C1", text: "运行 bun test" }]
    const check = (tool: string, ok: boolean, probe = 4) => {
      const run = { type: "tool", tool, state: {
        status: "completed", input: { command: "bun test" }, time: { start: 11, end: 12 },
        metadata: { command: "bun test", ok, passed: 9, exit: 0 },
        output: "command: bun test\nresult: passed (9 passed, 91ms)\n...(truncated)\n(pass) rejects blank values",
      } }
      const history = [msg([run])]
      const ref = evidenceRef(run)
      const text = [
        "EVIDENCE", "C1 " + ref + " L2", "PROBE " + ref + " L" + probe + " rejects blank values", "VERDICT: PASS",
      ].join("\n")
      return { verdict: verifyRecordedChecks(text, history, 10, criteria).verdict, hints: reviewLocations(history) }
    }
    expect(check("run_verification", true).verdict).toBe("PASS")
    expect(check("run_verification", true).hints[0]).toContain("L2")
    expect(check("run_verification", false).verdict).toBe("UNVERIFIED")
    expect(check("run_verification", true, 2).verdict).toBe("UNVERIFIED")
    expect(check("bash", true).verdict).toBe("UNVERIFIED")
  })

  test("explicit test criteria require the cited runner and a real Bun pass", () => {
    const verify = (command: string, output: string, text = "添加测试并执行 `bun test`") => {
      const run = { ...recorded[0], state: { ...recorded[0].state, input: { command }, output } }
      const report = REPORT("PASS").replace("session cookie", "session cookie\nCriterion: C1")
        .replace("bun test auth", command).replace("3 pass, 0 fail", output.split("\n")[0])
      return verifyRecordedChecks(report, [msg([run, ...recorded.slice(1)])], 10, [{ id: "C1", text }]).verdict
    }
    expect(verify("bun test", "3 pass\n0 fail")).toBe("PASS")
    expect(verify("bun test other.test.ts", "3 pass\n0 fail")).toBe("UNVERIFIED")
    expect(verify("bun test -t subset", "3 pass\n0 fail", "执行 bun test")).toBe("UNVERIFIED")
    for (const request of ["执行 bun test 并报告结果", "运行命令：bun test 然后汇总", "Run the command bun test and report results"]) {
      expect(verify("bun test other.test.ts", "3 pass\n0 fail", request)).toBe("UNVERIFIED")
      expect(verify("bun test", "3 pass\n0 fail", request)).toBe("PASS")
    }
    expect(verify("bun run test:unit", "3 pass\n0 fail", "执行 `bun run test:unit`")).toBe("PASS")
    expect(verify("bun test other.test.ts", "3 pass\n0 fail", "运行 bun test auth.test.ts")).toBe("UNVERIFIED")
    expect(verify("bun test auth.test.ts", "3 pass\n0 fail", "运行 `bun test auth.test.ts`")).toBe("PASS")
    expect(verify("bun test other.test.ts", "3 pass\n0 fail", "运行 `bun test auth.test.ts`")).toBe("UNVERIFIED")
    expect(verify("npm test", "test script loaded", "Run npm test")).toBe("UNVERIFIED")
    expect(verify("pytest", "7 passed in 0.2s", "Run pytest")).toBe("PASS")
    expect(verify("bun test", "test script loaded")).toBe("UNVERIFIED")
    expect(verify("bun test --help", "usage: bun test")).toBe("UNVERIFIED")
    expect(verify("echo bun test", "3 pass\n0 fail")).toBe("UNVERIFIED")
    expect(verify("bun test | echo success", "3 pass\n0 fail")).toBe("UNVERIFIED")
    expect(verify("npm test", "3 pass\n0 fail", "Run bun test")).toBe("UNVERIFIED")
    expect(verify("npm test", "3 pass\n0 fail", "不要运行 bun test")).toBe("PASS")
  })

  test("identical commands in different directories require a specific execution reference", () => {
    const first = recorded[0]
    const other = { ...first, state: { ...first.state, input: { ...first.state.input, workdir: "other" },
      time: { start: 14, end: 15 } } }
    const history = [msg([...recorded, other])]
    expect(verifyRecordedChecks(REPORT("PASS"), history, 10).verdict).toBe("UNVERIFIED")
    const report = REPORT("PASS").replace("bun test auth", evidenceRef(first)!).replace("3 pass, 0 fail", "L1")
    expect(verifyRecordedChecks(report, history, 10).verdict).toBe("PASS")
    expect(verifyRecordedChecks(report, [msg([{ ...first, metadata: { providerExecuted: true } }, ...recorded.slice(1)])], 10).verdict)
      .toBe("UNVERIFIED")
  })

  test("numbered evidence binds the latest successful output and rejects stale or invalid lines", () => {
    const first = recorded[0]
    const ref = evidenceRef(first)!
    const report = REPORT("PASS").replace("bun test auth", ref).replace("3 pass, 0 fail", "L1")
    const verify = (text: string, extra: MsgPart[] = []) =>
      verifyRecordedChecks(text, [msg([...recorded, ...extra])], 10).verdict
    expect(verify(report)).toBe("PASS")
    expect(verify(report.replace("L1", "L2"))).toBe("UNVERIFIED")
    expect(verify(report.replace(ref, "REF-000000000000"))).toBe("UNVERIFIED")
    const rerun = { ...first, state: { ...first.state, time: { start: 13, end: 14 } } }
    expect(verify(report, [rerun])).toBe("UNVERIFIED")
    const refs = currentEvidenceRefs([msg([...recorded, rerun])])
    expect(refs.has(ref)).toBe(false)
    expect(refs.has(evidenceRef(rerun)!)).toBe(true)
    expect(verify(report, [{ ...first, state: { ...first.state, metadata: { exit: 1 } } }])).toBe("UNVERIFIED")
    expect(verifyRecordedChecks(report, [msg(recorded)], 12).verdict).toBe("UNVERIFIED")
  })

  test("screenshot review binds explicit dimensions and overflow without binding unrelated assets", () => {
    const expected = { viewports: ["390x844", "1280x900"], noOverflow: true }
    expect(screenshotReview("图标 512x512，请在 390 × 844、1280X900 分别截图，不允许横向溢出")).toEqual(expected)
    expect(screenshotReview("Take screenshots at 390x844, 1280x900, 390x844. No horizontal scrolling.")).toEqual(expected)
    expect(screenshotReview("请截图验收：\n- 手机端 390×844\n- 桌面端 1280x900\n无横向溢出\n素材：\n- 512x512")).toEqual(expected)
    expect(screenshotReview("参考截图 1920x1080，修改标题")).toBeUndefined()
    expect(screenshotReview("Match the attached screenshot (1280x900)")).toBeUndefined()
    expect(screenshotReview("请截图验收：`390x844`，允许横向滚动")).toEqual({ viewports: ["390x844"], noOverflow: false })
    expect(screenshotReview("不要截图 1024x768。\n> 390x844 截图\n请截图验收")).toEqual({ viewports: [], noOverflow: false })
  })

  test("every viewport needs a fresh screenshot with matching measured layout", () => {
    const capture = (width: number, height: number) => ({
      type: "tool", tool: "browser_screenshot",
      state: {
        status: "completed", input: { viewport: { width, height } }, time: { start: 11, end: 12 },
        output: `viewport=${width}x${height} overflowX=0px`, attachments: [image],
        metadata: { layout: { width, height, overflowX: 0 } },
      },
    })
    const phone = capture(390, 844)
    const desktop = capture(1280, 900)
    const criteria = [{ id: "C1", text: "截图验收 390x844、1280x900，无横向溢出" }]
    const compact = (second: typeof desktop) => verifyRecordedChecks([
      "EVIDENCE", "C1 " + evidenceRef(phone) + " L1", "C1 " + evidenceRef(second) + " L1",
      "PROBE " + evidenceRef(recorded[2]) + " L1 expired token", "VERDICT: PASS",
    ].join("\n"), [msg([phone, second, recorded[2]])], 10, criteria, screenshotReview(criteria[0].text))
    expect(reviewTemplate(criteria).split("\n")).toHaveLength(5)
    expect(compact(desktop).verdict).toBe("PASS")
    expect(compact(phone).verdict).toBe("UNVERIFIED")
    expect(compact({ ...desktop, state: { ...desktop.state, attachments: [] } }).verdict).toBe("UNVERIFIED")
    const saved = { ...phone, state: { ...phone.state, output: "截图已保存：private.png\n" + phone.state.output } }
    expect(reviewLocations([msg([saved])])).toEqual([evidenceRef(saved) + " 截图 390x844 L2"])
    const report = REPORT("PASS")
      .replace("bun test auth`", "browser_screenshot " + JSON.stringify(phone.state.input) + "`")
      .replace("bun test auth:expired", "browser_screenshot " + JSON.stringify(desktop.state.input))
      .replace("3 pass, 0 fail", phone.state.output)
      .replace("401 Unauthorized", desktop.state.output)
    const verify = (part: MsgPart, rule = "截图验收 390x844、1280x900，无横向溢出") =>
      verifyRecordedChecks(report, [msg([...recorded, phone, part])], 10, [], screenshotReview(rule))
    expect(verify(desktop).verdict).toBe("PASS")
    expect(verify(phone).verdict).toBe("UNVERIFIED")
    expect(verify({ ...desktop, state: { ...desktop.state, time: { start: 9, end: 11 } } }).verdict).toBe("UNVERIFIED")
    const measured = (width: number, overflowX: number) => ({
      ...desktop, state: { ...desktop.state, metadata: { layout: { width, height: 900, overflowX } } },
    })
    expect(verify(measured(1279, 0)).violations.join()).toContain("1280x900")
    expect(verify(measured(1280, 25)).verdict).toBe("UNVERIFIED")
    expect(verify(measured(1280, 25), "截图验收 390x844、1280x900").verdict).toBe("PASS")
    expect(verify(desktop, "截图验收 390x844、1280x900、768x1024").verdict).toBe("UNVERIFIED")
  })

  test("screenshot review requires a fresh cited image from a capture tool", () => {
    const output = "viewport=390x844 overflowX=0px"
    const report = REPORT("PASS")
      .replace("bun test auth`", "browser_screenshot {}`")
      .replace("3 pass, 0 fail", output)
    const state = { status: "completed", input: {}, output, time: { start: 11, end: 12 }, attachments: [image] }
    const shot = { type: "tool", tool: "browser_screenshot", state }
    const verify = (part: MsgPart, text = report) => verifyRecordedChecks(text, [msg([...recorded, part])], 10, [], screenshotReview("请截图")).verdict
    expect(verify(shot)).toBe("PASS")
    expect(verify(shot, REPORT("PASS"))).toBe("UNVERIFIED")
    expect(verify({ ...shot, state: { ...state, attachments: [] } })).toBe("UNVERIFIED")
    expect(verify({ ...shot, state: { ...state, time: { start: 9, end: 10 } } })).toBe("UNVERIFIED")
    expect(verify({ ...shot, state: { ...state, output: "viewport=390x844 overflowX=250px" } })).toBe("UNVERIFIED")
    expect(verify({ ...shot, tool: "bash", state: { ...state, input: { command: "browser_screenshot {}" }, metadata: { exit: 0 } } })).toBe("UNVERIFIED")
  })

  test("only a completed final verifier response can authorize delivery", () => {
    const info = { role: "assistant", time: { created: 10, completed: 14 }, finish: "stop" }
    const parts = [{ type: "text", text: REPORT("PASS") }]
    const history = [msg(recorded), { info, parts }]
    expect(observeVerification(history, false, 10).verdict).toBe("PASS")
    expect(observeVerification(history, true, 10).verdict).toBe("UNVERIFIED")
    expect(observeVerification(history, false, 10, 99999).verdict).toBe("UNVERIFIED")
    for (const tail of [
      { info: { ...info, error: { name: "Aborted" } }, parts },
      { info: { ...info, finish: "length" }, parts },
      { info: { role: "assistant" }, parts },
      { info, parts: [{ type: "text", text: "Still checking" }] },
      { info, parts: parts.map((part) => ({ ...part, synthetic: true })) },
      msg([], "user"),
    ]) {
      expect(observeVerification([...history, tail], false, 10).verdict).toBe("UNVERIFIED")
    }
    expect(observeVerification([...history, msg([], "user"), { info, parts }], false, 10).verdict).toBe("UNVERIFIED")
  })

  test("each goal criterion requires its own current check and matching execution", () => {
    const goal = { id: "goal_one", title: "Login", successCriteria: ["Session cookie", "Reject expired tokens"] }
    const criteria = goalCriteria(goal)
    const report = REPORT("PASS")
      .replace("session cookie", `session cookie\n- **Criterion:** ${criteria[0].id}`)
      .replace("token is rejected", `token is rejected\n验收项：${criteria[1].id}`)
    const verify = (text: string, required = criteria) => verifyRecordedChecks(text, [msg(recorded)], 10, required)
    expect(verify(report).verdict).toBe("PASS")
    expect(verify(REPORT("PASS")).verdict).toBe("UNVERIFIED")
    expect(verify(report.replace(criteria[1].id, criteria[0].id)).verdict).toBe("UNVERIFIED")
    expect(verify(report.replace("### Check: expired", "### Adversarial probe: expired")).verdict).toBe("UNVERIFIED")
    expect(verify(report.replace("bun test auth:expired", "bun test auth")
      .replace("401 Unauthorized", "3 pass, 0 fail")).verdict).toBe("UNVERIFIED")
    expect(verify(report, goalCriteria({ ...goal, id: "goal_two" })).verdict).toBe("UNVERIFIED")
    expect(verify(report, goalCriteria({ ...goal, successCriteria: ["Changed", "Reject expired tokens"] })).verdict)
      .toBe("UNVERIFIED")
    expect(verifyRecordedChecks(report, [msg(recorded)], 13, criteria).verdict).toBe("UNVERIFIED")
  })

  test("judge quotes must come from the latest successful execution or a text-only deliverable", () => {
    const criteria = goalCriteria({ id: "g", title: "Login", successCriteria: ["Login", "Rejection"] })
    const checks = criteria.map((item, i) => ({ criterion: item.id, quote: recorded[i].state.output! }))
    const summary = checks.map((check) => check.quote).join("\n")
    const input = { criteria, checks, history: [msg(recorded)], since: 10, evidence: summary, summary }
    expect(judgeCriterionIssues(input)).toEqual([])
    expect(judgeCriterionIssues({ ...input, history: [] })).toEqual([])
    expect(judgeCriterionIssues({ ...input, history: [], edited: true })).toHaveLength(2)
    expect(judgeCriterionIssues({ ...input, summary: "Done", history: [] })).toHaveLength(2)
    expect(judgeCriterionIssues({ ...input, since: 15 })).toHaveLength(2)
    expect(judgeCriterionIssues({ ...input, evidence: checks[0].quote })).toHaveLength(1)
    const first = recorded[0]
    const failure = { ...first, state: { ...first.state, metadata: { exit: 1 }, time: { start: 16, end: 17 } } }
    expect(judgeCriterionIssues({ ...input, history: [msg([...recorded, failure])] })).toHaveLength(1)
    expect(judgeCriterionIssues({ ...input, history: [msg([...recorded, editPart("write", "src/login.ts", 20)])] }))
      .toHaveLength(2)
    expect(judgeCriterionIssues({ ...input, checks: checks.map((check) => ({ ...check, quote: checks[0].quote })) }))
      .toHaveLength(1)
  })

  test("requires execution after edits and verbatim output", () => {
    expect(verifyRecordedChecks(REPORT("PASS"), [msg(recorded)], 10).verdict).toBe("PASS")
    expect(verifyRecordedChecks(REPORT("PASS"), [], 10).verdict).toBe("UNVERIFIED")
    expect(verifyRecordedChecks(REPORT("PASS"), [msg(recorded)], 12).verdict).toBe("UNVERIFIED")
    expect(verifyRecordedChecks(REPORT("PASS").replace("3 pass", "99 pass"), [msg(recorded)], 10).verdict).toBe("UNVERIFIED")
  })
  test("reordered tool inputs share failure history and criterion identity", () => {
    const input = { viewport: { width: 390, height: 844 }, tabs: [1, 2] }
    const reordered = { tabs: [1, 2], viewport: { height: 844, width: 390 } }
    const capture = {
      type: "tool", tool: "browser_screenshot",
      state: { status: "completed", input, time: { start: 11, end: 12 }, output: "phone layout", attachments: [image] },
    }
    const failed = { ...capture, state: { status: "error", input: reordered, time: { start: 13, end: 14 } } }
    const report = REPORT("PASS").replace("bun test auth`", "browser_screenshot " + JSON.stringify(input) + "`")
      .replace("3 pass, 0 fail", "phone layout")
    const verify = (parts: MsgPart[], text = report) =>
      verifyRecordedChecks(text, [msg([...recorded, ...parts])], 10, [], screenshotReview("请截图")).verdict
    expect(verify([capture, failed])).toBe("UNVERIFIED")
    expect(verify([failed, capture])).toBe("UNVERIFIED")
    expect(verify([capture, { ...failed, state: { ...failed.state, input: { ...reordered, tabs: [2, 1] } } }])).toBe("PASS")
    const retry = { ...capture, state: { ...capture.state, input: reordered, time: { start: 15, end: 16 } } }
    expect(verify([capture, failed, retry])).toBe("PASS")
    expect(verify([retry], report.replace(JSON.stringify(input), "{bad}"))).toBe("UNVERIFIED")
    expect(verify([retry], report.replace('{"viewport"', '{"__proto__":{},"viewport"'))).toBe("UNVERIFIED")
    const criteria = goalCriteria({ id: "g", title: "Page", successCriteria: ["Layout", "Colors"] })
    const judge = (parts: MsgPart[]) => judgeCriterionIssues({
      criteria, since: 10, history: [msg([...recorded, ...parts])], summary: "", evidence: "phone layout\n401 Unauthorized",
      checks: [{ criterion: criteria[0].id, quote: "phone layout" }, { criterion: criteria[1].id, quote: "401 Unauthorized" }],
    })
    expect(judge([capture, failed])).toHaveLength(1)
    expect(judge([capture, failed, retry])).toEqual([])
    const duplicate = report.replace("bun test auth:expired", "browser_screenshot " + JSON.stringify(reordered))
      .replace("401 Unauthorized", "phone layout")
      .replace("session cookie", `session cookie\nCriterion: ${criteria[0].id}`)
      .replace("token is rejected", `token is rejected\nCriterion: ${criteria[1].id}`)
    expect(verifyRecordedChecks(duplicate, [msg([...recorded, capture, retry])], 10, criteria).verdict).toBe("UNVERIFIED")
  })

  test("observations cannot quote a fragment of a number or a single stray character", () => {
    const verify = (quote: string) => verifyRecordedChecks(
      REPORT("PASS").replace("401 Unauthorized", quote), [msg(recorded)], 10,
    ).verdict
    expect(verify("01 Unauthorized")).toBe("UNVERIFIED")
    expect(verify("40")).toBe("UNVERIFIED")
    expect(verify("U")).toBe("UNVERIFIED")
    expect(verify("401")).toBe("PASS")
    const short = { ...recorded[1], state: { ...recorded[1].state, output: "0" } }
    expect(verifyRecordedChecks(REPORT("PASS").replace("401 Unauthorized", "0"),
      [msg(recorded.with(1, short))], 10).verdict).toBe("PASS")
  })

  test("a later failure invalidates the earlier successful command", () => {
    const first = recorded[0]!
    const failed = { ...first, state: { ...first.state, metadata: { exit: 1 }, time: { start: 14, end: 15 } } }
    expect(verifyRecordedChecks(REPORT("PASS"), [msg([...recorded, failed])], 10).verdict).toBe("UNVERIFIED")
  })
})

const editPart = (tool: string, path: string, at: number, status = "completed") => ({
  type: "tool",
  tool,
  state: { status, input: { filePath: path }, time: { start: at - 1, end: at } },
})

describe("collectEdits", () => {
  test("one multi-file patch triggers the same gate as individual writes", () => {
    const paths = ["a.ts", "b.ts", "c.ts"]
    const files = paths.map((filePath) => ({ filePath }))
    const part = {
      type: "tool",
      tool: "apply_patch",
      state: { status: "completed", input: { patchText: "..." }, metadata: { files }, time: { end: 10 } },
    }
    const edits = collectEdits([msg([part])])
    expect(edits.map((edit) => edit.path)).toEqual(paths)
    expect(isNonTrivial(edits)).toBe(true)
  })

  test("captures move endpoints and snapshot-only residual writes without duplicate tool edits", () => {
    const files = [{ filePath: "/repo/old", movePath: "/repo/new" }, { filePath: "/repo/new" }]
    const part = {
      type: "tool",
      tool: "apply_patch",
      state: { status: "completed", metadata: { files }, time: { end: 10 } },
    }
    const snapshot = { type: "patch", files: ["/repo/old", "/repo/new", "/repo-copy/extra"] }
    const message = { info: { role: "assistant", time: { created: 5, completed: 13 } }, parts: [part, snapshot] }
    const edits = collectEdits([message], { cwd: "/repo", since: 4 })
    expect(edits.map((edit) => edit.path)).toEqual(["old", "new", "/repo-copy/extra"])
    expect(edits.at(-1)?.at).toBe(13)
    expect(collectEdits([message], { since: 14 })).toEqual([])
  })
  test("failed patches count only files that actually landed in the snapshot", () => {
    const failed = {
      type: "tool",
      tool: "apply_patch",
      state: { status: "error", input: { patchText: "move and add" }, time: { start: 7, end: 8 } },
    }
    const snapshot = { type: "patch", files: ["/repo/src/moved.ts", "/repo/src/added.ts"] }
    const message = { info: { role: "assistant", time: { created: 6, completed: 9 } }, parts: [failed, snapshot] }
    expect(collectEdits([message], { cwd: "/repo", since: 5 })).toEqual([
      { path: "src/moved.ts", tool: "snapshot", at: 9 },
      { path: "src/added.ts", tool: "snapshot", at: 9 },
    ])
  })

  test("a failed formatter still exposes the file it wrote through the snapshot delta", () => {
    const failed = {
      type: "tool",
      tool: "bash",
      state: { status: "error", metadata: { exit: 1 }, input: { command: "formatter" }, time: { start: 7, end: 8 } },
    }
    const snapshot = { type: "patch", files: ["/repo/src/formatted.ts"] }
    const message = { info: { role: "assistant", time: { created: 6, completed: 9 } }, parts: [failed, snapshot] }
    expect(collectEdits([message], { cwd: "/repo", since: 5 })).toEqual([
      { path: "src/formatted.ts", tool: "snapshot", at: 9 },
    ])
  })
  test("only completed file-modifying calls", () => {
    const edits = collectEdits([
      msg([editPart("write", "/repo/a.ts", 10), editPart("read", "/repo/b.ts", 11)]),
      msg([editPart("edit", "/repo/c.ts", 12, "running")]),
      msg([editPart("edit", "/repo/d.ts", 13)], "user"),
    ])
    expect(edits.map((edit) => edit.path)).toEqual(["/repo/a.ts"])
  })

  test("filters by since and strips cwd", () => {
    const edits = collectEdits([msg([editPart("write", "/repo/a.ts", 10), editPart("edit", "/repo/src/b.ts", 20)])], {
      since: 15,
      cwd: "/repo",
    })
    expect(edits).toEqual([{ path: "src/b.ts", tool: "edit", at: 20 }])
  })
})

describe("isNonTrivial", () => {
  const edit = (path: string, at: number): EditRecord => ({ path, tool: "edit", at })
  test("three edits cross the threshold", () => {
    expect(isNonTrivial([edit("a.ts", 1), edit("b.ts", 2)])).toBe(false)
    expect(isNonTrivial([edit("a.ts", 1), edit("b.ts", 2), edit("c.ts", 3)])).toBe(true)
  })
  test("dependency and CI files count even as a single edit", () => {
    expect(isNonTrivial([edit("package.json", 1)])).toBe(true)
    expect(isNonTrivial([edit(".github/workflows/ci.yml", 1)])).toBe(true)
  })
})

describe("evaluateVerificationGate", () => {
  const edits = [
    { path: "src/a.ts", tool: "edit", at: 10 },
    { path: "src/b.ts", tool: "edit", at: 20 },
    { path: "src/c.ts", tool: "edit", at: 30 },
  ]
  test("skips small turns", () => {
    expect(evaluateVerificationGate({ edits: edits.slice(0, 2), verifications: [] }).action).toBe("skip")
  })
  test("small edits cannot discard a started review or reuse it after a repair", () => {
    const small = edits.slice(0, 1)
    const fail = { verdict: "FAIL", completedAt: 11 } as const
    const decide = (review: Parameters<typeof evaluateVerificationGate>[0]["verifications"]) =>
      evaluateVerificationGate({ edits: small, verifications: review })
    expect(decide([fail])).toMatchObject({ action: "require", reason: "failed" })
    expect(decide([{ ...fail, running: true }])).toMatchObject({ action: "require", reason: "running" })
    expect(decide([{ ...fail, verdict: "UNVERIFIED" }])).toMatchObject({ action: "require", reason: "unverified" })
    expect(decide([{ ...fail, verdict: "PARTIAL" }])).toEqual({ action: "satisfied", verdict: "PARTIAL" })
    expect(decide([{ ...fail, verdict: "PASS" }])).toEqual({ action: "satisfied", verdict: "PASS" })
    expect(decide([{ verdict: "PASS", completedAt: 9 }])).toMatchObject({ action: "require", reason: "missing" })
    expect(evaluateVerificationGate({ edits: small, verifications: [fail], userText: "不用验证" }).action).toBe("skip")
  })
  test("interrupted reviewers keep their original place when a later review succeeds", () => {
    const pass = { verdict: "PASS", completedAt: 40 } as const
    const interrupted = (created: number, running = false) => observeVerification([
      { info: { role: "assistant", time: { created } }, parts: [] },
    ], running, 30)
    const decide = (review: ReturnType<typeof observeVerification>) =>
      evaluateVerificationGate({ edits, verifications: [pass, review] })
    expect(decide(interrupted(35))).toEqual({ action: "satisfied", verdict: "PASS" })
    expect(decide(observeVerification([], false, 30, 0, [], undefined, 35))).toEqual({ action: "satisfied", verdict: "PASS" })
    expect(decide(interrupted(35, true))).toMatchObject({ action: "require", reason: "running" })
    for (const review of [interrupted(40), interrupted(41), observeVerification([], false, 30)]) {
      expect(decide(review)).toMatchObject({ action: "require", reason: "unverified" })
    }
  })
  test("a partial report cannot erase an unresolved failure", () => {
    const fail = { verdict: "FAIL", completedAt: 31 } as const
    const partial = { verdict: "PARTIAL", completedAt: 34 } as const
    const pass = { verdict: "PASS", completedAt: 33 } as const
    expect(parseVerificationReport(REPORT("PARTIAL").replace("Result:** PASS", "Result:** FAIL")).verdict).toBe("FAIL")
    expect(parseVerificationReport("VERDICT: FAIL\nVERDICT: PARTIAL").verdict).toBe("FAIL")
    expect(evaluateVerificationGate({ edits, verifications: [partial, fail] })).toMatchObject({ action: "require", reason: "failed" })
    expect(evaluateVerificationGate({ edits, verifications: [partial, pass, fail] })).toEqual({ action: "satisfied", verdict: "PARTIAL" })
    expect(evaluateVerificationGate({ edits, verifications: [fail, pass] })).toEqual({ action: "satisfied", verdict: "PASS" })
    expect(evaluateVerificationGate({ edits, verifications: [partial, fail, { ...pass, completedAt: 31 }] }))
      .toMatchObject({ action: "require", reason: "failed" })
  })
  test("a single high-risk edit still requires verification", () => {
    expect(evaluateVerificationGate({ edits: edits.slice(0, 1), highRisk: true, verifications: [] }).action).toBe("require")
  })
  test("a tied failure or a running check prevents accepting an older pass", () => {
    const pass = { verdict: "PASS", completedAt: 31 } as const
    const fail = { verdict: "FAIL", completedAt: 31 } as const
    expect(evaluateVerificationGate({ edits, verifications: [fail, pass] })).toMatchObject({ action: "require", reason: "failed" })
    expect(evaluateVerificationGate({ edits, verifications: [pass, { ...fail, running: true }] })).toMatchObject({ action: "require", reason: "running" })
  })
  test("TypeScript test delivery checks fixtures without granting permission to run a compiler", () => {
    const decision = evaluateVerificationGate({
      edits: [...edits, { path: "ranges.test.ts", tool: "write", at: 40 }], verifications: [],
    })
    expect(decision.action).toBe("require")
    if (decision.action !== "require") return
    expect(decision.message).toContain("fixture types")
    expect(decision.message).toContain("only when authorized")
  })
  test("requires verification for non-trivial turns", () => {
    const decision = evaluateVerificationGate({ edits, verifications: [] })
    expect(decision.action).toBe("require")
    if (decision.action !== "require") return
    expect(decision.reason).toBe("missing")
    expect(decision.message).toContain('subagent_type: "verification"')
  })
  test("a PASS after the last edit satisfies the gate", () => {
    expect(evaluateVerificationGate({ edits, verifications: [{ verdict: "PASS", completedAt: 31 }] })).toEqual({
      action: "satisfied",
      verdict: "PASS",
    })
  })
  test("a PASS before the last edit does not count", () => {
    const decision = evaluateVerificationGate({ edits, verifications: [{ verdict: "PASS", completedAt: 25 }] })
    expect(decision.action).toBe("require")
    if (decision.action !== "require") return
    expect(decision.reason).toBe("missing")
  })
  test("the latest FAIL blocks completion", () => {
    const decision = evaluateVerificationGate({
      edits,
      verifications: [{ verdict: "FAIL", completedAt: 31, summary: "logout still returns 200" }],
    })
    expect(decision.action).toBe("require")
    if (decision.action !== "require") return
    expect(decision.reason).toBe("failed")
    expect(decision.message).toContain("logout still returns 200")
  })
  test("an unevidenced PASS is treated as unverified", () => {
    const decision = evaluateVerificationGate({ edits, verifications: [{ verdict: "UNVERIFIED", completedAt: 31 }] })
    expect(decision.action).toBe("require")
    if (decision.action !== "require") return
    expect(decision.reason).toBe("unverified")
  })
  test("a running verifier is awaited instead of duplicated", () => {
    const decision = evaluateVerificationGate({
      edits,
      verifications: [{ verdict: "UNVERIFIED", completedAt: 0, running: true }],
    })
    expect(decision.action).toBe("require")
    if (decision.action !== "require") return
    expect(decision.reason).toBe("running")
  })
  test("mandatory review remains incomplete after a partial verdict", () => {
    const verifications = [{ verdict: "PARTIAL" as const, completedAt: 31 }]
    expect(evaluateVerificationGate({ edits, verifications, highRisk: true })).toMatchObject({
      action: "require", reason: "unverified",
    })
    expect(evaluateVerificationGate({ edits, verifications, screenshot: { viewports: [], noOverflow: false } }))
      .toMatchObject({ action: "require", reason: "unverified" })
  })

  test("PARTIAL is acceptable but reported as such", () => {
    expect(evaluateVerificationGate({ edits, verifications: [{ verdict: "PARTIAL", completedAt: 31 }] })).toEqual({
      action: "satisfied",
      verdict: "PARTIAL",
    })
  })
  test("negated or quoted verification waivers never bypass the gate", () => {
    for (const userText of [
      "不要跳过验证",
      "不能不需要验证",
      "修复“跳过验证”按钮",
      "可以跳过验证吗？",
      "跳过验证。现在必须验证",
      "Do not skip verification",
      "Never finish without verification",
      "Don't skip verification",
    ]) {
      expect(evaluateVerificationGate({ edits, verifications: [], userText }).action).toBe("require")
    }
  })

  test("respects an explicit user request to skip verification", () => {
    expect(skipRequested("改完就行，不用验证")).toBe(true)
    expect(skipRequested("Skip verification for this small change")).toBe(true)
    expect(skipRequested("please verify the login flow")).toBe(false)
    expect(evaluateVerificationGate({ edits, verifications: [], userText: "不用验证" }).action).toBe("skip")
  })
})

test("a Chinese probe can cite different post-edit states of the same browser snapshot", () => {
  const snapshot = (start: number, output: string) => ({
    type: "tool", tool: "browser_snapshot",
    state: { input: {}, status: "completed", time: { start, end: start + 1 }, output },
  })
  const report = [
    "### Check: menu", "- **Command run:** browser_snapshot {}", "- **Output observed:** mode selection",
    "- **Result:** PASS", "### Check: 对抗性探测——连按两次", "- **Command run:** browser_snapshot {}",
    "- **Output observed:** input locked", "- **Result:** PASS", "VERDICT: PASS",
  ].join("\n")
  const verify = (since: number, text = report) => verifyRecordedChecks(text, [{
    info: { role: "assistant" }, parts: [snapshot(11, "mode selection"), snapshot(13, "input locked")],
  }], since).verdict
  expect(verify(10)).toBe("PASS")
  expect(verify(12)).toBe("UNVERIFIED")
  expect(verify(10, report.replace("input locked", "made up"))).toBe("UNVERIFIED")
})
