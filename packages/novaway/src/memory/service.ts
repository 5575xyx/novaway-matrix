import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { Context, Effect, Exit, Layer, Option, Schema, Semaphore } from "effect"
import { MessageTable } from "@/session/session.sql"
import { Config } from "@/config/config"
import { and, desc, eq, inArray, isNull, or, sql } from "@/storage/db"
import * as Database from "@/storage/db"
import { MemoryEntryTable, MemoryRelationTable, MemoryReviewCandidateTable, MemoryReviewStateTable } from "./memory.sql"
import { ProjectID } from "@/project/schema"
import { SessionID } from "@/session/schema"
import {
  type AddInput,
  type Info,
  type ListInput,
  type ManualRelationInput,
  MemoryID,
  type PrefetchInput,
  type Relation,
  type RelationInput,
  RelationID,
  type RelationListInput,
  ReviewCandidateID,
  type ReviewCandidate,
  type ReviewCandidateListInput,
  type ReviewCandidateProposal,
  type ReviewCandidateSource,
  type ReviewInput,
  type ReviewStatus,
  type UpdateInput,
} from "./schema"
import type { MessageID } from "@/session/schema"
import { AppFileSystem } from "@novaway/core/filesystem"
import { mkdir, unlink, writeFile } from "fs/promises"
import path from "path"
import {
  buildPrefetchText,
  DEFAULT_PREFETCH_BUDGET_CHARS,
  DEFAULT_PREFETCH_LIMIT,
  scoreMemory,
  shouldPrefetch,
  tokenizeQuery,
} from "./prefetch"
import { globalIntent, hasProjectMemoryIntent, memoryProjectID as scopeProjectID, resolveMemoryScope, type MemoryScopeName } from "./scope"
import { domainLabel, resolveMemoryDomain, type MemoryDomain } from "./domain"
import { conventionKey, conventionKeys, deriveFactKey, profileKey, profileKeys, resolveMemoryOperation } from "./fact"
import {
  addMemoryMetadataTags,
  memoryEntitiesFromTags,
  memoryKindFromTags,
  resolveMemoryKind,
  type MemoryKind,
} from "./kind"
import { extractRelation } from "./relations"
import { ConfigMemory } from "@/config/memory"
import { embedText, parseEmbeddingJson } from "./embedder"
import { mergeHybridCandidates, sanitizeFtsQuery } from "./search"

const DEFAULT_LIMIT = 50

type ReviewServiceInput = ReviewInput & { reviewInterval?: number; skipReviewState?: boolean; consolidation?: boolean }
type ReviewCompactionInput = {
  messagesText: string
  projectID?: AddInput["projectID"]
  sessionID?: AddInput["sessionID"]
  sourceMessageID?: AddInput["originMessageID"]
}
type ReviewSessionEndInput = ReviewCompactionInput
type MemoryFileLocation = {
  directory: string
  worktree: string
}
type FileBackedAddInput = AddInput & {
  location?: MemoryFileLocation
}

export const Event = {
  ReviewUpdated: BusEvent.define(
    "memory.review.updated",
    Schema.Struct({
      projectID: Schema.optional(ProjectID),
      sessionID: Schema.optional(SessionID),
    }),
  ),
}

// Agent reads include shared knowledge plus only the caller's session facts.
// The management API's sessionID filter still means exact provenance.
type Visibility = { visibleTo?: SessionID }
export interface Interface {
  readonly list: (input?: ListInput & Visibility) => Effect.Effect<Info[]>
  readonly read: (input: {
    id: MemoryID
    projectID: ProjectID
    includeGlobal?: boolean
    scope?: Info["scope"]
    target?: Info["target"]
    sessionID?: SessionID
  }) => Effect.Effect<Info | undefined>
  readonly add: (input: FileBackedAddInput) => Effect.Effect<Info>
  readonly update: (input: UpdateInput) => Effect.Effect<Info | undefined>
  readonly remove: (id: MemoryID) => Effect.Effect<boolean>
  readonly prefetch: (
    input: PrefetchInput & {
      /** 可选的 LLM 相关性过滤：失败时回退到未过滤候选。 */
      relevanceFilter?: (items: Info[]) => Effect.Effect<Info[], unknown>
      hasLiveToolSchema?: boolean
    },
  ) => Effect.Effect<string>
  readonly syncTurn: (input: {
    userContent: string
    assistantContent: string
    projectID: AddInput["projectID"]
    sessionID: AddInput["sessionID"]
    originMessageID?: AddInput["originMessageID"]
    agent?: string
    optedOut?: boolean
  }) => Effect.Effect<void>
  readonly status: (input?: {
    projectID?: AddInput["projectID"]
    sessionID?: AddInput["sessionID"]
    includeGlobal?: boolean
  }) => Effect.Effect<{
    total: number
    active: number
    archived: number
    latest?: number
  }>
  readonly review: (input: ReviewServiceInput) => Effect.Effect<ReviewCandidate[]>
  readonly reviewCompaction: (input: ReviewCompactionInput) => Effect.Effect<ReviewCandidate[]>
  readonly reviewSessionEnd: (input: ReviewSessionEndInput) => Effect.Effect<ReviewCandidate[]>
  readonly reviewDue: (input: ReviewServiceInput) => Effect.Effect<boolean>
  readonly listReviewCandidates: (input?: ReviewCandidateListInput) => Effect.Effect<ReviewCandidate[]>
  readonly applyReviewCandidate: (
    id: ReviewCandidateID,
    location?: MemoryFileLocation,
    options?: { scope?: AddInput["scope"]; auto?: boolean },
  ) => Effect.Effect<Info | undefined>
  readonly dismissReviewCandidate: (id: ReviewCandidateID) => Effect.Effect<ReviewCandidate | undefined>
  readonly reviewStatus: (input?: {
    projectID?: AddInput["projectID"]
    sessionID?: AddInput["sessionID"]
  }) => Effect.Effect<ReviewStatus>
  readonly listRelations: (input?: RelationListInput & Visibility) => Effect.Effect<Relation[]>
  readonly relationsForMemory: (memoryID: MemoryID) => Effect.Effect<Relation[]>
  readonly addRelation: (input: ManualRelationInput) => Effect.Effect<Relation | undefined>
  readonly removeRelation: (id: RelationID) => Effect.Effect<boolean>
}

export class Service extends Context.Service<Service, Interface>()("@novaway/Memory") {}

function rowToInfo(row: typeof MemoryEntryTable.$inferSelect): Info {
  return {
    id: row.id,
    ...(row.project_id ? { projectID: row.project_id } : {}),
    ...(row.session_id ? { sessionID: row.session_id } : {}),
    target: row.target,
    scope: row.scope,
    domain: (row.domain ?? "general") as Info["domain"],
    kind: memoryKindFromTags(row.tags),
    entities: memoryEntitiesFromTags(row.tags),
    content: row.content,
    ...(row.summary ? { summary: row.summary } : {}),
    tags: row.tags,
    importance: row.importance,
    confidence: row.confidence ?? 0.7,
    ...(row.fact_key ? { factKey: row.fact_key } : {}),
    version: row.version ?? 1,
    ...(row.supersedes_id ? { supersedesID: row.supersedes_id } : {}),
    source: row.source,
    ...(row.origin_message_id ? { originMessageID: row.origin_message_id } : {}),
    ...(row.created_by ? { createdBy: row.created_by } : {}),
    time: {
      created: row.time_created,
      updated: row.time_updated,
      ...(row.time_archived ? { archived: row.time_archived } : {}),
      ...(row.valid_from ? { validFrom: row.valid_from } : {}),
      ...(row.valid_to ? { validTo: row.valid_to } : {}),
      ...(row.last_confirmed_at ? { lastConfirmed: row.last_confirmed_at } : {}),
    },
    ...(() => {
      const embedding = parseEmbeddingJson(row.embedding_json)
      if (!embedding) return {}
      return {
        embedding,
        ...(row.embedding_model ? { embeddingModel: row.embedding_model } : {}),
      }
    })(),
  }
}

function rowToCandidate(row: typeof MemoryReviewCandidateTable.$inferSelect): ReviewCandidate {
  return {
    id: row.id,
    ...(row.project_id ? { projectID: row.project_id } : {}),
    ...(row.session_id ? { sessionID: row.session_id } : {}),
    target: row.target,
    scope: row.scope,
    domain: (row.domain ?? "general") as ReviewCandidate["domain"],
    kind: memoryKindFromTags(row.tags),
    entities: memoryEntitiesFromTags(row.tags),
    content: row.content,
    ...(row.summary ? { summary: row.summary } : {}),
    tags: row.tags,
    importance: row.importance,
    confidence: row.confidence ?? 0.7,
    ...(row.fact_key ? { factKey: row.fact_key } : {}),
    operation: resolveMemoryOperation(row.operation),
    reason: row.reason,
    ...(row.source_message_id ? { sourceMessageID: row.source_message_id } : {}),
    status: row.status,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      ...(row.time_applied ? { applied: row.time_applied } : {}),
    },
  }
}

