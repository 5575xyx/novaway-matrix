export type TaskAccess = "normal" | "read-only" | "verification"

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
    const command = clause.trim().replace(/^(?:请|本轮|这一轮|这轮|暂时|先)+\s*/u, "")
    if (/[?？]|(?:吗|么)$/u.test(command)) return false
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

/** Bare continuation text does not assign a new task or change its scope. */
export function continuesTaskScope(text: string) {
  return /^(?:(?:请)?(?:继续(?:做|下去|做下去|完善|优化|完成(?:任务|为止)?)?(?:吧|呀|啊)?|接着(?:做|来))|(?:please\s+)?(?:continue(?:\s+please)?|go on|keep going))[.。!！…\s]*$/iu.test(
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
