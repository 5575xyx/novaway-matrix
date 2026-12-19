import { stripVTControlCharacters } from "node:util"
import { createHash } from "node:crypto"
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

// Compare only explicit Bun result lines. Missing names (e.g. a truncated
// reporter or renamed test) do not by themselves prove a skip.
export function bunCases(output: string, includePassed = false) {
  const failed = new Set<string>()
  const skipped = new Set<string>()
  const passed = new Set<string>()
  let file = ""
  let filtered = 0
  for (const line of stripVTControlCharacters(output).split(/\r?\n/)) {
    const header = /^(.+\.[cm]?[jt]sx?):$/i.exec(line)
    if (header) file = header[1].replaceAll("\\", "/")
    const omitted = /^\s*(\d+) filtered out\s*$/.exec(line)
    if (omitted) filtered += Number(omitted[1])
    const row = /^\((fail|skip|todo|pass)\) (.+)$/.exec(line)
    if (!row || (row[1] === "pass" && !includePassed)) continue
    const name = row[2].replace(/ \[\d+(?:\.\d+)?(?:ms|s)\]$/, "")
    // Names may contain private fixture data. Keep only local comparison keys.
    const id = createHash("sha256").update(JSON.stringify([file, name])).digest("hex")
    if (row[1] === "fail") failed.add(id)
    else if (row[1] === "pass") passed.add(id)
    else skipped.add(id)
  }
  return { failed, skipped, passed, filtered }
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
  // A workspace script can invoke several different test frameworks. Read
  // the entire output before deciding whether the run was successful.
  const totals = { passed: 0, failed: 0, skipped: 0, failures }
  let found = false
  for (const suite of output.matchAll(bun)) {
    found = true
    totals.passed += Number(suite[1])
    totals.failed += Number(suite[3]) + Number(suite[4] ?? 0)
    for (const pending of suite[2].matchAll(/(\d+) (?:skip|todo)/g)) totals.skipped += Number(pending[1])
  }
  const node = /^(?:#|ℹ)[ \t]+pass[ \t]+(\d+)[ \t]*\n(?:#|ℹ)[ \t]+fail[ \t]+(\d+)[ \t]*((?:\n(?:#|ℹ)[ \t]+(?:cancelled|skipped|todo)[ \t]+\d+[ \t]*)*)$/gmu
  for (const row of output.matchAll(node)) {
    found = true
    totals.passed += Number(row[1])
    totals.failed += Number(row[2])
    for (const pending of row[3].matchAll(/(cancelled|skipped|todo)[ \t]+(\d+)/g)) {
      if (pending[1] === "cancelled") totals.failed += Number(pending[2])
      else totals.skipped += Number(pending[2])
    }
  }
  for (const row of output.matchAll(/^test result: [A-Za-z]+\.\s*(\d+) passed;\s*(\d+) failed(?:;\s*(\d+) ignored)?/gm)) {
    found = true
    totals.passed += Number(row[1])
    totals.failed += Number(row[2])
    totals.skipped += Number(row[3] ?? 0)
  }
  for (const line of output.split("\n")) {
    // Avoid treating a test name or a quoted example as a pytest result.
    const counts = /^[ \t]*Tests(?:\s*:\s*|\s+)(\d+ .*)$/i.exec(line)?.[1] ??
      /^\s*(?:=+\s*)?(\d+ (?:passed|failed|skipped|errors?|xfailed|xpassed|deselected|warnings?)(?:,\s*\d+ \w+)*)(?: in [\d.]+s.*|\s*=*\s*)$/i.exec(line)?.[1]
    if (!counts) continue
    for (const match of counts.matchAll(/\b(\d+) (passed|failed|skipped|todo|pending|errors?|xfailed)\b/gi)) {
      const kind = match[2].toLowerCase()
      const count = Number(match[1])
      if (kind.startsWith("error") && !count) continue
      found = true
      if (kind === "passed") totals.passed += count
      else if (kind === "failed" || kind.startsWith("error")) totals.failed += count
      else totals.skipped += count
    }
  }
  const packages = [...output.matchAll(/^ok[ \t]+\S+[ \t]+(?:[\d.]+s|\(cached\))(.*)$/gm)]
  if (packages.length || /^--- FAIL:/m.test(output)) {
    found = true
    totals.passed += packages.filter((row) => !row[1].includes("[no tests to run]")).length
    totals.failed += Math.max(
      [...output.matchAll(/^--- FAIL:/gm)].length,
      [...output.matchAll(/^FAIL[ \t]+\S+[ \t]+[\d.]+s/gm)].length,
    )
  }
  if (/^[ \t=]*(?:ran 0 tests?|no tests? (?:found|ran|collected)|collected 0 items|tests:\s*0 total)\b/im.test(output))
    return { ...totals, passed: 0 }
  if (found) return totals

  return { failures }
}

export function summarize(input: { output: string; exitCode: number | null; timedOut?: boolean }): VerifyOutcome {
  const parsed = parseSummary(input.output)
  const ok = !input.timedOut && input.exitCode === 0 && (parsed.failed ?? 0) === 0 && parsed.passed !== 0 && !parsed.failures.length
  const parts: string[] = []
  if (input.timedOut) parts.push("timed out")
  if (parsed.passed !== undefined) parts.push(parsed.passed + " passed")
  if (parsed.failed) parts.push(parsed.failed + " failed")
  if (parsed.skipped) parts.push(parsed.skipped + " skipped")
  if (input.exitCode !== 0 && !input.timedOut && parts.length && !parsed.failed)
    parts.push(input.exitCode === null ? "interrupted" : "exit " + input.exitCode)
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
