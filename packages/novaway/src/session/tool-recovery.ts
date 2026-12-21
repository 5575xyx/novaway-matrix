import path from "node:path"
import { isDeepStrictEqual, stripVTControlCharacters } from "node:util"
import { interpretCommandResult } from "../tool/command-semantics"
import { bunCases, passedExecution, recordedCases, recordedSummary } from "../verify/summary"
import { requestedTests, type Criterion } from "./goal-criteria"

const supported = new Set([
  "read",
  "edit",
  "write",
  "multiedit",
  "apply_patch",
  "bash",
  "powershell",
  "run_verification",
])
const shell = new Set(["bash", "powershell", "run_verification"])
const rejected = "[repeated-tool-failure]"
// Reading a log containing failed tests is itself a successful diagnostic.
export const testCommand =
  /(?:^|[;&|\n])\s*(?:&\s+)?(?:[\w.-]+\s*=[^\s]+\s+)*((?:bun|npm|pnpm|yarn|go|cargo|dotnet|node)(?:\.exe)?\s+(?:run\s+)?(?:--)?test\b|(?:npx\s+|bunx\s+|python\d*\s+-m\s+)?(?:jest|vitest|pytest)\b)/i

type Part = {
  type: string
  tool?: string
  metadata?: Record<string, unknown>
  state?: {
    status: string
    input: Record<string, unknown>
    error?: string
    output?: string
    metadata?: Record<string, unknown>
    time?: { compacted?: number; start?: number; end?: number }
  }
}

// Only direct test runs have a reliable identity. A pipeline, a diagnostic
// printing old logs or an unrelated successful suite cannot settle a failure.
export function testEvidence(part: Part, cwd: string) {
  const state = part.state
  if (
    part.type !== "tool" || !shell.has(part.tool ?? "") || part.metadata?.providerExecuted ||
    state?.status !== "completed" || state.metadata?.cancelled || state.metadata?.background
  ) return
  const verification = part.tool === "run_verification"
  const raw = verification ? state.metadata?.command : state.input.command
  if (typeof raw !== "string") return
  const command = raw.trim()
  if (/[;&|<>\r\n]/.test(command)) return
  const match = testCommand.exec(command)
  if (!match) return
  const meta = state.metadata
  const summary = recordedSummary(state.output ?? "", verification ? meta : undefined)
  const exit = meta?.exit === undefined ? meta?.exitCode : meta.exit
  const failed = summary.failed || summary.failures.length || summary.passed === 0 ||
    meta?.ok === false || meta?.passed === 0 || meta?.failed ||
    (Array.isArray(meta?.failures) && meta.failures.length) ||
    (typeof exit === "number" && exit !== 0)
  const passed = exit === 0 && !meta?.timedOut && (summary.passed ?? 0) > 0
  if (!failed && !passed) return
  const workdir = verification ? meta?.cwd ?? "." : state.input.workdir ?? state.input.cwd ?? "."
  if (typeof workdir !== "string") return
  // Only fixed runner names may cross the session boundary. Command arguments,
  // paths, environment assignments and raw test output can contain secrets.
  const runner = match[1].toLowerCase().replace(/\s+/g, " ")
  return {
    key: JSON.stringify([path.resolve(cwd, workdir), command]),
    cases: recordedCases(state.output ?? "", !!summary.passed, verification ? meta?.caseIds : undefined),
    workspace: path.resolve(cwd),
    runner,
    filtered: match[1] !== command,
    failed: !!failed,
    // run_verification exposes only a display tail. Its metadata covers all suites.
    passedCount: summary.passed ?? (typeof meta?.passed === "number" ? meta.passed : undefined),
    skippedCount: Math.max(summary.skipped ?? 0, typeof meta?.skipped === "number" ? meta.skipped : 0),
    failedCount: Math.max(summary.failed ?? 0, typeof meta?.failed === "number" ? meta.failed : 0),
    start: state.time?.start ?? 0,
    end: state.time?.end ?? 0,
  }
}

