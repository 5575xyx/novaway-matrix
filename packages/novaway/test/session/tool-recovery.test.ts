import { expect, test } from "bun:test"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"
import { inspectionCycle, testFeedback, repairProgress, testEvidence, testFollowup, toolRecovery, unresolvedTests } from "../../src/session/tool-recovery"

const input = { command: "bun test", workdir: "packages/app", description: "first" }
const failure = {
  type: "tool",
  tool: "bash",
  state: { status: "completed", input, metadata: { exit: 1 }, output: "private diagnostic" },
}
const first = { info: { role: "assistant" }, parts: [failure] }

test("verification recovery uses full suite counts when the visible tail only passed", () => {
  const part = { type: "tool", tool: "run_verification", state: {
    status: "completed", input: { action: "run" }, output: "7 pass\n0 fail",
    metadata: { command: "bun test", exit: 0, passed: 9, skipped: 2, failed: 1, ok: false },
    time: { start: 1, end: 2 },
  } }
  const evidence = testEvidence(part, process.cwd())
  expect(evidence).toMatchObject({ failed: true, failedCount: 1, passedCount: 9, skippedCount: 2 })
  expect(testFollowup([{ info: first.info, parts: [part] }])).toContain("Tests failed")
  const later = testEvidence({ ...part, state: {
    ...part.state, metadata: { ...part.state.metadata, passed: 10, failed: 0, ok: true }, time: { start: 3, end: 4 },
  } }, process.cwd())
  expect(later).toMatchObject({ failed: false, passedCount: 10 })
  expect(unresolvedTests([evidence!, later!])).toEqual([])
})

test("repeated test edits prompt an authorized check only within the current request", () => {
  const edit = { info: first.info, parts: [{ type: "tool", tool: "edit",
    state: { status: "completed", input: { filePath: "private.test.ts" } } }] }
  const user = { info: { role: "user" }, parts: [] }
  const history = [user, edit, edit, edit]
  const criteria = [{ id: "C1", text: "执行 bun test" }]
  expect(testFollowup(history, ".", criteria)).toContain("Repeated edits")
  expect(testFollowup(history, ".", criteria)).not.toContain("private")
  expect(testFollowup(history, ".", [{ id: "C1", text: "不要执行 bun test" }])).toBeUndefined()
  expect(testFollowup([edit, user, edit, edit], ".", criteria)).toBeUndefined()
})

test("repeated case failures across repairs change strategy without exposing fixtures", () => {
  const run = (at: number, name: string, workdir = "app") => ({
    info: first.info, parts: [{ ...failure, state: {
      ...failure.state, input: { command: "bun test --token secret", workdir }, time: { start: at, end: at + 1 },
      output: `private.test.ts:\nExpected: ${at}\n(fail) ${name} [${at}ms]\n5 pass\n1 fail`,
    } }],
  })
  const edit = (filePath: string) => ({
    info: first.info, parts: [{ type: "tool", tool: "edit", state: {
      status: "completed", input: { filePath }, time: { start: 5, end: 6 },
    } }, { type: "patch" }],
  })
  const prior = run(1, "private test")
  const change = edit("private.test.ts")
  const last = run(8, "private test")
  expect(testFeedback([prior, change, last])?.stalled).toBe(true)
  const batch = (a: typeof prior, b: typeof prior) => ({ ...a, parts: [...a.parts, ...b.parts] })
  const earlier = batch(run(1, "other", "api"), prior)
  const later = batch(last, run(8, "different", "api"))
  expect(testFeedback([earlier, change, later])?.stalled).toBe(true)
  expect(testFollowup([earlier, change, later])).not.toMatch(/secret|private/)
  expect(testFeedback([batch(run(5, "other", "api"), prior), change, later])?.stalled).toBe(false)
  expect(testFeedback([earlier, change, batch(last, last)])?.stalled).toBe(false)
  const hint = testFollowup([prior, change, last])
  expect(hint).toContain("Derive the expected result independently")
  expect(hint).not.toMatch(/secret|private/)
  expect(testFollowup([prior, edit("app.ts"), last])).toContain("public entry point")
  const todo = { info: first.info, parts: [{ type: "tool", tool: "todoedit", state: {
    status: "completed", input: { position: 1 },
  } }] }
  expect(testFollowup([prior, todo, change, todo, last, todo])).toBe(hint)
  expect(testFollowup([prior, todo, change, todo])).toContain("rerun")
  expect(testFollowup([prior, { ...todo, info: { role: "user" } }, change, last])).not.toContain("Switch strategy")
  expect(testFollowup([prior, { ...todo, parts: [...todo.parts, { type: "patch" }] }, change, last])).not.toContain("Switch strategy")
  for (const rounds of [
    [prior, change, run(8, "different")], [prior, change, run(8, "private test", "other")],
    [prior, change, run(4, "private test")], [prior, last],
    [prior, { info: { role: "user" }, parts: [] }, change, last],
  ]) expect(testFollowup(rounds)).not.toContain("Switch strategy")
})

