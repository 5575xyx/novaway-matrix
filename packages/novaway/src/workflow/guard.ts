export type TaskAccess = "normal" | "read-only" | "verification"

// Normalize the reference only. Numbers in replacement text are user data.
function normalizeReference(text: string) {
  return text.replace(
    /^((?:请)?(?:把|将|取消|删除|去掉|撤回)?第)\s*([1-9]\d{0,2}|[一二三四五六七八九]|[二三四五六七八九]?十[一二三四五六七八九]?)\s*[项点条]/u,
    (_, prefix: string, value: string) => {
      const digit = (part: string) => part ? "一二三四五六七八九".indexOf(part) + 1 : 0
      const parts = value.split("十")
      const index = Number(value) || (parts.length === 1 ? digit(value) : (digit(parts[0]) || 1) * 10 + digit(parts[1]))
      return prefix + index + "项"
    },
  )
}

/** Only an entire, explicit request may revise a numbered requirement. */
export function criterionChange(text: string) {
  const value = normalizeReference(text.trim())
  if (/[？?\r\n]|(?:吗|么)[。！!]*$/u.test(value)) return
  const replacement = /^(?:请)?(?:把|将)?第\s*([1-9]\d{0,2})\s*项(?:验收标准|验收要求|需求|要求)?\s*(?:改为|改成|换成|更正为)[：:\s]*(.+)$/u.exec(value) ??
    /^(?:please )?(?:replace|change) (?:requirement|criterion) #?([1-9]\d{0,2}) (?:with|to) (.+)$/iu.exec(value)
  if (replacement?.[2].trim()) return { index: Number(replacement[1]) - 1, text: replacement[2].trim() }
  const removal = /^(?:请)?(?:取消|去掉|删除)第\s*([1-9]\d{0,2})\s*项(?:验收标准|验收要求|需求|要求)[。！!]*$/u.exec(value) ??
    /^(?:请)?取消第([1-9]\d{0,2})项[。！!]*$/u.exec(value) ??
    /^(?:please )?(?:remove|drop) (?:requirement|criterion) #?([1-9]\d{0,2})[.!]*$/iu.exec(value)
  if (removal) return { index: Number(removal[1]) - 1, text: undefined }
}

