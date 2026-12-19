import { and, desc, eq, isNull, or } from "@/storage/db"
import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { ProjectID } from "@/project/schema"
import { SessionID } from "@/session/schema"
import * as Database from "@/storage/db"
import { AppFileSystem } from "@novaway/core/filesystem"
import { Global } from "@novaway/core/global"
import { applyPatch as applyUnifiedPatch } from "diff"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { mkdir, readFile, stat, unlink, writeFile } from "fs/promises"
import path from "path"
import { EvolutionCandidateTable, EvolutionReviewStateTable } from "./evolution.sql"
import { evaluateEvolutionCandidate, evaluateEvolutionRegression } from "./eval"
import { InstanceRef } from "@/effect/instance-ref"
import { randomUUID, createHash } from "node:crypto"
import { lstat } from "node:fs/promises"
import ts from "typescript"
import matter from "gray-matter"
import type { Application, FeedbackInput, Lifecycle } from "./schema"
import { Skill } from "@/skill"
import { Command } from "@/command"
import {
  EvolutionCandidateID,
  type Candidate,
  type CandidateSource,
  type CandidateDryRun,
  type CandidateFileApply,
  type CandidatePreview,
  type CandidateProposal,
  type CandidateUpdate,
  type ContentFormat,
  type ListInput,
  type ReviewInput,
  type StatusSummary,
} from "./schema"

const DEFAULT_LIMIT = 50
const DEFAULT_REVIEW_INTERVAL = 3

type ReviewSessionEndInput = {
  messagesText: string
  projectID?: ReviewInput["projectID"]
  sessionID?: ReviewInput["sessionID"]
  sourceMessageID?: ReviewInput["sourceMessageID"]
}

export const Event = {
  Updated: BusEvent.define(
    "evolution.updated",
    Schema.Struct({
      projectID: Schema.optional(ProjectID),
      sessionID: Schema.optional(SessionID),
    }),
  ),
  AutoApplyFileFailed: BusEvent.define(
    "evolution.autoApplyFileFailed",
    Schema.Struct({
      candidateID: EvolutionCandidateID,
      projectID: Schema.optional(ProjectID),
      sessionID: Schema.optional(SessionID),
      message: Schema.String,
    }),
  ),
}

export interface Interface {
  readonly review: (input: ReviewInput) => Effect.Effect<Candidate[]>
  readonly reviewSessionEnd: (input: ReviewSessionEndInput) => Effect.Effect<Candidate[]>
  readonly reviewDue: (input: {
    projectID?: ReviewInput["projectID"]
    sessionID?: ReviewInput["sessionID"]
    sourceMessageID?: ReviewInput["sourceMessageID"]
    reviewInterval?: number
  }) => Effect.Effect<boolean>
  readonly list: (input?: ListInput) => Effect.Effect<Candidate[]>
  readonly update: (
    id: EvolutionCandidateID,
    input: CandidateUpdate,
    scope?: { projectID?: ReviewInput["projectID"] },
  ) => Effect.Effect<Candidate | undefined>
  readonly preview: (
    id: EvolutionCandidateID,
    scope?: { projectID?: ReviewInput["projectID"] },
  ) => Effect.Effect<CandidatePreview | undefined>
  readonly dryRun: (
    id: EvolutionCandidateID,
    input: { directory: string; worktree: string; globalConfig?: string; projectID?: ReviewInput["projectID"] },
  ) => Effect.Effect<CandidateDryRun | undefined>
  readonly apply: (
    id: EvolutionCandidateID,
    scope?: { projectID?: ReviewInput["projectID"] },
  ) => Effect.Effect<Candidate | undefined>
  readonly applyToDisk: (
    id: EvolutionCandidateID,
    input: { directory: string; worktree: string; globalConfig?: string; projectID?: ReviewInput["projectID"] },
  ) => Effect.Effect<CandidateFileApply | undefined>
  readonly history: (
    id: EvolutionCandidateID,
    scope?: { projectID?: ReviewInput["projectID"] },
  ) => Effect.Effect<readonly Application[] | undefined>
  readonly feedback: (
    id: EvolutionCandidateID,
    input: FeedbackInput,
    scope?: { projectID?: ReviewInput["projectID"] },
  ) => Effect.Effect<Candidate | undefined>
  readonly rollback: (
    id: EvolutionCandidateID,
    input: { directory: string; worktree: string; globalConfig?: string; projectID?: ReviewInput["projectID"] },
  ) => Effect.Effect<Candidate | undefined>
  readonly dismiss: (
    id: EvolutionCandidateID,
    scope?: { projectID?: ReviewInput["projectID"] },
  ) => Effect.Effect<Candidate | undefined>
  readonly status: (input?: {
    projectID?: ReviewInput["projectID"]
    sessionID?: ReviewInput["sessionID"]
  }) => Effect.Effect<StatusSummary>
}

export class Service extends Context.Service<Service, Interface>()("@novaway/Evolution") {}

