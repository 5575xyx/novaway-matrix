import { describe, expect, test } from "bun:test"
import { goalCriteria, requestCriteria, screenshotReview } from "../../src/session/goal-criteria"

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
  evidenceRef,
  currentEvidenceRefs,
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