test("extra repair requires a fresh comparable retest with fewer failures", () => {
  const run = (start: number, output: string, workdir = ".") => testEvidence({
    ...failure, state: { ...failure.state, input: { command: "bun test", workdir }, output, time: { start, end: start + 1 } },
  }, process.cwd())!
  const before = run(5, "(fail) alpha\n(fail) beta\n2 pass\n2 fail")
  const output = "(pass) alpha\n(fail) beta\n3 pass\n1 fail"
  const after = run(15, output)
  const edits = new Map([[before.workspace, 12]])
  expect(repairProgress([after, before], edits, 10)).toBe(true)
  expect(repairProgress([before, after], edits, 17)).toBe(false)
  expect(repairProgress([before, after], new Map(), 10)).toBe(false)
  expect(repairProgress([before, after], new Map([[before.workspace, 16]]), 10)).toBe(false)
  for (const attempt of [
    run(15, output, "other"), run(15, output.replace("3 pass", "2 pass")),
    run(15, output.replace("beta", "new failure")), run(15, output.replace("(pass)", "(skip)")),
    run(15, output.replace("alpha", "unrelated")),
    run(15, output + "\n1 filtered out"), run(15, "2 pass\n2 fail"),
  ]) expect(repairProgress([before, attempt], edits, 10)).toBe(false)
})

test("repair extension credits resolved suites but not regressions in sibling suites", () => {
  const run = (workdir: string, start: number, exitCode: number, output: string) =>
    testEvidence({ ...failure, state: {
      ...failure.state, input: { command: "bun test", workdir }, output, metadata: { exitCode },
      time: { start, end: start + 1 },
    } }, process.cwd())!
  const bad = "(fail) refund\n1 pass\n1 fail"
  const good = "(pass) refund\n2 pass\n0 fail"
  const app = run("app", 2, 1, bad)
  const api = run("api", 4, 1, bad)
  const fixed = run("app", 15, 0, good)
  const edits = new Map([[app.workspace, 12]])
  expect(repairProgress([api, fixed, app], edits, 10)).toBe(true)
  expect(repairProgress([api, fixed, app, run("api", 17, 1, bad)], edits, 10)).toBe(true)
  for (const other of [
    run("another", 17, 1, bad), run("api", 17, 1, bad.replace("refund", "charge")),
    run("api", 17, 0, good.replace("2 pass", "1 pass")), run("api", 17, 1, "failed to start"),
  ]) expect(repairProgress([api, app, fixed, other], edits, 10)).toBe(false)
  const incomplete = testEvidence({ ...failure, state: {
    ...failure.state, input: { command: "bun test", workdir: "app" }, output: good,
    metadata: { exitCode: 0, timedOut: true }, time: { start: 15, end: 16 },
  } }, process.cwd())
  expect(incomplete).toBeUndefined()
  expect(unresolvedTests([app, incomplete].filter((run) => run !== undefined))).toHaveLength(1)
  const independent = run("docs", 6, 0, good)
  expect(repairProgress([app, api, independent, fixed, run("docs", 18, 0, "1 pass\n1 skip\n0 fail")], edits, 10)).toBe(false)
  expect(unresolvedTests([app, fixed])).toEqual([])
})