type TestRun = NonNullable<ReturnType<typeof testEvidence>>

// One bounded extension requires a repair after the latest reminder and a
// comparable retest. Fewer failures alone can mean a narrower test selection.
export function repairProgress(runs: TestRun[], edits: ReadonlyMap<string, number>, reminder: number) {
  if (!reminder) return false
  const latest = new Map<string, TestRun>()
  const baseline = new Map<string, TestRun>()
  for (const run of runs) {
    const group = run.end <= reminder ? baseline : latest
    const previous = group.get(run.key)
    if (!previous || previous.end < run.end ||
      (previous.end === run.end && run.failed && !previous.failed)) group.set(run.key, run)
  }
  // Credit a fully repaired suite even when a different suite is still open.
  // A new regression or reduced coverage must not buy another retry.
  let advanced = false
  for (const current of latest.values()) {
    const before = baseline.get(current.key)
    if (!before) {
      if (current.failed) return false
      continue
    }
    if (!before.failed) {
      if (current.failed || current.skippedCount > before.skippedCount ||
        current.cases.filtered > before.cases.filtered ||
        (current.passedCount ?? 0) < (before.passedCount ?? 0)) return false
      continue
    }
    if (current.workspace !== before.workspace || current.start <= reminder || current.end < current.start ||
      current.passedCount === undefined || before.passedCount === undefined ||
      !before.failedCount || (current.failed && !current.failedCount) ||
      current.failedCount > before.failedCount ||
      current.passedCount + current.failedCount < before.passedCount + before.failedCount ||
      current.skippedCount > before.skippedCount || current.cases.filtered > before.cases.filtered ||
      current.cases.truncated || before.cases.truncated ||
      [...before.cases.failed].some((id) => current.cases.skipped.has(id) ||
        (!current.cases.failed.has(id) && !current.cases.passed.has(id))) ||
      [...current.cases.failed].some((id) => !before.cases.failed.has(id))) return false
    const edit = edits.get(current.workspace)
    if (edit && edit > reminder && current.start > edit && current.failedCount < before.failedCount)
      advanced = true
  }
  return advanced
}

export function unresolvedTests(runs: TestRun[], edits: ReadonlyMap<string, number> = new Map()) {
  const passed = new Map<string, TestRun>()
  for (const run of runs) {
    if (run.failed || !run.start || run.end < run.start) continue
    const previous = passed.get(run.key)
    // Match the verifier's completion order, even for overlapping tool calls.
    if (!previous || run.end > previous.end || (run.end === previous.end && run.start < previous.start))
      passed.set(run.key, run)
  }
  const pending = new Map<string, { runner: string; filtered: boolean; reason: string; failed: number }>()
  for (const run of runs) {
    if (!run.failed) continue
    const retest = passed.get(run.key)
    const lastEdit = Math.max(edits.get(run.workspace) ?? 0, retest ? edits.get(retest.workspace) ?? 0 : 0)
    // Only infer absence when the reporter enumerated the entire passing
    // suite. A summary or a truncated list cannot establish a removal.
    const missing = retest && !retest.cases.truncated && retest.cases.passed.size === retest.passedCount &&
      [...run.cases.failed].some((id) => !retest.cases.passed.has(id))
    const reason = !retest || retest.start <= run.end
      ? run.passedCount === 0 && !run.failedCount ? "no effective tests" : "failed"
      : retest.start < lastEdit
        ? "edited after retest started"
        : [...run.cases.failed].some((id) => retest.cases.skipped.has(id))
          ? "previously failing test skipped"
          : missing ? "previously failing test absent from complete rerun"
          : run.passedCount !== undefined && retest.passedCount !== undefined &&
            retest.passedCount < run.passedCount + run.failedCount
            ? retest.skippedCount > run.skippedCount || retest.cases.filtered > run.cases.filtered
              ? "coverage lost to skips or filters"
              : "fewer tests executed"
            : undefined
    if (reason && !pending.has(run.key))
      pending.set(run.key, { runner: run.runner, filtered: run.filtered, reason, failed: run.failedCount })
  }
  return [...pending.values()]
}

