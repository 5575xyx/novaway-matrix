import { createHash } from "node:crypto"
import { continuesTaskScope, criterionChange, refinesTaskScope } from "../workflow/guard"

export type Criterion = { id: string; text: string }

// Only explicit invalid-input requirements create a boundary obligation.
export function rejectsBlank(text: string) {
  return text.split(/[。；;\n]/u).some((clause) =>
    !/(?:(?<!不)允许|接受|无需拒绝|不要拒绝|不抛|不报错|\ballow\b|\baccept\b|do not reject|don't reject).{0,20}(?:空白|blank|whitespace)/iu.test(clause) &&
    /(?:(?:拒绝|禁止|不得为|不能为|不可为|不允许).{0,18}空白(?:值|字符串)?|空白(?:值|字符串)?.{0,32}(?:均抛|抛出|报错|视为无效|必须拒绝)|\b(?:reject|disallow|must not be)\b.{0,28}\b(?:blank|whitespace[- ]only)\b)/iu.test(clause))
}

export const blankReview = "明确要求拒绝空白值时，分别验证空串、纯空格、纯制表符和带首尾空格的有效输入。长度非零不能排除纯空白。若要求保留原值，只在判空时去除空白。验收时在对应项或 PROBE 引用实际判空条件或拒绝纯空白的断言，不能只引用其他错误场景。"

// Examples inside quotes or code blocks are not task instructions.
function* instructionLines(text: string) {
  let fence = ""
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim()
    if (fence) {
      if (value.startsWith(fence)) fence = ""
      continue
    }
    const marker = /^(`{3,}|~{3,})/.exec(value)
    if (marker) {
      fence = marker[1]
      yield marker[1]
      continue
    }
    yield value
  }
}

export type ScreenshotReview = { viewports: string[]; noOverflow: boolean }

export function screenshotReview(text: string): ScreenshotReview | undefined {
  const viewports = new Set<string>()
  let requested = false
  let noOverflow = false
  let listing = false
  for (const line of instructionLines(text)) {
    if (line.startsWith(">")) {
      listing = false
      continue
    }
    const plain = line.replace(/`(\d{3,5}\s*[x×]\s*\d{3,5})`/gi, "$1").replace(/`[^`]*`/g, "")
    const item = listing && /^(?:[-*+]\s+|\d+[.)、]\s*)(?:(?:手机|平板|桌面|mobile|tablet|desktop)端?\s*[:：]?\s*)?(\d{3,5})\s*[x×]\s*(\d{3,5})\s*(?:px)?$/iu.exec(plain)
    if (item) {
      viewports.add(`${Number(item[1])}x${Number(item[2])}`)
      continue
    }
    if (plain) listing = false
    for (const clause of plain.split(/[。！？；;.!?]|[，,](?!\s*(?:and\s+)?\d{3,5}\s*[x×])/iu)) {
      if (/(?:参考截图|截图参考|示例截图|原始截图|根据截图|参考图|reference screenshots?|provided screenshots?|attached screenshots?)/iu.test(clause)) continue
      if (/(?:无需|不用|不必|不要|不需要|禁止|取消|跳过|\b(?:no|not|without|skip|don't)\b).{0,24}(?:截图|screenshots?\b)/iu.test(clause)) continue
      if (!/(?:无需检查|不用检查|忽略|(?<!不)允许|ignore|allow)/iu.test(clause) &&
        /(?:(?:无|不得有?|不能有?|不允许|避免|消除|没有)(?:出现)?(?:横向|水平)(?:溢出|滚动条?)|\b(?:no|without|prevent) horizontal (?:overflow|scroll(?:ing|bars?)?)\b)/iu.test(clause)) {
        noOverflow = true
      }
      const sizes = [...clause.matchAll(/(?<![\d.])(\d{3,5})\s*[x×]\s*(\d{3,5})(?!\d)/giu)]
      const capture = /(?:截图(?:验收|验证|确认|检查)|(?:请|提供|附上|提交|分别|各自)截图(?!功能|按钮|工具|接口)|\b(?:provide|attach|include|take|verify with) (?:an? |the )?screenshots?\b)/iu.test(clause)
      const sized = sizes.length && /(?:截图(?!功能|按钮|工具|接口)|\bscreenshots?\b)/iu.test(clause)
      if (!capture && !sized) continue
      requested = true
      listing = /[:：]\s*$/u.test(clause)
      if (/(?:图标|海报|素材|图片|logo|asset|poster|icon)\s*[:：为]?\s*\d/iu.test(clause)) continue
      for (const size of sizes) viewports.add(`${Number(size[1])}x${Number(size[2])}`)
    }
  }
  return requested ? { viewports: [...viewports], noOverflow } : undefined
}

export function requestCriteria(revision: string, text: string): Criterion[] {
  return requestContract(revision, [text]).criteria
}

// Only bind short, direct requests. Preserve conditions and negations as
// written. Examples, alternatives and quoted instructions stay in context.
function directRequirements(text: string, extending: boolean) {
  const value = text.trim()
  if (value.length > 1200 || /[\r\n?？“”"'‘’«»]|示例|例如|比如|假设|如果|或者|是否|能否|先别|暂不|仅分析|只分析|(?:吗|么)[。！!]*$|\b(?:example|if|or|could|would|instead|unless)\b/iu.test(value)) return []
  if (/\x60/.test(value.replace(/\x60[^,\r\n，。；;\x60]+\x60/g, ""))) return []
  if (extending && refinesTaskScope(value) &&
    /^(?:再把|顺便把|另外还要|还需要把|新增约束[：:]|另外要求[：:]|补充一点[：:]|(?:请)?继续[，, ]+(?:但|同时|还要|不要|别)|(?:please )?also |additional constraint:)/iu.test(value)) {
    return [value]
  }
  const action = /^(?:请你?|麻烦你?)?\s*(?:帮我)?\s*(?:新增|添加|增加|实现|支持|创建|修复|修改|优化|更新|完善|重构|移除|删除|把|将)/u
  if (!action.test(value) && !/^(?:please\s+)?(?:add|implement|create|fix|update|remove|refactor|build)\s/iu.test(value)) return []
  const parts = value.replace(/[。！!]$/, "").split(
    /(?:[，,；;。]\s*(?:并且|并|同时|然后|还要|再|以及)?|并且|同时|然后|(?<!合)并|(?:,\s*|\s+)(?:and|then|and then)\s+)(?=新增|添加|增加|实现|支持|创建|修复|修改|优化|更新|完善|重构|移除|删除|保留|保持|验证|运行|执行|提供|拒绝|禁止|不得|不能|不要|必须|(?:add|implement|create|fix|update|remove|keep|preserve|reject|run|verify|support|do not)\b)/iu,
  ).map((part) => part.trim())
  if (parts.length < 2 || parts.length > 12 || parts.some((part) => /[：:]$/.test(part) ||
    (part.match(/\x60/g)?.length ?? 0) % 2)) return []
  if (parts.slice(0, -1).some((part) => /不要|禁止|不得|不能|无需|不必|不用|\b(?:never|not|without)\b/iu.test(part))) return []
  return [...new Set(parts)]
}

export function requestContract(revision: string, turns: readonly string[]) {
  const positions: number[] = []
  const lines: string[] = []
  const unresolved: number[] = []
  for (const text of turns) {
    if (continuesTaskScope(text)) continue
    const change = criterionChange(text)
    if (change) {
      if (change.index >= positions.length) {
        unresolved.push(change.index + 1)
        continue
      }
      // A corrected reference supersedes the previous ambiguous amendment.
      unresolved.length = 0
      lines[positions[change.index]] = change.text ?? ""
      if (!change.text) positions.splice(change.index, 1)
      continue
    }
    const direct = directRequirements(text, positions.length > 0)
    if (direct.length) {
      for (const item of direct) {
        positions.push(lines.length)
        lines.push(item)
      }
      continue
    }
    let reading = false
    for (const value of instructionLines(text)) {
      if (!value) continue
      if (/^(?:#{1,6}\s*)?(?:\*\*)?(?:验收标准|验收条件|验收要求|交付要求|补充要求|(?:请)?(?:帮我)?(?:完成|实现|交付)以下(?:全部|所有)?(?:需求|功能|任务|要求|改动)|acceptance criteria|definition of done|(?:please )?(?:implement|deliver|complete) the following(?: requirements| features| tasks)?)(?:\*\*)?[:：]?(?:\*\*)?$/iu.test(value)) {
        reading = true
        continue
      }
      const item = reading && /^(?:[-*+]\s+|\d{1,3}[.)、]\s*)(?:\[[ xX]\]\s*)?(.+)$/.exec(value)
      if (item) {
        positions.push(lines.length)
        lines.push(item[1])
        continue
      }
      reading = false
      const inline = /^(?:验收标准|验收条件|验收要求|交付要求|补充要求|acceptance criteria|additional requirement)\s*[:：]\s*(.+)$/iu.exec(value)
      if (inline && !/[?？]$/u.test(value)) {
        positions.push(lines.length)
        lines.push(inline[1])
        continue
      }
      if (!/^(?:\x60{3,}|~{3,})$/.test(value)) lines.push(value)
    }
  }
  const criteria = goalCriteria({ id: revision, title: "request", successCriteria: positions.map((i) => lines[i]) })
  return { criteria, unresolved, screenshot: screenshotReview(lines.join("\n")) }
}

// Bind labels to the goal and the ordered definition, not just its list offsets.
export function goalCriteria(goal: {
  id: string
  title: string
  description?: string | null
  successCriteria?: readonly string[] | null
}): Criterion[] {
  const items = goal.successCriteria?.map((text) => text.trim()).filter(Boolean) ?? []
  if (!items.length) return []
  const version = createHash("sha256")
    .update(JSON.stringify([goal.id, goal.title, goal.description, items]))
    .digest("hex").slice(0, 12)
  return items.map((text, index) => ({ id: `C${index + 1}-${version}`, text }))
}

export function criterionIssues(
  criteria: readonly Criterion[],
  checks: readonly { criterion?: string; quote?: string; command?: string }[],
) {
  if (!criteria.length) return []
  const issues: string[] = []
  const ids = new Set(criteria.map((item) => item.id))
  const seen = new Set<string>()
  const quotes = new Set<string>()
  for (const check of checks) {
    if (!check.criterion) continue
    if (!ids.has(check.criterion)) {
      issues.push("unknown or outdated criterion")
      continue
    }
    const quote = check.quote?.trim().replace(/\s+/g, " ")
    const key = JSON.stringify([check.command, quote])
    if (!quote || quotes.has(key)) continue
    quotes.add(key)
    seen.add(check.criterion)
  }
  for (const item of criteria) {
    if (!seen.has(item.id)) issues.push(`${item.id} needs a distinct observed result`)
  }
  return issues
}