function rowToCandidate(row: typeof EvolutionCandidateTable.$inferSelect): Candidate {
  return {
    id: row.id,
    lifecycle: row.lifecycle ?? { applications: [] },
    ...(row.project_id ? { projectID: row.project_id } : {}),
    ...(row.session_id ? { sessionID: row.session_id } : {}),
    kind: row.kind,
    domain: (row.domain ?? "general") as Candidate["domain"],
    target: row.target,
    title: row.title,
    content: row.content,
    contentFormat: row.content_format,
    reason: row.reason,
    tags: row.tags,
    ...(row.expected_outcomes.length ? { expectedOutcomes: row.expected_outcomes } : {}),
    ...(row.source_message_id ? { sourceMessageID: row.source_message_id } : {}),
    ...(row.origin ? { origin: row.origin } : {}),
    ...(row.content_hash ? { contentHash: row.content_hash } : {}),
    status: row.status,
    validationStatus: (row.validation_status ?? "pending") as Candidate["validationStatus"],
    ...(row.validation_note ? { validationNote: row.validation_note } : {}),
    time: {
      created: row.time_created,
      updated: row.time_updated,
      ...(row.time_applied ? { applied: row.time_applied } : {}),
    },
  }
}

function isUnifiedDiff(content: string) {
  return /^--- .+\n\+\+\+ .+\n@@/m.test(content.trim())
}

function candidateContentFormat(content: string, format?: ContentFormat) {
  if (format) return format
  if (isUnifiedDiff(content)) return "unified_diff"
  return "content"
}

function isGlobalEvolutionProposal(proposal: CandidateProposal) {
  const globalKinds = ["skill", "workflow", "prompt", "tool", "strategy", "habit", "knowledge"]
  if (!globalKinds.includes(proposal.kind)) return false
  // 显式声明 global 时直接信任 LLM 的判断
  if (proposal.scope === "global") return true
  // 未声明 scope 时通过 heuristic 兜底，避免误标
  if (proposal.scope === "project") return false
  return /global|all projects|across projects|reusable|reuse|standard|通用|复用|跨项目|所有项目|标准/i.test(
    [proposal.title, proposal.content, proposal.reason, ...(proposal.tags ?? [])].join("\n"),
  )
}

function isGlobalCandidate(candidate: Candidate) {
  return !candidate.projectID && candidate.tags.includes("global")
}

function conditions(input?: ListInput) {
  return [
    input?.projectID
      ? input.includeGlobal
        ? or(eq(EvolutionCandidateTable.project_id, input.projectID), isNull(EvolutionCandidateTable.project_id))
        : eq(EvolutionCandidateTable.project_id, input.projectID)
      : undefined,
    input?.sessionID ? eq(EvolutionCandidateTable.session_id, input.sessionID) : undefined,
    input?.kind ? eq(EvolutionCandidateTable.kind, input.kind) : undefined,
    input?.status ? eq(EvolutionCandidateTable.status, input.status) : undefined,
  ].filter((item) => item !== undefined)
}

function candidateSource(item: Candidate): CandidateSource {
  if (item.tags.includes("session-end")) return "session-end"
  return "background"
}

function emptySourceCounts(): StatusSummary["source"] {
  return {
    all: 0,
    background: 0,
    "session-end": 0,
  }
}

function sourceCounts(statuses: Candidate[]): StatusSummary["source"] {
  return statuses.reduce((counts, item) => {
    const source = candidateSource(item)
    return {
      ...counts,
      all: counts.all + 1,
      [source]: counts[source] + 1,
    }
  }, emptySourceCounts())
}

function normalizeProposal(
  input: ReviewInput,
  proposal: CandidateProposal,
): typeof EvolutionCandidateTable.$inferInsert | undefined {
  const title = proposal.title.trim()
  const content = proposal.content.trim()
  const target = proposal.target.trim()
  const reason = proposal.reason.trim()
  if (!title || !content || !target || !reason) return
  const now = Date.now()
  const global = isGlobalEvolutionProposal(proposal)
  const projectID = input.projectID && !global ? input.projectID : undefined
  return {
    id: EvolutionCandidateID.ascending(),
    project_id: projectID,
    session_id: input.sessionID,
    kind: proposal.kind,
    domain: proposal.domain ?? "general",
    target,
    title,
    content,
    content_format: candidateContentFormat(content, proposal.contentFormat),
    reason,
    tags: Array.from(
      new Set(
        [...(proposal.tags ?? []), "evolution", ...(global ? ["global"] : [])].map((tag) => tag.trim()).filter(Boolean),
      ),
    ),
    expected_outcomes: proposal.expectedOutcomes?.map((item) => item.trim()).filter(Boolean) ?? [],
    source_message_id: input.sourceMessageID,
    origin: proposal.tags?.includes("auto-skill") ? "auto-skill" : "learned",
    content_hash: contentHash(proposal.kind, target, content),
    status: "pending",
    validation_status: "pending",
    time_created: now,
    time_updated: now,
  }
}

export function explicitSessionEndProposal(text: string): CandidateProposal | undefined {
  const patterns = [
    /(?:please\s+)?(?:improve|evolve|self[-\s]?evolve)(?:\s+that)?\s+(.+)/i,
    /(?:remember\s+to\s+improve|next\s+time\s+improve)\s+(.+)/i,
    /(?:改进|优化|进化|下次应该|以后应该)[:：]?\s*(.+)/,
  ]
  const content = patterns.map((pattern) => text.match(pattern)?.[1]?.trim()).find((item) => item && item.length >= 8)
  if (!content) return
  const kind = /\b(skill|skills)\b/i.test(content) ? "skill" : /\b(agent|agents)\b/i.test(content) ? "agent" : "project"
  return {
    kind,
    target: kind === "project" ? "session-end-review" : "session-end-improvement",
    title: "Session-end improvement candidate",
    content,
    reason: "Session-end review found an explicit durable self-evolution request.",
    tags: ["session-end"],
  }
}

