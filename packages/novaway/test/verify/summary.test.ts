import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { parseSummary, passedExecution, summarize, tail } from "@/verify/summary"
import { run } from "@/verify/runner"

describe("verify.summary", () => {
  test("an already cancelled verification cannot start a child", async () => {
    const result = await run({ command: "echo unexpected", cwd: process.cwd(), signal: AbortSignal.abort() })
    expect(result).toMatchObject({ exitCode: null, ok: false, summary: "cancelled", output: "" })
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
