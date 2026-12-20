import { stripVTControlCharacters } from "node:util"
import { createHash } from "node:crypto"
import { isRecord } from "../util/record"

/**
 * 测试输出解析：把常见框架的输出压成一行结论。
 *
 * 已知失败、零用例和全跳过不能只凭退出码判定成功。
 */
export type VerifyOutcome = {
  caseIds?: { failed: string[]; passed: string[]; skipped: string[]; filtered: number; truncated: boolean }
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
  const cases = emptyCases()
  collectCases(output, cases, { file: "", recap: false }, includePassed, Infinity)
  return cases
}

const caseLimit = 2048

export function recordedSummary(output: string, verification?: Record<string, unknown>) {
  const visible = parseSummary(output)
  if (!verification) return visible
  return {
    failures: visible.failures,
    passed: typeof verification.passed === "number" ? verification.passed : visible.passed,
    failed: Math.max(visible.failed ?? 0, typeof verification.failed === "number" ? verification.failed : 0),
    skipped: Math.max(visible.skipped ?? 0, typeof verification.skipped === "number" ? verification.skipped : 0),
  }
}

function emptyCases() {
  return { failed: new Set<string>(), passed: new Set<string>(), skipped: new Set<string>(), filtered: 0, truncated: false }
}

function collectCases(
  output: string, cases: ReturnType<typeof emptyCases>, source: { file: string; recap: boolean },
  includePassed: boolean, limit: number,
) {
  for (const line of stripVTControlCharacters(output).split(/\r?\n/)) {
    const header = /^(.+\.[cm]?[jt]sx?):$/i.exec(line)
    if (header) source.file = header[1].replaceAll("\\", "/")
    // Bun repeats failures without file paths after the final file.
    if (/^\d+ tests? (?:failed|skipped|todo):$/i.test(line)) {
      source.recap = true
      continue
    }
    if (!line.startsWith("(")) source.recap = false
    const omitted = /^\s*(\d+) filtered out\s*$/.exec(line)
    if (omitted) cases.filtered += Number(omitted[1])
    const row = /^\((fail|skip|todo|pass)\) (.+)$/.exec(line)
    if (!row || source.recap || (row[1] === "pass" && !includePassed)) continue
    const name = row[2].replace(/ \[\d+(?:\.\d+)?(?:ms|s)\]$/, "")
    // Names may contain private fixture data. Keep only local comparison keys.
    const id = createHash("sha256").update(JSON.stringify([source.file, name])).digest("hex")
    const ids = row[1] === "fail" ? cases.failed : row[1] === "pass" ? cases.passed : cases.skipped
    if (ids.size < limit) ids.add(id)
    else if (!ids.has(id)) cases.truncated = true
  }
}

// Only the built-in verifier supplies a full-stream index. Older records
// and direct shell tools retain their original visible-output semantics.
export function recordedCases(output: string, includePassed: boolean, saved: unknown) {
  const valid = (ids: unknown): ids is string[] => Array.isArray(ids) && ids.length <= caseLimit &&
    ids.every((id) => typeof id === "string" && /^[0-9a-f]{64}$/.test(id))
  if (!isRecord(saved) || !valid(saved.failed) || !valid(saved.passed) || !valid(saved.skipped) ||
    typeof saved.filtered !== "number" || !Number.isSafeInteger(saved.filtered) || saved.filtered < 0 ||
    typeof saved.truncated !== "boolean") return bunCases(output, includePassed)
  return {
    failed: new Set(saved.failed), skipped: new Set(saved.skipped),
    passed: new Set(includePassed ? saved.passed : []), filtered: saved.filtered, truncated: saved.truncated,
  }
}

const noTests = /^[ \t=]*(?:ran 0 tests?|no tests? (?:found|ran|collected)|collected 0 items|tests:\s*0 total)\b/im
const unmatched = /^error: regex .* matched 0 tests\./m