test("inspection cycles require unchanged consecutive read-only results", () => {
  const read = (tool: string, output: string) => ({
    info: first.info, parts: [{ type: "tool", tool, state: { status: "completed", input: { pattern: "abc" }, output } }],
  })
  const a = read("glob", "a.ts")
  const b = read("grep", "line 42")
  const c = read("read", "source")
  const batch = (...items: typeof a[]) => ({ info: first.info, parts: items.flatMap((item) => item.parts) })
  expect(inspectionCycle([batch(a, b), batch(b, a)])).toBe(true)
  expect(inspectionCycle([batch(a, a, b), batch(a, b, b)])).toBe(false)
  expect(inspectionCycle([batch(a, b), batch(b, read("glob", "updated"))])).toBe(false)
  expect(inspectionCycle([a, b, a, b])).toBe(true)
  expect(inspectionCycle([a, b, c, a, b, c])).toBe(true)
  expect(inspectionCycle([a, b, a, read("grep", "changed")])).toBe(false)
  expect(inspectionCycle([a, b, read("edit", "ok"), a, b])).toBe(false)
  expect(inspectionCycle([a, { ...b, info: { role: "user" } }, a, b])).toBe(false)
  expect(inspectionCycle([first, first])).toBe(false)
})

test("only a subsequent effective pass in the same project clears failed tests", () => {
  const run = (output: string, start: number, workdir = ".", metadata = {}) => {
    const result = testEvidence({
      ...failure,
      state: {
        ...failure.state, input: { ...input, workdir }, output,
        metadata: { exit: 0, ...metadata }, time: { start, end: start + 2 },
      },
    }, process.cwd())
    if (!result) throw new Error("expected a completed test run")
    return result
  }
  const failed = run("2 pass\n1 fail", 10)
  const pass = "3 pass\n0 fail"
  expect(unresolvedTests([failed, run(pass, 5), run(pass, 11), run(pass, 14, "other")])).toHaveLength(1)
  expect(unresolvedTests([run(pass, 14), failed])).toHaveLength(0)
  expect(unresolvedTests([failed, run(pass, 14, process.cwd())])).toHaveLength(0)
  expect(unresolvedTests([failed, run(pass, 14), run("0 pass\n3 skip\n0 fail", 18)])).toHaveLength(1)
  expect(unresolvedTests([failed, run(pass, 14, ".", { exit: 1 })])).toHaveLength(1)
  expect(unresolvedTests([failed, run(pass, 14, ".", { failed: 1 })])).toHaveLength(1)
  expect(unresolvedTests([failed, run(pass, 14), run("runner crashed", 18, ".", { exit: 2 })])).toHaveLength(1)
})

test("retests must follow workspace edits and diagnostic feedback excludes private data", () => {
  const run = (start: number, output: string, command = "bun test --token private-value") => {
    const result = testEvidence({
      ...failure,
      state: {
        ...failure.state, input: { command, workdir: "private-project" }, output,
        time: { start, end: start + 2 }, metadata: { exit: 0 },
      },
    }, process.cwd())
    if (!result) throw new Error("missing run")
    return result
  }
  const failed = run(10, "private-output\n2 pass\n1 fail")
  const passed = run(15, "3 pass\n0 fail")
  const edits = new Map([[failed.workspace, 16]])
  expect(unresolvedTests([failed, passed], edits)).toEqual([
    { runner: "bun test", filtered: true, failed: 1, reason: "edited after retest started" },
  ])
  expect(unresolvedTests([failed, passed], new Map([["other", 20]]))).toHaveLength(0)
  expect(unresolvedTests([failed, passed, run(20, "3 pass\n0 fail")], edits)).toHaveLength(0)
  expect(unresolvedTests([failed, run(12, "3 pass\n0 fail")])).toHaveLength(1)
  const empty = run(25, "0 pass\n0 fail", "TOKEN=private-value bun test")
  expect(unresolvedTests([empty])).toEqual([
    { runner: "bun test", filtered: true, failed: 0, reason: "no effective tests" },
  ])
})

