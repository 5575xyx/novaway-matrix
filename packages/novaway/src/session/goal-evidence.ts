const limit = 48_000
const gap = "\n[中间内容已截断]\n"
const omitted = "[较早的工具记录已省略]\n"

function excerpt(text: string, size: number) {
  if (text.length <= size) return text
  const head = Math.floor((size - gap.length) / 2)
  return text.slice(0, head) + gap + text.slice(text.length - (size - gap.length - head))
}

/** Keep the request and latest summary visible even when one tool floods the evidence window. */
export function goalEvidence(input: {
  request: string
  summary: string
  tools: readonly { tool: string; status: string; output?: string }[]
}) {
  const request = "用户请求: " + input.request
  const summary = "助手本轮总结: " + input.summary
  const tools = input.tools.map((item) => ({
    label: `工具 ${item.tool}: 状态 ${item.status}`,
    output: item.output ? "; 输出: " + item.output : "",
  }))
  const total = tools.reduce((n, item) => n + item.label.length + item.output.length + 1, request.length + summary.length + 1)
  if (total <= limit) return [request, summary, ...tools.map((item) => item.label + item.output)].join("\n")
  const header = excerpt(request, 20_000) + "\n" + excerpt(summary, 8_000)
  const lines: string[] = []
  let remaining = limit - header.length - 1
  for (let i = tools.length - 1; i >= 0; i--) {
    const label = tools[i].label
    const output = tools[i].output
    const available = remaining - (i ? omitted.length : 0)
    if (label.length + output.length > available) {
      if (available >= label.length + gap.length + 32) {
        lines.push(label + excerpt(output, available - label.length))
        if (!i) break
      }
      lines.push(omitted.trimEnd())
      break
    }
    lines.push(label + output)
    remaining -= label.length + output.length + 1
  }
  return [header, ...lines.reverse()].join("\n")
}
