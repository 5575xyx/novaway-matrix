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
  const failures: string[] = []
  for (const pattern of [/^\s*(?:FAIL|✕|×)\s+(.+)$/gm, /^\s*(?:FAILED)\s+(.+)$/gm, /^\s*--- FAIL:\s+(.+)$/gm]) {
    for (const match of output.matchAll(pattern)) {
      const name = match[1]?.trim()
      if (name && failures.length < 10 && !failures.includes(name)) failures.push(name)
    }
  }

  const bun = /^\s*(\d+) pass\s*\n(?:\s*(\d+) skip\s*\n)?\s*(\d+) fail\s*$/m.exec(output)
  if (bun) return { passed: Number(bun[1]), skipped: Number(bun[2] ?? 0), failed: Number(bun[3]), failures }
  const counts = /^\s*Tests(?:\s*:\s*|\s+)(\d+ (?:failed|skipped|passed|todo|pending)(?:\s*[,|]\s*\d+ (?:failed|skipped|passed|todo|pending))*)/im.exec(output)
  if (counts) {
    const count = (kind: string) => Number(new RegExp("(\\d+) " + kind, "i").exec(counts[1]!)?.[1] ?? 0)
    return { passed: count("passed"), failed: count("failed") || undefined, skipped: count("skipped") + count("todo") + count("pending") || undefined, failures }
  }
  if (/\b(?:ran 0 tests?|no tests? (?:found|ran|collected)|collected 0 items|tests:\s*0 total)\b/i.test(output))
    return { passed: 0, failures }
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

  const cargo = /test result: [A-Za-z]+\.\s*([0-9]+) passed;\s*([0-9]+) failed/.exec(output)
  if (cargo) return { passed: Number(cargo[1]), failed: Number(cargo[2]), failures }

  // Go: count "ok <pkg>" / "--- FAIL"
  if (output.includes("ok ") || output.includes("--- FAIL")) {
    const failed = failures.length
    return failed > 0 ? { failed, failures } : { passed: undefined, failures }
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
export function passedExecution(metadata: unknown, output: string) {
  if (!metadata || typeof metadata !== "object") return false
  const record = metadata as Record<string, unknown>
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