test("real Bun output distinguishes a skipped failure from a repaired case", async () => {
  await using dir = await tmpdir()
  const run = async (mode: "fail" | "skip" | "replace" | "repair", start: number) => {
    await Bun.write(path.join(dir.path, "billing.test.ts"), [
      'import { test, expect } from "bun:test"',
      'test("login", () => expect(1).toBe(1))',
      mode === "replace" ? "" :
        (mode === "skip" ? "test.skip" : "test") + '("refund", () => expect(1).toBe(' + (mode === "repair" ? 1 : 0) + '))',
      mode === "fail" ? "" : 'test("unrelated", () => expect(1).toBe(1))',
    ].join("\n"))
    const child = Bun.spawn([process.execPath, "test"], { cwd: dir.path, stdout: "pipe", stderr: "pipe" })
    const [out, err, exit] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ])
    expect(exit).toBe(mode === "fail" ? 1 : 0)
    const result = testEvidence({
      type: "tool", tool: "bash", state: {
        status: "completed", input: { command: "bun test" }, output: out + err, metadata: { exit },
        time: { start, end: start + 1 },
      },
    }, dir.path)
    if (!result) throw new Error("missing test evidence")
    return result
  }
  const failed = await run("fail", 1)
  const skipped = await run("skip", 3)
  expect(unresolvedTests([failed, skipped])[0]?.reason).toBe("previously failing test skipped")
  const replaced = await run("replace", 5)
  expect(replaced.passedCount).toBe(2)
  expect(unresolvedTests([failed, replaced])[0]?.reason).toBe("previously failing test absent from complete rerun")
  const repaired = await run("repair", 7)
  expect(unresolvedTests([repaired, replaced, skipped, failed])).toEqual([])
}, 30_000)

test("overlapping retests use the last completion and respect intervening edits", () => {
  const run = (start: number, end: number, output: string) => testEvidence({
    ...failure, state: { ...failure.state, output, metadata: { exit: 0 }, time: { start, end } },
  }, process.cwd())!
  const baseline = run(1, 2, "a.test.ts:\n(fail) refund\n0 pass\n1 fail")
  const earlier = run(10, 13, "a.test.ts:\n(pass) refund\n1 pass\n0 fail")
  const later = run(4, 15, "b.test.ts:\n(pass) refund\n1 pass\n0 fail")
  for (const runs of [[baseline, earlier, later], [later, earlier, baseline]]) {
    expect(unresolvedTests(runs)[0]?.reason).toBe("previously failing test absent from complete rerun")
    expect(unresolvedTests(runs, new Map([[baseline.workspace, 7]]))[0]?.reason).toBe("edited after retest started")
  }
  expect(unresolvedTests([baseline, run(17, 0, "1 pass\n0 fail")])).toHaveLength(1)
  expect(unresolvedTests([baseline, run(17, 18, "(pass) new\n2 pass\n0 fail")])).toEqual([])
})

test("silent loss of test discovery blocks delivery until coverage returns", () => {
  const run = (output: string, start: number) => testEvidence({
    ...failure, state: { ...failure.state, output, metadata: { exit: 0 }, time: { start, end: start + 1 } },
  }, process.cwd())!
  const failed = run("8 pass\n2 fail", 1)
  const reduced = run("9 pass\n0 fail", 3)
  expect(unresolvedTests([failed, reduced])[0]?.reason).toBe("fewer tests executed")
  expect(unresolvedTests([failed, reduced, run("10 pass\n0 fail", 5)])).toEqual([])
})

