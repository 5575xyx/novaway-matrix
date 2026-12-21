import { createHash } from "node:crypto"
import { continuesTaskScope, criterionChanges, refinesTaskScope } from "../workflow/guard"

export type Criterion = { id: string; text: string }

// Only planning references follow unchanged requirements across revisions.
// Verification still requires current IDs and new observations.
export function checklistLinks(before: readonly Criterion[], after: readonly Criterion[]) {
  const unique = (items: readonly Criterion[]) => {
    const ids = new Map<string, string | undefined>()
    for (const item of items) ids.set(item.text, ids.has(item.text) ? undefined : item.id)
    return ids
  }
  const old = unique(before)
  const current = unique(after)
  const links = new Map<string, string>()
  for (const [text, id] of old) {
    const next = current.get(text)
    if (id && next) links.set(id, next)
  }
  return links
}

// Recognition of an evidence obligation never grants permission to execute.
export function requestedTests(text: string) {
  const requests = new Map<string, { runner: string; args: string | undefined; directory?: string }>()
  // Keep quoted command arguments intact, including punctuation and words like "and".
  const quoted = /`[^`\n]*`|"[^"\n]*"|(?<!\w)'[^'\n]*'/g
  const masked = text.replace(quoted, (code) => " ".repeat(code.length))
  const separators = /[。；;，,、\n]|以及|然后|并且|并|和|\b(?:and then|and|then)\b/giu
  let start = 0
  let coordinated = false
  let inherited: string | undefined
  for (const split of (masked + "\n").matchAll(separators)) {
    const raw = text.slice(start, split.index).trim()
    start = split.index + split[0].length
    const clause = coordinated ? "运行 " + raw : raw
    const previous = inherited
    inherited = undefined
    coordinated = false
    if (/(?:无需|不必|不要|禁止|不用|不需要|不能|未执行|未运行|\b(?:not|never|without|skip|don't)\b)/iu.test(raw.replace(quoted, ""))) continue
    const match = /(?:执行|运行|\brun\s+|\bexecute\s+)\s*(?:(?:测试)?命令\s*[:：]?\s*|(?:the )?command\s*:?\s+)?(`?)((?:(?:bun|npm|pnpm|yarn|cargo|go|dotnet|node)\s+(?:run\s+)?(?:--)?test(?::[\w-]+)*|(?:python\d*\s+-m\s+)?pytest|vitest|jest))\b/iu.exec(clause)
    if (!match) continue
    coordinated = !/[。；;\n]/.test(split[0])
    const runner = match[2].toLowerCase().replace(/\s+/g, " ")
    // Only bind explicit paths. "In CI" and "在本地运行" are not directories.
    const prefix = clause.slice(0, match.index)
    const tail = clause.slice(match.index + match[0].length)
    const before = /(?:在|进入|\bin\s+)\s*(?:`([^`]+)`|([\w.@:\\/-]*[\\/][\w.@:\\/-]*))\s*(?:目录下?|下|中|里)?\s*$/iu.exec(prefix)
    const after = /\s+in\s+(?:`([^`]+)`|([\w.@:\\/-]*[\\/][\w.@:\\/-]*))[.!]?$/iu.exec(tail)
    const directory = after?.[1] ?? after?.[2]?.replace(/([^./])\.$/, "$1") ?? before?.[1] ?? before?.[2] ?? previous
    if (coordinated) inherited = directory
    const rest = after ? tail.slice(0, after.index) : tail
    const args = match[1] && rest.includes("`") ? rest.split("`")[0].trim()
      : /^(?:[.\s!]*$|\s*(?:并|然后|之后|且|后请|并且|以便)|\s+(?:and|then|to verify)\b)/iu.test(rest) ? ""
      : /^\s+(?=-|\S+[./\\])[^;&|<>\r\n]+$/u.test(rest) ? rest.trim().replace(/[.!]$/, "")
      : /^\s+([\w./@-]+\.(?:[cm]?[jt]sx?|py|rs|go))(?=\s|$|[^\x00-\x7f])/u.exec(rest)?.[1]
    requests.set(JSON.stringify([runner, args, directory]), { runner, args, directory })
  }
  return [...requests.values()]
}

