import { Option } from "effect"
import path from "node:path"
import { createHash } from "node:crypto"
import { stripVTControlCharacters } from "node:util"
import { canonicalJson } from "../dynamic-workflow/engine/hash"
import { parseSummary, passedExecution } from "../verify/summary"
import { cliTask, criterionIssues, rejectsBlank, requestedTests, screenshotReview, type Criterion, type ScreenshotReview } from "./goal-criteria"
import { testEvidence, unresolvedTests } from "./tool-recovery"

/**
 * Completion gate for non-trivial work.
 *
 * Mirrors Claude Code's verification-agent contract: once a turn changes
 * enough of the project, "done" is not something the working agent may
 * declare on its own. A separate read-only subagent must inspect the change
 * and report a verdict with command-level evidence.
 *
 * The parser here is deliberately strict. A `VERDICT: PASS` without a
 * `### Check:` block that records both the command and the observed output is
 * rejected, because that is exactly the shape of a hallucinated pass.
 */

export type Verdict = "PASS" | "FAIL" | "PARTIAL"
export type EffectiveVerdict = Verdict | "UNVERIFIED"

export type VerificationCheck = {
  criterion?: string
  title: string
  kind: "check" | "probe"
  commandRun?: string
  outputObserved?: string
  result?: Verdict
}

export type VerificationReport = {
  declared?: Verdict
  verdict: EffectiveVerdict
  checks: VerificationCheck[]
  adversarialProbes: number
  violations: string[]
}

const SECTION_HEADER = /^#{2,4}\s*(Check|Adversarial probe|检查|对抗性验证|对抗验证|对抗性探测)\s*[:：]\s*(.*)$/i
const VERDICT_LINE = /^\s*(?:\*\*)?VERDICT\s*:\s*(PASS|FAIL|PARTIAL)(?:\*\*)?\s*$/i
const FIELD = (names: string[]) =>
  new RegExp(`^\\s*(?:[-*+]\\s+)?(?:\\*\\*)?(?:${names.join("|")})(?:\\*\\*)?\\s*[:：]\\s*(.*)$`, "i")
const RESULT_VALUE = /^(PASS|FAIL|PARTIAL)\b/i

const COMMAND_FIELD = FIELD(["Command run", "执行的命令", "运行命令"])
const CRITERION_FIELD = FIELD(["Criterion", "验收项"])
const OUTPUT_FIELD = FIELD(["Output observed", "观察到的输出", "输出"])
const RESULT_FIELD = FIELD(["Result", "结果"])