function rowToRelation(row: typeof MemoryRelationTable.$inferSelect): Relation {
  return {
    id: row.id,
    memoryID: row.memory_id!,
    ...(row.project_id ? { projectID: row.project_id } : {}),
    ...(row.session_id ? { sessionID: row.session_id } : {}),
    source: row.source,
    ...(row.source_type ? { sourceType: row.source_type } : {}),
    relation: row.relation,
    target: row.target,
    ...(row.target_type ? { targetType: row.target_type } : {}),
    confidence: row.confidence ?? 0.7,
    ...(row.valid_from ? { validFrom: row.valid_from } : {}),
    ...(row.valid_to ? { validTo: row.valid_to } : {}),
    ...(row.last_confirmed_at ? { lastConfirmed: row.last_confirmed_at } : {}),
    ...(row.origin_message_id ? { originMessageID: row.origin_message_id } : {}),
    time: {
      created: row.time_created,
      updated: row.time_updated,
    },
  }
}

function relationRowsForMemory(
  row: typeof MemoryEntryTable.$inferInsert,
  originMessageID?: MessageID,
): Array<typeof MemoryRelationTable.$inferInsert> {
  if (memoryKindFromTags(row.tags ?? []) !== "relationship") return []
  const entities = memoryEntitiesFromTags(row.tags ?? [])
  if (entities.length < 2) return []
  const now = Date.now()
  return [
    {
      id: RelationID.ascending(),
      memory_id: row.id,
      project_id: row.project_id,
      session_id: row.session_id,
      source: entities[0]!.name,
      source_type: entities[0]!.type,
      relation: extractRelation(row.content, entities[0]!.name, entities[1]!.name),
      target: entities[1]!.name,
      target_type: entities[1]!.type,
      confidence: row.confidence ?? 0.7,
      valid_from: row.valid_from ?? row.time_created ?? now,
      valid_to: row.valid_to,
      last_confirmed_at: row.last_confirmed_at,
      origin_message_id: originMessageID,
      time_created: now,
      time_updated: now,
    },
  ]
}

function conditions(input?: ListInput & Visibility) {
  const now = Date.now()
  const includeExpired = input?.includeExpired || input?.includeArchived
  return [
    input?.includeArchived ? undefined : isNull(MemoryEntryTable.time_archived),
    includeExpired ? undefined : or(isNull(MemoryEntryTable.valid_from), sql`${MemoryEntryTable.valid_from} <= ${now}`),
    includeExpired ? undefined : or(isNull(MemoryEntryTable.valid_to), sql`${MemoryEntryTable.valid_to} > ${now}`),
    input?.projectID
      ? input.includeGlobal
        ? or(eq(MemoryEntryTable.project_id, input.projectID), isNull(MemoryEntryTable.project_id))
        : eq(MemoryEntryTable.project_id, input.projectID)
      : undefined,
    input?.sessionID ? eq(MemoryEntryTable.session_id, input.sessionID) : undefined,
    input?.visibleTo ? or(
      inArray(MemoryEntryTable.scope, ["global", "project"]),
      and(eq(MemoryEntryTable.scope, "session"), eq(MemoryEntryTable.session_id, input.visibleTo)),
    ) : undefined,
    input?.target ? eq(MemoryEntryTable.target, input.target) : undefined,
    input?.scope ? eq(MemoryEntryTable.scope, input.scope) : undefined,
    input?.domain ? eq(MemoryEntryTable.domain, input.domain) : undefined,
    // Keep legacy rows without explicit kinds for inference in rowToInfo.
    input?.kind ? sql`(instr(${MemoryEntryTable.tags}, '"memory-kind:') = 0 or
      exists (select 1 from json_each(${MemoryEntryTable.tags}) where value = ${"memory-kind:" + input.kind}))` : undefined,
    input?.entities?.length ? or(...input.entities.map((entity) => {
      // SQLite lower() only folds ASCII. Defer non-ASCII case matching to JS.
      if (entity.name.toUpperCase().match(/[^\x00-\x7f]/) && entity.name.toLowerCase() !== entity.name.toUpperCase())
        return sql`instr(${MemoryEntryTable.tags}, '"entity:') > 0`
      const suffix = ":" + entity.name.toLowerCase()
      return sql`exists (select 1 from json_each(${MemoryEntryTable.tags}) where value glob 'entity:*'
        and substr(lower(value), -length(${suffix})) = ${suffix})`
    })) : undefined,
  ].filter((item) => item !== undefined)
}

function reviewConditions(input?: ReviewCandidateListInput) {
  return [
    // Global-scope candidates are stored with a NULL project_id and apply to
    // every project, so a project-scoped query must include them.
    input?.projectID
      ? or(eq(MemoryReviewCandidateTable.project_id, input.projectID), isNull(MemoryReviewCandidateTable.project_id))
      : undefined,
    input?.sessionID ? eq(MemoryReviewCandidateTable.session_id, input.sessionID) : undefined,
    input?.status ? eq(MemoryReviewCandidateTable.status, input.status) : undefined,
  ].filter((item) => item !== undefined)
}

function reviewCandidateSource(item: ReviewCandidate): ReviewCandidateSource {
  if (item.tags.includes("session-end")) return "session-end"
  if (item.tags.includes("compaction")) return "compaction"
  if (item.tags.includes("explicit")) return "explicit"
  return "background"
}

function emptyReviewSourceCounts(): ReviewStatus["source"] {
  return {
    all: 0,
    explicit: 0,
    background: 0,
    compaction: 0,
    "session-end": 0,
  }
}

function reviewSourceCounts(items: ReviewCandidate[]): ReviewStatus["source"] {
  return items.reduce((counts, item) => {
    const source = reviewCandidateSource(item)
    return {
      ...counts,
      all: counts.all + 1,
      [source]: counts[source] + 1,
    }
  }, emptyReviewSourceCounts())
}

type Statement = { content: string; scope?: MemoryScopeName }

// Split only known defaults. Unqualified clauses inherit the most recent
// explicit scope. Corrections supersede the same key only within that scope.
function preferenceStatements(text: string) {
  if (text.length > 500) return
  const request = text.trim().replace(/^(?:请记住|记住|帮我记住|please remember(?: that)?|remember(?: that)?)[：:\s]*/iu, "")
  const parts = request.split(/[，,；;。\n]+(?!\s*再)/u).map((part) => part.trim()).filter(Boolean)
  if (parts.length < 2 || parts.length > 5) return
  const conventionFirst = /^(?:本项目|本仓库|当前项目)/u.test(parts[0]) && conventionKey(parts[0])
  if (request === text.trim() && !conventionFirst &&
    !/^(?:(?:本项目|本仓库|当前项目|仅本会话|所有项目|全局)[，,\s]*)?(?:以后|今后|从现在起|始终|默认|我喜欢|我希望你|我偏好|always |i prefer |from now on )/iu.test(request)) return
  const byKey = new Map<string, Statement>()
  let scope: MemoryScopeName | undefined
  for (const part of parts) {
    if (/^仅本会话/u.test(part)) scope = "session"
    if (/^(?:本项目|本仓库|当前项目|in this project\b)/iu.test(part)) scope = "project"
    if (/^(?:所有项目|全局)/u.test(part)) scope = "global"
    const profile = profileKey(part)
    const convention = conventionKey(part)
    if (!profile && !convention) return
    const target = scope ?? (profile ? "global" : "project")
    if (convention && target === "global") return
    byKey.set(target + ":" + (profile ?? convention), { content: part, scope: target })
  }
  return [...byKey.values()]
}

export function explicitMemory(text: string) {
  return explicitStatements(text)[0]?.content
}

