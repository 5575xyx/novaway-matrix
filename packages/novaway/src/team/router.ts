/**
 * 主助手的轻量路由提示。
 *
 * 这不是一个替代模型的分类器：Claude Code 风格的关键是主助手仍然拥有最终
 * 决策权。这里仅把任务复杂度和候选人的相关性压缩成一段短提示，减少模型在
 * 大目录里盲选，同时保留「简单任务不要派人」的默认行为。
 */

export type Candidate = {
  kind: "team" | "expert"
  id: string
  name: string
  text: string
}

export type Recommendation = {
  mode: "main" | "expert" | "team"
  candidate?: Candidate
  reason: string
}

const COMPLEX = [
  "并行",
  "多领域",
  "跨领域",
  "全流程",
  "端到端",
  "同时",
  "分别",
  "compare and implement",
  "parallel",
  "cross-functional",
  "end-to-end",
]

// Match capability areas, not just the presence of any expert in the catalog.
// Bilingual aliases let a Chinese request match an English catalog (and vice versa).
const DOMAINS = [
  ["竞品", "研究", "调研", "research", "competitor"],
  ["数据", "统计", "sql", "analytics", "statistics", "data"],
  ["设计", "体验", "产品", "design", "ux", "product"],
  ["文案", "翻译", "content", "translation"],
  ["法律", "legal"],
  ["财务", "finance"],
]

const words = (value: string) =>
  value
    .toLocaleLowerCase()
    .split(/[\s,，。！？；;、/\:：()（）\[\]]+/)
    .filter((word) => word.length > 1)

const latinWords = (value: string) => " " + value.replace(/[^a-z0-9]+/g, " ").trim() + " "
const containsAny = (value: string, values: readonly string[]) => {
  const words = latinWords(value)
  return values.some((item) => (/[a-z]/.test(item) ? words.includes(latinWords(item)) : value.includes(item)))
}

export function recommend(goal: string, candidates: readonly Candidate[]): Recommendation {
  const normalized = goal.trim().toLocaleLowerCase()
  if (!normalized) return { mode: "main", reason: "没有足够的任务上下文，先由主助手处理。" }

  const complex = containsAny(normalized, COMPLEX)
  const domains = DOMAINS.filter((domain) => containsAny(normalized, domain))
  if (!complex && domains.length === 0) return { mode: "main", reason: "任务看起来可以由主助手直接完成。" }

  const goalWords = new Set(words(normalized))
  const ranked = candidates
    .map((candidate) => {
      const text = candidate.text.toLocaleLowerCase()
      const domainMatches = domains.filter((domain) => containsAny(text, domain)).length
      const textWords = new Set(words(text))
      const wordMatches = [...goalWords].filter((word) => textWords.has(word)).length
      const relevance = domainMatches * 3 + wordMatches * 2
      const preference = complex ? (candidate.kind === "team" ? 2 : 0) : candidate.kind === "expert" ? 1 : 0
      return { candidate, relevance, score: relevance + preference }
    })
    .filter((entry) => entry.relevance > 0)
    .sort((a, b) => b.score - a.score)

  const top = ranked[0]
  if (!top) return { mode: "main", reason: "本次会话没有足够匹配的可派发对象，先由主助手处理。" }
  return {
    mode: top.candidate.kind,
    candidate: top.candidate,
    reason:
      top.candidate.kind === "team"
        ? "有相关团队；若任务确实可以独立分工，再考虑派发。"
        : "任务包含明确的专业领域，优先考虑单个专家。",
  }
}

export function guidance(goal: string, candidates: readonly Candidate[]) {
  const result = recommend(goal, candidates)
  const target = result.candidate ? `：${result.candidate.name}` : ""
  return [
    "<system-reminder>",
    "按需协作提示（仅供主助手判断，不是强制计划）：",
    `- ${result.reason}`,
    `- 建议路径：${result.mode === "main" ? "主助手直接处理" : result.mode === "expert" ? "单个专家" : "专家团队"}${target}`,
    "- 如果主助手自己可以可靠完成，不要为了展示协作而调用专家或团队。",
    "</system-reminder>",
  ].join("\n")
}