test("new skips cannot conceal lost coverage on the latest retest", () => {
  const run = (output: string, start: number) => {
    const result = testEvidence({
      ...failure,
      state: { ...failure.state, output, metadata: { exit: 0 }, time: { start, end: start + 1 } },
    }, process.cwd())
    if (!result) throw new Error("missing result")
    return result
  }
  const failed = run("2 pass\n1 skip\n1 fail", 1)
  const original = run("a\\billing.test.ts:\r\n\x1b[31m(fail) private order [2.50ms]\x1b[0m\r\n2 pass\r\n1 skip\r\n1 fail", 1)
  const replaced = run("a/billing.test.ts:\n(skip) private order\n(pass) new case\n3 pass\n1 skip\n0 fail", 4)
  const result = unresolvedTests([replaced, original])
  expect(result[0]?.reason).toBe("previously failing test skipped")
  expect(JSON.stringify(result)).not.toContain("private order")
  expect(unresolvedTests([original, run("a/billing.test.ts:\n(todo) private order\n3 pass\n1 todo\n0 fail", 4)])).toHaveLength(1)
  expect(unresolvedTests([original, run("b/billing.test.ts:\n(skip) private order\n3 pass\n1 skip\n0 fail", 4)])).toEqual([])
  expect(unresolvedTests([original, run("2 pass\n1 filtered out\n0 fail", 4)])).toHaveLength(1)
  expect(unresolvedTests([original, replaced, run("a/billing.test.ts:\n(pass) private order\n3 pass\n0 fail", 7)])).toEqual([])
  const skipped = run("2 pass\n2 skip\n0 fail", 5)
  expect(unresolvedTests([failed, skipped])).toHaveLength(1)
  expect(unresolvedTests([skipped, failed, run("3 pass\n1 skip\n0 fail", 3)])).toHaveLength(1)
  expect(unresolvedTests([failed, skipped, run("3 pass\n1 skip\n0 fail", 7)])).toHaveLength(0)
  expect(unresolvedTests([failed, run("3 pass\n2 skip\n0 fail", 8)])).toHaveLength(0)
})

test("ignores diagnostics, compound commands and incomplete results", () => {
  for (const command of ["cat test.log", "echo 'bun test'", "bun test | tee log", "bun test && echo done"]) {
    expect(testEvidence({
      ...failure, state: { ...failure.state, input: { command }, output: "1 pass\n1 fail" },
    }, process.cwd())).toBeUndefined()
  }
  for (const metadata of [{ background: true }, { cancelled: true }, { timedOut: true }, { exit: null }]) {
    expect(testEvidence({
      ...failure, state: { ...failure.state, output: "1 pass\n0 fail", metadata: { exit: 0, ...metadata } },
    }, process.cwd())).toBeUndefined()
  }
  expect(testEvidence({
    ...failure, tool: "run_verification",
    state: { ...failure.state, input: {}, metadata: { command: "bun test", ok: false, failed: 1 } },
  }, process.cwd())?.failed).toBe(true)
})

test("inspection after a failed test keeps the diagnostic until a repair", () => {
  const failed = { ...first, parts: [{ ...failure, state: { ...failure.state, output: "13 pass\n1 fail" } }] }
  const read = { ...first, parts: [{ ...failure, tool: "read", state: { ...failure.state, metadata: {} } }] }
  const edit = { ...first, parts: [{ ...failure, tool: "edit" }] }
  expect(testFollowup([failed, read])).toContain("Only inspection")
  expect(testFollowup([failed, read, edit, read])).toContain("rerun")
  expect(testFollowup([failed, { ...read, info: { role: "user" } }, read])).toBeUndefined()
  expect(testFollowup([failed, { ...read, parts: [...read.parts, { type: "patch" }] }])).toBeUndefined()
})

test("immediate feedback flags incomplete repairs without disclosing commands or crossing turns", () => {
  const round = (start: number, output: string, workdir = "private-root") => ({
    ...first, parts: [{ ...failure, state: {
      ...failure.state, output, metadata: { exit: start === 1 ? 1 : 0 },
      input: { command: "bun test private-case.ts", workdir }, time: { start, end: start + 1 },
    } }],
  })
  const failed = round(1, "(fail) private-name\n0 pass\n1 fail")
  const substitute = round(4, "(pass) other\n1 pass\n0 fail")
  const output = "(pass) private-name\n1 pass\n0 fail"
  const edit = { info: failed.info, parts: [{ type: "tool", tool: "edit", state: {
    status: "completed", input: {}, time: { start: 3, end: 6 },
  } }] }
  expect(testFollowup([failed, edit, round(4, output)])).toContain("after its retest started")
  expect(testFollowup([failed, edit, round(7, output)])).not.toContain("after its retest started")
  const parallel = { ...failed, parts: [...round(1, output, "another").parts, ...failed.parts] }
  expect(testFollowup([parallel])).toContain("Parallel checks include failures")
  expect(testFollowup([parallel])).not.toContain("private")
  const rerun = { ...failed, parts: [...round(4, output, "another").parts, ...substitute.parts] }
  expect(testFollowup([parallel, rerun])).toContain("absent from complete rerun")
  expect(testFollowup([parallel, rerun, round(8, output)])).not.toContain("remain unresolved")
  expect(testFollowup([parallel, { info: { role: "user" }, parts: [] }])).toBeUndefined()
  const hint = testFollowup([failed, substitute])
  expect(hint).toContain("absent from complete rerun")
  expect(hint).not.toContain("private")
  expect(testFollowup([failed, round(5, output, "another")])).toContain("remain unresolved")
  expect(testFollowup([failed, substitute, round(8, output)])).not.toContain("remain unresolved")
  expect(testFollowup([failed, { info: { role: "user" }, parts: [] }, substitute])).not.toContain("remain unresolved")
})