// Advice only. Do not cache or reject a read, since external state may change.
export function inspectionCycle(history: readonly { info: { role: string }; parts: readonly Part[] }[]) {
  const rounds: [string | undefined, unknown, string | undefined][][] = []
  for (let i = history.length - 1; i >= Math.max(0, history.length - 6); i--) {
    const message = history[i]
    if (message.info.role !== "assistant" || message.parts.some((part) => part.type === "patch")) break
    const calls = message.parts.filter((part) => part.type === "tool")
    if (!calls.length || calls.some((part) =>
      !["read", "grep", "glob", "list"].includes(part.tool ?? "") || part.metadata?.providerExecuted ||
      part.state?.status !== "completed" || part.state.time?.compacted || part.state.metadata?.background ||
      part.state.metadata?.cancelled || part.state.metadata?.truncated || part.state.output === undefined)) break
    // Parallel read completion order is not significant. Preserve duplicates.
    if (calls.length > 32) break
    rounds.push(calls.map((part) => [part.tool, part.state?.input, part.state?.output]))
    const same = (left: typeof rounds[number], right: typeof rounds[number]) => {
      if (left.length !== right.length) return false
      const remaining = right.slice()
      return left.every((entry) => {
        const index = remaining.findIndex((candidate) => isDeepStrictEqual(entry, candidate))
        if (index < 0) return false
        remaining.splice(index, 1)
        return true
      })
    }
    if (rounds.length % 2 === 0 && rounds.slice(0, rounds.length / 2).every((round, index) =>
      same(round, rounds[index + rounds.length / 2])))
      return true
  }
  return false
}

function comparable(tool: string, input: unknown) {
  if (!shell.has(tool) || !input || typeof input !== "object") return input
  return Object.fromEntries(Object.entries(input).filter(([key]) => key !== "description"))
}

// Different expected values and line numbers defeat byte-for-byte loop
// detection. Compare case identities across a repair, without quoting any
// command, test name or output in the next system message.
function stalledRepair(history: readonly { info: { role: string }; parts: readonly Part[] }[], index: number, cwd: string, current: TestRun | undefined) {
  if (!current?.failed || !current.cases.failed.size || !current.start || current.end < current.start) return
  const changes: unknown[] = []
  let firstEdit = Infinity
  for (let i = index - 1; i >= Math.max(0, history.length - 6); i--) {
    const item = history[i]
    if (item.info.role !== "assistant") return
    const calls = item.parts.filter((part) => part.type === "tool")
    if (!calls.length) return
    for (const call of calls) {
      const state = call.state
      if (state?.status !== "completed" || state.time?.compacted || call.metadata?.providerExecuted ||
        state.metadata?.cancelled || state.metadata?.background || state.metadata?.timedOut) return
      if (["read", "glob", "grep", "list"].includes(call.tool ?? "")) continue
      if (["edit", "multiedit", "write", "apply_patch"].includes(call.tool ?? "")) {
        if (!state.time?.end || state.time.end > current.start) return
        firstEdit = Math.min(firstEdit, state.time.start ?? state.time.end)
        changes.push(state.input.filePath)
        continue
      }
      if (!changes.length || calls.length > 32) return
      const batch = calls.map((part) => testEvidence(part, cwd))
      if (batch.some((run) => !run || !run.end || run.end > firstEdit)) return
      const matches = batch.filter((run) => run?.key === current.key)
      const prior = matches[0]
      if (matches.length !== 1 || !prior?.failed || prior.end >= current.start ||
        prior.cases.failed.size !== current.cases.failed.size ||
        [...prior.cases.failed].some((id) => !current.cases.failed.has(id))) return
      const testsOnly = changes.every((file) =>
        typeof file === "string" && /(?:[\\/](?:__tests__|tests?)[\\/]|\.(?:test|spec)\.[cm]?[jt]sx?$)/i.test(file))
      return [
        "The same named tests still fail after a repair. Switch strategy before editing again.",
        testsOnly
          ? "Recent edits only changed tests. Derive the expected result independently from the requirement for every fixture row, including nonmatches and duplicates. Use a minimal distinguishing example. Never copy observed output into assertions."
          : "Trace one minimal failing input through the public entry point and locate the first divergence from the requirement. Check whether the test runs the file you changed.",
        "Keep the original coverage and rerun the affected checks after fixing the cause.",
      ].join(" ")
    }
  }
}