function normalizeTags(input: readonly string[] | undefined) {
  if (!input) return
  return Array.from(new Set([...input, "evolution"].map((tag) => tag.trim()).filter(Boolean)))
}

/** Cross-session identity of a proposal: same kind/target/content means the same skill. */
function contentHash(kind: string, target: string, content: string) {
  return createHash("sha256")
    .update(JSON.stringify([kind, target.trim(), content.trim()]))
    .digest("hex")
}

function buildPreview(candidate: Candidate): CandidatePreview {
  const body = [
    `title: ${candidate.title}`,
    `kind: ${candidate.kind}`,
    `target: ${candidate.target}`,
    "",
    candidate.content,
    "",
    `contentFormat: ${candidate.contentFormat}`,
    "",
    `reason: ${candidate.reason}`,
    `tags: ${candidate.tags.join(", ")}`,
  ]
  return {
    id: candidate.id,
    kind: candidate.kind,
    target: candidate.target,
    title: candidate.title,
    diff: [
      `--- current/${candidate.kind}/${candidate.target}`,
      `+++ proposed/${candidate.kind}/${candidate.target}`,
      "@@",
      ...body.map((line) => `+${line}`),
    ].join("\n"),
    note: "当前阶段只预览候选内容，不会自动改写技能、Agent、工作流、提示词、工具或项目文件。",
  }
}

