import { createHash } from "node:crypto"
import { criterionChange } from "../workflow/guard"

export type Criterion = { id: string; text: string }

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

export function requestContract(revision: string, turns: readonly string[]) {
  const positions: number[] = []
  const lines: string[] = []
  const unresolved: number[] = []
  for (const text of turns) {
    const change = criterionChange(text)
    if (change) {
      if (change.index >= positions.length) {
        unresolved.push(change.index + 1)
        lines.push(text)
        continue
      }
      lines[positions[change.index]] = change.text ?? ""
      if (!change.text) positions.splice(change.index, 1)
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
