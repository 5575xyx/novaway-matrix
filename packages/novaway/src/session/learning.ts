import { createHash } from "node:crypto"
import { Cause, Effect, Semaphore } from "effect"
import * as Log from "@novaway/core/util/log"
import { BackgroundJob } from "@/background/job"
import { BackgroundJobTable } from "@/background/job.sql"
import { InstanceState } from "@/effect/instance-state"
import { Database, eq } from "@/storage/db"
import type { MessageV2 } from "./message-v2"
import { continuesTaskScope, criterionChanges, progressInquiry } from "../workflow/guard"
import { testCommand } from "./tool-recovery"
import { checklistReference, requestIdentity } from "./goal-criteria"
import { passedExecution, recordedCases, recordedSummary } from "../verify/summary"

const log = Log.create({ service: "session.learning" })

// Reject the whole value rather than persisting a partially redacted credential.
// Personal preferences, names and relationships are intentionally not prohibited.
export function sensitive(value: unknown): boolean {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "")
  return /-----BEGIN (?:[A-Z ]*PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----|\b(?:sk-(?:proj-)?[\w-]{12,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+)\b|\b(?:Bearer|Basic)\s+[\w+/=.-]{8,}|(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|password|passwd|密码|密钥|口令|凭据)["'\s]*(?:[:=：]|是|为)["'\s]*[^\s,;，；"'}]{3,}|[a-z][a-z0-9+.-]*:\/\/[^\s/:]+:[^\s/@]+@/i.test(
    text,
  )
}

function optedOutText(text: string) {
  return /(?:不要|别|不许|禁止|无需|不需要|不允许|勿).{0,18}(?:记住|记忆|学习|记录|保存|存储|沉淀)|(?:本轮|这轮|此次|这次|本次).{0,12}(?:不记|不学|不存)|(?:do not|don't|don’t|never)\s+(?:\w+\s+){0,3}(?:remember|memorize|learn|save|store|retain)|(?:no|disable)\s+(?:memory|learning)\b/i.test(
    text,
  )
}

export const optedOut = optedOutText

export function userText(parts: readonly MessageV2.Part[]) {
  return parts
    .filter((part): part is MessageV2.TextPart => part.type === "text" && !part.synthetic && !part.ignored)
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join("\n")
}

// Background compaction and archival must use the same consent boundary as
// ordinary learning. Prefer the newest correction over earlier instructions.
export function reviewSources(messages: readonly MessageV2.WithParts[]) {
  const sources = []
  for (const message of messages) {
    if (message.info.role !== "user") continue
    const text = userText(message.parts)
    if (optedOut(text)) return []
    if (!text || sensitive(text) || progressInquiry(text)) continue
    const clean = text.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/gu, "")
      .replace(/^[ \t]*>[^\r\n]*$/gmu, "").trim()
    if (clean) sources.push({ id: message.info.id, text: clean })
  }
  return sources.reverse()
}

export type Evidence = {
  turnID: string
  messageID: string
  role: "user" | "assistant" | "tool"
  text: string
  tool?: string
  status?: string
  exitCode?: number
  recovered?: boolean
  passedTests?: boolean
  failed?: boolean
  truncated?: boolean
}
export type Window = {
  entries: Evidence[]
  transcript: string
  sourceMessageIDs: string[]
  sourceMessageID?: string
  turnCount: number
  optedOut: boolean
  sensitive: boolean
  signal?: "correction" | "decision" | "tool-recovery"
  repeated: boolean
  /** Tool invocations in the current turn; drives tool-activity skill extraction. */
  toolCallCount: number
  skillObservation?: { name: string; revision: string; change: "recovery" | "regression" }
}

