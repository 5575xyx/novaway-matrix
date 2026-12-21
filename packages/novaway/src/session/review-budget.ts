import { createHash } from "node:crypto"
import type { MessageV2 } from "./message-v2"
import { reviewCriteria } from "./verify-gate"

// Total budgets reserve the last model response for the report. Ordinary and
// read-only team reviews have different costs and keep their own tool policies.
const tiers = [
  { seconds: 15, rounds: 4, team: 3 },
  { seconds: 30, rounds: 7, team: 4 },
  { seconds: 90, rounds: 13, team: 7 },
  { seconds: 180, rounds: 21, team: 10 },
  { seconds: 480, rounds: 41, team: 16 },
  { seconds: 540, rounds: 49, team: 20 },
]

function scopeLevel(text: string) {
  const [request, contract] = text.split("Acceptance list for this review.", 2)
  const criteria = reviewCriteria(contract?.split("\n")[1] ?? "")
  const scope = [request.split("【交付方自述】")[0], ...criteria.map((item) => item.text)].join("\n")
  const files = new Set(scope.match(/[\w./-]+\.(?:tsx?|jsx?|py|go|rs|sql|html|css|json|md)\b/gi)).size
  const count = Math.max(files, criteria.length, scope.match(/^\s*\d+[.、)]\s*/gm)?.length ?? 0)
  if (/数据迁移|鉴权|支付|权限控制|安全审计|\b(?:migration|auth(?:entication|orization)?|payments?|security)\b/i.test(scope)) return 5
  if (count >= 8 || /重构|跨模块|\b(?:refactor|architecture)\b/i.test(scope)) return 4
  if (count >= 3 || /多文件|端到端|\b(?:integration|e2e)\b/i.test(scope)) return 3
  if (/网页|截图|浏览器|游戏|交互|\b(?:browser|screenshot|html|viewport|playwright)\b/i.test(scope)) return 2
  if (count <= 1 && /文案|错别字|间距|颜色|\b(?:typo|spacing|color|copywriting)\b/i.test(scope)) return 0
  return 1
}

type Round = { info: Pick<MessageV2.WithParts["info"], "role">; parts: readonly MessageV2.Part[] }

export function reviewBudget(input: {
  scope: string
  history: readonly Round[]
  elapsedMs: number
  team: boolean
  maxSteps?: number
  step: number
}) {
  const level = scopeLevel(input.scope)
  const budget = (index: number) => {
    const tier = tiers[Math.min(index, tiers.length - 1)]!
    return { seconds: tier.seconds, rounds: input.team ? tier.team : tier.rounds }
  }
  const initial = budget(level)
  const cap = budget(level + 2)
  const seen = new Set<string>()
  let rounds = initial.rounds
  let seconds = initial.seconds
  let stalled = 0
  let used = 0
  let adjusted = false
  for (const message of input.history) {
    if (message.info.role !== "assistant") continue
    const tools = message.parts.filter((part) => part.type === "tool")
    if (!tools.length) continue
    used++
    const before = seen.size
    for (const part of tools) {
      const state = part.state
      if (state.status !== "completed" || state.metadata?.background || state.metadata?.timedOut ||
        state.metadata?.cancelled || state.metadata?.ok === false ||
        (typeof state.metadata?.exit === "number" && state.metadata.exit !== 0)) continue
      if (!state.output.trim() && !state.attachments?.length) continue
      if (/^(?:sleep|task_status|tool_search|todowrite|todoedit)$/.test(part.tool)) continue
      const evidence = state.output || state.attachments?.[0]?.url || ""
      seen.add(createHash("sha256").update(part.tool).update("\n").update(evidence).digest("hex"))
    }
    stalled = seen.size === before ? stalled + 1 : 0
    if (stalled) continue
    const request = message.parts.flatMap((part) =>
      part.type === "text" && !part.ignored && !part.synthetic
        ? [/^REVIEW_BUDGET: (\d{1,3})s (\d{1,2}) rounds$/m.exec(part.text)] : [],
    ).find((match) => match)
    if (request && Number(request[1]) > 0 && Number(request[2]) > 0) {
      adjusted = true
      seconds = Math.min(cap.seconds, Number(request[1]))
      rounds = Math.min(cap.rounds, Number(request[2]))
      continue
    }
    // Providers that cannot mix text and tool calls still get one opportunity
    // to finish a productive run, not a fresh allowance at every boundary.
    if (!adjusted && used >= rounds - 1 && seen.size >= 2) {
      adjusted = true
      rounds = Math.min(cap.rounds, rounds + Math.ceil(initial.rounds / 3))
      seconds = Math.min(cap.seconds, seconds + Math.ceil(initial.seconds / 3))
    }
  }
  const step = Math.max(input.step, used + 1)
  const limit = Math.min(rounds, input.maxSteps ?? Infinity)
  const remaining = Math.max(0, Math.ceil(seconds - input.elapsedMs / 1000))
  const done = remaining === 0 || step >= limit || stalled >= 3
  return { done, remaining, rounds: Math.max(0, limit - step), seconds, limit, stalled }
}

export function reviewInstruction(plan: ReturnType<typeof reviewBudget>, team: boolean) {
  if (plan.done) return "Verification budget reached. Submit the report now from recorded evidence only. " +
    (team ? "Return only the required JSON. Use unverified for missing evidence." :
      "Report FAIL for failures and PARTIAL for any missing checks.")
  return [
    "Finish as soon as the requested checks are covered. Reuse current evidence and batch independent checks.",
    "Current total: " + plan.seconds + "s, " + plan.limit + " rounds including the report. No-progress rounds: " + plan.stalled + ".",
    "Remaining budget: " + plan.remaining + "s, " + plan.rounds + " tool rounds. Three rounds without new evidence end inspection.",
    "If needed, propose a new TOTAL budget alongside a tool call on a separate text line, e.g. REVIEW_BUDGET: 90s 13 rounds. Adjust for risk and outstanding checks. Extensions require new evidence and are capped. Never put this line in the final report.",
  ].join("\n")
}