const trimValue = (value: string) => value.trim().replace(/^\*\*(?:\s+|$)/, "").replace(/^(`+|\*\*|["'])(.+)\1$/, "$2").trim()
const isMissing = (value: string | undefined) =>
  !value || value.length === 0 || /^(n\/a|none|not run|no command|未运行|无)$/i.test(value)
const asVerdict = (value: string | undefined): Verdict | undefined => {
  const upper = value?.toUpperCase()
  return upper === "PASS" || upper === "FAIL" || upper === "PARTIAL" ? upper : undefined
}

/**
 * Splits the report into `### Check:` / `### Adversarial probe:` sections and
 * extracts the three fields each section must contain.
 */
export function parseVerificationReport(text: string): VerificationReport {
  const violations: string[] = []
  const lines = text.split(/\r?\n/)
  const checks: VerificationCheck[] = []
  let declared: Verdict | undefined
  let failed = false

  let current: VerificationCheck | undefined
  let pending: "commandRun" | "outputObserved" | undefined
  let buffer: string[] = []

  const cleanBlock = (input: ReadonlyArray<string>) =>
    input
      .map((line) => line.replace(/^\s{0,6}/, ""))
      .filter((line) => !line.trim().startsWith("```"))
      .join("\n")
      .trim()
      .slice(0, 4000)

  const flushField = () => {
    if (pending && current && !current[pending]) {
      const value = cleanBlock(buffer)
      if (value) current[pending] = value
    }
    pending = undefined
    buffer = []
  }

  const flushSection = () => {
    flushField()
    if (current) checks.push(current)
    current = undefined
  }

  for (const line of lines) {
    const header = SECTION_HEADER.exec(line)
    if (header) {
      flushSection()
      current = {
        kind: /^(adversarial probe|对抗性验证|对抗验证|对抗性探测)$/i.test(header[1] ?? "") ||
          /^(?:对抗性探测|对抗性验证|adversarial probe)\s*(?:——|[:：-])\s*\S/i.test(header[2] ?? "") ? "probe" : "check",
        title: header[2]?.trim() ?? "",
      }
      continue
    }
    const verdict = VERDICT_LINE.exec(line)
    if (verdict) {
      flushField()
      if (declared) violations.push("multiple final verdicts")
      declared = asVerdict(verdict[1])
      if (declared === "FAIL") failed = true
      continue
    }
    const criterion = CRITERION_FIELD.exec(line)
    if (criterion && current && !pending) {
      if (current.criterion) violations.push("multiple criteria on one check")
      current.criterion = trimValue(criterion[1] ?? "")
      continue
    }
    const command = COMMAND_FIELD.exec(line)
    if (command) {
      flushField()
      const value = trimValue(command[1] ?? "")
      if (value && current) current.commandRun = value
      else pending = "commandRun"
      continue
    }
    const output = OUTPUT_FIELD.exec(line)
    if (output) {
      flushField()
      const value = trimValue(output[1] ?? "")
      if (value && current) current.outputObserved = value
      else pending = "outputObserved"
      continue
    }
    const result = RESULT_FIELD.exec(line)
    if (result) {
      flushField()
      if (current?.result) violations.push("multiple results for one check")
      const value = asVerdict(RESULT_VALUE.exec(trimValue(result[1] ?? ""))?.[1])
      if (current && value === "FAIL") failed = true
      if (value && current) current.result = value
      continue
    }
    if (pending) buffer.push(line)
  }
  flushSection()

  const evidenced = (check: VerificationCheck) => !isMissing(check.commandRun) && !isMissing(check.outputObserved)

  if (!declared) {
    violations.push("missing a final `VERDICT: PASS|FAIL|PARTIAL` line")
    return {
      declared,
      verdict: "UNVERIFIED",
      checks,
      adversarialProbes: checks.filter((check) => check.kind === "probe").length,
      violations,
    }
  }

  if (declared === "FAIL" || declared === "PARTIAL") {
    if (declared === "PARTIAL" && failed) violations.push("PARTIAL contradicts an explicit failure in the report")
    return {
      declared,
      verdict: failed ? "FAIL" : declared,
      checks,
      adversarialProbes: checks.filter((check) => check.kind === "probe").length,
      violations,
    }
  }

  const supporting = checks.filter((check) => check.kind === "check")
  const probes = checks.filter((check) => check.kind === "probe")
  if (supporting.length === 0) violations.push("PASS without any `### Check:` entry")
  if (probes.length === 0) violations.push("PASS without an adversarial probe")
  for (const check of checks) {
    if (check.result !== "PASS") {
      violations.push(`claim PASS while ${check.kind} "${check.title}" reports ${check.result ?? "no result"}`)
    }
    if (!evidenced(check)) {
      violations.push(`"${check.title}" has no command run + observed output`)
    }
  }

  return {
    declared,
    verdict: violations.length === 0 ? "PASS" : "UNVERIFIED",
    checks,
    adversarialProbes: probes.length,
    violations,
  }
}

export type EditRecord = { path: string; tool: string; at: number }

export type DeliveryTarget = { root: string; files: Set<string> }

export function deliveryTarget(root: string, edits: readonly EditRecord[], request: string): DeliveryTarget | undefined {
  if (!edits.length) return
  // Respect explicit branch-only delivery. The verification gate must never
  // turn a request for an isolated artifact into authorization to merge.
  if (/(?:只在|仅在|仅交付|只交付|保留在).{0,18}(?:worktree|独立工作区|子分支|集成分支)|(?:不要|禁止|无需|不必)合并(?=$|[，。！,\s]|到主分支|分支)|\b(?:do not merge(?=$|[.,!]| (?:into|the branch)\b)|leave (?:it |the changes )?in (?:the )?worktree)\b/iu.test(request)) return
  const files = new Set<string>()
  for (const edit of edits) {
    const target = path.resolve(root, edit.path)
    const relative = path.relative(root, target)
    if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) continue
    files.add(relative)
  }
  return { root, files }
}

const EDIT_TOOLS = new Set(["write", "edit", "multiedit", "patch", "apply_patch", "notebook_edit"])
const FILE_KEYS = ["filePath", "file_path", "path", "notebook_path", "target_file"]

type PartLike = {
  metadata?: { providerExecuted?: unknown }
  text?: string
  synthetic?: boolean
  ignored?: boolean
  type?: string
  tool?: string
  files?: readonly string[]
  state?: {
    attachments?: readonly { mime: string; url: string }[]
    metadata?: unknown
    output?: string
    status?: string
    input?: Record<string, unknown>
    time?: { start?: number; end?: number }
  }
}

type MessageLike = {
  info: { role?: string; error?: unknown; finish?: string; path?: { cwd?: string }; time?: { created: number; completed?: number } }
  parts: ReadonlyArray<PartLike>
}

const normalizeToolInput = Option.liftThrowable((text: string) => canonicalJson(JSON.parse(text)))

function matchesObservation(output: string, quote: string, minimum: number) {
  const source = output.replaceAll("\r\n", "\n")
  const excerpt = quote.replaceAll("\r\n", "\n").trim()
  if (!excerpt) return false
  if (source.trim() === excerpt) return true
  if (excerpt.replace(/\s/g, "").length < minimum) return false
  for (let i = source.indexOf(excerpt); i !== -1; i = source.indexOf(excerpt, i + 1)) {
    if (/^\d/.test(excerpt) && /\d/.test(source.charAt(i - 1))) continue
    if (/\d$/.test(excerpt) && /\d/.test(source.charAt(i + excerpt.length))) continue
    return true
  }
  return false
}

// Both provider annotations and the gate derive references from the original
// record. A newer execution (even with identical arguments) has a different ID.
export function evidenceRef(part: PartLike) {
  const state = part.state
  if (!state?.time?.end || state.status !== "completed" || !state.output || state.output.length > 24000 ||
    !["read", "bash", "powershell", "run_verification", "browser_screenshot", "computer_screenshot"].includes(part.tool ?? "")) return
  return "REF-" + createHash("sha256")
    .update(canonicalJson([part.tool, state.input ?? {}, state.time.start ?? 0, state.time.end]))
    .update(state.output).digest("hex").slice(0, 12)
}

// A later failed execution invalidates the previous output, including a tied result.
function latestExecutions(history: readonly MessageLike[], since: number) {
  const tests = new Map<string, NonNullable<ReturnType<typeof testEvidence>>[]>()
  const executions = new Map<string, {
    command?: string
    workspace?: string
    passedTests: boolean
    verifiedTotal?: number
    testDirectory?: string
    readFile?: string
    unresolvedTest?: string
    typeErrors?: number[]
    launchLine?: number
    output: string
    snapshots?: string[]
    ref?: string
    ok: boolean
    at: number
    screenshot: boolean
    viewport?: string
    overflowX?: number
  }>()
  for (const message of history) {
    if (message.info.role !== "assistant") continue
    for (const part of message.parts) {
      if (part.type !== "tool" || !part.tool || !part.state || part.metadata?.providerExecuted) continue
      if (["todowrite", "todoedit", "question"].includes(part.tool)) continue
      const state = part.state
      const start = state.time?.start
      if (start === undefined || start < since) continue
      const meta = state.metadata && typeof state.metadata === "object" ? state.metadata as Record<string, unknown> : {}
      const shell = ["bash", "shell", "powershell", "run_verification"].includes(part.tool)
      const command = shell ? meta.command ?? state.input?.command : part.tool + " " + canonicalJson(state.input ?? {})
      if (typeof command !== "string" || !command.trim()) continue
      const directory = part.tool === "run_verification" ? meta.cwd ?? "." : state.input?.workdir ?? state.input?.cwd ?? "."
      if (shell && typeof directory !== "string") continue
      const key = shell ? "shell:" + JSON.stringify([
        path.resolve(message.info.path?.cwd ?? ".", String(directory)), command.trim(),
      ]) : "tool:" + command.trim()
      const at = state.time?.end ?? start
      let passedTests = false
      // Collect before picking the newest result. Compaction and delegated
      // work can supply records in reverse chronological order.
      if (shell && state.status === "completed") {
        const run = testEvidence({
          type: "tool", tool: part.tool,
          state: { ...state, status: state.status, input: state.input ?? {}, metadata: meta },
        }, message.info.path?.cwd ?? ".")
        if (run) {
          passedTests = !run.failed && !!run.passedCount
          const group = tests.get(key) ?? []
          group.push(run)
          tests.set(key, group)
        }
      }
      const previous = executions.get(key)
      const output = state.output ?? ""
      const ok = state.status === "completed" && state.time?.end !== undefined && meta.background !== true &&
        meta.ok !== false && !meta.cancelled && !meta.timedOut && (!shell || passedExecution(meta, output))
      // Identical snapshot inputs capture different screens during an interaction.
      const snapshots = previous?.snapshots ?? []
      if (ok && (part.tool === "browser_snapshot" || part.tool === "browser_accessibility")) snapshots.push(output)
      if (previous && previous.at > at) continue
      const screenshot = (part.tool === "browser_screenshot" || part.tool === "computer_screenshot") &&
        state.attachments?.some((file) =>
          (file.mime === "image/png" && file.url.startsWith("data:image/png;base64,iVBORw0KGgo")) ||
          (file.mime === "image/jpeg" && file.url.startsWith("data:image/jpeg;base64,/9j/")),
        ) === true
      const layout = part.tool === "browser_screenshot" && meta.layout
      const metrics = layout && typeof layout === "object" ? layout : undefined
      const viewport = metrics && "width" in metrics && "height" in metrics &&
        typeof metrics.width === "number" && typeof metrics.height === "number"
        ? `${metrics.width}x${metrics.height}`
        : undefined
      executions.set(key, {
        passedTests,
        verifiedTotal: part.tool === "run_verification" && passedTests && meta.ok === true &&
          typeof meta.passed === "number" && Number.isSafeInteger(meta.passed) && meta.passed > 0 ? meta.passed : undefined,
        testDirectory: passedTests && message.info.path?.cwd
          ? path.resolve(message.info.path.cwd, String(directory)) : undefined,
        readFile: part.tool === "read" && typeof state.input?.filePath === "string" &&
          (message.info.path?.cwd || path.isAbsolute(state.input.filePath))
          ? path.resolve(message.info.path?.cwd ?? ".", state.input.filePath) : undefined,
        typeErrors: part.tool === "read" && Array.isArray(meta.typeErrors)
          ? meta.typeErrors.filter((code): code is number => Number.isInteger(code)).slice(0, 4) : undefined,
        launchLine: part.tool === "read" && typeof meta.launchLine === "number" && Number.isSafeInteger(meta.launchLine) &&
          meta.launchLine > 0 ? meta.launchLine : undefined,
        command: shell ? command.trim() : undefined,
        workspace: message.info.path?.cwd,
        ref: !screenshot && (part.tool === "browser_screenshot" || part.tool === "computer_screenshot")
          ? undefined : evidenceRef(part),
        snapshots, output, at, screenshot, viewport, ok: ok && (previous?.at !== at || previous.ok),
        overflowX: metrics && "overflowX" in metrics && typeof metrics.overflowX === "number" ? metrics.overflowX : undefined,
      })
    }
  }
  for (const [key, runs] of tests) {
    const latest = executions.get(key)
    const issue = unresolvedTests(runs)[0]
    if (!latest || !issue) continue
    latest.ok = false
    // A command that could not start is not necessarily a failed test.
    // Keep genuine test failures visible even if the report omits that run.
    if (runs.some((run) => run.failedCount > 0 || run.cases.failed.size > 0))
      latest.unresolvedTest = issue.runner + " (" + issue.reason + ")"
  }
  return executions
}

export function currentEvidenceRefs(history: readonly MessageLike[]) {
  return reviewEvidence(history).refs
}

// Point back to the numbered tool output without copying untrusted source or
// tool arguments into the correction prompt. These are locations, not verdicts.
export function reviewLocations(history: readonly MessageLike[]) {
  return reviewEvidence(history).locations
}

type Execution = ReturnType<typeof latestExecutions> extends Map<string, infer T> ? T : never

function matchesTest(record: Execution, request: ReturnType<typeof requestedTests>[number], deliveryRoot?: string) {
  const runner = request.runner
  const normalizeCommand = (value: string) => value.replace(/"[^"]*"|'[^']*'|[ \t]+/g, (part) =>
    /^[ \t]/.test(part) ? " " : part)
  const raw = record.command
  if (request.directory) {
    const root = deliveryRoot ?? record.workspace
    if (!root || !record.testDirectory ||
      path.relative(path.resolve(root, request.directory), record.testDirectory)) return false
  }
  if (!raw || /[;&|<>\r\n]/.test(raw)) return false
  const command = normalizeCommand(raw)
  if (!(command === runner || command.startsWith(runner + " "))) return false
  const args = command.slice(runner.length).trim()
  if (request.args !== undefined && args !== normalizeCommand(request.args)) return false
  if (/(?:^|\s)(?:--help|-h|--version|--listTests|--collect-only|--dry-run)(?:\s|$)/iu.test(args)) return false
  return (record.verifiedTotal ?? parseSummary(record.output).passed ?? 0) > 0
}

