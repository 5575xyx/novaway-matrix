import { Context, Effect, Layer, Schema, Semaphore } from "effect"
import { createHash } from "node:crypto"
import { InstanceState } from "@/effect/instance-state"
import { Learning } from "./learning"
import { globalIntent } from "@/memory/scope"
import { generateObject, type ModelMessage } from "ai"
import { Session } from "./session"
import type { SessionID } from "./schema"
import { MessageV2 } from "./message-v2"
import { Provider } from "@/provider/provider"
import { Service as DistillService, defaultLayer as DistillLayer } from "./distill"
import type { ConsolidationAudit } from "@/memory/schema"
import type { ProjectID } from "@/project/schema"

export interface DreamAnalysis {
  readonly sessionId: string
  readonly patterns: DreamPattern[]
  readonly insights: DreamInsight[]
  readonly suggestions: DreamSuggestion[]
  readonly analyzedAt: Date
}

export interface DreamPattern {
  readonly type: "success" | "failure" | "optimization"
  readonly description: string
  readonly frequency: number
  readonly examples: string[]
}

export interface DreamInsight {
  readonly category: "code_style" | "error_handling" | "performance" | "architecture"
  readonly observation: string
  readonly confidence: number
}

export interface DreamSuggestion {
  readonly type: "memory" | "evolution" | "workflow"
  readonly title: string
  readonly description: string
  readonly priority: "high" | "medium" | "low"
}