/** Original roles and tool states are evidence; assistant success claims are not. */
export function window(messages: readonly MessageV2.WithParts[], sourceMessageID: string, maxChars = 18_000): Window {
  const end = messages.findIndex((message) => message.info.id === sourceMessageID)
  const next = messages.findIndex(
    (message, index) => index > end && message.info.role === "user" && !!userText(message.parts),
  )
  const history = end < 0 ? [] : messages.slice(0, next < 0 ? undefined : next)
  const hasOptedOut = history.some((message) => message.info.role === "user" && optedOutText(userText(message.parts)))
  const turns: Array<{ id: string; text: string; messages: MessageV2.WithParts[]; blocked?: boolean }> = []
  for (const message of history) {
    const text = message.info.role === "user" ? userText(message.parts) : ""
    if (text) turns.push({ id: message.info.id, text, messages: [] })
    // Synthetic continuation prompts do not create learnable user evidence.
    const turn = turns.at(-1)
    if (!turn || message.info.role !== "assistant" || message.info.summary) continue
    if (message.info.error || message.parts.some((part) => part.type === "text" && part.metadata?.blockedDraft)) {
      turn.blocked = true
      continue
    }
    turn.messages.push(message)
  }
  const current = turns.at(-1)
  const work = turns.filter((turn) => !progressInquiry(turn.text))
  const selected = work.slice(-6).filter((turn) => !optedOutText(turn.text))
  const toolCallCount = (current?.messages ?? []).reduce(
    (count, message) => count + message.parts.filter((part) => part.type === "tool" &&
      !part.metadata?.providerExecuted && (part.state.status === "completed" || part.state.status === "error")).length,
    0,
  )
  let skillObservation: Window["skillObservation"]
  const entries: Evidence[] = selected.flatMap((turn) => {
    const user: Evidence = {
      turnID: turn.id,
      messageID: turn.id,
      role: "user",
      text: sensitive(turn.text) ? "" : turn.text.slice(0, 3000),
      ...(turn.text.length > 3000 && { truncated: true }),
    }
    const failures = new Set<string>()
    const failedAt = new Map<string, number>()
    const requiredTests = new Set<string>()
    let editedAt = 0
    let skillAt = 0
    const coverage = new Map<string, {
      executed: number; skipped: number; filtered: number; failures: Set<string>; truncated: boolean
    }>()
    const successful = new Map<string, Evidence>()
    type Check = { ok: boolean; executed: number; skipped: number; end: number }
    const before = new Map<string, Check | undefined>()
    const after = new Map<string, Check | undefined>()
    const compare = turn === current && !hasOptedOut && !!user.text && turn.messages.length <= 24 &&
      turn.messages.every((message) => message.parts.length <= 40) &&
      turn.messages.flatMap((message) => message.parts).filter((part) => part.type === "tool" && part.tool === "skill").length === 1
    let skill: { name: string; revision: string } | undefined
    const rest: Evidence[] = turn.messages.slice(-24).flatMap((message) =>
      message.parts.slice(-40).flatMap((part): Evidence[] => {
        const base = { turnID: turn.id, messageID: message.info.id }
        if (part.type === "text" && !part.synthetic && !part.ignored && !sensitive(part.text))
          return [{ ...base, role: "assistant", text: part.text.slice(0, 1600) }]
        if (part.type !== "tool" || part.metadata?.providerExecuted) return []
        const state = part.state
        const metadata = state.status === "completed" ? state.metadata : undefined
        const exitCode =
          typeof metadata?.exit === "number"
            ? metadata.exit
            : typeof metadata?.exitCode === "number"
              ? metadata.exitCode
              : undefined
        const text = state.status === "error" ? state.error : state.status === "completed" ? state.output : ""
        // Match failures locally. Never send command arguments or working directories
        // as part of the learning transcript.
        const command = part.tool === "run_verification" ? metadata?.command : state.input?.command
        const shell = ["bash", "powershell", "run_verification"].includes(part.tool)
        const workdir = part.tool === "run_verification" ? metadata?.cwd : state.input?.workdir ?? state.input?.cwd
        const key = shell && typeof command === "string" && command.trim()
          ? JSON.stringify([part.tool, command.trim(), workdir ?? "."])
          : undefined
        const failed = state.status === "error" || !!metadata?.cancelled || !!metadata?.timedOut ||
          !!metadata?.background || metadata?.ok === false || (shell && !passedExecution({ ...metadata, exit: exitCode }, text))
        if (["edit", "write", "multiedit", "apply_patch", "patch"].includes(part.tool)) {
          if (state.status === "completed") editedAt = Math.max(editedAt, state.time?.end ?? 0)
          const checks = skill ? after : before
          checks.clear()
          for (const previous of successful.values()) {
            delete previous.recovered
            delete previous.passedTests
          }
          successful.clear()
        }
        const previous = key ? successful.get(key) : undefined
        const wasRecovered = previous?.recovered
        if (previous) {
          delete previous.recovered
          delete previous.passedTests
        }
        if (key && failed && !metadata?.background && !metadata?.cancelled && !metadata?.timedOut) {
          failures.add(key)
          if (state.status === "completed" || state.status === "error")
            failedAt.set(key, Math.max(failedAt.get(key) ?? 0, state.time?.end ?? 0))
        }
        // Part order is not execution order for parallel tools.
        const start = state.status === "completed" ? state.time?.start ?? 0 : 0
        const failureEnd = key ? failedAt.get(key) ?? 0 : 0
        const fresh = start >= editedAt && (!failureEnd || start > failureEnd)
        const testing = typeof command === "string" && testCommand.test(command.trim())
        const directTest = testing && typeof command === "string" && !/[;&|<>`$\r\n]/.test(command)
        if (key && directTest) requiredTests.add(key)
        const verification = part.tool === "run_verification" ? metadata : undefined
        const summary = directTest ? recordedSummary(text, verification) : undefined
        const executed = (summary?.passed ?? 0) + (summary?.failed ?? 0)
        const skipped = summary?.skipped ?? 0
        // A narrower rerun must not teach the agent that a repair worked.
        const baseline = key ? coverage.get(key) : undefined
        const cases = summary ? recordedCases(text, !!baseline?.failures.size, verification?.caseIds) : undefined
        const comparable = !baseline || (!baseline.truncated && executed >= baseline.executed && skipped <= baseline.skipped &&
          !!cases && cases.filtered <= baseline.filtered &&
          [...baseline.failures].every((id) => cases.passed.has(id) && !cases.skipped.has(id)))
        if (key && cases && executed && state.status === "completed" &&
          !metadata?.background && !metadata?.cancelled && !metadata?.timedOut) {
          const prior = baseline?.failures ?? new Set<string>()
          for (const id of cases.failed) prior.add(id)
          coverage.set(key, {
            executed: Math.max(executed, baseline?.executed ?? 0),
            skipped: Math.min(skipped, baseline?.skipped ?? skipped),
            filtered: Math.min(cases.filtered, baseline?.filtered ?? cases.filtered),
            failures: prior,
            truncated: cases.truncated || !!baseline?.truncated,
          })
        }
        const passedTests = fresh && !failed && comparable && !cases?.truncated && (summary?.passed ?? 0) > 0
        const recovered = !!key && fresh && !failed && state.status === "completed" && (!testing || passedTests) &&
          (failures.delete(key) || !!wasRecovered)
        if (compare && part.tool === "skill" && !failed && !metadata?.fork &&
          typeof metadata?.name === "string" && typeof metadata.revision === "string") {
          // A check still running when the skill loads cannot establish its baseline.
          if ([...before.values()].some((check) => check && check.end > start)) before.clear()
          skill = { name: metadata.name, revision: metadata.revision }
          skillAt = state.status === "completed" ? state.time?.end ?? 0 : 0
        }
        if (compare && key && summary) {
          const checks = skill ? after : before
          checks.set(key, undefined)
          if (state.status === "completed" && !metadata?.background && !metadata?.cancelled && !metadata?.timedOut &&
            start >= skillAt && start >= editedAt && typeof exitCode === "number" && (passedTests || (exitCode !== 0 && (summary.failed ?? 0) > 0)))
            checks.set(key, {
              ok: passedTests,
              end: state.time?.end ?? 0,
              executed,
              skipped,
            })
        }
        const evidence: Evidence = {
          ...base, role: "tool", tool: part.tool, status: state.status, exitCode,
          ...(failed ? { failed: true } : {}),
          ...(recovered ? { recovered: true } : {}),
          ...(key && passedTests ? { passedTests: true } : {}),
          text: sensitive(text) ? "" : text.slice(0, 1600),
        }
        if (key && !failed) successful.set(key, evidence)
        return [evidence]
      }),
    )
    // Keep individual results in the transcript, but a partial repair is not
    // evidence for adopting a reusable workflow. Edits invalidate old passes.
    const verified = !turn.blocked && [...requiredTests].every((key) => successful.get(key)?.passedTests)
    if (!verified) {
      for (const entry of successful.values()) {
        delete entry.recovered
        delete entry.passedTests
      }
    }
    if (!turn.blocked && skill && before.size && before.size === after.size &&
      [...before].every(([key, baseline]) => {
        const result = after.get(key)
        return baseline && result && result.executed >= baseline.executed && result.skipped <= baseline.skipped
      })) {
      const changes = new Set([...before].flatMap(([key, baseline]) =>
        baseline?.ok === after.get(key)?.ok ? [] : [baseline?.ok ? "regression" as const : "recovery" as const]))
      if (changes.size === 1 && (changes.has("regression") || (verified && [...after.values()].every((check) => check?.ok))))
        skillObservation = { ...skill, change: changes.has("regression") ? "regression" : "recovery" }
    }
    return [user, ...rest.slice(-24)]
  })
  const latestText = current && !optedOut(current.text) && !sensitive(current.text) ? current.text : ""
  const correction = !!criterionChanges(latestText) ||
    /(?:不对|纠正|更正|不是.{0,30}而是|说错|搞错|应该改|actually|correction|instead of|that's wrong)/i.test(latestText)
  const decision =
    explicitStatement(latestText, latestText) ||
    // Surface habits for review without treating them as authorization to store a rule.
    (/^(?:我(?:更喜欢|更倾向于|习惯用|习惯使用)|(?:这个项目|这个仓库)(?:里|中)?(?:默认|一律|都用))/u.test(latestText) &&
      !/[?？“”「」]|本次|这次|这回|本轮|例如|比如|示例|(?:吗|么)[。！!]*$/u.test(latestText)) ||
    /(?:决定|以后|今后|统一使用|始终|请记住|记住|从现在起|we decided|from now on|always use|remember that)/i.test(
      latestText,
    )
  const recovery = entries.some((entry) => entry.turnID === current?.id && entry.recovered)
  const userTurns = selected.map((turn) => normalized(requestIdentity(turn.text)))
  const repeated = !!latestText && !continuesTaskScope(latestText) && !checklistReference(latestText) &&
    userTurns.slice(0, -1).includes(normalized(requestIdentity(latestText)))
  // Drop older non-user records first; keep source IDs and roles even when text is truncated.
  while (JSON.stringify(entries).length > Math.max(2, maxChars) && entries.length) {
    const nonUser = entries.findIndex((entry) => entry.role !== "user")
    if (nonUser >= 0 && entries.length > selected.length + 6) {
      entries.splice(nonUser, 1)
      continue
    }
    const longest = entries.reduce((a, b) => (a.text.length > b.text.length ? a : b))
    if (longest.text.length > 32) {
      longest.truncated = true
      longest.text = longest.text.slice(0, Math.floor(longest.text.length / 2))
      continue
    }
    entries.shift()
  }
  return {
    entries,
    transcript: JSON.stringify(entries),
    sourceMessageIDs: selected.map((turn) => turn.id),
    sourceMessageID: current?.id,
    turnCount: work.length,
    optedOut: hasOptedOut,
    sensitive: !!current && sensitive(current.text),
    signal: correction ? "correction" : decision ? "decision" : recovery ? "tool-recovery" : undefined,
    repeated,
    toolCallCount,
    ...(skillObservation ? { skillObservation } : {}),
  }
}

export function trigger(input: {
  enabled: boolean
  review: boolean
  interval: number
  window: Window
  dreamInterval?: number
  /** When set, a turn with at least this many tool calls triggers skill extraction. */
  toolThreshold?: number
}) {
  if (input.window.optedOut) return { due: false, reason: "opt-out" }
  if (input.window.sensitive) return { due: false, reason: "sensitive" }
  if (!input.enabled) return { due: false, reason: "disabled" }
  if (!input.review) return { due: false, reason: "review-disabled" }
  if (input.interval <= 0) {
    // Tool-activity skill extraction is independent of the periodic review interval.
    if (input.toolThreshold && input.toolThreshold > 0 && input.window.toolCallCount >= input.toolThreshold)
      return { due: true, reason: "tool-activity" }
    return { due: false, reason: "interval-zero" }
  }
  if (input.window.signal) return { due: true, reason: input.window.signal }
  if (input.window.repeated) return { due: true, reason: "repeated-pattern" }
  if (input.toolThreshold && input.toolThreshold > 0 && input.window.toolCallCount >= input.toolThreshold)
    return { due: true, reason: "tool-activity" }
  if (input.dreamInterval && input.dreamInterval > 0 && input.window.turnCount % input.dreamInterval === 0)
    return { due: true, reason: "dream" }
  // Positive intervals are capped at two user turns; signals can accelerate, never override off.
  return input.window.turnCount > 0 && input.window.turnCount % Math.min(2, input.interval) === 0
    ? { due: true, reason: "interval" }
    : { due: false, reason: "interval-not-due" }
}

export type Citation = { messageID: string; quote: string }
export type Grounding = {
  basis?: "explicit" | "inferred" | "tool"
  evidence?: readonly Citation[]
  confidence?: number
}
export type MemoryDraft = Grounding & {
  content: string
  factKey?: string
  operation?: "add" | "update" | "archive" | "confirm"
  reason?: string
}
export type ExistingMemory = { id: string; factKey?: string; content: string }
const normalized = (text: string) => text.trim().toLocaleLowerCase().replace(/\s+/g, " ")

// A literal substring alone can invert a negative instruction or promote
// an example to a preference. Only auto-apply a complete durable statement.
function explicitStatement(text: string, content: string) {
  const request = normalized(text).replace(/[.!。！]+$/u, "")
  if (!/^(?:(?:please )?(?:remember\b|always\b|from now on\b)|i prefer\b|(?:请|帮我)?记住|以后|今后|从现在起|始终|默认|我偏好|我喜欢|我的偏好|本项目|本仓库|当前项目|全局|所有项目|仅本会话)/iu.test(request)) return false
  if (/[?？]$|(?:仅限|只限|仅|只)?(?:本次|这次|本轮|这回)|\b(?:this time|for this (?:turn|reply|request) only)\b|[“”「」`]|(?:示例|例如|example)\s*[:：]/iu.test(request)) return false
  const fact = normalized(content).replace(/[.!。！]+$/u, "")
  return !!fact && (request === fact ||
    request.replace(/^(?:(?:please )?remember(?: that)?\b|please\b|(?:请|帮我)?记住)[：:,，\s]*/iu, "") === fact)
}

export function cited(draft: Grounding, context: Window) {
  return (draft.evidence ?? []).flatMap((citation) =>
    context.entries.filter(
      (entry) =>
        entry.messageID === citation.messageID &&
        !(entry.role === "user" && entry.truncated) &&
        citation.quote.trim().length >= 4 &&
        entry.text.includes(citation.quote.trim()),
    ),
  )
}

/** A mistaken add to an existing fact becomes a pending update, never a blind overwrite. */
export function reconcile<T extends MemoryDraft>(draft: T, existing: readonly ExistingMemory[]): T | undefined {
  if (sensitive(draft)) return undefined
  const same = existing.find((item) => normalized(item.content) === normalized(draft.content))
  const byKey = draft.factKey ? existing.find((item) => item.factKey === draft.factKey) : undefined
  const target = byKey ?? same
  if (
    (draft.operation === "update" || draft.operation === "archive" || draft.operation === "confirm") &&
    !target?.factKey
  )
    return
  if (!target) return { ...draft, operation: draft.operation ?? "add" }
  return {
    ...draft,
    factKey: target.factKey,
    operation:
      draft.operation === "archive"
        ? "archive"
        : normalized(target.content) === normalized(draft.content)
          ? "confirm"
          : "update",
  }
}

export function autoApply(draft: MemoryDraft, context: Window, existing: readonly ExistingMemory[]) {
  if (context.optedOut || sensitive(draft) || (draft.confidence ?? 0) < 0.9 || draft.basis !== "explicit") return false
  if (context.sensitive || !cited(draft, context).some((entry) =>
    entry.role === "user" && entry.turnID === context.sourceMessageID &&
    explicitStatement(entry.text, draft.content) &&
    draft.evidence?.some((citation) => citation.messageID === entry.messageID &&
      entry.text.includes(citation.quote.trim()) && normalized(citation.quote).includes(normalized(draft.content))),
  )) return false
  if (draft.operation === "confirm")
    return existing.some(
      (item) =>
        !!draft.factKey && item.factKey === draft.factKey && normalized(item.content) === normalized(draft.content),
    )
  return (
    draft.operation === "add" &&
    !!draft.factKey &&
    !existing.some((item) => item.factKey === draft.factKey || normalized(item.content) === normalized(draft.content))
  )
}

export function evolutionEvidence(
  draft: Grounding & { content: string; expectedOutcomes?: readonly string[] },
  context: Window,
  skillFocus = false,
) {
  if (
    context.optedOut || context.sensitive ||
    sensitive(draft) ||
    !draft.expectedOutcomes?.length ||
    draft.expectedOutcomes.some((item) => item.trim().length < 8)
  )
    return false
  const evidence = cited(draft, context).filter((entry) => entry.role === "user" ||
    (entry.role === "tool" && entry.status === "completed" && !entry.failed &&
      (entry.exitCode === undefined || entry.exitCode === 0)))
  if (!evidence.some((entry) => entry.role === "user" && entry.turnID === context.sourceMessageID)) return false
  if (skillFocus) return evidence.some((entry) => entry.turnID === context.sourceMessageID && entry.passedTests)
  const explicit = evidence.some(
    (entry) =>
      entry.role === "user" && entry.turnID === context.sourceMessageID &&
      !criterionChanges(entry.text) &&
      /(?:以后|今后|始终|每次|我的习惯|我习惯|固定流程|默认流程|\balways\b|from now on|my usual workflow)/i.test(
        entry.text,
      ),
  )
  // A reminder to continue or the same pasted request twice is not independent
  // evidence of a durable workflow. Verified recoveries still count.
  const requests = evidence.filter((entry) => entry.role === "user" &&
    !continuesTaskScope(entry.text) && !checklistReference(entry.text) && !criterionChanges(entry.text))
  return explicit || evidence.some((entry) => entry.turnID === context.sourceMessageID && entry.recovered) ||
    (requests.some((entry) => entry.turnID === context.sourceMessageID) &&
      new Set(requests.map((entry) => normalized(requestIdentity(entry.text)))).size >= 2)
}

/** Bounded, relevant records, not an unbounded second conversation transcript. */
export function related<T extends { content: string }>(items: readonly T[], context: Window, maxChars = 6000): T[] {
  const query = context.entries
    .filter((entry) => entry.role === "user")
    .map((entry) => entry.text)
    .join(" ")
    .toLocaleLowerCase()
  const tokens = Array.from(new Set(query.match(/[a-z0-9_-]{3,}|[\p{Script=Han}]{2}/gu) ?? []))
  const sorted = items
    .filter((item) => !sensitive(item))
    .map((item, index) => ({
      item,
      index,
      score: tokens.filter((token) => item.content.toLocaleLowerCase().includes(token)).length,
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
  const result: T[] = []
  for (const entry of sorted) {
    if (result.length >= 20) break
    if (JSON.stringify([...result, entry.item]).length <= maxChars) result.push(entry.item)
  }
  return result
}

export type Output = {
  outcome: "skipped" | "empty" | "candidates" | "applied"
  reason: string
  candidateCount: number
  appliedCount: number
}
export const output = (outcome: Output["outcome"], reason: string, candidateCount = 0, appliedCount = 0): Output => ({
  outcome,
  reason,
  candidateCount,
  appliedCount,
})
export type JobInput = {
  type: "learning.memory" | "learning.evolution"
  projectID: string
  sessionID: string
  sourceMessageID: string
  trigger: string
  run: Effect.Effect<Output, unknown>
}

class LearningFailure extends Error {
  constructor(readonly stage: string) {
    super(`Learning failed at ${stage}`)
  }
}

/** Do not let SDK/HTTP errors (which can embed requests/credentials) reach job persistence. */
export function stage<A, E>(name: string, effect: Effect.Effect<A, E>): Effect.Effect<A, LearningFailure> {
  return Effect.mapError(effect, () => new LearningFailure(name))
}

export function jobID(input: Pick<JobInput, "type" | "projectID" | "sessionID" | "sourceMessageID">) {
  return `job_learning_${createHash("sha256")
    .update(JSON.stringify([input.type, input.projectID, input.sessionID, input.sourceMessageID]))
    .digest("hex")}`
}

export const makeScheduler = Effect.gen(function* () {
  const state = yield* InstanceState.make((_context) =>
    Effect.sync(() => ({ lock: Semaphore.makeUnsafe(1), latest: new Map<string, string>() })),
  )
  return Effect.fn("SessionLearning.schedule")(function* (
    background: BackgroundJob.Interface | undefined,
    input: JobInput,
  ) {
    const id = jobID(input)
    if (!background) {
      log.error("learning unavailable", { id, type: input.type, reason: "background-service-unavailable" })
      return yield* Effect.fail(new LearningFailure("background-service-unavailable"))
    }
    const current = yield* InstanceState.get(state)
    return yield* current.lock.withPermits(1)(
      Effect.gen(function* () {
        if (yield* background.get(id)) return id
        // BackgroundJob.get's persisted fallback only covers the newest 50 records.
        // Exact lookup keeps source-level idempotency across restarts and large histories.
        const persisted = yield* stage(
          "deduplication",
          Effect.sync(() =>
            Database.use((db) =>
              db
                .select({ id: BackgroundJobTable.id })
                .from(BackgroundJobTable)
                .where(eq(BackgroundJobTable.id, id))
                .get(),
            ),
          ),
        )
        if (persisted) return id
        const key = JSON.stringify([input.type, input.projectID, input.sessionID])
        const previous = current.latest.get(key)
        const metadata = {
          projectID: input.projectID,
          sessionID: input.sessionID,
          sourceMessageID: input.sourceMessageID,
          trigger: input.trigger,
        }
        yield* background.start({
          id,
          type: input.type,
          title: input.type === "learning.memory" ? "Memory review" : "Evolution review",
          metadata,
          run: Effect.gen(function* () {
            if (previous) yield* background.wait({ id: previous })
            const result = yield* input.run
            yield* background.update(id, {
              output: JSON.stringify(result),
              metadata: {
                ...metadata,
                outcome: result.outcome,
                reason: result.reason,
                candidateCount: result.candidateCount,
                appliedCount: result.appliedCount,
              },
            })
            return JSON.stringify(result)
          }).pipe(
            Effect.catchCause((cause) => {
              if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
              const error = Cause.squash(cause)
              const stage = error instanceof LearningFailure ? error.stage : "job"
              log.error("learning job failed", { id, type: input.type, stage })
              return Effect.gen(function* () {
                yield* background.update(id, { metadata: { ...metadata, stage } }).pipe(Effect.ignore)
                return yield* Effect.fail(new LearningFailure(stage))
              })
            }),
          ),
        })
        current.latest.set(key, id)
        return id
      }),
    )
  })
})

export * as Learning from "./learning"