function executionRounds(rounds: readonly { info: { role: string }; parts: readonly Part[] }[]) {
  // Checklist updates neither repair a failure nor invalidate its diagnostics.
  // Keep user boundaries, patches and incomplete or remote operations visible.
  return rounds.slice(-12).filter((round) => {
    if (round.info.role !== "assistant" || round.parts.some((part) => part.type === "patch")) return true
    const calls = round.parts.filter((part) => part.type === "tool")
    return !calls.length || !calls.every((call) =>
      ["todowrite", "todoedit", "todoread"].includes(call.tool ?? "") &&
      call.state?.status === "completed" && !call.metadata?.providerExecuted && !call.state.time?.compacted &&
      !call.state.metadata?.background && !call.state.metadata?.cancelled && !call.state.metadata?.timedOut)
  })
}

// Advice only. A successful command is not a delivery verdict, and an edit
// must never prevent a legitimate rerun of a previously failing test.
function feedback(
  rounds: readonly { info: { role: string }; parts: readonly Part[] }[],
  cwd = ".",
  criteria: readonly Criterion[] = [],
) {
  const history = executionRounds(rounds)
  const unresolvedWarning = () => {
    // Catch incomplete repairs before the assistant spends a turn claiming
    // success. The final gate still checks the full persisted history.
    const recent = history.slice(-6)
    let lastEdit = 0
    const runs = recent.slice(recent.findLastIndex((item) => item.info.role !== "assistant") + 1)
      .flatMap((item) => item.parts.flatMap((part) => {
        if (part.state?.time?.compacted || !part.state?.time?.end) return []
        if (part.type === "tool" && part.state.status === "completed" && !part.metadata?.providerExecuted &&
          ["edit", "write", "multiedit", "apply_patch"].includes(part.tool ?? ""))
          lastEdit = Math.max(lastEdit, part.state.time.end)
        return testEvidence(part, cwd) ?? []
      }))
    const pending = unresolvedTests(runs, new Map([[path.resolve(cwd), lastEdit]]))
    if (pending.some((item) => item.reason === "edited after retest started"))
      return "A repair finished after its retest started. Rerun affected suites against the latest edits before reporting success. Keep unrelated valid results."
    if (pending.length) {
      return "Recent checks passed but earlier test failures remain unresolved: " +
        JSON.stringify(pending.slice(0, 4)) +
        ". Check the original test names, assertions, command and directory. Restore missing coverage before reporting completion. Reuse unrelated passing results."
    }
  }
  let edited = false
  let inspected = false
  const counts = new Map<string, number>()
  for (let index = history.length - 1; index >= Math.max(0, history.length - 6); index--) {
    const message = history[index]
    if (message.info.role !== "assistant") break
    const calls = message.parts.filter((part) => part.type === "tool")
    if (!calls.length) return
    if (!message.parts.some((part) => part.type === "patch") && calls.every((call) =>
      ["read", "grep", "glob", "list"].includes(call.tool ?? "") && call.state?.status === "completed" &&
      !call.metadata?.providerExecuted && !call.state.time?.compacted && !call.state.metadata?.background &&
      !call.state.metadata?.cancelled && !call.state.metadata?.timedOut)) {
      inspected = true
      continue
    }
    if (calls.length > 1 && calls.every((part) => shell.has(part.tool ?? ""))) {
      const batch = calls.map((part) => testEvidence(part, cwd))
      if (!batch.some((run) => run?.failed)) {
        if (!edited && !inspected && batch.every(Boolean)) return unresolvedWarning()
        return
      }
      if (!edited && batch.length <= 32 && batch.every(Boolean) &&
        new Set(batch.map((run) => run?.key)).size === batch.length) {
        for (const run of batch) {
          const strategy = stalledRepair(history, index, cwd, run)
          if (strategy) return { stalled: true, message: strategy + " Keep other unresolved parallel checks open." }
        }
      }
      return {
        stalled: false,
        message: edited
          ? "Parallel checks failed before the edits. Rerun the affected checks and verify the integrated result."
          : "Parallel checks include failures. Keep the failing items open, inspect each failure or empty selection, and continue independent work. Reuse unaffected passing checks and rerun affected suites after repair.",
      }
    }
    for (const call of calls) {
      const state = call.state
      if (
        !state || state.status !== "completed" || state.time?.compacted || call.metadata?.providerExecuted ||
        state.metadata?.cancelled || state.metadata?.background || state.metadata?.timedOut
      ) return
      if (["edit", "write", "multiedit", "apply_patch"].includes(call.tool ?? "")) {
        const file = state.input.filePath
        if (criteria.length && typeof file === "string" && /(?:\.(?:test|spec)\.[cm]?[jt]sx?|_test\.go|test_\w+\.py)$/i.test(file)) {
          const key = path.resolve(cwd, file)
          counts.set(key, (counts.get(key) ?? 0) + 1)
        }
        edited = true
        continue
      }
      if (calls.length !== 1 || !shell.has(call.tool ?? "")) return
      const command = state.input.command
      if (call.tool !== "run_verification" && (typeof command !== "string" || !testCommand.test(command))) return
      const tests = recordedSummary(state.output ?? "", call.tool === "run_verification" ? state.metadata : undefined)
      if (tests.failed || tests.failures.length) {
        const strategy = !edited && stalledRepair(history, index, cwd, testEvidence(call, cwd))
        if (strategy) return { message: strategy, stalled: true }
        if (inspected && !edited)
          return "Only inspection followed the test failure. Reuse the diagnostic. Check the expected value and fixture against the requirement, then fix the cause before repeating an unchanged test unless investigating flakiness or external changes."
        return edited
          ? "Tests failed before the latest edits. Once the targeted fix is in place, rerun the affected checks now. Do not claim success from edits alone."
          : "Tests failed. Compare expected and actual values, including how the fixture constructs the expected value. Check the implementation against the requirement, fix the cause without weakening coverage, and rerun."
      }
      if (!edited && !inspected && tests.passed && passedExecution(state.metadata, state.output ?? "")) {
        const warning = unresolvedWarning()
        if (warning) return warning
        if (tests.skipped || bunCases(state.output ?? "").filtered)
          return "The selected tests passed. Check that previously failing cases ran and were not skipped, deferred or filtered out. Reuse valid results and report any coverage limits."
        return "This test command passed. If the requested work and required verification are complete, report the evidence now. Avoid redundant edits or identical reruns."
      }
      return
    }
  }
  if ([...counts.values()].some((count) => count >= 3) && criteria.some((item) => requestedTests(item.text).length)) {
    return "Repeated edits to the same test without fresh results. If the fixture is ready and execution is authorized, run the requested check before rewriting it again. Use the first failing assertion to decide the next change."
  }
}