export function parseSummary(output: string): Pick<VerifyOutcome, "passed" | "failed" | "skipped" | "failures"> {
  output = stripVTControlCharacters(output).replaceAll("\r\n", "\n")
  const failures: string[] = []
  for (const pattern of [/^\s*(?:FAIL|✕|×)\s+(.+)$/gm, /^\s*(?:FAILED)\s+(.+)$/gm, /^\s*--- FAIL:\s+(.+)$/gm]) {
    for (const match of output.matchAll(pattern)) {
      const name = match[1]?.trim()
      if (name && failures.length < 10 && !failures.includes(name)) failures.push(name)
    }
  }

  if (unmatched.test(output)) return { passed: 0, failures }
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
  // A Bun trailer such as "1 error" also looks like a standalone pytest summary.
  for (const line of output.replace(bun, "").split("\n")) {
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
  if (noTests.test(output))
    return { ...totals, passed: 0 }
  if (found) return totals

  return { failures }
}

// Keep multiline Bun and Node counters together across arbitrary stream chunks.
// Parse complete blocks once, independently of the display tail.
export function summaryCollector() {
  const cases = emptyCases()
  const totals = { passed: 0, failed: 0, skipped: 0, failures: [] as string[] }
  let found = false
  let empty = false
  let incomplete = false
  const consume = (block: string) => {
    const parsed = parseSummary(block)
    if (parsed.passed !== undefined) found = true
    if (parsed.passed === 0) {
      const text = stripVTControlCharacters(block)
      if (noTests.test(text) || unmatched.test(text)) empty = true
    }
    totals.passed += parsed.passed ?? 0
    totals.failed += parsed.failed ?? 0
    totals.skipped += parsed.skipped ?? 0
    for (const name of parsed.failures) {
      if (totals.failures.length < 10 && !totals.failures.includes(name)) totals.failures.push(name)
    }
  }
  const stream = () => {
    let pending = ""
    const source = { file: "", recap: false }
    const read = (block: string) => {
      collectCases(block, cases, source, true, caseLimit)
      consume(block)
    }
    return (text: string, end = false) => {
      if (incomplete) return
      pending += text
      if (!end && pending.length < 256 * 1024) return
      if (pending.length > 2 * 1024 * 1024 && pending.indexOf("\n") > 2 * 1024 * 1024) {
        incomplete = true
        return
      }
      if (end) {
        read(pending)
        pending = ""
        return
      }
      // Leave the partial line and any preceding counter block for the next read.
      let cut = pending.lastIndexOf("\n")
      while (cut > 0) {
        const start = pending.lastIndexOf("\n", cut - 1) + 1
        const line = stripVTControlCharacters(pending.slice(start, cut)).trim()
        if (!/^(?:\d+ (?:pass|skip|todo|filtered out|fail)|(?:#|ℹ)\s+(?:pass|fail|cancelled|skipped|todo)\s+\d+)$/.test(line)) break
        cut = start - 1
        if (/^(?:\d+ pass|(?:#|ℹ)\s+pass\s+\d+)$/.test(line)) break
      }
      if (cut >= 0) {
        read(pending.slice(0, cut + 1))
        pending = pending.slice(cut + 1)
      }
      if (pending.length > 2 * 1024 * 1024) incomplete = true
    }
  }
  const stdout = stream()
  const stderr = stream()
  return {
    stdout, stderr,
    finish(input: { exitCode: number | null; timedOut?: boolean }) {
      stdout("", true)
      stderr("", true)
      const parsed = found ? { ...totals, passed: empty ? 0 : totals.passed } : { failures: totals.failures }
      const result = outcome(input, parsed)
      if (incomplete) return { ...result, ok: false, summary: "verification output exceeded the parser limit" }
      if (cases.failed.size || cases.skipped.size || cases.passed.size || cases.filtered) {
        result.caseIds = {
          failed: [...cases.failed], passed: [...cases.passed], skipped: [...cases.skipped],
          filtered: cases.filtered, truncated: cases.truncated,
        }
      }
      return result
    },
  }
}

export function summarize(input: { output: string; exitCode: number | null; timedOut?: boolean }): VerifyOutcome {
  return outcome(input, parseSummary(input.output))
}

function outcome(input: { exitCode: number | null; timedOut?: boolean }, parsed: ReturnType<typeof parseSummary>): VerifyOutcome {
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
