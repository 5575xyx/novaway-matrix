import type { PermissionRequest } from "@novaway/sdk/v2/client"

/**
 * 会话权限档位。
 *
 * 与内核的 `permission_mode` **完全同名同义** —— 界面上只有这一套词，
 * 客户端不再维护另一份 "confirm / auto / full" 的映射，避免出现
 * "上面选默认、下面选自主" 这种两套开关打架的局面。
 *
 * - `plan` 计划模式：只读，写操作被拒绝。
 * - `default` 每次确认：按配置规则询问。
 * - `acceptEdits` 自主审批：常规操作自动执行，**危险操作仍然询问**；
 *   设置里的安全分类器（`permission_auto.classifier`）是这一档的辅助判定开关，
 *   不是独立档位 —— 开启后需要询问的操作先由分类器放行明确安全的部分。
 * - `bypassPermissions` 跳过所有确认：权限不再问，但 `question` 之类
 *   "要用户拿主意"的工具仍会停下来等人。
 * - `unattended` 无人值守：权限不问，需要澄清/拍板的问题也交给模型自己决定，
 *   整轮不会因为等不到人而挂住。
 */
export type SessionPermissionMode = "default" | "acceptEdits" | "plan" | "bypassPermissions" | "unattended"

/** 档位的视觉色调：越靠后越"放行"，颜色也越需要让人多看一眼。 */
export type PermissionTone = "neutral" | "interactive" | "info" | "warning" | "critical"

export const PLAN_MODE_ICON = { icon: "lu-lightbulb", iconColor: "light-dark(#ce9100, #ffdc62)" } as const

export const PERMISSION_MODES: Array<{
  value: SessionPermissionMode
  titleKey: string
  descriptionKey: string
  icon: "shield" | "autopilot" | "lu-lightbulb" | "warning" | "brain" | "robot"
  iconColor?: string
  tone: PermissionTone
}> = [
  // 只读单独排在最前：它不是一个"松紧程度"，而是把闸门换成另一种语义 ——
  // 用户想"先只看不动"时会直接找它，混在松紧序列里反而容易被忽略。
  {
    value: "plan",
    titleKey: "permission.mode.plan",
    descriptionKey: "permission.mode.plan.description",
    ...PLAN_MODE_ICON,
    tone: "info",
  },
  {
    value: "default",
    titleKey: "permission.mode.confirm",
    descriptionKey: "permission.mode.confirm.description",
    icon: "shield",
    tone: "neutral",
  },
  {
    value: "acceptEdits",
    titleKey: "permission.mode.auto",
    descriptionKey: "permission.mode.auto.description",
    icon: "autopilot",
    tone: "interactive",
  },
  {
    value: "bypassPermissions",
    titleKey: "permission.mode.full",
    descriptionKey: "permission.mode.full.description",
    icon: "warning",
    tone: "warning",
  },
  // 最底下一档：不只是"不问权限"，连"要不要问人"这件事也不再发生。
  {
    value: "unattended",
    titleKey: "permission.mode.unattended",
    descriptionKey: "permission.mode.unattended.description",
    icon: "robot",
    tone: "critical",
  },
]

/** 客户端要不要替用户应答：`never` 全问，`risky` 只放行常规操作，`always` 全放行。 */
export function autoRespondsUnder(mode: SessionPermissionMode): "never" | "risky" | "always" {
  if (mode === "bypassPermissions" || mode === "unattended") return "always"
  // 计划模式写操作由内核直接拒绝，其余请求仍需人来决定。
  if (mode === "acceptEdits") return "risky"
  return "never"
}

export function autoApprovesRequest(
  mode: SessionPermissionMode,
  request: Pick<PermissionRequest, "permission" | "patterns" | "metadata">,
) {
  const behavior = autoRespondsUnder(mode)
  return behavior === "always" || (behavior === "risky" && !isRiskyPermission(request))
}

export function normalizeMode(value: unknown): SessionPermissionMode | undefined {
  // 内核旧档位 "auto"（安全分类器）已并入自主审批：分类器改由
  // permission_auto.classifier 开关控制，历史会话/配置读到这里时迁移过去。
  if (value === "auto") return "acceptEdits"
  return PERMISSION_MODES.some((item) => item.value === value) ? (value as SessionPermissionMode) : undefined
}

/**
 * 危险命令/操作的特征。
 *
 * 只用于「自主模式」的兜底判断：命中就仍然弹确认，其余自动放行。
 * 宁可多问，也不要把不可逆的删除/权限提升/发布动作静默执行掉。
 */
const DANGEROUS_PATTERNS: RegExp[] = [
  /\brm\s+(-[a-z]*[rf]|--recursive|--force)/i,
  /\bRemove-Item\b.*-(Recurse|Force)/i,
  /\b(rmdir|rd)\s+\/[sq]/i,
  /\bdel\s+\/[sfq]/i,
  /\bsudo\b/i,
  /\b(mkfs|fdisk|dd\s+if=|shutdown|reboot|halt)\b/i,
  /\bgit\s+push\b.*(--force|-f\b|--delete)/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[a-z]*f/i,
  /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh)\b/i,
  /\bchmod\s+(-R\s+)?777\b/i,
  /\b(npm|pnpm|yarn|bun)\s+publish\b/i,
  /\b(drop\s+(table|database)|truncate\s+table)\b/i,
  /\bdocker\s+(system\s+prune|rm\s+-f)/i,
  />\s*\/(dev|proc)\//i,
]

const RISKY_PERMISSIONS = new Set(["external_directory"])

/** 这个权限请求在「自主模式」下是否仍然需要询问。 */
export function isRiskyPermission(permission: Pick<PermissionRequest, "permission" | "patterns" | "metadata">) {
  if (RISKY_PERMISSIONS.has(permission.permission)) return true
  const haystack = [...(permission.patterns ?? []), permission.permission].join("\n")
  return DANGEROUS_PATTERNS.some((pattern) => pattern.test(haystack))
}

/** 旧版目录档位（confirm / auto / full）→ 内核档位。 */
export function legacyModeFrom(value: string | undefined, autoAccept?: boolean): SessionPermissionMode | undefined {
  // 旧档位 "auto" 是「自动接受编辑」；内核后来同名档位（小模型分类器）也已并入
  // 自主审批。两者都迁移到 acceptEdits，分类器行为由 permission_auto 开关决定。
  if (value === "auto") return "acceptEdits"
  const normalized = normalizeMode(value)
  if (normalized) return normalized
  if (value === "full" || autoAccept === true) return "bypassPermissions"
  return undefined
}

/**
 * 档位解析顺序：会话 > 旧版目录设置 > 全局默认。
 *
 * 抽成纯函数是为了让"到底哪一档在生效"可以被测试固定下来 ——
 * 之前界面显示默认、实际却在自动放行，就是这条链条没人校验。
 */
export function resolvePermissionMode(input: {
  session?: string
  legacy?: string
  legacyAutoAccept?: boolean
  config?: string
}): SessionPermissionMode {
  return (
    normalizeMode(input.session) ??
    legacyModeFrom(input.legacy, input.legacyAutoAccept) ??
    normalizeMode(input.config) ??
    "default"
  )
}