export const cliTask = /\b(?:cli|stdin|stdout|stderr|subprocess)\b|命令行(?:工具|入口)|标准输入|标准输出|子进程/i

export function duplicateReview(text: string) {
  if (!text.split(/[。；;，,\n]/u).some((clause) =>
    !/不要|禁止|无需|不(?:用|必|需要|做|要再)?去重|\b(?:without|never|not|skip)\b/iu.test(clause) &&
    /(?:去重|重复.{0,12}(?:首条|第一条|只保留)|\bdedup(?:e|licate|lication|ing)?\b|\bfirst (?:match|entry) wins\b)/iu.test(clause))) return
  return "核对去重规则时，单独构造两条键相同、其他字段不同且都满足处理条件的数据。断言结果数量、保留哪条和顺序。若需筛选，把先不匹配后匹配作为另一用例。逐条推导预期，假设移除去重逻辑，找出具体会失败的断言。只有一个匹配项、仅核对输入不变或仅有测试标题都无法证明去重。"
}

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

const inlineNumber = /(?<=[。！!；;])[ \t]*(?=\d{1,2}(?:[)、]|\.(?!\d)))/u

// A numbered request can put the instruction after the list. Preserve the
// user's numbering or decline the whole match, so later edits stay unambiguous.
function numberedRequest(text: string) {
  if (text.length > 12_000 || !/^1[.)、]/.test(text.trim())) return
  const suffix = /(?:^|[。！!\n])\s*(?:请)?按(?:照)?(?:以上|上述|这)(\d{1,2}|[一二三四五六七八九十])?(?:点|项|条)(?:要求|建议)?(?:来)?(?:继续)?(?:对\s*([a-zA-Z][\w.-]{0,63}(?: [a-zA-Z][\w.-]{0,31})?|本项目|当前项目|该项目)\s*)?(?:进行)?(?:改进|优化|实现|完成|执行|完善)(?:改进|优化)?(?:吧)?[。！!]*$/u.exec(text.trim())
  const body = suffix ? text.trim().slice(0, suffix.index) : text.trim()
  // Chat clients can collapse a pasted list into one line. Only split at
  // sentence boundaries, never inside a version, a decimal or a quoted example.
  if (inlineNumber.test(body) && /[\x60“”「」『』"]/.test(body)) return
  const rows = body.split(/\r?\n/).flatMap((line) => line.split(inlineNumber)).map((line) => line.trim()).filter(Boolean)
  if (rows.length < 2 || rows.length > 32) return
  if (suffix?.[1] && (Number(suffix[1]) || "一二三四五六七八九十".indexOf(suffix[1]) + 1) !== rows.length) return
  const result: string[] = []
  for (const [index, row] of rows.entries()) {
    const match = /^(\d{1,2})[.)、]\s*(?:\[[ xX]\]\s*)?(.+)$/u.exec(row)
    if (!match || Number(match[1]) !== index + 1) return
    const item = match[2].trim()
    if (!item || /[?？]|^(?:>|示例|例如|假设|如果|是否|能否|比如|参考|\x60{3}|~~~|example\b|if\b)/iu.test(item)) return
    if (!suffix && !/^(?:请)?(?:新增|添加|实现|创建|修复|修改|优化|更新|完善|重构|移除|删除|保留|保持|验证|运行|执行|提供|支持|不要|禁止|不得|必须|(?:please )?(?:add|implement|create|fix|update|remove|keep|preserve|run|verify|support|do not)\b)/iu.test(item)) return
    result.push(item)
  }
  return { items: result, target: suffix?.[2] }
}