function explicitStatements(text: string): Statement[] {
  if (/^(?:示例|例子|例如|提示词示例|example|sample prompt)\s*[:：]/iu.test(text.trim())) return []
  // A correction can introduce a new default without repeating "remember".
  // Keep generic free-form extraction on the original request.
  const corrected = text.trim().replace(/^(?:更正一下|更正|纠正一下|纠正|correction)[，,:：\s]+/iu, "")
  const restricted = globalIntent(corrected) === "deny"
  const request = restricted ? corrected.replace(/[，,；;。]\s*(?:(?:不要|别|禁止)(?:全局|跨项目)(?:共享|生效|应用|使用)|(?:do not|don['’]t|never) (?:apply|share) (?:this |it )?(?:globally|across projects))[。.!！]?$/iu, "") : corrected
  const parts = preferenceStatements(request)
  if (parts) return parts.map((item) => restricted && item.scope === "global" ? { ...item, scope: "project" } : item)
  if (corrected !== text.trim() && (profileKey(request) || conventionKey(request)) &&
    /^(?:本项目|当前项目|本仓库|以后|今后|从现在起|默认|全局|仅本会话|always |from now on )/iu.test(request))
    return [{ content: request }]
  const single = singleMemory(request === corrected ? text : request)
  return single ? [{ content: single }] : []
}

function singleMemory(text: string) {
  // Example prompts and quoted documents are not instructions to persist.
  const request = text.replace(/^[ \t]*>[^\r\n]*$/gmu, "").replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/gu, "")
  if (/(?:不要|别|禁止|不许|无需).{0,12}(?:记住|记忆|保存)|(?:do not|don['’]t|never)\s+remember/iu.test(request)) return
  const preference = request.trim()
  if (/^(?:本项目|本仓库|当前项目)/u.test(preference) && conventionKey(preference)) return preference
  if (/^(?:(?:本项目|本仓库|当前项目|仅本会话|所有项目|全局)[，,\s]*)?(?:以后|今后|从现在起|始终|默认|我喜欢|我希望你|我偏好|always |i prefer |from now on )/iu.test(preference)
    && profileKey(preference)) return preference
  const patterns = [
    /\b(?:please\s+)?remember(?:\s+that)?\s+(.+)/i,
    /(?:\u8bf7\u8bb0\u4f4f|\u8bb0\u4f4f)[:\uff1a]?\s*(.+)/,
    /\u5e2e\u6211\u8bb0\u4f4f[:\uff1a]?\s*(.+)/,
    /\u4ee5\u540e\u90fd((?:\u8981|\u7528|\u6309|\u8bb0\u4f4f)\s*.+)/,
    /\u6211(?:\u7684)?\u504f\u597d(?:\u662f|\uff1a|:)\s*(.+)/,
    /\u4ece\u73b0\u5728\u8d77\s*(.+)/,
    /\u52a1\u5fc5\u8bb0\u4f4f\s*(.+)/,
  ]
  for (const pattern of patterns) {
    const match = request.match(pattern)
    if (match && /[“「"`‘']|(?:例如|示例|example)\s*[:：]?\s*$/iu.test(request.slice(0, match.index).split("\n").at(-1) ?? "")) continue
    const content = match?.[1]?.trim().replace(
      /[。！；，]\s*(?:本轮|这次|现在)?(?:请)?只(?:需要|需)?(?:回答|回复|说|返回).+$/u, "",
    )
    if (content && content.length >= 4) return content
  }
}

function memoryScope(input: {
  projectID?: AddInput["projectID"]
  userContent?: string
  content?: string
  scope?: AddInput["scope"]
  kind?: MemoryKind
}) {
  const resolved = resolveMemoryScope({
    projectID: input.projectID,
    userContent: input.userContent,
    content: input.content,
    scope: input.scope as MemoryScopeName | undefined,
  })
  // 写入层硬路由：没有显式 scope 时按记忆类型定默认层级，
  // 避免「用户偏好」被固化成单项目事实、「项目决策/流程」被写进全局。
  // 文本里明确说了「仅本会话」的仍以会话为准。
  if (input.scope !== undefined || !input.projectID || resolved === "session" ||
    hasProjectMemoryIntent([input.userContent, input.content].join(" "))) return resolved
  if (input.kind === "preference") return "global"
  if (input.kind === "procedure" || input.kind === "decision") return "project"
  return resolved
}

function memoryProjectID(projectID: AddInput["projectID"] | undefined, scope: AddInput["scope"]) {
  return scopeProjectID(projectID, scope as MemoryScopeName)
}

function clampUnit(input: number | undefined, fallback: number) {
  if (typeof input !== "number" || !Number.isFinite(input)) return fallback
  return Math.min(Math.max(input, 0), 1)
}

function candidateRow(
  input: ReviewInput,
  proposal: ReviewCandidateProposal,
): typeof MemoryReviewCandidateTable.$inferInsert | undefined {
  const content = proposal.content.trim()
  if (content.length < 4) return
  if (proposal.scope === "project" && !input.projectID) return
  const now = Date.now()
  const baseTags = Array.from(new Set([...(proposal.tags ?? []), "review"].map((tag) => tag.trim()).filter(Boolean)))
  const kind = resolveMemoryKind({ kind: proposal.kind, content, tags: baseTags })
  const scope = memoryScope({
    projectID: input.projectID,
    userContent: input.userContent,
    content,
    scope: proposal.scope,
    kind,
  })
  if ((scope === "project" && !input.projectID) || (scope === "session" && !input.sessionID)) return
  const tags = addMemoryMetadataTags(baseTags, kind, proposal.entities)
  const domain = resolveMemoryDomain({
    domain: proposal.domain as MemoryDomain | undefined,
    content,
    userContent: input.userContent,
    tags,
  })
  return {
    id: ReviewCandidateID.ascending(),
    project_id: memoryProjectID(input.projectID, scope),
    session_id: input.sessionID,
    target: proposal.target ?? "memory",
    scope,
    domain,
    content,
    summary: proposal.summary?.trim() || (content.length > 120 ? `${content.slice(0, 117)}...` : undefined),
    tags,
    importance: clampUnit(proposal.importance, 0.7),
    confidence: clampUnit(proposal.confidence, 0.7),
    fact_key: deriveFactKey(content, proposal.factKey),
    operation: resolveMemoryOperation(proposal.operation),
    reason: proposal.reason?.trim() || "LLM-extracted durable memory",
    source_message_id: input.sourceMessageID,
    status: "pending",
    time_created: now,
    time_updated: now,
  }
}

function candidateRowsFromReview(input: ReviewInput, tags: string[] = []) {
  const statements = explicitStatements(input.userContent)
  // The model can narrow the user's scope but cannot widen it. In a mixed
  // request, only locally recognized statements carry their individual scope.
  const boundary = memoryScope({ userContent: input.userContent, projectID: input.projectID })
  const mixed = new Set(statements.map((item) => item.scope)).size > 1
  return [
    ...statements.map((statement) => ({
      ...statement,
      tags: ["explicit", ...tags],
      importance: 0.8,
      confidence: 0.9,
      operation: "add" as const,
      reason: "User explicitly requested to remember this content",
    })),
    ...(input.candidates ?? []).flatMap((candidate) => {
      if (statements.some((item) => item.content === candidate.content.trim())) return []
      const scope: MemoryScopeName | undefined = boundary === "session" || candidate.scope === "session" ? "session"
        : mixed || boundary === "project" ? "project" : candidate.scope
      return [{ ...candidate, scope, tags: [...(candidate.tags ?? []), ...tags] }]
    }),
  ]
    .filter((item) => item !== undefined)
    .map((proposal) => candidateRow(input, proposal))
    .filter((item) => item !== undefined)
    .filter((row, index, rows) => rows.findIndex((item) => item.content === row.content && item.scope === row.scope) === index)
}

function reviewInterval(input?: number) {
  if (typeof input !== "number" || !Number.isFinite(input)) return 1
  return Math.max(Math.floor(input), 1)
}

function targetSegments(target: string) {
  return target
    .trim()
    .replace(/\.md$/i, "")
    .split(/[\\/]+/)
    .map((item) => item.trim().replace(/[<>:"|?*\x00-\x1f]/g, "-"))
    .filter((item) => item && item !== "." && item !== "..")
}

function memoryFile(row: typeof MemoryEntryTable.$inferInsert, location: MemoryFileLocation) {
  const root = path.join(location.worktree === "/" ? location.directory : location.worktree, ".novaway", "memory")
  const segments = targetSegments(row.target)
  const file = path.join(root, row.scope, ...(segments.length ? segments : ["memory"]), `${row.id}.md`)
  if (!AppFileSystem.contains(root, file)) return path.join(root, "project", "memory", `${row.id}.md`)
  return file
}

function memoryMarkdown(row: typeof MemoryEntryTable.$inferInsert) {
  const title = row.summary || row.content.slice(0, 48)
  const tags = row.tags ?? []
  const timeCreated = typeof row.time_created === "number" ? row.time_created : Date.now()
  return [
    `# ${title}`,
    "",
    `- memoryId: ${row.id}`,
    `- scope: ${row.scope}`,
    `- domain: ${domainLabel((row.domain ?? "general") as MemoryDomain)}`,
    `- target: ${row.target}`,
    `- source: ${row.source}`,
    `- importance: ${row.importance}`,
    `- confidence: ${row.confidence ?? 0.7}`,
    `- factKey: ${row.fact_key || "none"}`,
    `- version: ${row.version ?? 1}`,
    `- tags: ${tags.join(", ") || "none"}`,
    `- createdAt: ${new Date(timeCreated).toISOString()}`,
    "",
    "## content",
    "",
    row.content,
    "",
  ].join("\n")
}

async function writeMemoryFile(row: typeof MemoryEntryTable.$inferInsert, location: MemoryFileLocation) {
  const file = memoryFile(row, location)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, memoryMarkdown(row), { flag: "wx" })
  return file
}

function searchFtsIds(query: string, filters: ReturnType<typeof conditions>, limit: number) {
  const match = sanitizeFtsQuery(query)
  if (!match) return []
  // Rank only eligible rows. A global top-k can be entirely occupied by other workspaces.
  return Database.use((db) =>
    db
      .select({ id: MemoryEntryTable.id })
      .from(MemoryEntryTable)
      .innerJoin(sql`memory_entry_fts`, sql`memory_entry_fts.id = ${MemoryEntryTable.id}`)
      .where(and(...filters, sql`memory_entry_fts match ${match}`))
      .orderBy(sql`bm25(memory_entry_fts)`, desc(MemoryEntryTable.time_updated))
      .limit(limit)
      .all()
      .map((row) => row.id),
  )
}

async function maybeEmbedMemory(
  content: string,
  summary?: string,
  metadata?: { kind?: string; entities?: readonly { name: string; type?: string }[] },
  memoryCfg?: ConfigMemory.Info,
) {
  try {
    const cfg = ConfigMemory.resolve(memoryCfg)
    const text = [
      content,
      summary ?? "",
      metadata?.kind ?? "",
      ...(metadata?.entities ?? []).flatMap((entity) => [entity.name, entity.type ?? ""]),
    ]
      .join("\n")
      .trim()
    const embedded = await embedText(cfg, text)
    if (!embedded) return {} as { embedding_json?: string; embedding_model?: string; embedding_dims?: number }
    return {
      embedding_json: JSON.stringify(embedded.vector),
      embedding_model: embedded.modelId,
      embedding_dims: embedded.vector.length,
    }
  } catch {
    return {} as { embedding_json?: string; embedding_model?: string; embedding_dims?: number }
  }
}

// Separate sessions can finish in reverse order, including during embedding.
// Serialize writes for the same fact across service instances in this process.
const factLocks = Array.from({ length: 64 }, () => Semaphore.makeUnsafe(1))

export const layer: Layer.Layer<Service, never, Bus.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const publishReviewUpdated = (input: { projectID?: AddInput["projectID"]; sessionID?: AddInput["sessionID"] }) =>
      bus
        .publish(Event.ReviewUpdated, {
          projectID: input.projectID,
          sessionID: input.sessionID,
        })
        .pipe(Effect.catchCause(() => Effect.void))

    // Use the caller's effective configuration without introducing a Config/Memory layer cycle.
    const memoryConfig = Effect.gen(function* () {
      const config = yield* Effect.serviceOption(Config.Service)
      return Option.isSome(config) ? (yield* config.value.get()).memory : undefined
    })

    const scopeEnabled = (cfg: ConfigMemory.Info | undefined, scope: string) =>
      scope === "global" ? cfg?.global_enabled !== false : cfg?.project_enabled !== false

    const read: Interface["read"] = Effect.fn("Memory.read")(function* (input) {
      // A missing project must never turn an ID lookup into an unrestricted read.
      if (!input.projectID) return undefined
      const row = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(MemoryEntryTable)
            .where(
              and(
                ...conditions({ ...input, sessionID: undefined }),
                eq(MemoryEntryTable.id, input.id),
                or(
                  and(eq(MemoryEntryTable.scope, "project"), eq(MemoryEntryTable.project_id, input.projectID)),
                  input.includeGlobal
                    ? and(eq(MemoryEntryTable.scope, "global"), isNull(MemoryEntryTable.project_id))
                    : undefined,
                  input.sessionID
                    ? and(
                        eq(MemoryEntryTable.scope, "session"),
                        eq(MemoryEntryTable.project_id, input.projectID),
                        eq(MemoryEntryTable.session_id, input.sessionID),
                      )
                    : undefined,
                ),
              ),
            )
            .get(),
        ),
      )
      return row ? rowToInfo(row) : undefined
    })

    const list: Interface["list"] = Effect.fn("Memory.list")(function* (input) {
      const search = input?.search?.trim()
      const limit = Math.max(0, Math.floor(input?.limit ?? DEFAULT_LIMIT))
      if (!limit) return []
      const filters = conditions(input)
      const poolLimit = search ? Math.max(limit, 200) : limit
      // Legacy entries infer their kind from free-form tags. Keep that behavior
      // while paging past unrelated rows when metadata filters are present.
      const matches = (item: Info) =>
        (!input?.kind || item.kind === input.kind) &&
        (!input?.entities?.length || input.entities.some((entity) =>
          item.entities?.some((other) => other.name.toLowerCase() === entity.name.toLowerCase())))
      const items = yield* Effect.sync(() => Database.use((db) => {
        const found: Info[] = []
        const size = input?.kind || input?.entities?.length ? Math.max(poolLimit, 200) : poolLimit
        for (let offset = 0; found.length < poolLimit; offset += size) {
          const rows = db.select().from(MemoryEntryTable).where(and(...filters))
            .orderBy(desc(MemoryEntryTable.time_updated), desc(MemoryEntryTable.id)).limit(size).offset(offset).all()
          found.push(...rows.map(rowToInfo).filter(matches))
          if (rows.length < size) break
        }
        return found.slice(0, poolLimit)
      }))
      if (!search) return items

      const cfg = ConfigMemory.resolve(yield* memoryConfig)
      const semantic = cfg.embedding_mode === "off" ? "off" : "on"
      const ftsIds = yield* Effect.try({
        try: () => searchFtsIds(search, filters, 200),
        catch: (error) => error,
      }).pipe(Effect.catch(() => Effect.succeed<MemoryID[]>([])))
      const byId = new Map<string, Info>(items.map((item) => [item.id, item]))
      // The trigram index cannot match two-character terms, including Chinese bigrams.
      // Fall back to literal hits for longer terms too when FTS is unavailable or empty.
      const literals = tokenizeQuery(search)
        .filter((term) => !ftsIds.length || Array.from(term).length < 3)
        .slice(0, 8)
      const extra = yield* Effect.sync(() => Database.use((db) => {
        const ids = ftsIds.filter((id) => !byId.has(id))
        const indexed = ids.length ? db.select().from(MemoryEntryTable)
          .where(and(...filters, inArray(MemoryEntryTable.id, ids))).all() : []
        if (!literals.length) return indexed
        const hits = literals.map((term) =>
          sql`(instr(lower(${MemoryEntryTable.content} || ' ' || coalesce(${MemoryEntryTable.summary}, '') || ' ' || ${MemoryEntryTable.tags}), ${term}) > 0)`)
        const literal = db.select().from(MemoryEntryTable).where(and(...filters, or(...hits)))
          .orderBy(desc(sql.join(hits, sql` + `)), desc(MemoryEntryTable.time_updated)).limit(200).all()
        return [...indexed, ...literal]
      }))
      for (const item of extra.map(rowToInfo).filter(matches)) byId.set(item.id, item)
      const dense = yield* Effect.promise(() => embedText(cfg, search)).pipe(Effect.catch(() => Effect.succeed(null)))
      return mergeHybridCandidates({
        query: search,
        keywordItems: items,
        ftsIds,
        byId,
        limit,
        minScore: 8,
        queryEmbedding: dense?.vector,
        queryEmbeddingModel: dense?.modelId,
        semantic,
      })
    })

    const getByID = Effect.fn("Memory.getByID")(function* (id: MemoryID) {
      const row = yield* Effect.sync(() =>
        Database.use((db) => db.select().from(MemoryEntryTable).where(eq(MemoryEntryTable.id, id)).get()),
      )
      return row ? rowToInfo(row) : undefined
    })

    function findByFactKey(input: {
      factKey?: string
      includeArchived: boolean
      sessionID?: SessionID
      projectID?: AddInput["projectID"]
      scope: AddInput["scope"]
      target: AddInput["target"]
    }) {
      if (!input.factKey) return undefined as Info | undefined
      const rows = Database.use((db) =>
          db
            .select()
            .from(MemoryEntryTable)
            .where(
              and(
                input.includeArchived ? undefined : isNull(MemoryEntryTable.time_archived),
                eq(MemoryEntryTable.fact_key, input.factKey!),
                eq(MemoryEntryTable.scope, input.scope ?? "project"),
                input.scope === "session"
                  ? input.sessionID ? eq(MemoryEntryTable.session_id, input.sessionID) : isNull(MemoryEntryTable.session_id)
                  : undefined,
                eq(MemoryEntryTable.target, input.target ?? "memory"),
                input.scope === "global"
                  ? isNull(MemoryEntryTable.project_id)
                  : input.projectID
                    ? eq(MemoryEntryTable.project_id, input.projectID)
                    : isNull(MemoryEntryTable.project_id),
              ),
            )
            .orderBy(desc(isNull(MemoryEntryTable.time_archived)), desc(MemoryEntryTable.time_archived),
              desc(MemoryEntryTable.version), desc(MemoryEntryTable.time_updated))
            .limit(1)
            .all(),
      )
      return rows[0] ? rowToInfo(rows[0]) : undefined
    }

    const replaceRelationsForMemory = Effect.fn("Memory.replaceRelationsForMemory")(function* (
      memoryID: MemoryID,
      originMessageID?: MessageID,
    ) {
      const row = yield* Effect.sync(() =>
        Database.use((db) => db.select().from(MemoryEntryTable).where(eq(MemoryEntryTable.id, memoryID)).get()),
      )
      if (!row) return
      const rows = relationRowsForMemory(row, originMessageID)
      yield* Effect.sync(() =>
        Database.use((db) => db.delete(MemoryRelationTable).where(eq(MemoryRelationTable.memory_id, memoryID)).run()),
      )
      if (rows.length) {
        yield* Effect.sync(() => Database.use((db) => db.insert(MemoryRelationTable).values(rows).run()))
      }
    })

    const write = Effect.fn("Memory.write")(function* (
      input: FileBackedAddInput,
      review?: { candidate: ReviewCandidate; auto: boolean },
      retry?: { attempt: number; embedding?: ReturnType<typeof maybeEmbedMemory> },
    ) {
      const now = Date.now()
      const baseTags = input.tags ? Array.from(input.tags) : []
      const kind = resolveMemoryKind({ kind: input.kind, content: input.content, tags: baseTags })
      const scope = memoryScope({
        projectID: input.projectID,
        content: input.content,
        userContent: input.content,
        scope: input.scope,
        kind,
      })
      const tags = addMemoryMetadataTags(baseTags, kind, input.entities)
      const domain = resolveMemoryDomain({
        domain: input.domain as MemoryDomain | undefined,
        content: input.content,
        tags,
      })
      const factKey = deriveFactKey(input.content, input.factKey)
      const operation = resolveMemoryOperation(input.operation)
      const cfg = yield* memoryConfig
      const fromTurn = operation === "add" && input.source === "turn" && !!input.originMessageID
      const protect = review?.auto && review.candidate.tags.includes("consolidation")
      const lookup = {
        factKey,
        includeArchived: fromTurn || !!protect,
        sessionID: input.sessionID,
        projectID: memoryProjectID(input.projectID, scope),
        scope,
        target: input.target ?? "memory",
      }
      const latest = findByFactKey(lookup)
      // Only rebase a delayed user turn onto another dated user turn. Never
      // resurrect a deletion or silently replace an intervening manual edit.
      if (retry?.attempt && (!latest || latest.time.archived !== undefined ||
        latest.source !== "turn" || !latest.originMessageID)) return latest
      if (protect && latest && (latest.time.archived !== undefined || latest.source !== "review" ||
        !latest.tags.includes("consolidation") || latest.time.updated > review.candidate.time.created)) return

      const keepTurn = (current: Info) => {
        const incoming = input.originMessageID
        if (!fromTurn || !incoming) return false
        const previous = current.source === "turn" ? current.originMessageID : undefined
        if (previous === incoming) return true
        if (!previous && current.source !== "manual") return false
        const times = Database.use((db) => db
          .select({ id: MessageTable.id, created: MessageTable.time_created })
          .from(MessageTable).where(inArray(MessageTable.id, previous ? [previous, incoming] : [incoming])).all())
        const prior = times.find((row) => row.id === previous)
        const next = times.find((row) => row.id === incoming)
        // If history has been pruned, only a request made after the saved fact
        // can safely supersede it. A missing incoming message proves no order.
        if (!next) return true
        if (!prior) return next.created <= current.time.updated
        return prior.created > next.created || (prior.created === next.created && prior.id > incoming)
      }
      if (latest && keepTurn(latest)) return latest
      const existing = latest?.time.archived === undefined ? latest : undefined

      // Embedding runs outside SQLite. Resolve competing dated turns while holding
      // the writer lock so another process cannot invalidate the chosen version.
      const commit = (
        save: (db: Database.TxOrDb, base?: Info) => Info | void,
        rebase = false,
      ) => Database.transaction((db) => {
        const current = findByFactKey(lookup)
        const changed = current?.id !== latest?.id || current?.time.updated !== latest?.time.updated ||
          current?.time.archived !== latest?.time.archived || current?.originMessageID !== latest?.originMessageID ||
          current?.source !== latest?.source || current?.content !== latest?.content
        if (changed) {
          if (!rebase || !current) return false
          if (current.time.archived !== undefined || current.source !== "turn" || !current.originMessageID) return current
        }
        if (current && keepTurn(current)) return current
        if (review) {
          const table = MemoryReviewCandidateTable
          const applied = Date.now()
          const claimed = db.update(table)
            .set({ status: "applied", time_applied: applied, time_updated: applied })
            .where(and(eq(table.id, review.candidate.id), eq(table.status, "pending")))
            .returning({ id: table.id }).get()
          if (!claimed) return false
        }
        return save(db, changed ? current : existing) ?? true
      }, { behavior: "immediate" })

      const confirm = (db: Database.TxOrDb, base: Info) => {
        const time = Date.now()
        const row = db.update(MemoryEntryTable).set({
          confidence: Math.max(base.confidence, clampUnit(input.confidence, base.confidence)),
          ...(fromTurn && base.source === "turn" ? {
            origin_message_id: input.originMessageID, session_id: input.sessionID,
          } : {}),
          last_confirmed_at: time,
          time_updated: time,
        }).where(eq(MemoryEntryTable.id, base.id)).returning().get()
        return rowToInfo(row)
      }
      if (existing && (operation === "confirm" ||
        (operation === "add" && input.source === "turn" && existing.content === input.content.trim()))) {
        const confirmed = commit((db) => confirm(db, existing))
        return typeof confirmed === "object" ? confirmed : undefined
      }

      if (existing && operation === "archive") {
        const archived = commit((db) => {
          db.update(MemoryEntryTable)
            .set({ time_archived: now, valid_to: input.validTo ?? now, time_updated: now })
            .where(eq(MemoryEntryTable.id, existing.id)).run()
        })
        if (!archived) return
        return (yield* getByID(existing.id))!
      }

      const row: typeof MemoryEntryTable.$inferInsert = {
        id: MemoryID.ascending(),
        project_id: memoryProjectID(input.projectID, scope),
        session_id: input.sessionID,
        target: input.target ?? "memory",
        scope,
        domain,
        content: input.content.trim(),
        summary: input.summary?.trim() || undefined,
        tags,
        importance: input.importance ?? existing?.importance ?? 0.5,
        confidence: clampUnit(input.confidence, Math.max(existing?.confidence ?? 0, 0.7)),
        fact_key: factKey,
        version: (existing?.version ?? 0) + 1,
        supersedes_id: existing?.id,
        source: input.source ?? "manual",
        origin_message_id: input.originMessageID,
        created_by: input.createdBy,
        time_created: now,
        time_updated: now,
        valid_from: input.validFrom ?? now,
        valid_to: input.validTo,
        last_confirmed_at: now,
      }
      const embedding = retry?.embedding ??
        maybeEmbedMemory(row.content, row.summary ?? undefined, { kind, entities: input.entities }, cfg)
      if (retry) retry.embedding = embedding
      const prepared = { ...row, ...(yield* Effect.promise(() => embedding)) }
      const location = input.location
      const save = Effect.sync(() => commit((db, base) => {
        if (base && fromTurn && base.content === row.content) return confirm(db, base)
        const time = Date.now()
        if (base) {
          const previous = db.update(MemoryEntryTable)
            .set({ time_archived: time, valid_to: time, time_updated: time })
            .where(and(eq(MemoryEntryTable.id, base.id), isNull(MemoryEntryTable.time_archived)))
            .returning({ id: MemoryEntryTable.id }).get()
          if (!previous) throw new Error("Memory changed during replacement")
        }
        db.insert(MemoryEntryTable).values(base && base !== existing ? {
          ...prepared,
          importance: input.importance ?? base.importance,
          confidence: clampUnit(input.confidence, Math.max(base.confidence, 0.7)),
          version: base.version + 1,
          supersedes_id: base.id,
          time_created: time,
          time_updated: time,
          valid_from: input.validFrom ?? time,
          last_confirmed_at: time,
        } : prepared).run()
      }, fromTurn && !location && !review))
      const saved = yield* (location ? Effect.acquireUseRelease(
        Effect.promise(() => writeMemoryFile(prepared, location)),
        () => save,
        (file, result) => Exit.isSuccess(result) && result.value === true ? Effect.void : Effect.promise(() => unlink(file)),
      ) : save)
      if (!saved) return
      if (typeof saved === "object") return saved
      yield* replaceRelationsForMemory(row.id, input.originMessageID)
      return (yield* getByID(row.id))!
    })

    const add: Interface["add"] = Effect.fn("Memory.add")(function* (input) {
      const key = deriveFactKey(input.content, input.factKey)
      const stripe = Array.from(key ?? "").reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) % factLocks.length, 0)
      const attempts = key && input.source === "turn" && input.originMessageID &&
        resolveMemoryOperation(input.operation) === "add" ? 3 : 1
      const save = Effect.gen(function* () {
        const retry = { attempt: 0 }
        for (; retry.attempt < attempts; retry.attempt++) {
          const item = yield* write(input, undefined, retry)
          if (item) return item
        }
        throw new Error("Memory changed during write")
      })
      return yield* (key ? factLocks[stripe].withPermits(1)(save) : save)
    })

    const update: Interface["update"] = Effect.fn("Memory.update")(function* (input) {
      const now = Date.now()
      const existing = yield* getByID(input.id)
      if (!existing) return
      const changed = input.content !== undefined && input.content.trim() !== existing.content
      const invalidate = changed || input.summary !== undefined || input.entities !== undefined ||
        input.kind !== undefined || input.tags !== undefined
      const nextScope =
        input.scope === undefined
          ? existing.scope
          : memoryScope({
              projectID: existing.projectID,
              content: input.content ?? existing.content,
              scope: input.scope,
            })
      const nextProjectID = nextScope === "global" ? null : (existing.projectID ?? null)
      const nextDomain =
        input.domain ??
        resolveMemoryDomain({
          content: input.content ?? existing.content,
          tags: input.tags ?? existing.tags,
        })
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(MemoryEntryTable)
            .set({
              ...(input.content === undefined ? {} : { content: input.content.trim() }),
              ...((existing.source === "turn" || (existing.source === "review" && existing.tags.includes("consolidation"))) &&
                (changed || input.confirm || input.factKey !== undefined || input.scope !== undefined)
                ? { source: "manual" as const } : {}),
              ...(input.summary === undefined && !changed ? {} : { summary: input.summary?.trim() || null }),
              ...(invalidate ? { embedding_json: null, embedding_model: null, embedding_dims: null } : {}),
              ...(input.tags === undefined && input.kind === undefined && input.entities === undefined
                ? {}
                : {
                    tags: addMemoryMetadataTags(
                      input.tags ?? existing.tags,
                      resolveMemoryKind({
                        kind: input.kind,
                        content: input.content ?? existing.content,
                        tags: input.tags ?? existing.tags,
                      }),
                      input.entities ?? existing.entities,
                    ),
                  }),
              ...(input.importance === undefined ? {} : { importance: input.importance }),
              ...(input.confidence === undefined
                ? {}
                : { confidence: clampUnit(input.confidence, existing.confidence) }),
              ...(input.factKey === undefined
                ? {}
                : { fact_key: deriveFactKey(input.content ?? existing.content, input.factKey) }),
              ...(input.domain === undefined && input.content === undefined && input.tags === undefined
                ? {}
                : { domain: nextDomain }),
              ...(input.scope === undefined ? {} : { scope: nextScope, project_id: nextProjectID }),
              // 取消归档必须同时清掉过期时间：归档时 valid_to 被写成过去，只清 time_archived 会让它继续被列表过滤掉。
              ...(input.archived === undefined
                ? {}
                : input.archived
                  ? { time_archived: now }
                  : { time_archived: null, valid_to: null }),
              ...(input.validFrom === undefined ? {} : { valid_from: input.validFrom }),
              ...(input.validTo === undefined ? {} : { valid_to: input.validTo }),
              ...(input.confirm ? { last_confirmed_at: now, confidence: Math.min(1, existing.confidence + 0.05) } : {}),
              time_updated: now,
            })
            .where(eq(MemoryEntryTable.id, input.id))
            .run(),
        ),
      )
      yield* replaceRelationsForMemory(input.id, existing.originMessageID)
      return yield* getByID(input.id)
    })

    const remove: Interface["remove"] = Effect.fn("Memory.remove")(function* (id) {
      const existing = yield* getByID(id)
      if (!existing) return false
      yield* Effect.sync(() =>
        Database.use((db) => db.delete(MemoryEntryTable).where(eq(MemoryEntryTable.id, id)).run()),
      )
      return true
    })

    const prefetch: Interface["prefetch"] = Effect.fn("Memory.prefetch")(function* (input) {
      if (!shouldPrefetch(input.query)) return ""
      const cfg = yield* memoryConfig
      const resolved = ConfigMemory.resolve(cfg)
      if (!resolved.enabled || (!resolved.project_enabled && !resolved.global_enabled)) return ""
      const visibility = {
        projectID: input.projectID,
        visibleTo: input.sessionID,
        includeGlobal: resolved.global_enabled,
        scope: resolved.project_enabled ? undefined : "global" as const,
      }
      const candidates = (yield* list({
        ...visibility,
        search: input.query,
        limit: 200,
      })).filter((item) => scopeEnabled(cfg, item.scope))
      // 过滤太小的候选集不值得额外一次 LLM 调用；失败时保留原候选。
      const selection =
        input.relevanceFilter && candidates.length > 3
          ? yield* input.relevanceFilter(candidates).pipe(Effect.catch(() => Effect.succeed(candidates)))
          : candidates
      const relations = yield* listRelations({
        projectID: input.projectID,
        visibleTo: input.sessionID,
        limit: 200,
      })
      const globalUsers =
        cfg?.global_enabled === false ? [] : yield* list({ scope: "global", target: "user", limit: 200 })
      // Search and relevance filtering may await remote calls. Only retain the
      // selected IDs, then resolve current text and visibility in one snapshot.
      const allowed = new Set(candidates.map((item) => item.id))
      const ids = [...new Set(selection.map((item) => item.id).filter((id) => allowed.has(id)))]
      const current = yield* Effect.sync(() => Database.use((db) => db.select().from(MemoryEntryTable)
        .where(and(...conditions(visibility), or(
          inArray(MemoryEntryTable.fact_key, [...profileKeys, ...conventionKeys]),
          inArray(MemoryEntryTable.id, [...ids, ...globalUsers.map((item) => item.id)]),
        )))
        .orderBy(desc(MemoryEntryTable.time_updated), desc(MemoryEntryTable.id)).all()
        .map(rowToInfo).filter((item) => scopeEnabled(cfg, item.scope))))
      const byID = new Map(current.map((item) => [item.id, item]))
      const profiles = current.filter((item) => item.factKey &&
        (profileKey(item.content) === item.factKey || (item.scope !== "global" && conventionKey(item.content) === item.factKey)))
      const priority = { session: 3, project: 2, global: 1 }
      // A one-off instruction wins for this request without overwriting the standing preference.
      const overrides = new Set<string>(input.query.split(/[\n。！？；，,;!?]/u)
        .map((part) => profileKey(part.trim()
          .replace(/^(?:请)?(?:本次|这次|这回|本轮|仅这次|this time\s+|for this reply\s+)\s*/iu, "")))
        .filter((key) => key !== undefined))
      const preferred = new Map<string, Info>()
      for (const item of profiles) {
        const key = item.factKey!
        if (key === "test-command" && !/测试|回归|验收|修复|重构|实现|改动|\b(?:test\w*|fix|refactor|implement|regression)\b/iu.test(input.query)) continue
        if (key === "package-manager" && !/依赖|安装|构建|打包|包管理|\b(?:dependencies|install|package|build|npm|pnpm|yarn|bun)\b/iu.test(input.query)) continue
        if (overrides.has(key)) continue
        const prior = preferred.get(key)
        if (!prior || priority[item.scope] > priority[prior.scope]) preferred.set(key, item)
      }
      const visible = (item: Info) => !item.factKey || (!overrides.has(item.factKey) &&
        (!preferred.has(item.factKey) || preferred.get(item.factKey)?.id === item.id))
      const pool = ids.flatMap((id) => byID.get(id) ?? []).filter(visible)
      return buildPrefetchText(input.query, pool, {
        source: "retrieved",
        preferences: [...preferred.values()].sort((a, b) => Number(b.scope !== "global") - Number(a.scope !== "global")),
        globalUsers: globalUsers.flatMap((item) => byID.get(item.id) ?? []).filter(visible),
        limit: input.limit ?? DEFAULT_PREFETCH_LIMIT,
        maxChars: input.maxChars ?? DEFAULT_PREFETCH_BUDGET_CHARS,
        relations,
        staleness: resolved.staleness_reminders,
        hasLiveToolSchema: input.hasLiveToolSchema,
      })
    })

    const syncTurn: Interface["syncTurn"] = Effect.fn("Memory.syncTurn")(function* (input) {
      if (input.optedOut) return
      const statements = explicitStatements(input.userContent)
      if (!statements.length) return
      const content = statements.map((item) => item.content).join("\n")
      if (
        !content ||
        /-----BEGIN (?:[A-Z ]*PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----|\b(?:sk-(?:proj-)?[\w-]{12,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|AKIA[A-Z0-9]{16})\b|(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|password|passwd|密码|密钥|口令|凭据)["'\s]*(?:[:=：]|是|为)["'\s]*[^\s,;，；"'}]{3,}/i.test(
          content,
        )
      )
        return
      const cfg = yield* memoryConfig
      if (cfg?.enabled === false || cfg?.auto_extract === false) return
      yield* Effect.forEach(statements, (item) => {
        const scope = item.scope ?? memoryScope({ projectID: input.projectID, userContent: input.userContent })
        if (!scopeEnabled(cfg, scope) || (scope === "project" && !input.projectID) ||
          (scope === "session" && !input.sessionID)) return Effect.void
        const statement = item.content
        return add({
          projectID: input.projectID,
          sessionID: input.sessionID,
          target: "memory",
          kind: profileKey(statement) ? "preference" : conventionKey(statement) ? "decision" : undefined,
          scope,
          content: statement,
          source: "turn",
          originMessageID: input.originMessageID,
          createdBy: input.agent,
          tags: ["explicit"],
          importance: 0.8,
          confidence: 0.9,
          operation: "add",
        })
      }, { discard: true })
    })

    const status: Interface["status"] = Effect.fn("Memory.status")(function* (input) {
      const items = yield* list({
        projectID: input?.projectID,
        sessionID: input?.sessionID,
        includeGlobal: input?.includeGlobal,
        includeArchived: true,
        includeExpired: true,
        limit: 10_000,
      })
      return {
        total: items.length,
        active: items.filter((item) => item.time.archived === undefined).length,
        archived: items.filter((item) => item.time.archived !== undefined).length,
        latest: items[0]?.time.updated,
      }
    })

    const listReviewCandidates: Interface["listReviewCandidates"] = Effect.fn("Memory.listReviewCandidates")(
      function* (input) {
        const rows = yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .select()
              .from(MemoryReviewCandidateTable)
              .where(and(...reviewConditions(input)))
              .orderBy(desc(MemoryReviewCandidateTable.time_updated))
              .limit(input?.limit ?? DEFAULT_LIMIT)
              .all(),
          ),
        )
        return rows.map(rowToCandidate)
      },
    )

    const getCandidateByID = Effect.fn("Memory.getCandidateByID")(function* (id: ReviewCandidateID) {
      const row = yield* Effect.sync(() =>
        Database.use((db) =>
          db.select().from(MemoryReviewCandidateTable).where(eq(MemoryReviewCandidateTable.id, id)).get(),
        ),
      )
      return row ? rowToCandidate(row) : undefined
    })

    // 只累计「攒了几轮」，不写已审查游标：游标由 markReviewed 在成功落库后推进。
    const advanceReviewState = Effect.fn("Memory.advanceReviewState")(function* (input: ReviewServiceInput) {
      if (!input.sessionID) return true
      const now = Date.now()
      const interval = reviewInterval(input.reviewInterval)
      const turn = yield* Effect.sync(() =>
        Database.transaction((tx) => {
          const current = tx
            .select()
            .from(MemoryReviewStateTable)
            .where(eq(MemoryReviewStateTable.session_id, input.sessionID!))
            .get()
          const next = (current?.turn_count ?? 0) + 1
          tx.insert(MemoryReviewStateTable)
            .values({
              session_id: input.sessionID!,
              project_id: input.projectID,
              turn_count: next,
              time_created: current?.time_created ?? now,
              time_updated: now,
            })
            .onConflictDoUpdate({
              target: MemoryReviewStateTable.session_id,
              set: {
                project_id: input.projectID,
                turn_count: next,
                time_updated: now,
              },
            })
            .run()
          return next
        }),
      )
      return turn >= interval
    })

    // 非对称持久性：审查真正完成（候选已落库，哪怕是空结果）才清零计数，
    // 这样推理或写库失败时计数继续累积，下一轮马上重试，而不是等下一个完整间隔。
    const markReviewed = Effect.fn("Memory.markReviewed")(function* (input: ReviewServiceInput) {
      if (!input.sessionID) return
      const now = Date.now()
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(MemoryReviewStateTable)
            .set({
              turn_count: 0,
              ...(input.sourceMessageID ? { last_reviewed_message_id: input.sourceMessageID } : {}),
              last_reviewed_at: now,
              time_updated: now,
            })
            .where(eq(MemoryReviewStateTable.session_id, input.sessionID!))
            .run(),
        ),
      )
    })

    const reviewDue: Interface["reviewDue"] = Effect.fn("Memory.reviewDue")(function* (input) {
      return yield* advanceReviewState(input)
    })

    const persistCandidates = Effect.fn("Memory.persistCandidates")(function* (
      input: ReviewInput,
      rows: Array<typeof MemoryReviewCandidateTable.$inferInsert>,
    ) {
      if (!rows.length) return [] as ReviewCandidate[]
      if (input.dryRun) return rows.map((row) => rowToCandidate(row as typeof MemoryReviewCandidateTable.$inferSelect))

      const existing = input.sourceMessageID
        ? yield* listReviewCandidates({
            projectID: input.projectID,
            sessionID: input.sessionID,
            status: "pending",
            limit: DEFAULT_LIMIT,
          })
        : []
      const pending = rows.filter(
        (row) =>
          !existing.some((item) => item.sourceMessageID === input.sourceMessageID && item.content === row.content && item.scope === row.scope),
      )
      const duplicates = rows
        .map((row) =>
          existing.find((item) => item.sourceMessageID === input.sourceMessageID && item.content === row.content && item.scope === row.scope),
        )
        .filter((item) => item !== undefined)

      if (pending.length) {
        yield* Effect.sync(() => Database.use((db) => db.insert(MemoryReviewCandidateTable).values(pending).run()))
        yield* publishReviewUpdated(input)
      }
      return [
        ...duplicates,
        ...pending.map((row) => rowToCandidate(row as typeof MemoryReviewCandidateTable.$inferSelect)),
      ]
    })

    const review: Interface["review"] = Effect.fn("Memory.review")(function* (input) {
      // Generated drafts have no user utterance and must not reset the turn review interval.
      if (input.consolidation) {
        const cfg = yield* memoryConfig
        if (cfg?.enabled === false || cfg?.review_enabled === false) return []
        const rows = (input.candidates ?? [])
          .filter((draft) => draft.scope && scopeEnabled(cfg, draft.scope))
          .map((draft) => candidateRow(input, draft))
          .filter((row) => row !== undefined)
        if (input.dryRun || !rows.length) return yield* persistCandidates(input, rows)
        const table = MemoryReviewCandidateTable
        const saved = Database.transaction((db) => rows.map((row) => {
          const prior = db.select().from(table).where(and(
            eq(table.scope, row.scope),
            row.project_id ? eq(table.project_id, row.project_id) : isNull(table.project_id),
            row.scope === "session" && row.session_id ? eq(table.session_id, row.session_id) : undefined,
            eq(table.target, row.target),
            eq(table.content, row.content),
            row.fact_key ? eq(table.fact_key, row.fact_key) : isNull(table.fact_key),
            or(inArray(table.status, ["dismissed", "applied"]), eq(table.operation, row.operation ?? "add")),
            sql`exists (select 1 from json_each(${table.tags}) where value = 'consolidation')`,
          )).orderBy(desc(eq(table.status, "dismissed")), desc(eq(table.status, "applied")), desc(table.time_updated)).get()
          return prior ?? db.insert(table).values(row).returning().get()
        }), { behavior: "immediate" })
        if (saved.some((item, index) => item.id === rows[index].id)) yield* publishReviewUpdated(input)
        return saved.map(rowToCandidate)
      }
      if (!input.skipReviewState && input.sessionID) {
        const due = yield* advanceReviewState(input)
        if (!due) return []
      }
      const rows = candidateRowsFromReview(input)
      const persisted = yield* persistCandidates(input, rows)
      if (!input.dryRun) yield* markReviewed(input)
      return persisted
    })

    const reviewCompaction: Interface["reviewCompaction"] = Effect.fn("Memory.reviewCompaction")(function* (input) {
      const text = input.messagesText.trim()
      if (!text) return []
      const rows = candidateRowsFromReview(
        {
          userContent: text,
          projectID: input.projectID,
          sessionID: input.sessionID,
          sourceMessageID: input.sourceMessageID,
          candidates: [],
        },
        ["compaction"],
      )
      return yield* persistCandidates(
        {
          userContent: text,
          projectID: input.projectID,
          sessionID: input.sessionID,
          sourceMessageID: input.sourceMessageID,
        },
        rows,
      )
    })

    const reviewSessionEnd: Interface["reviewSessionEnd"] = Effect.fn("Memory.reviewSessionEnd")(function* (input) {
      const text = input.messagesText.trim()
      if (!text) return []
      const rows = candidateRowsFromReview(
        {
          userContent: text,
          projectID: input.projectID,
          sessionID: input.sessionID,
          sourceMessageID: input.sourceMessageID,
          candidates: [],
        },
        ["session-end"],
      )
      return yield* persistCandidates(
        {
          userContent: text,
          projectID: input.projectID,
          sessionID: input.sessionID,
          sourceMessageID: input.sourceMessageID,
        },
        rows,
      )
    })

    const applyReviewCandidate: Interface["applyReviewCandidate"] = Effect.fn("Memory.applyReviewCandidate")(
      function* (id, location, options) {
        const candidate = yield* getCandidateByID(id)
        if (!candidate || candidate.status !== "pending") return
        const scope = memoryScope({
          projectID: candidate.projectID,
          content: candidate.content,
          scope: options?.scope ?? candidate.scope,
        })
        if (options?.auto) {
          const cfg = yield* memoryConfig
          if (cfg?.enabled === false || cfg?.auto_apply === false || !scopeEnabled(cfg, scope)) return
        }
        const item = yield* write({
          projectID: scope === "global" ? undefined : candidate.projectID,
          sessionID: candidate.sessionID,
          target: candidate.target,
          scope,
          domain: candidate.domain,
          content: candidate.content,
          summary: candidate.summary,
          tags: candidate.tags,
          importance: candidate.importance,
          confidence: candidate.confidence,
          factKey: candidate.factKey,
          operation: candidate.operation,
          kind: candidate.kind,
          entities: candidate.entities,
          source: !options?.auto && candidate.tags.includes("consolidation") ? "manual" : "review",
          originMessageID: candidate.sourceMessageID,
          createdBy: "memory-review",
          ...(location ? { location } : {}),
        }, { candidate, auto: !!options?.auto })
        if (!item) return
        yield* publishReviewUpdated({
          projectID: candidate.projectID,
          sessionID: candidate.sessionID,
        })
        return item
      },
    )

    const dismissReviewCandidate: Interface["dismissReviewCandidate"] = Effect.fn("Memory.dismissReviewCandidate")(
      function* (id) {
        const candidate = yield* getCandidateByID(id)
        if (!candidate || candidate.status !== "pending") return
        const now = Date.now()
        const table = MemoryReviewCandidateTable
        const updated = Database.use((db) => db.update(table)
          .set({ status: "dismissed", time_updated: now })
          .where(and(eq(table.id, id), eq(table.status, "pending")))
          .returning().get())
        if (!updated) return
        yield* publishReviewUpdated({
          projectID: candidate.projectID,
          sessionID: candidate.sessionID,
        })
        return rowToCandidate(updated)
      },
    )

    const reviewStatus: Interface["reviewStatus"] = Effect.fn("Memory.reviewStatus")(function* (input) {
      const items = yield* listReviewCandidates({
        projectID: input?.projectID,
        sessionID: input?.sessionID,
        limit: 10_000,
      })
      return {
        pending: items.filter((item) => item.status === "pending").length,
        applied: items.filter((item) => item.status === "applied").length,
        dismissed: items.filter((item) => item.status === "dismissed").length,
        total: items.length,
        latest: items[0]?.time.updated,
        source: reviewSourceCounts(items),
        sourceByStatus: {
          pending: reviewSourceCounts(items.filter((item) => item.status === "pending")),
          applied: reviewSourceCounts(items.filter((item) => item.status === "applied")),
          dismissed: reviewSourceCounts(items.filter((item) => item.status === "dismissed")),
        },
      }
    })

    const listRelations: Interface["listRelations"] = Effect.fn("Memory.listRelations")(function* (input) {
      const now = Date.now()
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(MemoryRelationTable)
            .where(
              and(
                input?.projectID
                  ? or(eq(MemoryRelationTable.project_id, input.projectID), isNull(MemoryRelationTable.project_id))
                  : undefined,
                input?.sessionID ? eq(MemoryRelationTable.session_id, input.sessionID) : undefined,
                input?.visibleTo ? inArray(MemoryRelationTable.memory_id,
                  db.select({ id: MemoryEntryTable.id }).from(MemoryEntryTable)
                    .where(and(...conditions({ projectID: input.projectID, includeGlobal: true, visibleTo: input.visibleTo }))),
                ) : undefined,
                input?.entity
                  ? or(eq(MemoryRelationTable.source, input.entity), eq(MemoryRelationTable.target, input.entity))
                  : undefined,
                input?.relation ? eq(MemoryRelationTable.relation, input.relation) : undefined,
                input?.includeArchived
                  ? undefined
                  : or(isNull(MemoryRelationTable.valid_to), sql`${MemoryRelationTable.valid_to} >= ${now}`),
              ),
            )
            .orderBy(desc(MemoryRelationTable.time_updated))
            .limit(input?.limit ?? DEFAULT_LIMIT)
            .all(),
        ),
      )
      return rows.map(rowToRelation)
    })

    const relationsForMemory: Interface["relationsForMemory"] = Effect.fn("Memory.relationsForMemory")(
      function* (memoryID) {
        const rows = yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .select()
              .from(MemoryRelationTable)
              .where(eq(MemoryRelationTable.memory_id, memoryID))
              .orderBy(desc(MemoryRelationTable.time_updated))
              .all(),
          ),
        )
        return rows.map(rowToRelation)
      },
    )

    const addRelation: Interface["addRelation"] = Effect.fn("Memory.addRelation")(function* (input) {
      const source = input.source.trim()
      const relation = input.relation.trim()
      const target = input.target.trim()
      if (!source || !relation || !target) return
      const memory = yield* getByID(input.memoryID)
      if (!memory) return
      const existing = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(MemoryRelationTable)
            .where(
              and(
                eq(MemoryRelationTable.memory_id, input.memoryID),
                eq(MemoryRelationTable.source, source),
                eq(MemoryRelationTable.relation, relation),
                eq(MemoryRelationTable.target, target),
              ),
            )
            .get(),
        ),
      )
      if (existing) return rowToRelation(existing)
      const now = Date.now()
      const row: typeof MemoryRelationTable.$inferInsert = {
        id: RelationID.ascending(),
        memory_id: input.memoryID,
        project_id: memory.projectID,
        session_id: memory.sessionID,
        source,
        source_type: input.sourceType,
        relation,
        target,
        target_type: input.targetType,
        confidence: clampUnit(input.confidence, 0.7),
        valid_from: input.validFrom ?? now,
        valid_to: input.validTo,
        last_confirmed_at: now,
        time_created: now,
        time_updated: now,
      }
      yield* Effect.sync(() => Database.use((db) => db.insert(MemoryRelationTable).values(row).run()))
      const created = yield* Effect.sync(() =>
        Database.use((db) => db.select().from(MemoryRelationTable).where(eq(MemoryRelationTable.id, row.id)).get()),
      )
      return created ? rowToRelation(created) : undefined
    })

    const removeRelation: Interface["removeRelation"] = Effect.fn("Memory.removeRelation")(function* (id) {
      yield* Effect.sync(() =>
        Database.use((db) => db.delete(MemoryRelationTable).where(eq(MemoryRelationTable.id, id)).run()),
      )
      return true
    })

    return Service.of({
      list,
      read,
      add,
      update,
      remove,
      prefetch,
      syncTurn,
      status,
      review,
      reviewCompaction,
      reviewSessionEnd,
      reviewDue,
      listReviewCandidates,
      applyReviewCandidate,
      dismissReviewCandidate,
      reviewStatus,
      listRelations,
      relationsForMemory,
      addRelation,
      removeRelation,
    })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(Bus.defaultLayer))

export * as Memory from "./service"
