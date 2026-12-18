import { stripVTControlCharacters } from "node:util"
import { isRecord } from "../util/record"

/**
 * 测试输出解析：把常见框架的输出压成一行结论。
 *
 * 已知失败、零用例和全跳过不能只凭退出码判定成功。
 */
export type VerifyOutcome = {
  ok: boolean
  exitCode: number | null
  /** 通过 / 失败的用例数（能解析出来时）。 */
  passed?: number
  failed?: number
  skipped?: number
  /** 一行摘要。 */
  summary: string
  /** 失败用例名（能解析出来时，最多 10 条）。 */
  failures: string[]
}

export function parseSummary(output: string): Pick<VerifyOutcome, "passed" | "failed" | "skipped" | "failures"> {
  output = stripVTControlCharacters(output).replaceAll("\r\n", "\n")
  const failures: string[] = []
  for (const pattern of [/^\s*(?:FAIL|✕|×)\s+(.+)$/gm, /^\s*(?:FAILED)\s+(.+)$/gm, /^\s*--- FAIL:\s+(.+)$/gm]) {
    for (const match of output.matchAll(pattern)) {
      const name = match[1]?.trim()
      if (name && failures.length < 10 && !failures.includes(name)) failures.push(name)
    }
  }

  if (/^error: regex .* matched 0 tests\./m.test(output)) return { passed: 0, failures }
  const bun = /^[ \t]*(\d+) pass[ \t]*\n((?:[ \t]*\d+ (?:skip|todo|filtered out)[ \t]*\n)*)([ \t]*\d+) fail[ \t]*(?:\n[ \t]*(\d+) errors?[ \t]*)?$/gm
  const suites = [...output.matchAll(bun)]
  if (suites.length) {
    const totals = { passed: 0, skipped: 0, failed: 0, failures }
    for (const suite of suites) {
      totals.passed += Number(suite[1])
      totals.failed += Number(suite[3]) + Number(suite[4] ?? 0)
      for (const pending of suite[2].matchAll(/(\d+) (?:skip|todo)/g)) totals.skipped += Number(pending[1])
    }
    return totals
  }
  const counts = [...output.matchAll(/^\s*Tests(?:\s*:\s*|\s+)(\d+ (?:failed|skipped|passed|todo|pending)(?:\s*[,|]\s*\d+ (?:failed|skipped|passed|todo|pending))*)/gim)]
  if (counts.length) {
    const count = (kind: string) => counts.reduce((total, row) =>
      total + Number(new RegExp("(\\d+) " + kind, "i").exec(row[1])?.[1] ?? 0), 0)
    return { passed: count("passed"), failed: count("failed") || undefined, skipped: count("skipped") + count("todo") + count("pending") || undefined, failures }
  }
  if (/\b(?:ran 0 tests?|no tests? (?:found|ran|collected)|collected 0 items|tests:\s*0 total)\b/i.test(output))
    return { passed: 0, failures }
  const cargo = [...output.matchAll(/^test result: [A-Za-z]+\.\s*([0-9]+) passed;\s*([0-9]+) failed/gm)]
  if (cargo.length) {
    return {
      passed: cargo.reduce((sum, row) => sum + Number(row[1]), 0),
      failed: cargo.reduce((sum, row) => sum + Number(row[2]), 0),
      failures,
    }
  }
  const node = /^(?:#|ℹ)\s+pass\s+(\d+)\s*\n(?:#|ℹ)\s+fail\s+(\d+)\s*$/mu.exec(output)
  if (node) return { passed: Number(node[1]), failed: Number(node[2]), failures }
  const skipped = /(?:^|=)\s*(\d+) skipped(?: in |\s*$)/m.exec(output)
  if (skipped && !/\d+ passed/.test(output)) return { passed: 0, skipped: Number(skipped[1]), failures }
  const pytest = /([0-9]+) failed,\s*([0-9]+) passed(?:,\s*([0-9]+) skipped)?/.exec(output)
  if (pytest) {
    return {
      failed: Number(pytest[1]),
      passed: Number(pytest[2]),
      skipped: pytest[3] ? Number(pytest[3]) : undefined,
      failures,
    }
  }
  const pytestPass = /([0-9]+) passed(?:,\s*([0-9]+) skipped)?/.exec(output)
  if (pytestPass && !output.includes("failed")) {
    return { passed: Number(pytestPass[1]), skipped: pytestPass[2] ? Number(pytestPass[2]) : undefined, failures }
  }

  const failedOnly = /^(?:=+\s*)?([1-9]\d*) (?:failed|errors?)(?: in |\s*=*$)/m.exec(output)
  if (failedOnly) return { passed: 0, failed: Number(failedOnly[1]), failures }

  // Go: count "ok <pkg>" / "--- FAIL"
  if (/^(?:ok|FAIL)[ \t]+\S+[ \t]+(?:[\d.]+s|\(cached\))/m.test(output) || output.includes("--- FAIL")) {
    const packages = [...output.matchAll(/^ok[ \t]+\S+[ \t]+(?:[\d.]+s|\(cached\))(.*)$/gm)]
    const passed = packages.filter((row) => !row[1].includes("[no tests to run]")).length
    return { passed, failed: failures.length, failures }
  }

  return { failures }
}

export function summarize(input: { output: string; exitCode: number | null; timedOut?: boolean }): VerifyOutcome {
  const parsed = parseSummary(input.output)
  const ok = !input.timedOut && input.exitCode === 0 && (parsed.failed ?? 0) === 0 && parsed.passed !== 0 && !parsed.failures.length
  const parts: string[] = []
  if (input.timedOut) parts.push("timed out")
  if (parsed.passed !== undefined) parts.push(parsed.passed + " passed")
  if (parsed.failed !== undefined) parts.push(parsed.failed + " failed")
  if (parsed.skipped !== undefined) parts.push(parsed.skipped + " skipped")
  if (parts.length === 0) parts.push(ok ? "passed" : "failed (exit " + (input.exitCode ?? "?") + ")")
  return { ok, exitCode: input.exitCode, ...parsed, summary: parts.join(", ") }
}

/** Only a finished foreground command with a numeric zero exit may supply a test pass. */
export function passedExecution(record: unknown, output: string) {
  if (!isRecord(record)) return false
  if (record.exit !== 0 || record.background === true || record.ok === false || record.timedOut || record.cancelled)
    return false
  if (record.passed === 0 || record.failed || (Array.isArray(record.failures) && record.failures.length)) return false
  return summarize({ output, exitCode: record.exit }).ok
}

/** 失败时给模型看的尾部输出（保留最近的报错上下文）。 */
export function tail(output: string, lines = 80) {
  const all = output.split(/\r?\n/)
  if (all.length <= lines) return output
  return "...(truncated)\n" + all.slice(-lines).join("\n")
}