// LLM 反思分析的结构化输出;字段与上面的接口一一对应,便于直接映射。
const DreamResult = Schema.Struct({
  patterns: Schema.Array(
    Schema.Struct({
      type: Schema.Literals(["success", "failure", "optimization"]),
      description: Schema.String,
      frequency: Schema.Number,
      examples: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
  insights: Schema.Array(
    Schema.Struct({
      category: Schema.Literals(["code_style", "error_handling", "performance", "architecture"]),
      observation: Schema.String,
      confidence: Schema.Number,
    }),
  ),
  suggestions: Schema.Array(
    Schema.Struct({
      type: Schema.Literals(["memory", "evolution", "workflow"]),
      title: Schema.String,
      description: Schema.String,
      priority: Schema.Literals(["high", "medium", "low"]),
    }),
  ),
})

export interface ConsolidationReport {
  readonly sessions: number
  readonly drafts: number
  readonly audits: ConsolidationAudit[]
  readonly skipped?: "insufficient-sessions" | "no-drafts"
}

export interface Interface {
  readonly analyzeSession: (sessionId: SessionID, model: Provider.Model) => Effect.Effect<DreamAnalysis>

  readonly analyzeHistory: (model: Provider.Model, limit?: number) => Effect.Effect<DreamAnalysis[]>

  readonly consolidate: (input: {
    model: Provider.Model
    projectID?: ProjectID
    sessionID?: SessionID
    minSessions?: number
    userScope?: boolean
    renewLease?: () => boolean
    limit?: number
  }) => Effect.Effect<ConsolidationReport>
}

export class Service extends Context.Service<Service, Interface>()("@novaway/DreamService") {}
export { Service as DreamService }

// 把会话消息压成带角色标记的纯文本转录,并限制长度,避免超出上下文。
function transcript(messages: readonly MessageV2.WithParts[], maxChars = 12000) {
  const lines: string[] = []
  for (const m of messages) {
    if (m.info.role === "assistant" && (m.info.summary || m.info.error)) continue
    const text = Learning.userText(m.parts)
    if (!text) continue
    // A later reply can repeat restricted content. Check before truncating the transcript.
    if (Learning.sensitive(text)) return ""
    if (m.info.role === "user" && (Learning.optedOut(text) || globalIntent(text) === "deny" ||
      /(?:仅|只限|只在)(?:本|这个|当前)会话|only this session|for this session/iu.test(text))) return ""
    lines.push(`[${m.info.role}] ${text}`)
  }
  const joined = lines.join("\n\n")
  return joined.length > maxChars ? joined.slice(joined.length - maxChars) : joined
}

export const layer: Layer.Layer<Service, never, Session.Service | Provider.Service | DistillService> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const session = yield* Session.Service
    const provider = yield* Provider.Service
    const distill = yield* DistillService
    const history = yield* InstanceState.make(() =>
      Effect.sync(() => ({
        cache: new Map<SessionID, { key: string; analysis: DreamAnalysis }>(),
        locks: Array.from({ length: 64 }, () => Semaphore.makeUnsafe(1)),
      })),
    )

    const analyzeTranscript = (input: { model: Provider.Model; transcript: string }) =>
      Effect.gen(function* () {
        const empty = {
          patterns: [] as DreamPattern[],
          insights: [] as DreamInsight[],
          suggestions: [] as DreamSuggestion[],
        }
        if (!input.transcript.trim()) return empty

        const language = yield* provider.getLanguage(input.model)
        const system = [
          "你是 NovaWay 的会话反思器(dream)。回顾整段会话,提炼可复用的经验。",
          "用简体中文写模式、观察、示例和建议，保留原文引用、JSON 字段和枚举值。",
          "patterns: 归纳成功/失败/优化模式,frequency 为大致出现次数,examples 给 1-3 个简短例子。",
          "insights: 关于代码风格、错误处理、性能、架构的观察,confidence 为 0-1 的置信度。",
          "suggestions: 值得沉淀的改进建议,type 区分 memory(记忆)/evolution(能力进化)/workflow(工作流),priority 为 high/medium/low。",
          "只输出真正有价值、可泛化的条目;没有则返回空数组。不要编造未发生的事,不要泄露密钥或敏感信息。",
        ].join("\n")

        const messages: ModelMessage[] = [
          { role: "system", content: system },
          {
            role: "user",
            content: ["请分析以下会话转录:", "", "<transcript>", input.transcript, "</transcript>"].join("\n"),
          },
        ]

        const result = yield* Effect.promise((signal) =>
          generateObject({
            abortSignal: signal,
            model: language,
            temperature: 0.2,
            maxOutputTokens: 1200,
            messages,
            schema: Object.assign(Schema.toStandardSchemaV1(DreamResult), Schema.toStandardJSONSchemaV1(DreamResult)),
          }).then((r) => r.object as Schema.Schema.Type<typeof DreamResult>),
        )

        if (!result) return empty
        return {
          patterns: result.patterns.map((p: any) => ({
            type: p.type,
            description: p.description,
            frequency: p.frequency,
            examples: p.examples ? [...p.examples] : [],
          })),
          insights: result.insights.map((i: any) => ({
            category: i.category,
            observation: i.observation,
            confidence: i.confidence,
          })),
          suggestions: result.suggestions.map((s: any) => ({
            type: s.type,
            title: s.title,
            description: s.description,
            priority: s.priority,
          })),
        }
      })

    const currentText = (id: SessionID, projectID?: ProjectID) => Effect.gen(function* () {
      const current = yield* session.get(id).pipe(Effect.catch(() => Effect.succeed(undefined)))
      if (!current || current.time.archived !== undefined || (projectID && current.projectID !== projectID)) return ""
      return transcript(yield* session.messages({ sessionID: id }).pipe(Effect.orDie))
    })

    const analyzeSource = Effect.fn("DreamService.analyzeSource")(function* (
      source: { id: SessionID; projectID: ProjectID; text: string },
      model: Provider.Model,
      renewLease?: () => boolean,
    ) {
      const state = yield* InstanceState.get(history)
      const key = createHash("sha256")
        .update(JSON.stringify([source.projectID, source.id, model.providerID, model.id, model.api, source.text]))
        .digest("hex")
      const lock = state.locks[parseInt(key.slice(0, 2), 16) % state.locks.length]
      return yield* lock.withPermits(1)(Effect.gen(function* () {
        if (renewLease && !renewLease()) return yield* Effect.die(new Error("Reflection lease lost"))
        if ((yield* currentText(source.id, source.projectID)) !== source.text) return
        const cached = state.cache.get(source.id)
        if (cached?.key === key) return structuredClone(cached.analysis)
        const analysis = yield* analyzeTranscript({ model, transcript: source.text })
        if ((yield* currentText(source.id, source.projectID)) !== source.text) return
        const result = { sessionId: source.id, ...analysis, analyzedAt: new Date() }
        if (Learning.sensitive(result)) return
        state.cache.delete(source.id)
        state.cache.set(source.id, { key, analysis: structuredClone(result) })
        if (state.cache.size > 64) state.cache.delete(state.cache.keys().next().value!)
        return result
      }))
    })

    const analyzeHistory = (model: Provider.Model, limit = 10, options?: {
      projectID?: ProjectID
      minSessions?: number
      renewLease?: () => boolean
    }) =>
      Effect.gen(function* () {
        const cache = (yield* InstanceState.get(history)).cache
        const sessions = yield* session.list({ limit, roots: true })
        const sources = []
        for (const s of sessions) {
          if (options?.projectID && s.projectID !== options.projectID) continue
          if (s.time.archived !== undefined) {
            cache.delete(s.id)
            continue
          }
          const messages = yield* session.messages({ sessionID: s.id }).pipe(Effect.orDie)
          const text = transcript(messages)
          if (!text) {
            cache.delete(s.id)
            continue
          }
          sources.push({ id: s.id, projectID: s.projectID, text })
        }
        const analyses = new Map<SessionID, DreamAnalysis>()
        if (sources.length < (options?.minSessions ?? 1)) return []
        for (const source of sources) {
          const result = yield* analyzeSource(source, model, options?.renewLease)
          if (result) analyses.set(source.id, result)
        }
        // The user can edit, archive or opt out while a provider request is in flight.
        const valid: DreamAnalysis[] = []
        for (const source of sources) {
          const analysis = analyses.get(source.id)
          if (!analysis) continue
          if ((yield* currentText(source.id, options?.projectID)) === source.text) valid.push(analysis)
        }
        return valid
      }).pipe(Effect.orDie)

    return {
      analyzeSession: (sessionId: SessionID, model: Provider.Model) =>
        Effect.gen(function* () {
          const current = yield* session.get(sessionId).pipe(Effect.catch(() => Effect.succeed(undefined)))
          const text = current ? yield* currentText(sessionId, current.projectID) : ""
          if (current && text) {
            const result = yield* analyzeSource({ id: sessionId, projectID: current.projectID, text }, model)
            if (result) return result
          } else (yield* InstanceState.get(history)).cache.delete(sessionId)
          return { sessionId, patterns: [], insights: [], suggestions: [], analyzedAt: new Date() }
        }).pipe(Effect.orDie),

      analyzeHistory,

      consolidate: Effect.fn("DreamService.consolidate")(function* (input) {
        const minSessions = Math.max(1, input.minSessions ?? 5)
        const analyses = yield* analyzeHistory(input.model, input.limit ?? Math.max(minSessions, 10), input)
        const useful = analyses.filter(
          (item) => item.patterns.length + item.insights.length + item.suggestions.length > 0,
        )
        if (useful.length < minSessions) {
          return { sessions: useful.length, drafts: 0, audits: [], skipped: "insufficient-sessions" as const }
        }

        const results = yield* Effect.forEach(useful, (analysis) => distill.fromAnalysis(analysis), {
          concurrency: 1,
        })
        const seen = new Set<string>()
        const drafts = results
          .flatMap((result) => result.memories)
          .filter((draft) => {
            const key = normalizeDraft(draft.content)
            if (!key || seen.has(key)) return false
            seen.add(key)
            return true
          })
        if (!drafts.length) {
          return { sessions: useful.length, drafts: 0, audits: [], skipped: "no-drafts" as const }
        }

        const audits = yield* distill.applyMemories({
          projectID: input.projectID,
          sessionID: input.sessionID,
          includeGlobal: input.userScope ?? false,
          renewLease: input.renewLease,
          result: { memories: drafts, patterns: [], appliedAt: new Date() },
        })
        return { sessions: useful.length, drafts: drafts.length, audits }
      }),
    }
  }),
)

function normalizeDraft(content: string) {
  return content.replace(/\s+/g, " ").trim().toLowerCase()
}

export const defaultLayer = layer.pipe(
  Layer.provide(Session.defaultLayer),
  Layer.provide(Provider.defaultLayer),
  Layer.provide(DistillLayer),
)

export * as Dream from "./dream"