// A count alone is not enough to identify a project. Resolve references
// against adjacent user requests only, never against assistant summaries.
export function checklistReference(text: string) {
  if (text.length > 240) return
  const restriction = /[，,。；;]\s*(?:但(?:是)?|不过)?\s*(?:请|本轮|这轮|先|暂时)*(?:只读|只分析|只检查|只查看|仅分析|仅检查|不要改|(?:不要|别|禁止|暂不)(?:改动|修改|改|写入|动)(?:任何)?(?:文件|代码|工作区))[。！!]*$/u.exec(text.trim())
  const head = restriction ? text.trim().slice(0, restriction.index) : text.trim()
  const priority = /[，,。；;\s]+(?:请)?优先(?:处理|完成|做|解决|推进)?第\s*([1-9]\d?|[一二三四五六七八九十])\s*[项点条][。！!]*$/u.exec(head)
  const request = priority ? head.slice(0, priority.index) : head
  const match = /^(?:请)?按(?:照)?(?:以上|上述|这)([1-9]\d?|[一二三四五六七八九十])(?:点|项|条)(?:要求|建议)?继续(?:对\s*([a-zA-Z][\w.-]{0,63}(?: [a-zA-Z][\w.-]{0,31})?|本项目|当前项目|该项目)\s*)?(?:进行)?(?:改进|优化|实现|完成|执行|完善)?(?:吧)?[。！!]*$/u.exec(request)
  if (!match) return
  const ordinal = (value: string) => Number(value) || "一二三四五六七八九十".indexOf(value) + 1
  return { count: ordinal(match[1]), target: match[2]?.toLowerCase(), readOnly: !!restriction, focus: priority ? ordinal(priority[1]) : undefined }
}

export function checklistBoundary(turns: readonly string[]) {
  const active: string[] = []
  let boundary = -1
  for (const [index, text] of turns.entries()) {
    const reference = checklistReference(text)
    if (!reference) {
      active.push(text)
      continue
    }
    const target = active.length ? numberedRequest(active[0])?.target?.toLowerCase() : undefined
    const contract = requestContract("reference", active)
    if (reference.count === contract.criteria.length && !contract.unresolved.length &&
      (!reference.target || reference.target === target)) continue
    boundary = index
    active.length = 0
  }
  return boundary
}

// Compare only fully parsed lists. Free-form requests may contain constraints
// outside the extracted criteria, so their original text must match exactly.
export function requestIdentity(text: string) {
  if (!numberedRequest(text)) return text
  return text.split(/\r?\n/).flatMap((line) => line.split(inlineNumber)).map((line) => line.trim()).filter(Boolean).join("\n")
}

export function requestContract(revision: string, turns: readonly string[]) {
  const positions: number[] = []
  const lines: string[] = []
  const pending = new Map<number, string | undefined>()
  for (const text of turns) {
    if (continuesTaskScope(text)) continue
    const changes = criterionChanges(text)
    if (changes) {
      const batch = new Map<number, string | undefined>()
      const conflicts = new Set<number>()
      for (const change of changes) {
        if ("withdraw" in change) {
          pending.delete(change.index)
          continue
        }
        if (batch.has(change.index) && batch.get(change.index) !== change.text) conflicts.add(change.index)
        batch.set(change.index, change.text)
      }
      const corrections = new Set<number>()
      for (const [index, replacement] of batch) {
        if (index >= positions.length || conflicts.has(index)) continue
        // Fix only the reference being corrected, never unrelated pending items.
        const matching = [...pending].filter(([, value]) => value === replacement)
        if (pending.has(index)) corrections.add(index)
        else if (replacement && matching.length === 1) corrections.add(matching[0][0])
        lines[positions[index]] = replacement ?? ""
      }
      for (const index of corrections) pending.delete(index)
      for (const [index, replacement] of batch) {
        if (index >= positions.length || conflicts.has(index)) pending.set(index, conflicts.has(index) ? undefined : replacement)
      }
      for (let i = positions.length - 1; i >= 0; i--) {
        if (!lines[positions[i]]) positions.splice(i, 1)
      }
      continue
    }
    const numbered = numberedRequest(text)
    if (numbered?.target) lines.push("目标项目：" + numbered.target)
    const direct = numbered?.items ?? directRequirements(text, positions.length > 0)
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
  const activeText = lines.join("\n")
  return { criteria, unresolved: [...pending.keys()].map((index) => index + 1), screenshot: screenshotReview(activeText), activeText }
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