export function reviewEvidence(history: readonly MessageLike[], criteria: readonly Criterion[] = []) {
  const executions = latestExecutions(history, 0)
  return {
    refs: new Set([...executions.values()].flatMap((item) => item.ok && item.ref ? [item.ref] : [])),
    locations: evidenceLocations(executions, criteria),
  }
}

function blankCondition(line: string) {
  if (/^(?:\/\/|\/\*|\*|#)|\.not\.|doesNotThrow/.test(line)) return false
  if (/\.(?:trim|strip)\s*\(\s*\)\s*(?:\.length\s*(?:[!=]==?|[<>]=?)\s*[01]\b|[!=]==?\s*(?:""|''))/.test(line)) return true
  return /(?:\b(?:if|return|assert|throw|refine)\b|&&|\|\||^!)/.test(line) &&
    /(?:\.(?:trim|strip)\s*\(\s*\)|\b(?:isBlank|isNonBlank|isNullOrWhiteSpace|nonBlank)\s*\(|\\[sS][*+])/.test(line) &&
    !/\breturn\s+[\w.]+\.(?:trim|strip)\(\)\s*;?$/.test(line)
}

function evidenceLocations(executions: ReturnType<typeof latestExecutions>, criteria: readonly Criterion[]) {
  const requests = criteria.flatMap((item) => requestedTests(item.text).map((request, index) => ({
    request, label: item.id + " 第" + (index + 1) + "条测试命令",
  })))
  return [...executions].reverse().flatMap(([key, item]) => {
    if (!item.ok || !item.ref) return []
    const lines = item.output.split(/\r?\n/)
    if (lines.length > 400) return []
    if (item.screenshot) {
      const line = lines.findIndex((value) => value.startsWith("viewport="))
      return [item.ref + " 截图 " + (item.viewport ?? "") + " L" + (line < 0 ? 1 : line + 1)]
    }
    const read = key.startsWith("tool:read ")
    if (!read && !item.passedTests) return []
    const blanks: string[] = []
    const labels = lines.flatMap((line, index) => {
      const content = stripVTControlCharacters(line).replace(/^\d+:\s*/, "").trim()
      if (read && blankCondition(content)) blanks.push("L" + (index + 1))
      if (read && /^(?:it|test)\s*\(\s*["'`]/.test(content)) return ["L" + (index + 1)]
      if (!read && /^\d+ pass$/.test(content)) return ["L" + (index + 1)]
      if (index === 1 && item.verifiedTotal && content.startsWith("result: passed (" + item.verifiedTotal + " passed,"))
        return ["L2"]
      return []
    })
    if (!labels.length && !blanks.length) return []
    const tests = labels.length ? (read ? " 测试名称所在行 " : " 测试通过数所在行 ") + labels.slice(0, 16).join(" ") : ""
    const matches = read ? [] : requests.filter((entry) => matchesTest(item, entry.request))
    const hint = matches.length ? " 对应 " + matches.map((entry) => entry.label).join("、") : ""
    return [item.ref + hint + tests + (blanks.length ? " 待核对的空白判定行 " + blanks.slice(0, 8).join(" ") : "")]
  }).slice(0, 6)
}

export function judgeCriterionIssues(input: {
  edited?: boolean
  criteria: readonly Criterion[]
  checks?: readonly { criterion: string; quote: string }[]
  history: readonly MessageLike[]
  since: number
  evidence: string
  summary: string
}) {
  const edits = collectEdits(input.history)
  const cutoff = Math.max(input.since, ...edits.map((edit) => edit.at))
  const hasTools = input.history.some((message) => message.info.role === "assistant" && message.parts.some((part) =>
    part.type === "tool" && part.tool && !["todowrite", "todoedit", "question"].includes(part.tool),
  ))
  const sources = hasTools || edits.length || input.edited
    ? [...latestExecutions(input.history, cutoff).values()].filter((result) => result.ok).map((result) => result.output)
    : [input.summary]
  const checks = (input.checks ?? []).filter((check) => {
    const quote = check.quote.trim()
    return matchesObservation(input.evidence, quote, 1) && sources.some((source) => matchesObservation(source, quote, 4))
  })
  return criterionIssues(input.criteria, checks)
}

const decodeCriteria = Option.liftThrowable((text: string) => JSON.parse(text) as unknown)

export function reviewCriteria(text: string) {
  const data = Option.getOrUndefined(decodeCriteria(text))
  if (!Array.isArray(data)) return []
  return data.filter((item): item is Criterion =>
    typeof item?.id === "string" && /^C[1-9]\d*-[a-f0-9]{12}$/.test(item.id) && typeof item.text === "string")
}

// A single numbered requirement may need several independent tool results.
// Keep the user's numbering and use the same row layout for retries and parsing.
function evidenceRows(criteria: readonly Criterion[]) {
  return criteria.flatMap((item) => {
    const screenshots = screenshotReview(item.text)
    const count = requestedTests(item.text).length + (screenshots ? screenshots.viewports.length || 1 : 0)
    return Array.from({ length: Math.max(1, count) }, () => item)
  })
}

export function reviewTemplate(criteria: readonly Criterion[]) {
  return [
    "EVIDENCE",
    ...evidenceRows(criteria).map((item) => item.id + " REF-xxxxxxxxxxxx L行号"),
    "PROBE REF-xxxxxxxxxxxx L行号 边界测试名称",
    "VERDICT: PASS",
  ].join("\n")
}

// A compact submission is atomic. Never combine rows from different drafts.
function compactReport(text: string, criteria: readonly Criterion[]): VerificationReport {
  const rows = text.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const checks: VerificationCheck[] = []
  const violations: string[] = []
  const expected = evidenceRows(criteria)
  if (!criteria.length || rows.length !== expected.length + 3 || rows.at(-1) !== "VERDICT: PASS") {
    violations.push("expected all template rows, one PROBE and a final VERDICT: PASS")
  }
  for (const [index, item] of [...expected, undefined].entries()) {
    const row = /^(\S+)\s+(REF-[a-f0-9]{12})\s+(L[1-9]\d{0,5})(?:\s+(.+))?$/.exec(rows[index + 1] ?? "")
    const id = item?.id ?? "PROBE"
    if (!row || row[1] !== id || (item ? !!row[4] : !row[4] || /REF-|\bL\d+\b/.test(row[4]))) {
      violations.push("invalid evidence row for " + id)
      continue
    }
    checks.push({
      kind: item ? "check" : "probe", title: item?.text ?? row[4], criterion: item?.id,
      commandRun: row[2], outputObserved: row[3], result: "PASS",
    })
  }
  return { checks, declared: "PASS", verdict: violations.length ? "UNVERIFIED" : "PASS",
    adversarialProbes: checks.filter((check) => check.kind === "probe").length, violations }
}

/** A report alone cannot prove a command ran. Match each excerpt to the latest execution in this verifier. */
export function verifyRecordedChecks(
  text: string,
  history: readonly MessageLike[],
  since: number,
  criteria: readonly Criterion[] = [],
  requireScreenshot?: ScreenshotReview,
  target?: DeliveryTarget,
) {
  const compact = /^EVIDENCE\r?\n/.test(text.trim()) && text.trim().endsWith("VERDICT: PASS")
  const report = compact ? compactReport(text, criteria) : parseVerificationReport(text)
  if (report.verdict !== "PASS") return report
  const executions = latestExecutions(history, since)
  const unresolved = [...executions.values()].flatMap((item) => item.unresolvedTest ?? [])
  if (unresolved.length) {
    report.violations.push("Unresolved test failures in this review: " + unresolved.slice(0, 4).join(", ") +
      ". Inspect failures and rerun the same command in the same directory after repair.")
  }
  const resolve = (command: string) => {
    const tool = /^(\S+)\s+(\{.*\})$/s.exec(command)
    if (tool) {
      const input = normalizeToolInput(tool[2])
      if (Option.isSome(input)) {
        const key = "tool:" + tool[1] + " " + input.value
        if (executions.has(key)) return key
      }
    }
    // Plain command citations are ambiguous across workspaces. A REF binds
    // the verifier to one recorded input and its precise output.
    const matches = [...executions].filter(([, item]) => item.command === command)
    return matches.length === 1 ? matches[0][0] : ""
  }
  const checks = report.checks.map((check) => {
    if (check.commandRun?.startsWith("REF-")) {
      const found = [...executions].filter(([, item]) => item.ref === check.commandRun)
      const line = /^L([1-9]\d{0,5})$/.exec(check.outputObserved ?? "")
      const match = found.length === 1 ? found[0] : undefined
      const recorded = match?.[1]
      const quote = line && recorded?.output.split(/\r?\n/)[Number(line[1]) - 1]?.trim()
      if (!recorded?.ok || !quote || quote.replace(/^\d+:\s*/, "").replace(/\s/g, "").length < 4 ||
        /^<(?:path|type|content|file|\/)/i.test(quote)) {
        report.violations.push(`"${check.title}" lacks a current successful execution and evidence line`)
      }
      return { ...check, command: match?.[0], recorded, outputObserved: quote ?? undefined }
    }
    const command = resolve(check.commandRun ?? "")
    const recorded = executions.get(command)
    const quote = check.outputObserved ?? ""
    if (!recorded?.ok || !(matchesObservation(recorded.output, quote, 2) ||
      recorded.snapshots?.some((output) => matchesObservation(output, quote, 2)))) {
      report.violations.push(`"${check.title}" lacks a matching successful execution and output after the last edit`)
    }
    return { ...check, command, recorded }
  })
  if (target && !checks.some((check) => {
    const record = check.recorded
    if (check.kind !== "check" || !record?.ok) return false
    if (record.readFile && target.files.has(path.relative(target.root, record.readFile))) return true
    if (!record.testDirectory || !record.command || /(?:--cwd|--prefix|--dir|-C)(?:\s|=)|(?:^|[\s"'=])(?:[a-z]:)?[\\/]|(?:^|[\s"'=\\/])\.\.[\\/]/i.test(record.command)) return false
    const relative = path.relative(target.root, record.testDirectory)
    return !relative || [...target.files].some((file) => file.startsWith(relative + path.sep))
  })) {
    report.violations.push("Separate worker edits require a Check citing an affected file or passing test in the delivery workspace.")
  }
  const diagnostics = new Set(checks.flatMap((check) => check.recorded?.typeErrors ?? []))
  if (criteria.some((item) => cliTask.test(item.text))) {
    const launch = checks.find((check) => check.recorded?.launchLine)?.recorded
    if (launch) report.violations.push(
      `Cited subprocess test hardcodes this checkout at line ${launch.launchLine}. Resolve the entry relative to the test file and rerun, or provide independent evidence for the actual entry point.`,
    )
  }
  if (diagnostics.size) {
    report.violations.push("Cited source has unresolved TypeScript errors: " + [...diagnostics].map((n) => "TS" + n).join(", "))
  }
  if (checks.some((probe) => probe.kind === "probe" && checks.some((check) =>
    check.kind === "check" && check.command === probe.command && check.outputObserved === probe.outputObserved))) {
    report.violations.push("PROBE needs a distinct adversarial result")
  }
  // A suite total only proves execution. It cannot identify a specific behavior.
  for (const check of checks) {
    if (!check.command?.startsWith("shell:") || !check.outputObserved) continue
    const line = stripVTControlCharacters(check.outputObserved).trim()
    if (!/^(?:result: passed \(\d+ passed,.*|\d+ (?:pass|fail|skip|todo|filtered out|expect\(\) calls?)|Ran \d+ tests? across \d+ files?\..*|bun test v\d.*)$/i.test(line)) continue
    const item = criteria.find((item) => item.id === check.criterion)
    if (check.kind === "probe" || (item && !/(?:执行|运行|通过|测试结果|\brun\b|\bexecute\b|\btests? pass\b)/iu.test(item.text))) {
      report.violations.push(`${check.criterion ?? "PROBE"} needs a specific test name, assertion or implementation line, not a suite total`)
    }
  }
  // A named test run needs execution evidence. A source line, command echo
  // or unrelated passing suite cannot establish that this runner succeeded.
  const runners = new Set<string>()
  for (const item of criteria) {
    for (const [index, request] of requestedTests(item.text).entries()) {
      const runner = request.runner
      runners.add(runner)
      const verified = checks.some((check) => {
        if (check.kind !== "check" || check.criterion !== item.id || !check.recorded?.ok ||
          !check.command?.startsWith("shell:")) return false
        return matchesTest(check.recorded, request, target?.root)
      })
      const location = request.directory ? " in the specified directory for command #" + (index + 1) : ""
      if (!verified) report.violations.push(`${item.id} needs a successful ${runner} execution${location} cited in its own Check`)
    }
  }
  if (runners.has("bun test")) {
    for (const item of criteria.filter((item) => rejectsBlank(item.text))) {
      const verified = checks.some((check) => {
        if (!check.recorded?.ok || (check.kind !== "probe" && check.criterion !== item.id)) return false
        const line = check.outputObserved?.replace(/^\d+:\s*/, "").trim() ?? ""
        if (/^(?:\/\/|\/\*|\*|#)|\.not\.|doesNotThrow|\b(?:not|never|doesn't)\s+(?:reject|throw)|不(?:会)?(?:拒绝|抛出)/iu.test(line)) return false
        if (check.command?.startsWith("tool:read ") && blankCondition(line)) return true
        return /(?:["'](?:[ \t]|\\t)+["']|纯空白|纯空格|whitespace[- ]only|\bblank\b)/iu.test(line) &&
          /(?:\)\.toThrow\b|assert\.throws\b|拒绝|\brejects?\b|\bthrows?\b)/iu.test(line)
      })
      if (!verified) report.violations.push(item.id + " needs a blank-input rejection condition or a specific whitespace rejection assertion")
    }
    for (const check of checks) {
      if (check.kind !== "probe" || !check.command?.startsWith("tool:read ")) continue
      const source = check.outputObserved?.replace(/^\d+:\s*/, "").trim() ?? ""
      if (!/^(?:(?:it|test)\s*\(\s*["'`]|(?:await\s+)?(?:expect|assert)\s*[.(])/u.test(source)) {
        report.violations.push("PROBE must cite a concrete test declaration or assertion, not an implementation line")
      }
    }
  }
  const screens = criteria.flatMap((item) => {
    const rule = screenshotReview(item.text)
    return rule ? [{ id: item.id, rule }] : []
  })
  // Check explicit screenshot criteria even when the child has no parent-level
  // screenshot policy. A screenshot cited for another item cannot fill this row.
  const requirements = requireScreenshot ? [...screens, { id: undefined, rule: requireScreenshot }] : screens
  for (const { id, rule } of requirements) {
    const captures = checks.flatMap((check) => {
      if (id && check.criterion !== id) return []
      const result = check.recorded
      return check.kind === "check" && result?.ok && result.screenshot ? [result] : []
    })
    if (!captures.length) report.violations.push("missing a screenshot check with an image attachment after the last edit")
    for (const viewport of rule.viewports) {
      if (!captures.some((item) => item.viewport === viewport)) {
        report.violations.push(`missing browser screenshot at actual CSS viewport ${viewport}`)
      }
    }
    if (rule.noOverflow) {
      const measured = captures.filter((item) => item.viewport)
      if (!measured.length) report.violations.push("need a browser screenshot with measured overflowX")
      for (const shot of measured) {
        if (shot.overflowX !== 0) report.violations.push(`${shot.viewport} requires overflowX=0px, observed ${shot.overflowX ?? "unknown"}`)
      }
    }
  }
  report.violations.push(...criterionIssues(criteria, checks
    .filter((check) => check.kind === "check")
    .map((check) => ({ criterion: check.criterion, quote: check.outputObserved, command: check.command }))))
  if (report.violations.length) report.verdict = "UNVERIFIED"
  return report
}

/**
 * Collects file-modifying tool calls from a message slice. `cwd` is only used
 * to keep absolute paths readable in the gate feedback.
 */
export function collectEdits(
  messages: ReadonlyArray<MessageLike>,
  input?: { since?: number; cwd?: string },
): EditRecord[] {
  const edits: EditRecord[] = []
  const cwd = input?.cwd?.replaceAll("\\", "/").replace(/\/+$/, "")
  const normalize = (raw: string) => {
    const path = raw.replaceAll("\\", "/")
    return cwd !== undefined && path.startsWith(cwd + "/") ? path.slice(cwd.length + 1) : path
  }
  for (const message of messages) {
    if (message.info.role !== "assistant") continue
    const recorded = new Set<string>()
    for (const part of message.parts) {
      if (part.type !== "tool" || !part.tool || !EDIT_TOOLS.has(part.tool)) continue
      const state = part.state
      if (state?.status !== "completed") continue
      const at = state.time?.end ?? state.time?.start ?? 0
      if (input?.since !== undefined && at < input.since) continue
      const meta = state.metadata
      const files = meta && typeof meta === "object" && "files" in meta ? meta.files : undefined
      const paths = new Set<string>()
      if (Array.isArray(files)) {
        for (const file of files) {
          if (!file || typeof file !== "object") continue
          for (const name of [file.filePath ?? file.relativePath, file.movePath]) {
            if (typeof name === "string" && name) paths.add(normalize(name))
          }
        }
      }
      if (!paths.size) {
        const raw = FILE_KEYS.map((key) => state.input?.[key]).find((value) => typeof value === "string" && value)
        if (typeof raw === "string") paths.add(normalize(raw))
      }
      for (const path of paths) {
        recorded.add(path)
        edits.push({ path, tool: part.tool, at })
      }
    }
    // The processor also records snapshot deltas on failed shell calls and interrupted turns.
    const at = message.info.time?.completed ?? message.info.time?.created ?? 0
    if (input?.since !== undefined && at < input.since) continue
    for (const part of message.parts) {
      if (part.type !== "patch") continue
      for (const raw of part.files ?? []) {
        const path = normalize(raw)
        if (recorded.has(path)) continue
        recorded.add(path)
        edits.push({ path, tool: "snapshot", at })
      }
    }
  }
  return edits
}

/** Files whose change warrants verification even when the edit count is low. */
const SENSITIVE_PATH =
  /(^|[/\\])(package\.json|package-lock\.json|bun\.lockb?|pnpm-lock\.yaml|yarn\.lock|Cargo\.toml|go\.mod|pyproject\.toml|requirements\.txt|Dockerfile|docker-compose\.[^/\\]+|Makefile|\.github[/\\]workflows[/\\]|terraform[/\\]|k8s[/\\]|helm[/\\])/i

export const VERIFICATION_EDIT_THRESHOLD = 3

export function sensitivePath(path: string) {
  return SENSITIVE_PATH.test(path)
}

export function isNonTrivial(edits: ReadonlyArray<EditRecord>) {
  if (edits.length >= VERIFICATION_EDIT_THRESHOLD) return true
  if (new Set(edits.map((edit) => edit.path)).size >= VERIFICATION_EDIT_THRESHOLD) return true
  return edits.some((edit) => sensitivePath(edit.path))
}

// A quoted example, a question or a negated request must not waive verification.
const SKIP_PATTERN =
  /^(?:(?:请|本次|这次|此次|直接|可以|就|先)*(?:不用验证|不需要验证|跳过验证|别验证|无需验证)(?:了|即可|就行)?|(?:please\s+)?(?:skip|no need for|don['’]?t (?:need to )?(?:run|do))\s+(?:an?\s+)?verification(?:\s+(?:for this (?:small )?change|this time))?)$/i

export function skipRequested(userText: string | undefined) {
  if (!userText || /[?"'“”‘’「」『』？`]/.test(userText.replace(/don['’]t/gi, "dont"))) return false
  const clauses = userText.split(/[，,。.!！；;\n]/).map((part) => part.trim()).filter(Boolean)
  const requests = clauses.filter((part) => /验证|\bverif(?:y|ication)\b/i.test(part))
  return requests.length > 0 && requests.every((part) => SKIP_PATTERN.test(part))
}

export type VerificationObservation = {
  verdict: EffectiveVerdict
  completedAt: number
  running?: boolean
  summary?: string
}

// Tool rounds can contribute evidence, but only within the latest verifier request.
export function observeVerification(
  history: readonly MessageLike[],
  running: boolean,
  since: number,
  minimumBytes = 0,
  criteria: readonly Criterion[] = [],
  requireScreenshot?: ScreenshotReview,
  lastActivityAt?: number,
  target?: DeliveryTarget,
): VerificationObservation {
  const start = history.findLastIndex((message) => message.info.role === "user")
  const rounds = history.slice(start + 1).filter((message) => message.info.role === "assistant")
  const last = rounds.at(-1)?.info
  const completedAt = last?.time?.completed
  if (running || !completedAt || last?.error || (last?.finish && last.finish !== "stop")) {
    return {
      verdict: "UNVERIFIED",
      // An abandoned reviewer must not become the newest review on every replay.
      // With no recorded timestamp, fail closed until there is reliable ordering.
      completedAt: running ? 0 : completedAt ?? last?.time?.created ?? lastActivityAt ?? Number.MAX_SAFE_INTEGER,
      running,
      summary: running ? "verification is still running" : "verification produced no successful final response",
    }
  }
  const texts = rounds.map((message) =>
    message.parts.flatMap((part) => part.type === "text" && !part.synthetic && !part.ignored ? [part.text ?? ""] : []).join("\n"),
  )
  if (!VERDICT_LINE.test(texts.at(-1)?.trim().split("\n").at(-1) ?? "")) {
    return { verdict: "UNVERIFIED", completedAt, summary: "missing verdict in final response" }
  }
  const final = texts.at(-1)!.trim().split(/\r?\n/)
  const header = final.findIndex((line) => line.trim() === "EVIDENCE")
  const offset = header >= 0 ? header : final.findIndex((line) => /^C\d+-\w+ REF-/.test(line))
  const compact = offset >= 0 && final.at(-1) === "VERDICT: PASS"
  // Reformatting a rejected report must not duplicate its Result fields.
  // Keep all recorded executions and reject a previous FAIL/PARTIAL below.
  const corrected = !compact && rounds.slice(0, -1).some((message, index) =>
    message.info.finish === "stop" && VERDICT_LINE.test(texts[index]?.trim().split("\n").at(-1) ?? ""))
  if (compact || corrected) {
    const prior = [...texts.slice(0, -1), ...final.slice(0, compact ? offset : 0)].join("\n")
    const outcomes = prior.split(/\r?\n/).map((line) =>
      asVerdict(VERDICT_LINE.exec(line)?.[1] ?? RESULT_VALUE.exec(trimValue(RESULT_FIELD.exec(line)?.[1] ?? ""))?.[1]),
    )
    if (outcomes.includes("FAIL") || outcomes.includes("PARTIAL")) {
      return { verdict: outcomes.includes("FAIL") ? "FAIL" : "UNVERIFIED", completedAt,
        summary: "submission contradicts a previous failed or partial result" }
    }
  }
  const text = compact ? final.slice(offset).join("\n") : corrected ? final.join("\n") : texts.join("\n")
  const bytes = new TextEncoder().encode(text).length
  if (bytes < minimumBytes) {
    return { verdict: "UNVERIFIED", completedAt, summary: `verification report is ${bytes} bytes, below the required ${minimumBytes}` }
  }
  const report = verifyRecordedChecks(compact && header < 0 ? "EVIDENCE\n" + text : text, rounds, since, criteria, requireScreenshot, target)
  const failures = report.checks.filter((check) => check.result === "FAIL")
  const details = failures.length || report.violations.length
    ? [...failures.map((check) => `${check.title}: FAIL`), ...report.violations]
    : report.checks.map((check) => `${check.title}: ${check.result ?? "?"}`)
  return { verdict: report.verdict, completedAt, summary: details.join("; ").slice(0, 600) }
}

export type GateDecision =
  | { action: "skip"; reason: string }
  | { action: "satisfied"; verdict: Verdict }
  | {
      action: "require"
      reason: "missing" | "running" | "failed" | "unverified"
      issue?: string
      message: string
      edits: number
      files: string[]
    }

const MAX_LISTED_FILES = 8

function describeFiles(edits: ReadonlyArray<EditRecord>) {
  const files = [...new Set(edits.map((edit) => edit.path))].filter(Boolean)
  const listed = files.slice(0, MAX_LISTED_FILES)
  return {
    files,
    text:
      listed.length > 0
        ? listed.join(", ") + (files.length > listed.length ? ` (+${files.length - listed.length} more)` : "")
        : "unknown files",
  }
}

function requireMessage(
  reason: "missing" | "running" | "failed" | "unverified",
  input: { edits: ReadonlyArray<EditRecord>; latest?: VerificationObservation; screenshot?: ScreenshotReview },
) {
  const { text } = describeFiles(input.edits)
  const body =
    reason === "running"
      ? [
          "A verification subagent is already running for this turn. Wait for its report (task_status / task_wait), then answer based on its VERDICT.",
        ]
      : reason === "failed"
        ? [
            `The verification subagent reported FAIL: ${input.latest?.summary ?? "see its report"}`,
            "Fix the failing behavior, then run verification again. Do not claim the task is complete.",
          ]
        : reason === "unverified"
          ? [
              `The verification report was rejected: ${input.latest?.summary ?? "no usable evidence"}`,
              "Re-run the verification subagent. Use ### Adversarial probe: for a separate negative test. Cite one exact contiguous output per check without ellipses or commentary. Require command-level evidence: every check needs `Command run`, `Output observed`, and a `Result`, plus at least one adversarial probe, and the report must end with `VERDICT: PASS|FAIL|PARTIAL`.",
            ]
          : [
              "Spawn the verification subagent now:",
              'task(subagent_type: "verification", background: false, description: "Verify this turn", prompt: "<the original request + exactly what changed + the commands and behaviors to check>")',
              "The verifier cannot edit files. Give it file paths, the user-visible behavior to prove, and the concrete commands to run.",
            ]
  return [
    "<verification-gate>",
    `This turn requires independent verification of ${input.edits.length} file edit(s) (${text}). Do not report completion without a pass.`,
    "",
    ...body,
    ...(input.edits.some((edit) => /\.(?:test|spec)\.[cm]?tsx?$/i.test(edit.path)) ? [
      "TypeScript tests can pass at runtime with invalid types. Check fixture types against the public signatures, especially array literals inferred as number[][] when tuples are required. Use the project type check only when authorized. Otherwise inspect the declarations, report any mismatch and distinguish static inspection from a compiler pass.",
    ] : []),
    "Preserve all user restrictions and authorized checks. The verifier already has file edits disabled. If the user authorized tests, list the exact allowed commands. Do not add a static-only restriction that conflicts with those tests. The host supplies the evidence format automatically.",
    "用户授权测试时，委派可写成「核对指定文件和验收项，按用户授权执行指定测试并记录结果」。不要自行追加「只读验证者」「不要修改任何文件」等会禁用命令的要求。用户原有限制始终保留。",
    ...(input.screenshot ? [
      "Ask the verifier to inspect the rendered image and include a Check citing browser_screenshot or computer_screenshot with its exact JSON input and observed output. Report PARTIAL if unable to inspect it.",
      ...(input.screenshot.viewports.length ? [
        "Use a separate browser_screenshot Check for each required CSS viewport: " + input.screenshot.viewports.join(", "),
      ] : []),
      ...(input.screenshot.noOverflow ? ["Confirm measured overflowX=0px at each viewport."] : []),
    ] : []),
    "",
    "- VERDICT: PASS — you may report completion, quoting what the verifier actually ran.",
    "- VERDICT: FAIL — fix the failures and verify again.",
    "- VERDICT: PARTIAL — state plainly what could not be verified and why.",
    "Do not describe your own summary as verified.",
    "</verification-gate>",
  ].join("\n")
}

/**
 * Decides whether the turn may finish. Only verifications completed after the
 * last edit count: an older PASS cannot bless newer edits, and a FAIL is never
 * folded into a pass.
 */
export function evaluateVerificationGate(input: {
  edits: ReadonlyArray<EditRecord>
  verifications: ReadonlyArray<VerificationObservation>
  userText?: string
  highRisk?: boolean
  screenshot?: ScreenshotReview
}): GateDecision {
  if (skipRequested(input.userText)) return { action: "skip", reason: "verification skipped at the user's request" }
  // The threshold decides whether to start review. Once started, even a small repair needs fresh evidence.
  if (!input.verifications.length && !input.highRisk && !input.screenshot && !isNonTrivial(input.edits)) {
    return { action: "skip", reason: "below the non-trivial edit threshold" }
  }

  const lastEditAt = Math.max(...input.edits.map((edit) => edit.at))
  const after = input.verifications.filter((item) => item.running === true || item.completedAt >= lastEditAt)
  const priority = { PASS: 0, PARTIAL: 1, UNVERIFIED: 2, FAIL: 3 }
  const running = after.some((item) => item.running)
  const ordered = after.toSorted((a, b) =>
    a.completedAt - b.completedAt || priority[a.verdict] - priority[b.verdict],
  )
  const decisive = ordered.findLast((item) => item.verdict === "PASS" || item.verdict === "FAIL")
  const latest = running ? undefined : decisive?.verdict === "FAIL" ? decisive : ordered.at(-1)

  if (!latest) {
    const reason = running ? "running" : "missing"
    return {
      action: "require",
      reason,
      message: requireMessage(reason, { edits: input.edits, screenshot: input.screenshot }),
      edits: input.edits.length,
      files: describeFiles(input.edits).files,
    }
  }

  if (latest.verdict === "PASS" || (latest.verdict === "PARTIAL" && !input.highRisk && !input.screenshot))
    return { action: "satisfied", verdict: latest.verdict }
  const reason = latest.verdict === "FAIL" ? "failed" : "unverified"
  return {
    action: "require",
    reason,
    issue: latest.summary,
    message: requireMessage(reason, { edits: input.edits, latest, screenshot: input.screenshot }),
    edits: input.edits.length,
    files: describeFiles(input.edits).files,
  }
}