test("test feedback distinguishes edits, failures and confirmed command results", () => {
  const run = (exit: number, output: string) => ({
    ...first,
    parts: [{ ...failure, state: { ...failure.state, output, metadata: { exit } } }],
  })
  const failed = run(1, "19 pass\n2 fail")
  const passed = run(0, "21 pass\n0 fail")
  const edit = { ...first, parts: [{ ...failure, tool: "edit" }, { type: "patch" }] }
  expect(testFollowup([failed])).toContain("expected")
  expect(testFollowup([failed, edit, edit])).toContain("rerun")
  expect(testFollowup([failed, edit, passed])).toContain("report")
  expect(testFollowup([run(0, "21 pass\n1 skip\n0 fail")])).toContain("previously failing")
  expect(testFollowup([passed, edit])).toBeUndefined()
  expect(testFollowup([run(1, "21 pass\n0 fail")])).toBeUndefined()
  expect(testFollowup([run(0, "0 pass\n0 fail")])).toBeUndefined()
  expect(testFollowup([failed, { info: { role: "user" }, parts: [] }, edit])).toBeUndefined()
})

test("Bun timing noise cannot reset recovery for a masked failing test", () => {
  const attempt = (ms: number, reason = "Expected: 42", exit = 0, tool = "bash") => ({
    ...first,
    parts: [
      {
        ...failure,
        tool,
        state: {
          ...failure.state,
          metadata: { exit, ...(tool === "run_verification" ? { ok: false } : {}) },
          output: [
            ...(tool === "run_verification" ? ["command: bun test", `result: failed (1 failed, ${ms}ms)`] : []),
            reason,
            `(fail) auth > login [${ms}.20ms]`,
            "(pass) logout [1.20ms]",
            " 1 pass",
            " 12 filtered out",
            " 1 fail",
            `Ran 2 tests across 1 file. [${ms}.40s]`,
          ].join("\n"),
        },
      },
    ],
  })
  for (const tool of ["bash", "powershell", "run_verification"]) {
    for (const exit of [0, 1]) {
      const previous = attempt(1, undefined, exit, tool)
      const guard = toolRecovery([previous, attempt(2, undefined, exit, tool)])
      expect(guard?.tool).toBe(tool)
      expect(guard?.message).toContain("failing test")
      expect(guard?.message).not.toContain("auth")
      expect(toolRecovery([previous, attempt(2, "Expected: 43", exit, tool)])).toBeUndefined()
    }
  }
})

test("empty test selection prompts a filter correction without blocking a new command", () => {
  const empty = (ms: number) => ({
    ...first,
    parts: [
      {
        ...failure,
        state: {
          ...failure.state,
          metadata: { exit: 0 },
          output: `error: regex "none" matched 0 tests. Searched 1 file (skipping 4 tests) [${ms}ms]`,
        },
      },
    ],
  })
  const guard = toolRecovery([empty(4), empty(7)])
  expect(guard?.message).toContain("filter")
  expect(guard?.matches("bash", { ...input, command: "bun test auth" })).toBe(false)
})
const second = {
  info: first.info,
  parts: [{ ...failure, state: { ...failure.state, input: { ...input, description: "second" } } }],
}