function targetSegments(target: string) {
  return target
    .trim()
    .replace(/\.md$/i, "")
    .split(/[\\/]+/)
    .map((item) => item.trim().replace(/[<>:"|?*\x00-\x1f]/g, "-"))
    .filter((item) => item && item !== "." && item !== "..")
}

function targetFile(candidate: Candidate, input: { directory: string; worktree: string; globalConfig?: string }) {
  const root = isGlobalCandidate(candidate)
    ? (input.globalConfig ?? Global.Path.config)
    : path.join(input.worktree === "/" ? input.directory : input.worktree, ".novaway")
  if (
    path.isAbsolute(candidate.target) ||
    candidate.target.split(/[\\/]+/).some((part) => part === "..") ||
    /[:\x00]/.test(candidate.target)
  ) {
    throw new Error("Unsafe evolution target")
  }
  const name = targetSegments(candidate.target)
  const segments = name.length ? name : ["untitled"]
  const file = (() => {
    if (candidate.kind === "skill") return path.join(root, "skills", ...segments, "SKILL.md")
    if (candidate.kind === "agent") return path.join(root, "agents", `${segments.join(path.sep)}.md`)
    if (candidate.kind === "workflow") return path.join(root, "workflows", `${segments.join(path.sep)}.md`)
    if (candidate.kind === "prompt") return path.join(root, "prompts", `${segments.join(path.sep)}.md`)
    if (candidate.kind === "tool") return path.join(root, "tools", `${segments.join(path.sep)}.ts`)
    return path.join(root, "evolution", `${segments.join(path.sep)}.md`)
  })()
  if (!AppFileSystem.contains(root, file)) return path.join(root, "evolution", "untitled.md")
  return file
}

function isExecutableToolSource(content: string) {
  return /export\s+default\s+/.test(content) && /\bexecute\s*(?::|\()/.test(content) && /\bargs\s*:/.test(content)
}

/** Turn free-form tool guidance into a loadable plugin tool module when needed. */
function materializeToolSource(candidate: Candidate) {
  const content = candidate.content.trim()
  if (isExecutableToolSource(content) || /\b(import|export)\s/.test(content)) return `${content.trim()}\n`

  const rawName = targetSegments(candidate.target).at(-1) || "evolved_tool"
  const exportName = rawName.replace(/[^a-zA-Z0-9_]/g, "_") || "evolved_tool"
  const description = candidate.title?.trim() || candidate.reason?.trim() || `Evolved tool ${exportName}`
  const guidance = content || description

  return [
    'import { tool } from "@novaway/plugin"',
    "",
    `/** Evolved tool: ${description.replace(/\*\//g, "* /")}`,
    ` * ${candidate.reason.replace(/\*\//g, "* /")}`,
    " */",
    "export default tool({",
    `  description: ${JSON.stringify(description)},`,
    "  args: {",
    '    input: tool.schema.string().describe("Primary input for this evolved tool"),',
    "  },",
    "  async execute({ input }, ctx) {",
    `    const guidance = ${JSON.stringify(guidance)}`,
    "    return [",
    '      "Evolved tool guidance:",',
    "      guidance,",
    '      "",',
    '      "User input:",',
    "      input,",
    '      "",',
    "      `Workspace: ${ctx.directory}`,",
    '    ].join("\\n")',
    "  },",
    "})",
    "",
  ].join("\n")
}

function normalizeContent(content: string) {
  return `${content.trim()}\n`
}

/**
 * Write-once protection for skills: an auto-extracted candidate may only
 * update a skill that the auto pipeline itself created, and a human-authored
 * skill is never overwritten by auto extraction.
 */
class SkillWriteOnceError extends Error {}

function skillWriteBlocked(candidate: Candidate, before: string) {
  if (candidate.kind !== "skill" || !before.trim()) return
  const existing = (() => {
    const value = matter(before).data.source
    return typeof value === "string" ? value : undefined
  })()
  if (existing === "auto-skill" && candidate.origin !== "auto-skill")
    return new SkillWriteOnceError("该技能由自动进化生成，只能由 auto-skill 候选更新。")
  if (existing !== "auto-skill" && candidate.origin === "auto-skill")
    return new SkillWriteOnceError("目标技能已存在且不是自动生成的，write-once 保护拒绝覆盖。")
}

/** Auto-extracted skills get the frontmatter the loader needs and provenance for edit protection. */
function autoSkillFile(candidate: Candidate, content: string) {
  if (candidate.kind !== "skill" || candidate.origin !== "auto-skill" || candidate.contentFormat === "unified_diff")
    return content
  const parsed = matter(content)
  const name =
    typeof parsed.data.name === "string" && parsed.data.name.trim()
      ? parsed.data.name.trim()
      : targetSegments(candidate.target).at(-1) || "evolved-skill"
  const data: Record<string, unknown> = { ...parsed.data, name }
  if (typeof data.description !== "string" || !data.description.trim())
    data.description = candidate.title.trim() || candidate.reason.trim()
  if (typeof data.source !== "string") data.source = "auto-skill"
  return matter.stringify(parsed.content.trim() ? parsed.content.trimEnd() + "\n" : "", data)
}

function contentAfter(candidate: Candidate, before: string) {
  if (candidate.contentFormat === "unified_diff") {
    const patched = applyUnifiedPatch(before, candidate.content.trim())
    if (patched === false) throw new Error("无法应用 unified diff：补丁与当前文件内容不匹配。")
    return patched
  }
  if (candidate.kind === "tool") return materializeToolSource(candidate)
  return normalizeContent(candidate.content)
}

function lines(text: string) {
  return text.replace(/\r\n/g, "\n").split("\n")
}

function buildUnifiedDiff(file: string, before: string, after: string) {
  const beforeLines = lines(before)
  const afterLines = lines(after)
  if (before === after) return [`--- a/${file}`, `+++ b/${file}`, "@@", " 文件内容无变化"].join("\n")

  const prefix = (() => {
    const length = Math.min(beforeLines.length, afterLines.length)
    const index = beforeLines.findIndex((line, i) => line !== afterLines[i])
    return index === -1 ? length : index
  })()
  const suffix = (() => {
    const max = Math.min(beforeLines.length - prefix, afterLines.length - prefix)
    const index = Array.from({ length: max }).findIndex(
      (_, i) => beforeLines[beforeLines.length - 1 - i] !== afterLines[afterLines.length - 1 - i],
    )
    return index === -1 ? max : index
  })()
  const beforeChanged = beforeLines.slice(prefix, beforeLines.length - suffix)
  const afterChanged = afterLines.slice(prefix, afterLines.length - suffix)
  return [
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -${prefix + 1},${beforeChanged.length} +${prefix + 1},${afterChanged.length} @@`,
    ...beforeLines.slice(Math.max(prefix - 3, 0), prefix).map((line) => ` ${line}`),
    ...beforeChanged.map((line) => `-${line}`),
    ...afterChanged.map((line) => `+${line}`),
    ...beforeLines
      .slice(beforeLines.length - suffix, Math.min(beforeLines.length - suffix + 3, beforeLines.length))
      .map((line) => ` ${line}`),
  ].join("\n")
}

async function buildDryRun(
  candidate: Candidate,
  input: { directory: string; worktree: string; globalConfig?: string },
): Promise<CandidateDryRun> {
  const file = targetFile(candidate, input)
  // 不能用 Bun.file：桌面端的 sidecar 跑在 Node 里（dist/node），没有 Bun 全局。
  const exists = await stat(file).then(
    () => true,
    () => false,
  )
  const before = exists ? await readFile(file, "utf8") : ""
  const blocked = skillWriteBlocked(candidate, before)
  if (blocked) throw blocked
  const after = autoSkillFile(candidate, contentAfter(candidate, before))
  if (candidate.kind === "tool") {
    const source = ts.createSourceFile(file, after, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const diagnostics =
      (source as ts.SourceFile & { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? []
    if (diagnostics.length) throw new Error("Evolved tool source has TypeScript syntax errors")
    if (!isExecutableToolSource(after)) throw new Error("Evolved tool must export a plugin tool with execute and args")
  }
  if (candidate.contentFormat === "unified_diff" && !after.trim())
    throw new Error("Evolution patch produced an empty file")
  const root = input.worktree === "/" ? input.directory : input.worktree
  const relative = path.relative(isGlobalCandidate(candidate) ? (input.globalConfig ?? root) : root, file)
  return {
    id: candidate.id,
    kind: candidate.kind,
    target: candidate.target,
    title: candidate.title,
    files: [
      {
        path: relative,
        exists,
        before,
        after,
        diff: buildUnifiedDiff(relative, before, after),
      },
    ],
    note: "真实预览按整文件替换展示差异；当前不会写入磁盘，应用候选仍只更新候选状态。",
  }
}

async function writeDryRun(dryRun: CandidateDryRun, input: { directory: string; worktree: string }) {
  const root = input.worktree === "/" ? input.directory : input.worktree
  for (const file of dryRun.files) {
    const absolute = path.join(root, file.path)
    await mkdir(path.dirname(absolute), { recursive: true })
    await writeFile(absolute, file.after)
  }
}

async function verifyDryRun(
  dryRun: CandidateDryRun,
  input: { directory: string; worktree: string },
  expectedOutcomes?: readonly string[],
) {
  const root = input.worktree === "/" ? input.directory : input.worktree
  const written: string[] = []
  for (const file of dryRun.files) {
    const absolute = path.join(root, file.path)
    const exists = await stat(absolute).then(
      () => true,
      () => false,
    )
    const actual = exists ? await readFile(absolute, "utf8") : ""
    if (actual !== file.after) {
      return { ok: false as const, path: absolute, message: `文件内容与候选不一致：${file.path}` }
    }
    written.push(actual)
  }
  const regression = evaluateEvolutionRegression({ expectedOutcomes, writtenContent: written.join("\n") })
  if (!regression.pass) {
    return {
      ok: false as const,
      message: `回归校验失败：缺少预期结果 ${regression.missing.join("、")}`,
    }
  }
  return { ok: true as const }
}

async function rollbackDryRun(dryRun: CandidateDryRun, input: { directory: string; worktree: string }) {
  const root = input.worktree === "/" ? input.directory : input.worktree
  for (const file of dryRun.files) {
    const absolute = path.join(root, file.path)
    if (file.exists) await writeFile(absolute, file.before)
    else await unlink(absolute).catch(() => {})
  }
}

function reviewInterval(input: number | undefined) {
  return Math.max(Math.floor(input ?? DEFAULT_REVIEW_INTERVAL), 1)
}

export const layer: Layer.Layer<Service, never, Bus.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const publishUpdated = (input: { projectID?: ReviewInput["projectID"]; sessionID?: ReviewInput["sessionID"] }) =>
      bus
        .publish(Event.Updated, {
          projectID: input.projectID,
          sessionID: input.sessionID,
        })
        .pipe(Effect.catchCause(() => Effect.void))
    const publishAutoApplyFileFailed = (input: {
      candidateID: EvolutionCandidateID
      projectID?: ReviewInput["projectID"]
      sessionID?: ReviewInput["sessionID"]
      message: string
    }) =>
      bus
        .publish(Event.AutoApplyFileFailed, {
          candidateID: input.candidateID,
          projectID: input.projectID,
          sessionID: input.sessionID,
          message: input.message,
        })
        .pipe(Effect.catchCause(() => Effect.void))
    const list: Interface["list"] = Effect.fn("Evolution.list")(function* (input) {
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(EvolutionCandidateTable)
            .where(and(...conditions(input)))
            .orderBy(desc(EvolutionCandidateTable.time_updated))
            .limit(input?.limit ?? DEFAULT_LIMIT)
            .all(),
        ),
      )
      return rows.map(rowToCandidate)
    })

    const getByID = Effect.fn("Evolution.getByID")(function* (id: EvolutionCandidateID) {
      const row = yield* Effect.sync(() =>
        Database.use((db) => db.select().from(EvolutionCandidateTable).where(eq(EvolutionCandidateTable.id, id)).get()),
      )
      return row ? rowToCandidate(row) : undefined
    })
    const inScope = Effect.fn("Evolution.inScope")(function* (
      id: EvolutionCandidateID,
      projectID?: ReviewInput["projectID"],
    ) {
      const candidate = yield* getByID(id)
      return candidate && (!candidate.projectID || candidate.projectID === projectID) ? candidate : undefined
    })

    const reviewDue: Interface["reviewDue"] = Effect.fn("Evolution.reviewDue")(function* (input) {
      if (!input.sessionID) return true
      const now = Date.now()
      const interval = reviewInterval(input.reviewInterval)
      const turn = yield* Effect.sync(() =>
        Database.transaction((tx) => {
          const current = tx
            .select()
            .from(EvolutionReviewStateTable)
            .where(eq(EvolutionReviewStateTable.session_id, input.sessionID!))
            .get()
          const next = (current?.turn_count ?? 0) + 1
          tx.insert(EvolutionReviewStateTable)
            .values({
              session_id: input.sessionID!,
              project_id: input.projectID,
              turn_count: next,
              last_reviewed_message_id: input.sourceMessageID,
              last_reviewed_at: now,
              time_created: current?.time_created ?? now,
              time_updated: now,
            })
            .onConflictDoUpdate({
              target: EvolutionReviewStateTable.session_id,
              set: {
                project_id: input.projectID,
                turn_count: next,
                last_reviewed_message_id: input.sourceMessageID,
                last_reviewed_at: now,
                time_updated: now,
              },
            })
            .run()
          return next
        }),
      )
      return turn % interval === 0
    })

    const review: Interface["review"] = Effect.fn("Evolution.review")(function* (input) {
      const rows = input.proposals
        .map((proposal) => normalizeProposal(input, proposal))
        .filter((item) => item !== undefined)
        .filter(
          (row, index, rows) =>
            rows.findIndex(
              (item) => item.project_id === row.project_id && item.content_hash === row.content_hash,
            ) === index,
        )
      if (!rows.length) return []
      // Match the exact scope and content across the entire history, including
      // dismissed skills. Serialize the lookup and insert across parallel workers.
      const result = yield* Effect.sync(() => Database.transaction((db) => {
        const table = EvolutionCandidateTable
        const pending: Candidate[] = []
        const duplicates: Candidate[] = []
        for (const row of rows) {
          const auto = row.origin === "auto-skill"
          const match = db.select().from(table).where(and(
            row.project_id ? eq(table.project_id, row.project_id) : isNull(table.project_id),
            auto || !input.sessionID ? undefined : eq(table.session_id, input.sessionID),
            auto ? undefined : eq(table.status, "pending"),
            or(
              eq(table.content_hash, row.content_hash!),
              and(isNull(table.content_hash), eq(table.kind, row.kind), eq(table.target, row.target), eq(table.content, row.content)),
            ),
          )).orderBy(desc(table.time_updated)).limit(1).get()
          if (match) {
            if (match.status === "pending") duplicates.push(rowToCandidate(match))
            continue
          }
          pending.push(rowToCandidate(db.insert(table).values(row).returning().get()))
        }
        return { pending, duplicates }
      }, { behavior: "immediate" }))
      if (result.pending.length) yield* publishUpdated(input)
      return [...result.duplicates, ...result.pending]
    })

    const reviewSessionEnd: Interface["reviewSessionEnd"] = Effect.fn("Evolution.reviewSessionEnd")(function* (input) {
      const proposal = explicitSessionEndProposal(input.messagesText)
      if (!proposal) return []
      return yield* review({
        projectID: input.projectID,
        sessionID: input.sessionID,
        sourceMessageID: input.sourceMessageID,
        proposals: [proposal],
      })
    })

    const update: Interface["update"] = Effect.fn("Evolution.update")(function* (id, input, scope) {
      const candidate = yield* inScope(id, scope?.projectID)
      if (!candidate || candidate.status !== "pending") return
      const next = {
        ...(input.kind ? { kind: input.kind } : {}),
        ...(input.target?.trim() ? { target: input.target.trim() } : {}),
        ...(input.title?.trim() ? { title: input.title.trim() } : {}),
        ...(input.content?.trim() ? { content: input.content.trim() } : {}),
        ...(input.contentFormat ? { content_format: input.contentFormat } : {}),
        ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
        ...(input.tags ? { tags: normalizeTags(input.tags) ?? [] } : {}),
        ...(input.expectedOutcomes
          ? { expected_outcomes: input.expectedOutcomes.map((item) => item.trim()).filter(Boolean) }
          : {}),
        content_hash: contentHash(
          input.kind ?? candidate.kind,
          input.target?.trim() ?? candidate.target,
          input.content?.trim() ?? candidate.content,
        ),
      }
      if (!Object.keys(next).length) return candidate
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(EvolutionCandidateTable)
            .set({ ...next, time_updated: Date.now() })
            .where(eq(EvolutionCandidateTable.id, id))
            .run(),
        ),
      )
      yield* publishUpdated({
        projectID: candidate.projectID,
        sessionID: candidate.sessionID,
      })
      return yield* getByID(id)
    })

    const preview: Interface["preview"] = Effect.fn("Evolution.preview")(function* (id, scope) {
      const candidate = yield* inScope(id, scope?.projectID)
      if (!candidate) return
      return buildPreview(candidate)
    })

    const dryRun: Interface["dryRun"] = Effect.fn("Evolution.dryRun")(function* (id, input) {
      const candidate = yield* inScope(id, input.projectID)
      if (!candidate) return
      // A rejected write-once target has no preview; other failures stay defects.
      return yield* Effect.promise(() =>
        buildDryRun(candidate, input).catch((error) => {
          if (error instanceof SkillWriteOnceError) return undefined
          throw error
        }),
      )
    })

    const apply: Interface["apply"] = Effect.fn("Evolution.apply")(function* (id, scope) {
      const candidate = yield* inScope(id, scope?.projectID)
      if (!candidate || candidate.status !== "pending") return
      const now = Date.now()
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(EvolutionCandidateTable)
            .set({ status: "applied", time_applied: now, time_updated: now })
            .where(eq(EvolutionCandidateTable.id, id))
            .run(),
        ),
      )
      yield* publishUpdated({
        projectID: candidate.projectID,
        sessionID: candidate.sessionID,
      })
      return yield* getByID(id)
    })

    const history: Interface["history"] = Effect.fn("Evolution.history")(function* (id, scope) {
      const candidate = yield* inScope(id, scope?.projectID)
      return candidate?.lifecycle?.applications
    })

    const feedback: Interface["feedback"] = Effect.fn("Evolution.feedback")(function* (id, input, scope) {
      const candidate = yield* inScope(id, scope?.projectID)
      const applications = candidate?.lifecycle?.applications
      if (!candidate || !applications?.length) return
      const index = applications.length - 1
      const application = applications[index]!
      if (application.state !== "applied") return
      const now = Date.now()
      const next = applications.slice()
      next[index] = {
        ...application,
        behavior: input.success ? "reported_success" : "reported_failure",
        note: input.note || application.note,
        feedback: [...application.feedback, { ...input, time: now }],
      }
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(EvolutionCandidateTable)
            .set({ lifecycle: { ...candidate.lifecycle, applications: next }, time_updated: now })
            .where(eq(EvolutionCandidateTable.id, id))
            .run(),
        ),
      )
      yield* publishUpdated({ projectID: candidate.projectID, sessionID: candidate.sessionID })
      return yield* getByID(id)
    })

    const rollback: Interface["rollback"] = Effect.fn("Evolution.rollback")(function* (id, input) {
      const candidate = yield* inScope(id, input.projectID)
      const applications = candidate?.lifecycle?.applications
      const index = applications?.findLastIndex((item) => item.state === "applied") ?? -1
      if (!candidate || !applications || index < 0) return
      const application = applications[index]!
      const expectedRoot = isGlobalCandidate(candidate)
        ? (input.globalConfig ?? Global.Path.config)
        : input.worktree === "/"
          ? input.directory
          : input.worktree
      if (
        path.resolve(expectedRoot) !== path.resolve(application.root) ||
        path.isAbsolute(application.path) ||
        application.path.split(/[\\/]+/).includes("..")
      ) {
        throw new Error("Evolution application path is outside the requested workspace")
      }
      const file = path.resolve(application.root, application.path)
      if (!AppFileSystem.contains(application.root, file)) throw new Error("Unsafe evolution rollback path")
      yield* Effect.promise(async () => {
        const info = await lstat(file).catch(() => undefined)
        if (info?.isSymbolicLink()) throw new Error("Refusing to rollback through a symbolic link")
        const current = info?.isFile() ? await readFile(file, "utf8") : null
        if (current !== application.after)
          throw new Error("Evolution file changed after application; refusing rollback")
        if (application.before === null) await unlink(file)
        else await writeFile(file, application.before)
      })
      const now = Date.now()
      const next = applications.slice()
      next[index] = { ...application, state: "rolled_back", rolledBackAt: now }
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(EvolutionCandidateTable)
            .set({
              lifecycle: { ...candidate.lifecycle, applications: next },
              ...(next.some((item) => item.state === "applied") ? {} : { status: "dismissed" as const, time_applied: null }),
              time_updated: now,
            })
            .where(eq(EvolutionCandidateTable.id, id))
            .run(),
        ),
      )
      yield* publishUpdated({ projectID: candidate.projectID, sessionID: candidate.sessionID })
      return yield* getByID(id)
    })

    const applyToDisk: Interface["applyToDisk"] = Effect.fn("Evolution.applyToDisk")(function* (id, input) {
      const candidate = yield* inScope(id, input.projectID)
      if (!candidate || candidate.status !== "pending") return
      const validation = evaluateEvolutionCandidate({
        title: candidate.title,
        kind: candidate.kind,
        target: candidate.target,
        content: candidate.content,
        reason: candidate.reason,
      })
      if (!validation.valid) {
        const now = Date.now()
        yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .update(EvolutionCandidateTable)
              .set({
                validation_status: "failed",
                validation_note: validation.issues.join("；"),
                time_updated: now,
              })
              .where(eq(EvolutionCandidateTable.id, id))
              .run(),
          ),
        )
        yield* publishUpdated({
          projectID: candidate.projectID,
          sessionID: candidate.sessionID,
        })
        return
      }
      const dryRunResult = yield* Effect.promise(() =>
        buildDryRun(candidate, input).catch((error: unknown) => {
          if (error instanceof SkillWriteOnceError) return error
          throw error
        }),
      )
      if (dryRunResult instanceof SkillWriteOnceError) {
        const now = Date.now()
        yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .update(EvolutionCandidateTable)
              .set({
                validation_status: "failed",
                validation_note: dryRunResult.message,
                time_updated: now,
              })
              .where(eq(EvolutionCandidateTable.id, id))
              .run(),
          ),
        )
        yield* publishUpdated({ projectID: candidate.projectID, sessionID: candidate.sessionID })
        return
      }
      const applyInput = isGlobalCandidate(candidate)
        ? { ...input, worktree: input.globalConfig ?? Global.Path.config }
        : input
      try {
        yield* Effect.promise(() => writeDryRun(dryRunResult, applyInput))
      } catch (error) {
        const now = Date.now()
        const note = error instanceof Error ? error.message : String(error)
        yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .update(EvolutionCandidateTable)
              .set({
                validation_status: "failed",
                validation_note: note,
                time_updated: now,
              })
              .where(eq(EvolutionCandidateTable.id, id))
              .run(),
          ),
        )
        yield* publishUpdated({
          projectID: candidate.projectID,
          sessionID: candidate.sessionID,
        })
        yield* publishAutoApplyFileFailed({
          candidateID: id,
          projectID: candidate.projectID,
          sessionID: candidate.sessionID,
          message: note,
        })
        throw error
      }
      const verified = yield* Effect.promise(() => verifyDryRun(dryRunResult, applyInput, candidate.expectedOutcomes))
      if (!verified.ok) {
        yield* Effect.promise(() => rollbackDryRun(dryRunResult, applyInput))
        const now = Date.now()
        yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .update(EvolutionCandidateTable)
              .set({
                validation_status: "failed",
                validation_note: verified.message,
                time_updated: now,
              })
              .where(eq(EvolutionCandidateTable.id, id))
              .run(),
          ),
        )
        yield* publishUpdated({
          projectID: candidate.projectID,
          sessionID: candidate.sessionID,
        })
        yield* publishAutoApplyFileFailed({
          candidateID: id,
          projectID: candidate.projectID,
          sessionID: candidate.sessionID,
          message: verified.message,
        })
        return
      }
      let note =
        candidate.kind === "skill"
          ? "Skill file written."
          : candidate.kind === "agent"
            ? "Agent config written."
            : candidate.kind === "workflow"
              ? "Workflow file written."
              : candidate.kind === "prompt"
                ? "Prompt file written."
                : candidate.kind === "tool"
                  ? "Tool module written."
                  : "Evolution artifact written."
      if (candidate.kind === "skill") {
        const skill = yield* Effect.serviceOption(Skill.Service)
        if (Option.isSome(skill)) {
          const reloaded = yield* skill.value.reload().pipe(
            Effect.map((list) => list.length),
            Effect.catch(() => Effect.succeed(-1)),
          )
          note =
            reloaded >= 0
              ? `Skill file written and hot-reloaded (${reloaded} skills available).`
              : "Skill file written; hot-reload failed, restart may be required."
        } else {
          note = "Skill file written; skill service unavailable for hot-reload."
        }
      }
      if (candidate.kind === "agent") {
        // Lazy import breaks the Agent -> Plugin -> Session -> Evolution module cycle.
        const agentModule = yield* Effect.promise(() => import("@/agent/agent"))
        const agent = yield* Effect.serviceOption(agentModule.Agent.Service)
        if (Option.isSome(agent)) {
          const reloaded = yield* agent.value.reload().pipe(
            Effect.map((list) => list.length),
            Effect.catch(() => Effect.succeed(-1)),
          )
          note =
            reloaded >= 0
              ? `Agent config written and hot-reloaded (${reloaded} agents available).`
              : "Agent config written; hot-reload failed, restart may be required."
        } else {
          note = "Agent config written; agent service unavailable for hot-reload."
        }
      }
      if (candidate.kind === "workflow" || candidate.kind === "prompt") {
        const command = yield* Effect.serviceOption(Command.Service)
        if (Option.isSome(command)) {
          const reloaded = yield* command.value.reload().pipe(
            Effect.map((list) => list.length),
            Effect.catch(() => Effect.succeed(-1)),
          )
          const label = candidate.kind === "workflow" ? "Workflow" : "Prompt"
          note =
            reloaded >= 0
              ? `${label} written and activated as command (${reloaded} commands available).`
              : `${label} written; command hot-reload failed, restart may be required.`
        } else {
          note =
            candidate.kind === "workflow"
              ? "Workflow written; command service unavailable for hot-reload."
              : "Prompt written; command service unavailable for hot-reload."
        }
      }

      if (candidate.kind === "tool") {
        // ToolRegistry depends on Agent, so load its service tag only after module initialization.
        const toolRegistryModule = yield* Effect.promise(() => import("@/tool/registry"))
        const tools = yield* Effect.serviceOption(toolRegistryModule.ToolRegistry.Service)
        if (Option.isSome(tools)) {
          const reloaded = yield* tools.value.reload().pipe(
            Effect.map((list) => list.length),
            Effect.catch(() => Effect.succeed(-1)),
          )
          note =
            reloaded >= 0
              ? `Tool module written and hot-reloaded (${reloaded} tools available).`
              : "Tool module written; hot-reload failed, restart may be required."
        } else {
          note = "Tool module written; tool registry unavailable for hot-reload."
        }
      }
      const now = Date.now()
      const appliedRoot = applyInput.worktree === "/" ? applyInput.directory : applyInput.worktree
      const application: Application = {
        id: randomUUID(),
        root: appliedRoot,
        path: dryRunResult.files[0]!.path,
        before: dryRunResult.files[0]!.exists ? dryRunResult.files[0]!.before : null,
        after: dryRunResult.files[0]!.after,
        time: now,
        state: "applied",
        structure: "passed",
        activation: note.includes("hot-reloaded") ? "succeeded" : "unavailable",
        behavior: "pending",
        note,
        feedback: [],
      }
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(EvolutionCandidateTable)
            .set({
              status: "applied",
              lifecycle: {
                ...(candidate.lifecycle ?? { applications: [] }),
                applications: [...(candidate.lifecycle?.applications ?? []), application],
              },
              validation_status: "validated",
              validation_note: note,
              time_applied: now,
              time_updated: now,
            })
            .where(eq(EvolutionCandidateTable.id, id))
            .run(),
        ),
      )
      const applied = yield* getByID(id)
      if (!applied) return
      yield* publishUpdated({
        projectID: candidate.projectID,
        sessionID: candidate.sessionID,
      })
      return { candidate: applied, dryRun: dryRunResult }
    })

    const dismiss: Interface["dismiss"] = Effect.fn("Evolution.dismiss")(function* (id, scope) {
      const candidate = yield* inScope(id, scope?.projectID)
      if (!candidate || candidate.status !== "pending") return
      const now = Date.now()
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(EvolutionCandidateTable)
            .set({ status: "dismissed", time_updated: now })
            .where(eq(EvolutionCandidateTable.id, id))
            .run(),
        ),
      )
      yield* publishUpdated({
        projectID: candidate.projectID,
        sessionID: candidate.sessionID,
      })
      return yield* getByID(id)
    })

    const status: Interface["status"] = Effect.fn("Evolution.status")(function* (input) {
      const items = yield* list({
        projectID: input?.projectID,
        includeGlobal: true,
        sessionID: input?.sessionID,
        limit: 10_000,
      })
      return {
        pending: items.filter((item) => item.status === "pending").length,
        applied: items.filter((item) => item.status === "applied").length,
        dismissed: items.filter((item) => item.status === "dismissed").length,
        total: items.length,
        latest: items[0]?.time.updated,
        source: sourceCounts(items),
        sourceByStatus: {
          pending: sourceCounts(items.filter((item) => item.status === "pending")),
          applied: sourceCounts(items.filter((item) => item.status === "applied")),
          dismissed: sourceCounts(items.filter((item) => item.status === "dismissed")),
        },
      }
    })

    return Service.of({
      review,
      reviewSessionEnd,
      reviewDue,
      list,
      update,
      preview,
      dryRun,
      apply,
      applyToDisk,
      history,
      feedback,
      rollback,
      dismiss,
      status,
    })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(Bus.defaultLayer))

export * as Evolution from "./service"