export function testFeedback(...args: Parameters<typeof feedback>) {
  const result = feedback(...args)
  return typeof result === "string" ? { message: result, stalled: false } : result
}

export function testFollowup(...args: Parameters<typeof feedback>) {
  return testFeedback(...args)?.message
}

// Only consecutive, single-operation rounds qualify. A parallel batch, patch,
// user message or intervening diagnostic may have changed the underlying state.
export function toolRecovery(messages: readonly { info: { role: string }; parts: readonly Part[] }[]) {
  const history = executionRounds(messages)
  const rounds = []
  for (let index = history.length - 1; index >= 0 && rounds.length < 4; index--) {
    const message = history[index]
    if (message.info.role !== "assistant" || message.parts.some((part) => part.type === "patch")) break
    const calls = message.parts.filter((part) => part.type === "tool")
    const call = calls[0]
    if (calls.length !== 1 || !call.tool || !supported.has(call.tool) || call.metadata?.providerExecuted) break
    const state = call.state
    if (!state || state.time?.compacted || state.metadata?.background || state.metadata?.cancelled) break
    const exit = state.metadata?.exit
    const command = typeof state.input.command === "string" ? state.input.command : ""
    const verification = call.tool === "run_verification"
    const tests =
      state.status === "completed" && (verification || (shell.has(call.tool) && testCommand.test(command)))
        ? recordedSummary(state.output ?? "", verification ? state.metadata : undefined)
        : undefined
    const testFailure = tests?.failed || tests?.failures.length ? "failed" : tests?.passed === 0 ? "empty" : undefined
    const verificationFailed = verification && state.metadata?.ok === false
    const commandFailed =
      shell.has(call.tool) &&
      typeof exit === "number" &&
      exit !== 0 &&
      (verification || interpretCommandResult(command, exit).isError)
    if (
      state.status !== "error" &&
      !(state.status === "completed" && (verificationFailed || commandFailed || testFailure))
    )
      break
    // Ignore runner clocks only, never numbers in assertion messages or case names.
    const output = verification
      ? state.output?.replace(/^(command: [^\n]*\nresult: failed \([^\n]*), \d+(?:\.\d+)?ms\)/, "$1)")
      : state.output
    const diagnostic = testFailure
      ? stripVTControlCharacters(output ?? "")
          .replaceAll("\r\n", "\n")
          .replace(
            /^(\((?:pass|fail|skip|todo)\) .+|Ran \d+ tests? across \d+ files?\.|error: regex .* matched 0 tests\. Searched .+) \[\d+(?:\.\d+)?(?:ms|s)\]$/gm,
            "$1",
          )
      : output
    const failure = state.status === "error" ? state.error : `exit=${String(exit)}\n${diagnostic ?? ""}`
    if (!failure) break
    rounds.push({ tool: call.tool, input: comparable(call.tool, state.input), failure, testFailure })
  }
  const blocked = rounds.findIndex((round) => !round.failure.replace(/^Error: /, "").startsWith(rejected))
  if (blocked < 0 || rounds.length < blocked + 2) return undefined
  const last = rounds[blocked]
  const matches = (tool: string, input: unknown) =>
    tool === last.tool && isDeepStrictEqual(comparable(tool, input), last.input)
  if (!rounds.slice(0, blocked + 2).every((round) => matches(round.tool, round.input))) return undefined
  if (last.failure !== rounds[blocked + 1].failure) return undefined
  const advice =
    last.testFailure === "empty"
      ? "No tests ran. Check the test filter, file paths, working directory and skipped cases before retrying."
      : last.testFailure === "failed"
        ? "Inspect the failing test and its assertion. Isolate the cause, apply a targeted fix, then rerun the affected tests and the original suite. Do not weaken or skip checks."
        : last.tool === "read"
          ? "Check the parent directory or locate the file with glob before reading again."
          : shell.has(last.tool)
            ? "Check the working directory, command syntax and prerequisites. Inspect any partial effects before retrying."
            : "Read the current file and inspect the diff. Recompute the smallest valid edit, preserving existing changes."
  const message = `The same ${last.tool} operation failed twice with identical results. ${advice} Do not repeat it unchanged, bypass permissions, or claim success without checking the result.`
  return { matches, message, refusal: rejected + " " + message, exhausted: blocked >= 2, tool: last.tool }
}
