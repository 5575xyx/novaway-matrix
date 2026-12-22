const actions = {
  office_document_create: ["新建", "Create"],
  office_document_edit: ["编辑", "Edit"],
  office_pptx_edit: ["编辑", "Edit"],
  office_document_read: ["读取", "Read"],
  office_pptx_read: ["读取", "Read"],
  office_document_export: ["导出", "Export"],
}

export function officeActivity(tool: string, input: Record<string, unknown> = {}, locale: string) {
  if (!Object.hasOwn(actions, tool)) return
  const zh = locale.startsWith("zh")
  const action = actions[tool as keyof typeof actions][zh ? 0 : 1]
  const path = typeof input.filePath === "string" ? input.filePath : ""
  const name = path.split(/[\\/]/).pop()
  const file = name && !/[?\r\n\u202a-\u202e\u2066-\u2069]/.test(name) ? name : zh ? "文档" : "document"
  const target = typeof input.target === "string" && /^(pdf|png|docx|xlsx|pptx)$/i.test(input.target)
    ? " → " + input.target.toUpperCase()
    : ""
  const title = action + " " + file + (tool === "office_document_export" ? target : "")
  const count = (value: unknown) => Array.isArray(value) ? value.length : 0
  const units = [
    [count(input.sections), "个章节", "sections"],
    [count(input.sheets), "张工作表", "sheets"],
    [count(input.slides), "页", "slides"],
  ] as const
  const edits = tool === "office_pptx_edit"
    ? ["texts", "shapes", "images", "slides", "structure"].reduce((sum, key) => sum + count(input[key]), 0)
    : count(input.ops)
  const unit = tool === "office_document_create" ? units.find(([n]) => n) : undefined
  const detail = unit ? unit[0] + " " + unit[zh ? 1 : 2] : edits ? edits + (zh ? " 项修改" : " edits") : ""
  return { title, detail }
}

// Only show authored content on expansion. Never stringify passwords, binary data or the entire input.
export function officePreview(tool: string, input: Record<string, unknown> = {}, locale: string) {
  if (tool !== "office_document_create") return ""
  const items = input.sections ?? input.slides ?? input.sheets
  if (!Array.isArray(items)) return ""
  const zh = locale.startsWith("zh")
  const lines = items.slice(0, 8).map((item, index) => {
    if (!item || typeof item !== "object") return ""
    const heading = [item.heading, item.title, item.name].find((v) => typeof v === "string") ?? ""
    const body = typeof item.text === "string" ? item.text
      : Array.isArray(item.lines) ? item.lines.slice(0, 3).filter((v: unknown) => typeof v === "string").join(" · ")
      : Array.isArray(item.rows) ? item.rows.length + (zh ? " 行" : " rows")
      : Array.isArray(item.table) ? item.table.length + (zh ? " 行表格" : " table rows")
      : item.chart ? (zh ? "图表" : "Chart") : ""
    const text = [heading, body].filter(Boolean).join("\n")
    return text ? (index + 1) + ". " + text.slice(0, 300) + (text.length > 300 ? "…" : "") : ""
  }).filter(Boolean)
  if (!lines.length) return ""
  if (items.length > 8) lines.push("…")
  return [zh ? "拟写内容节选" : "Draft excerpt", ...lines].join("\n\n")
}
