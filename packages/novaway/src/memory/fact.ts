/** 事实键：用于冲突检测、替代与确认，而非仅追加 */
export function normalizeFactKey(input?: string) {
  const raw = (input ?? "").trim().toLowerCase()
  if (!raw) return undefined
  const cleaned = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[“”"']/g, "")
    .replace(/[:：,，.。!！?？;；]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (!cleaned) return undefined
  return cleaned.slice(0, 120)
}

export const profileKeys = ["reply-language", "reply-detail", "reply-structure"] as const
export const conventionKeys = ["package-manager", "test-command"] as const

// Recognize whole-project defaults only. A package-specific exception or a
// compound shell command must not replace a repository-wide convention.
export function conventionKey(content: string) {
  const value = content.trim().replace(/(?:[。!！]+|(?<!\.)\.)$/u, "").trim()
    .replace(/^(?:本项目|本仓库|当前项目|项目)(?:的)?[，,\s]*/u, "")
    .replace(/^(?:以后|今后|从现在起)?(?:默认|统一)?/u, "")
  if (/^包管理器\s*(?:默认)?(?:统一)?(?:使用|改用|改为|切换到|采用|是|为|用|[:：])\s*(?:bun|npm|pnpm|yarn)$/iu.test(value) ||
    /^(?:使用|用|改用)\s*(?:bun|npm|pnpm|yarn)\s*管理依赖$/iu.test(value) ||
    /^(?:(?:our|this project's|the|project|default) )?package manager\s*(?:is|:|=|changed to|switched to)\s*(?:bun|npm|pnpm|yarn)$/iu.test(value))
    return "package-manager"
  if (/^(?:测试命令\s*(?:默认)?(?:使用|改用|改为|是|为|用|[:：])|test command\s*(?:is|:|=))\s*(?:(?:bun|npm|pnpm|yarn|cargo) (?:run )?test|go test \.\/\.\.\.|pytest|python -m pytest)$/iu.test(value))
    return "test-command"
}

// Only complete, unambiguous statements can become standing response preferences.
export function profileKey(content: string) {
  const value = content.trim().replace(/[。.!！]+$/u, "").trim()
    .replace(/^(?:(?:本项目|本仓库|当前项目|仅本会话|所有项目|全局|以后|今后|从现在起|请|始终|默认|统一|都|我的偏好是|我喜欢|我希望你|我偏好)[，,：:\s]*)+/u, "")
    .replace(/^(?:(?:please|always|from now on|i prefer|in this project)[, ]+)+/i, "")
  if (/^(?:用|使用|改用)\s*(?:简体中文|繁体中文|中文|英文|英语|日语|日文)\s*(?:回复|回答|交流)$/u.test(value) ||
    /^(?:reply|respond|answer) in (?:english|(?:simplified |traditional )?chinese|japanese)$/i.test(value))
    return "reply-language"
  if (/^(?:(?:回复|回答|答复)(?:要|保持|尽量|请)?(?:简洁|简短|精简|详细|详尽)(?:一点|一些|点)?|(?:简洁|简短|精简|详细|详尽)(?:地|的)?(?:回答|回复|答复))$/u.test(value) ||
    /^(?:(?:concise|brief|detailed) (?:answers|replies|responses)|(?:be|keep replies) (?:concise|brief|detailed))$/i.test(value))
    return "reply-detail"
  if (/^(?:回复|回答|答复)?(?:时)?先(?:给|说|讲)?(?:结论|结果|分析|原因)(?:[，,]?再(?:给|说|讲)?(?:分析|原因|结论|细节|解释|过程))?$/u.test(value))
    return "reply-structure"
}

/** 从内容自动派生稳定事实键（同义改写时尽量收敛） */
export function deriveFactKey(content: string, explicit?: string) {
  const fromExplicit = normalizeFactKey(explicit)
  if (fromExplicit) return fromExplicit

  const text = content.trim()
  if (!text) return undefined

  // Bind a preference to its subject, not the selected value. Restrict this
  // to single, unambiguous statements so package-specific exceptions coexist.
  const convention = conventionKey(text)
  if (convention) return convention
  const profile = profileKey(text)
  if (profile) return profile

  const patterns = [
    /(?:使用|改用|切换到|采用|默认)\s*([A-Za-z0-9._+-]+)/i,
    /(?:prefer|use|switch to|default to)\s+([A-Za-z0-9._+-]+)/i,
    /(?:偏好|习惯|喜欢)\s*(.+)$/i,
  ]
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match?.[0]) {
      const key = normalizeFactKey(match[0])
      if (key) return key
    }
  }
  return normalizeFactKey(text.slice(0, 80))
}

export type MemoryOperation = "add" | "update" | "archive" | "confirm"

export function resolveMemoryOperation(input?: string): MemoryOperation {
  if (input === "update" || input === "archive" || input === "confirm" || input === "add") return input
  return "add"
}
