import type { Part } from "@novaway/sdk/v2"
import { officeActivity } from "@novaway/ui/util/office-activity"

type Operation = { tool: string; state: { input: Record<string, unknown> } }

export function isProcessFailure(part: Part) {
  return part.type === "tool" && part.state.status === "error" && !!part.state.error &&
    !/abort|cancel|interrupt|stop/i.test(part.state.error)
}

// Summarize the intended actions, never infer success from the command or its output.
export function processSummary(tools: readonly Operation[], locale: string) {
  const zh = locale === "zh"
  const scripts: Record<string, string> = {
    typecheck: zh ? "检查类型" : "Check types",
    build: zh ? "构建项目" : "Build project",
    test: zh ? "运行测试" : "Run tests",
    lint: zh ? "检查代码规范" : "Run lint checks",
  }
  const labels = new Set<string>()
  const documents = new Set<string>()
  for (const part of tools) {
    const input = part.state.input
    const office = officeActivity(part.tool, input, locale)
    if (office) {
      labels.add(office.title)
      continue
    }
    const command = typeof input.command === "string" ? input.command.trim() : ""
    const description = typeof input.description === "string" ? input.description.trim() : ""
    const safe =
      description &&
      description !== command &&
      description.length <= 100 &&
      !/[\r\n]|https?:\/\/|(?:password|secret|token|api[_-]?key)\s*[:=]|--\S+/i.test(description)
    const local = safe && (!zh || /[\u3400-\u9fff]/.test(description))
    if (locale !== "en" && !zh) {
      if (safe) labels.add(description)
      continue
    }
    if (part.tool === "bash" || part.tool === "shell") {
      const install = command.match(/^(?:python[0-9.]*\s+-m\s+)?pip[0-9.]*\s+install\s+(?:-q\s+)?([\w.-]+)/i)
      if (install && !install[1].startsWith("-")) {
        labels.add((zh ? "安装 " : "Install ") + install[1])
        continue
      }
      if (/^python[0-9.]*\s/i.test(command)) {
        const formats = command.matchAll(/\.(?:save|to_excel)\(\s*[^)\n]{0,250}\.(pptx|xlsx|docx)["']/gi)
        const found = Array.from(formats, (match) => match[1].toLowerCase())
        if (found.length) {
          for (const ext of found) documents.add(ext === "pptx" ? "PPT" : ext === "xlsx" ? "Excel" : "Word")
          continue
        }
      }
      if (local) {
        labels.add(description)
        continue
      }
      const action = command.match(/^(?:bun|npm|pnpm|yarn)\s+(?:run\s+)?(typecheck|build|test|lint)(?=\s|:|$)/)?.[1]
      if (action) {
        labels.add(scripts[action])
        continue
      }
      if (
        /^(?:python[0-9.]*\s+-m\s+)?pip[0-9.]*\s+(?:list|show|freeze)\b/.test(command) ||
        (/^python[0-9.]*\s/.test(command) && /\b(?:find_spec|import_module)\s*\(/.test(command)) ||
        /^python[0-9.]*\s+-c\s+["']\s*import\s+[\w., ]+\s*["']$/.test(command)
      ) {
        labels.add(zh ? "检查 Python 依赖" : "Check Python dependencies")
        continue
      }
      if (/^git\s+diff\b/.test(command)) {
        labels.add(zh ? "查看代码差异" : "Review changes")
        continue
      }
      if (/^git\s+status\b/.test(command)) {
        labels.add(zh ? "检查工作区状态" : "Check working tree")
        continue
      }
      if (/^(?:rg|grep|git grep)\s/.test(command)) {
        labels.add(zh ? "搜索项目内容" : "Search project")
        continue
      }
      if (safe) labels.add(description)
      continue
    }
    if (safe) {
      labels.add(description)
      continue
    }
    const path = input.filePath ?? input.path ?? input.file
    const name = typeof path === "string" ? path.split(/[\\/]/).pop() : undefined
    if (!name || /[?\r\n]/.test(name)) continue
    if (part.tool === "read") labels.add((zh ? "读取 " : "Read ") + name)
    if (["edit", "write", "multiedit"].includes(part.tool)) labels.add((zh ? "编辑 " : "Edit ") + name)
  }
  if (documents.size) labels.add((zh ? "生成 " : "Generate ") + [...documents].join(zh ? "、" : ", "))
  return [...labels].slice(0, 3).join(" · ")
}

// Count actual calls, not distinct phrases: retries and repeated commands still count.
export function processCount(tools: readonly Operation[], locale: string, edited = 0) {
  const count = tools.length
  if (!count) return
  const commands = tools.every((item) => item.tool === "bash" || item.tool === "shell")
  const files = edited && tools.every((item) => ["edit", "write", "multiedit", "apply_patch"].includes(item.tool))
  if (locale === "zh") {
    if (commands) return count + " 条命令"
    if (files) return edited + " 个文件"
    return count + " 项操作"
  }
  if (locale !== "en") return
  if (files) return edited + (edited === 1 ? " file" : " files")
  if (commands) return count + (count === 1 ? " command" : " commands")
  return count + (count === 1 ? " action" : " actions")
}