// All references in a single amendment refer to the list as the user saw it.
// Split only before another explicit instruction. Preserve separators in code.
export function criterionChanges(text: string) {
  const value = text.trim()
  if (!value || /[？?]/u.test(value) || /^(?:>|~~~|```)/mu.test(value)) return undefined
  const withdraw = /^(?:请)?撤回第([1-9]\d{0,2})项的?待确认修改[。！!]*$/u.exec(normalizeReference(value)) ??
    /^(?:please )?withdraw pending change to (?:criterion|requirement) #?([1-9]\d{0,2})[.!]*$/iu.exec(value)
  if (withdraw) return [{ index: Number(withdraw[1]) - 1, withdraw: true as const }]
  const clauses = value.split(/(?:\r?\n+|[；;，,。]\s*(?=(?:请)?(?:把|将|取消|删除|去掉)?第\s*[\d一二三四五六七八九十]+\s*[项点条]|(?:please )?(?:replace|change|remove|drop) (?:requirement|criterion)\b))/iu)
    .filter((line) => line.trim())
  if (clauses.length > 1 && clauses.some((line) => (line.match(/[`"“”「」]/g)?.length ?? 0) % 2)) return undefined
  const result = []
  for (const clause of clauses) {
    const change = criterionChange(clause.trim().replace(/[；;]$/u, ""))
    if (!change) return undefined
    result.push(change)
  }
  return result
}

/** Explicit follow-up constraints refine the same task, without granting permissions. */
export function refinesTaskScope(text: string) {
  return continuesTaskScope(text) ||
    !!criterionChanges(text) ||
    /^(?:(?:请)?(?:重新验证|重新验收|再验证一次|重新跑一遍验证)|(?:please\s+)?(?:verify again|rerun verification))[.。!！\s]*$/iu.test(text.trim()) ||
    /^(?:请)?(?:继续(?:优化|完善|做|完成)?[，, ]+(?:但|同时|还要|不要|别|记得)|再把|顺便把|另外还要|还需要把|在此基础上|在原有基础上|沿用之前的要求|补充一点[：:])/u.test(text.trim()) ||
    /^(?:please\s+)?(?:also\s+(?:add|fix|update|include|make|keep|check)|continue[, ]+but|in addition to (?:that|the above)|one more requirement)\b/iu.test(text.trim()) ||
    /^(?:继续[，, ]*)?(?:不能写死|不要写死|补充要求[：:]|新增约束[：:]|另外要求[：:]|do not hardcode\b|additional constraint:)/iu.test(text.trim())
}

export function isInquiry(text: string) {
  const value = text.trim()
  if (/(?:帮我|请你|顺便|并且|并|然后|直接|开始|执行|修复|修改|实现|创建|生成|写入|部署|提交|删除|优化|完善|\b(?:run|fix|change|implement|create|delete|deploy|write|update)\b)/iu.test(value))
    return false
  return /^(?:为什么|如何|怎么|哪些|什么是|是否|目前.{0,30}(?:是否|支持哪些)|请解释|解释一下|what\b|why\b|how\b|which\b)/iu.test(value)
}

const INSPECTION_TOOLS = new Set([
  "read",
  "glob",
  "grep",
  "search",
  "git_status",
  "git_diff",
  "git_log",
  "lsp",
  "webfetch",
  "websearch",
])
const SESSION_TOOLS = new Set(["question", "skill", "todo", "todowrite", "todoedit", "task_status", "team_run_status"])

/** Only direct instructions in the real user message establish a read-only turn. */
export function requestsReadOnly(text: string): boolean {
  const clauses = text
    .replace(/^\s*>[^\r\n]*$/gmu, "")
    .replace(/```[\s\S]*?(?:```|$)|`[^`]*`|“[^”]*”|「[^」]*」|"[^"\r\n]*"/gu, "")
    .split(/[，,。；;.!！\n]/u)
  return clauses.some((clause) => {
    const command = clause.trim().replace(/^(?:但(?:是)?|不过)\s*/u, "").replace(/^(?:请|本轮|这一轮|这轮|暂时|先)+\s*/u, "")
    if (/[?？]|(?:吗|么)$/u.test(command)) return false
    // A requested checklist can itself be the deliverable. Pending entries
    // in that list are not authorization to execute the proposed work.
    if (/^(?:不要|别|暂不|无需)(?:开始)?执行(?:这些)?(?:任务|操作|清单|步骤)?$/u.test(command)) return true
    if (/^(?:please\s+)?(?:do not|don['’]t) execute(?: (?:it|them|the (?:steps|tasks|plan)))?(?: yet)?$/iu.test(command)) return true
    if (/^(?:只|仅)(?:需|需要)?(?:给我|帮我)?(?:列出|列|给出|生成|创建|整理)(?:一份|一个|个)?(?:待办|任务|执行|检查)?清单(?:即可|就好)?$/u.test(command)) return true
    if (/^(?:please\s+)?(?:only|just) (?:create|make|give me|write) (?:a |the )?(?:checklist|to[- ]?do list)$/iu.test(command)) return true
    if (
      /(?:然后|之后|接着|完后|再)(?:直接)?(?:修改|修复|编辑|写入|实现)|\b(?:and|then)\s+(?:fix|edit|modify|implement|write)\b/iu.test(
        command,
      )
    )
      return false
    if (/^(?:只读(?:模式)?$|(?:只|仅)(?:做)?(?:分析|查看|看|检查|审查|给方案|给出方案|制定计划)(?!并|后|再)|先不要改$|不要改$)/u.test(command)) return true
    if (/^(?:only (?:plan|propose)|plan only|do not implement)\b/iu.test(command)) return true
    if (/的(?:问题|原因|功能|模式设计)/u.test(command)) return false
    return (
      /^(?:(?:不要|别|暂不|禁止)(?:修改|编辑|写入|改动|改|写|动)(?:任何(?:的)?|项目|源|工作区)?(?:文件|代码|工作区|仓库)|(?:不要|别)(?:做任何改动|动代码))/u.test(
        command,
      ) ||
      /^(?:please\s+)?(?:read[- ]only(?:\s+(?:review|analysis|inspection))?$|(?:do not|don['’]t)\s+(?:edit|modify|change|write)(?:\s+to)?\s+(?:any\s+)?(?:files|code|the workspace)\b|(?:only|just)\s+(?:analyze|inspect|review)\b)/iu.test(
        command,
      )
    )
  })
}

// A status question is a read-only interlude, not a new task revision.
export function progressInquiry(text: string) {
  if (/^(?:请)?(?:现在|目前|当前)?(?:完成了多少|还剩多少(?:工作|任务)?|进展(?:怎么样|如何|怎样)|(?:任务)?完成了吗|做完了吗)[？?。！!.]*$/u.test(text.trim())) return true
  return /^(?:(?:请)?(?:现在|目前|当前)?(?:的)?(?:任务)?(?:进度(?:怎么样|如何|怎样|到哪了|到哪里了)?|做到哪(?:一?步|里)?了|还剩(?:下)?哪些(?:任务|工作|步骤|没做)|还有哪些(?:没做完|没完成|未完成))|(?:请)?(?:只)?(?:汇报|报告|说|同步)(?:一下|下)?(?:当前|目前|现在)?(?:的)?(?:任务)?进度|(?:what(?:'s| is) (?:the )?(?:current )?(?:status|progress)|status update|how is it going|what remains))[？?。！!.]*$/iu.test(text.trim())
}

/** Bare continuation text does not assign a new task or change its scope. */
export function continuesTaskScope(text: string) {
  if (progressInquiry(text)) return true
  // Reprioritizing existing failures must not renew the repair budget.
  if (/^(?:请)?继续[，, ]+(?:请)?(?:先|优先)(?:处理|排查|修复|解决)(?:上次|刚才|之前|剩余|当前)?(?:失败的测试|未通过的测试|测试失败项|测试失败问题)[。！!]*$/u.test(text.trim()))
    return true
  // Strip only conversational lead-ins and a completion request. An object,
  // new constraint or question following the verb must remain visible.
  const request = text.trim()
    .replace(/^(?:可以|好的?|没问题)[，, ]+/u, "")
    .replace(/^(?:那)?(?:现在)?(?:就)?按(?:照)?(?:这样|这个方案|之前的方案|你的建议|(?:前面|之前|上述)的(?:改进)?建议|你觉得最好的方案(?:和建议)?)(?:来)?/u, "")
    .replace(/^(?:那就|那现在就|请你)/u, "")
  if (/^(?:请)?继续(?:进行)?(?:优化改进|改进优化|优化|改进|完善|执行|完成)?(?:吧|呀|啊)?(?:[，, ]*直到(?:全部)?完成(?:为止)?)?[.。!！…\s]*$/u.test(request))
    return true
  return /^(?:(?:请)?(?:继续(?:做|下去|做下去|完善|优化|完成(?:任务|为止)?)?(?:吧|呀|啊)?|接着(?:做|来|完成)|全部做完再告诉我|继续直到完成|继续把剩下的做完)|(?:please\s+)?(?:continue(?:\s+please)?|go on|keep going|finish the remaining work))[.。!！…\s]*$/iu.test(
    text.trim(),
  )
}

/** Task scope never grants tool access; allowed calls still go through Permission.ask and tool/path checks. */
export function taskAccessDenial(access: TaskAccess, tool: string): string | undefined {
  if (access === "normal") return
  if (INSPECTION_TOOLS.has(tool) || (access === "read-only" && SESSION_TOOLS.has(tool))) return
  if (access === "verification") return `Read-only verification cannot execute ${tool}. Use inspection tools instead.`
  return `This turn is explicitly read-only; ${tool} was not executed. Use inspection tools, or wait for a new user message authorizing changes.`
}
