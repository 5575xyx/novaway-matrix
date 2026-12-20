import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { bunCases, parseSummary, passedExecution, recordedCases, summarize, summaryCollector, tail } from "@/verify/summary"
import { tmpdir } from "../fixture/fixture"
import { run } from "@/verify/runner"

describe("verify.summary", () => {
  test("streamed case identities preserve file scope across chunks and ignore Bun recaps", () => {
    const log = summaryCollector()
    log.stderr("src\\billing.test.ts:\n" + "trace\n".repeat(50000))
    log.stdout("other.test.ts:\n(pass) refund\n")
    log.stderr("(fail) refund [1.2ms]\nsrc/login.test.ts:\n(pass) refund\n\n1 tests failed:\n")
    log.stderr("(fail) refund [1.2ms]\n\n2 pass\n1 fail")
    const saved = log.finish({ exitCode: 1 }).caseIds
    const restored = recordedCases("", true, JSON.parse(JSON.stringify(saved)))
    const expected = bunCases("src/billing.test.ts:\n(fail) refund")
    expect(restored.failed).toEqual(expected.failed)
    expect(restored.passed.size).toBe(2)
    for (const id of expected.failed) expect(restored.passed.has(id)).toBe(false)
    expect(JSON.stringify(saved)).not.toContain("refund")
    expect(JSON.stringify(saved)).not.toContain("billing")
    expect(recordedCases("src/billing.test.ts:\n(fail) refund", true, { ...saved, failed: ["bad"] }).failed)
      .toEqual(expected.failed)
  })

  test("large case indexes stay bounded and disclose incomplete coverage", () => {
    const log = summaryCollector()
    log.stdout(Array.from({ length: 2050 }, (_, i) => "(pass) sample " + i).join("\n") + "\n2050 pass\n0 fail")
    const result = log.finish({ exitCode: 0 })
    expect(result.passed).toBe(2050)
    expect(result.caseIds?.passed).toHaveLength(2048)
    expect(result.caseIds?.truncated).toBe(true)
  })
  test("real verbose verification keeps early suite failures after the display tail rolls over", async () => {
    await using dir = await tmpdir()
    await Bun.write(path.join(dir.path, "verbose.ts"), [
      'console.log("2 pass\\n1 fail")',
      'console.log(("x".repeat(2048) + "\\n").repeat(1100))',
      'console.log("7 pass\\n0 fail")',
    ].join("\n"))
    const result = await run({ command: "bun verbose.ts", cwd: dir.path, timeoutMs: 15000 })
    expect(result).toMatchObject({ ok: false, exitCode: 0, passed: 9, failed: 1 })
    expect(result.output).not.toContain("1 fail")
    expect(result.output).toContain("7 pass")
  }, 20_000)

  test("stream boundaries preserve counters and separate interleaved diagnostics", () => {
    const log = summaryCollector()
    log.stdout("x".repeat(256 * 1024 - 12) + "\n2 pass\r\n1 sk")
    log.stderr("ℹ pass 3\nℹ fail 0\nℹ cancelled 1\n")
    log.stdout("ip\r\n0 fail\r\n1 error\n")
    log.stdout("trace\n".repeat(50000) + "4 pass\n0 fail")
    expect(log.finish({ exitCode: 0 })).toMatchObject({ passed: 9, failed: 2, skipped: 1, ok: false })
    const clean = summaryCollector()
    clean.stdout("1 pass\n0 fail\n" + "trace\n".repeat(50000))
    clean.stderr("test result: ok. 2 passed; 0 failed; 0 ignored")
    expect(clean.finish({ exitCode: 0 })).toMatchObject({ passed: 3, ok: true })
    const oversized = summaryCollector()
    oversized.stdout("x".repeat(2 * 1024 * 1024 + 1))
    oversized.stdout("\n1 pass\n0 fail")
    expect(oversized.finish({ exitCode: 0 }).ok).toBe(false)
  })
  test("combines suites across workspaces even when test runners differ", () => {
    const suites = [
      "2 pass\n0 fail",
      "Tests: 3 passed, 3 total",
      "test result: ok. 4 passed; 0 failed; 1 ignored",
      "# pass 1\n# fail 0",
      "# pass 2\n# fail 1",
      "=== 2 passed, 1 skipped, 1 error in 0.05s ===",
    ]
    for (const output of [suites.join("\n"), suites.toReversed().join("\n")]) {
      expect(summarize({ output, exitCode: 0 })).toMatchObject({ passed: 14, failed: 2, skipped: 2, ok: false })
    }
    expect(passedExecution({ exit: 0 }, "2 pass\n0 fail\nTests: 1 failed, 1 total")).toBe(false)
    expect(parseSummary("example: 12 passed in 0.02s").passed).toBeUndefined()
    expect(parseSummary("(pass) handles no tests found\n1 pass\n0 fail").passed).toBe(1)
    expect(parseSummary("# pass 1\n# fail 0\n# cancelled 0\n# skipped 3\n# todo 2").skipped).toBe(5)
    expect(passedExecution({ exit: 0 }, "ℹ pass 1\nℹ fail 0\nℹ cancelled 1")).toBe(false)
  })
  test("a passing suite cannot hide a later failure", () => {
    for (const output of [
      "Tests: 4 passed, 4 total\nTests: 1 failed, 1 total",
      "test result: ok. 4 passed; 0 failed\n test binary\ntest result: FAILED. 0 passed; 1 failed",
      "# pass 4\n# fail 1",
      "ℹ pass 4\nℹ fail 1",
      "=== 1 failed in 0.05s ===",
      "ok \texample.org/main\t0.02s\nFAIL\texample.org/other\t0.4s",
    ]) expect(passedExecution({ exit: 0 }, output)).toBe(false)
    expect(parseSummary("ok \texample.org/app\t(cached)").passed).toBe(1)
    expect(parseSummary("ok \texample.org/app\t0.02s [no tests to run]").passed).toBe(0)
    expect(parseSummary("0 errors").passed).toBeUndefined()
  })
  test("Bun filtered runs and pending tests cannot hide failures behind exit zero", () => {
    for (const output of [
      " 1 pass\n 100 filtered out\n 1 fail",
      " 0 pass\n 1 skip\n 1 todo\n 1 fail",
      " 0 pass\n 3 todo\n 0 fail",
      'error: regex "nothing" matched 0 tests. Searched 1 file (skipping 4 tests) [2.41s]',
      " 3 pass\n 0 fail\n 1 error",
      "\x1b[32m 3 pass\x1b[0m\r\n 2 filtered out\r\n\x1b[31m 1 fail\x1b[0m",
      " 3 pass\n 0 fail\nRan 3 tests across 1 file. [1.20s]\n 2 pass\n 1 fail",
    ]) {
      expect(passedExecution({ exit: 0 }, output)).toBe(false)
    }
    expect(summarize({ output: " 2 pass\n 1 skip\n 1 todo\n 8 filtered out\n 0 fail", exitCode: 0 }))
      .toMatchObject({ ok: true, passed: 2, skipped: 2, failed: 0 })
    expect(passedExecution({ exit: 0 }, "build finished in 1.2s")).toBe(true)
  })
  test("an already cancelled verification cannot start a child", async () => {
    const result = await run({ command: "echo unexpected", cwd: process.cwd(), signal: AbortSignal.abort() })
    expect(result).toMatchObject({ exitCode: null, ok: false, summary: "cancelled", cancelled: true, output: "" })
  })
  test("never coerces an interrupted, cancelled or missing exit into a pass", () => {
    for (const meta of [{}, { exit: null }, { exit: "0" }, { exit: 0, cancelled: true }, { exit: 0, background: true }, { exit: 0, passed: 0 }, { exit: 0, ok: false }]) {
      expect(passedExecution(meta, "ok")).toBe(false)
    }
    expect(passedExecution({ exit: 0 }, "Tests: 1 failed, 2 passed")).toBe(false)
    expect(passedExecution({ exit: 0 }, "Tests: 2 passed")).toBe(true)
  })
  test.each(["0 pass\n2 skip\n0 fail", "1 pass\n1 fail", "Tests: 4 skipped, 4 total", "Tests  2 skipped (2)", "Ran 0 tests", "===== 5 skipped in 0.2s ====="])("rejects false success with exit zero: %s", (output) => {
    expect(summarize({ output, exitCode: 0 }).ok).toBe(false)
  })
  test("allows partial skips with executed passing cases", () => {
    expect(summarize({ output: "3 pass\n1 skip\n0 fail", exitCode: 0 })).toMatchObject({ ok: true, passed: 3, skipped: 1 })
  })
  test("parses jest counts", () => {
    const parsed = parseSummary("Tests:       1 failed, 12 passed, 13 total")
    expect(parsed.failed).toBe(1)
    expect(parsed.passed).toBe(12)
  })

  test("parses vitest counts", () => {
    const parsed = parseSummary("Tests  2 failed | 10 passed (12)")
    expect(parsed.failed).toBe(2)
    expect(parsed.passed).toBe(10)
  })

  test("parses pytest counts", () => {
    const parsed = parseSummary("===== 1 failed, 7 passed, 2 skipped in 0.42s =====")
    expect(parsed.failed).toBe(1)
    expect(parsed.passed).toBe(7)
    expect(parsed.skipped).toBe(2)
  })

  test("parses cargo counts", () => {
    const parsed = parseSummary("test result: FAILED. 4 passed; 1 failed; 0 ignored")
    expect(parsed.passed).toBe(4)
    expect(parsed.failed).toBe(1)
  })

  test("collects failing case names", () => {
    const parsed = parseSummary(["FAIL  src/a.test.ts > adds numbers", "--- FAIL: TestLogin (0.01s)"].join("\n"))
    expect(parsed.failures).toContain("src/a.test.ts > adds numbers")
    expect(parsed.failures).toContain("TestLogin (0.01s)")
  })

  test("summarizes pass and failure", () => {
    expect(summarize({ output: "Tests  5 passed (5)", exitCode: 0 })).toMatchObject({
      ok: true,
      passed: 5,
      summary: "5 passed",
    })
    expect(summarize({ output: "", exitCode: 2 })).toMatchObject({ ok: false, summary: "failed (exit 2)" })
    expect(summarize({ output: "", exitCode: null, timedOut: true })).toMatchObject({
      ok: false,
      summary: "timed out",
    })
  })

  test("refuses to execute when an enabled sandbox has no backend", async () => {
    if (process.platform === "linux" && Bun.which("bwrap")) return
    if (process.platform === "darwin" && Bun.which("sandbox-exec")) return
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "novaway-verify-sandbox-"))
    const marker = path.join(cwd, "must-not-exist")
    try {
      const result = await run({
        command: `"${process.execPath}" -e "require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')"`,
        cwd,
        timeoutMs: 1000,
        sandbox: { enabled: true },
      })
      expect(result.ok).toBe(false)
      expect(result.exitCode).not.toBe(0)
      expect(
        await fs.access(marker).then(
          () => true,
          () => false,
        ),
      ).toBe(false)
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  })

  test("tails long output", () => {
    const output = Array.from({ length: 200 }, (_, index) => "line " + index).join("\n")
    const result = tail(output, 10)
    expect(result.startsWith("...(truncated)")).toBe(true)
    expect(result).toContain("line 199")
  })
})