test("diagnostic exits and reading a failed test log do not trigger recovery", () => {
  const repeated = (command: string, exit: number, output = "") => {
    const state = { ...failure.state, metadata: { exit }, input: { command }, output }
    const message = { ...first, parts: [{ ...failure, state }] }
    return toolRecovery([message, message])
  }
  for (const command of ["rg missing", "diff before after", "findstr.exe missing file", "test -f missing"]) {
    expect(repeated(command, 1)).toBeUndefined()
    expect(repeated(command, 2)?.tool).toBe("bash")
  }
  expect(repeated("robocopy src dst", 3)).toBeUndefined()
  expect(repeated("robocopy src dst", 8)?.tool).toBe("bash")
  expect(repeated("cat test.log", 0, "1 pass\n1 fail")).toBeUndefined()
  expect(repeated("cd app && bun test | tee test.log", 0, "1 pass\n1 fail")?.tool).toBe("bash")
})

test("checklist updates cannot reset a repeated command failure", () => {
  const todo = { info: first.info, parts: [{ type: "tool", tool: "todoedit", state: {
    status: "completed", input: { position: 0 },
  } }] }
  expect(toolRecovery([first, todo, second, todo])?.matches("bash", input)).toBe(true)
  expect(toolRecovery([first, { ...todo, parts: [...todo.parts, { type: "patch" }] }, second])).toBeUndefined()
  expect(toolRecovery([first, { ...todo, info: { role: "user" } }, second])).toBeUndefined()
})

test("repeated command failures ignore cosmetic descriptions but allow changed execution inputs", () => {
  const recovery = toolRecovery([first, second])
  expect(recovery?.matches("bash", { workdir: input.workdir, command: input.command })).toBe(true)
  expect(recovery?.matches("bash", { ...input, command: "bun test other" })).toBe(false)
  expect(recovery?.matches("bash", { ...input, workdir: "packages/ui" })).toBe(false)
  expect(recovery?.matches("powershell", input)).toBe(false)
  expect(recovery?.message).not.toContain(failure.state.output)
  expect(recovery?.refusal).not.toContain(input.command)
  expect(recovery?.exhausted).toBe(false)
})

test("success, changed errors, partial writes and user interventions break the failure streak", () => {
  for (const state of [
    { ...failure.state, metadata: { exit: 0 } },
    { ...failure.state, metadata: { exit: 2 } },
    { ...failure.state, metadata: { exit: 1, background: true } },
    { ...failure.state, metadata: { exit: 1, cancelled: true } },
    { ...failure.state, output: "new diagnostic" },
    { ...failure.state, input: { ...input, workdir: "elsewhere" } },
    { ...failure.state, status: "running" },
  ]) {
    expect(toolRecovery([first, { ...second, parts: [{ ...failure, state }] }])).toBeUndefined()
  }
  for (const intervening of [
    { info: { role: "user" }, parts: [] },
    { ...first, parts: [failure, { type: "patch" }] },
    { ...first, parts: [failure, failure] },
    { ...first, parts: [{ ...failure, metadata: { providerExecuted: true } }] },
    { ...first, parts: [{ ...failure, tool: "task_wait" }] },
  ]) {
    expect(toolRecovery([first, intervening, second])).toBeUndefined()
  }
})

test("two consecutive refusals exhaust the guard only for the same operation", () => {
  const refusal = toolRecovery([first, second])!.refusal
  const denied = { info: first.info, parts: [{ ...failure, state: { input, status: "error", error: refusal } }] }
  expect(toolRecovery([first, second, denied])?.exhausted).toBe(false)
  expect(toolRecovery([first, second, denied, denied])?.exhausted).toBe(true)
  expect(toolRecovery([first, second, denied, { info: { role: "user" }, parts: [] }])).toBeUndefined()
})

test("verification duration alone is not progress even when a failing suite exits zero", () => {
  const verify = (duration: number, diagnostic: string, ok = false) => ({
    info: first.info,
    parts: [
      {
        type: "tool",
        tool: "run_verification",
        state: {
          input: { action: "run", id: "unit" },
          status: "completed",
          metadata: { exit: 0, ok, durationMs: duration },
          output: `command: bun test\nresult: failed (1 failed, ${duration}ms)\n\n<verification_output>\n${diagnostic}`,
        },
      },
    ],
  })
  const previous = verify(8, "case A")
  expect(toolRecovery([previous, verify(13, "case A")])?.tool).toBe("run_verification")
  expect(toolRecovery([previous, verify(13, "case B")])).toBeUndefined()
  expect(toolRecovery([previous, verify(13, "case A", true)])).toBeUndefined()
})
