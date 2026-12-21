import { createMemo, For, Show } from "solid-js"
import { parse } from "partial-json"

const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {}
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const text = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).slice(0, 1500) : "")
export function officeDraft(value: unknown) {
  const input = record(value)
  const sections = list(input.sections)
  const sheets = list(input.sheets)
  const slides = list(input.slides)
  const parts = slides.length ? slides : sheets.length ? sheets : sections
  const item = record(parts.at(-1))
  const chart = record(item.chart)
  const series = list(chart.series).slice(0, 5).map(record)
  const rows = list(item.rows ?? item.table)
  const grid = rows.length
    ? [rows[0], ...rows.slice(1).slice(-7)]
    : series.length
      ? [
          ["类别", ...series.map((s) => s.name)],
          ...list(chart.categories)
            .slice(-7)
            .map((label, i, labels) => [
              label,
              ...series.map((s) => list(s.values)[list(chart.categories).length - labels.length + i]),
            ]),
        ]
      : []
  return {
    title: text(input.title) || text(input.filePath),
    position: parts.length ? (slides.length ? "幻灯片 " : sheets.length ? "工作表 " : "章节 ") + parts.length : "",
    heading: text(item.heading ?? item.title ?? item.name),
    lines: [text(item.text), ...list(item.lines).slice(-6).map(text)].filter(Boolean),
    rows: grid.map((row) =>
      list(row)
        .slice(0, 8)
        .map((cell) => text(cell) || text(record(cell).formula)),
    ),
  }
}

export type OfficeActivity = { id: string; status: string; raw?: string; input?: unknown }
export function OfficeDraft(props: { activity: OfficeActivity }) {
  const preview = createMemo(() => {
    if (!props.activity.raw) return officeDraft(props.activity.input)
    try {
      return officeDraft(parse(props.activity.raw))
    } catch {
      return officeDraft({})
    }
  })
  return (
    <div class="max-h-[45%] shrink-0 overflow-auto border-b border-border bg-surface p-4">
      <div role="status" class="flex items-center gap-2 text-ui-xs text-foreground-subtle">
        <span class="size-2 rounded-full bg-blue-500 motion-safe:animate-pulse" />
        {props.activity.status} · 未保存 {preview().position}
      </div>
      <div class="mt-3 break-words text-ui-base font-semibold">{preview().title}</div>
      <Show when={preview().heading}>
        <div class="mt-2 font-medium">{preview().heading}</div>
      </Show>
      <For each={preview().lines}>
        {(line) => <p class="mt-1 whitespace-pre-wrap break-words text-ui-sm">{line}</p>}
      </For>
      <Show when={preview().rows.length}>
        <table class="mt-2 w-full text-left text-ui-sm">
          <tbody>
            <For each={preview().rows}>
              {(row, i) => (
                <tr classList={{ "bg-hover font-medium": i() === 0 }}>
                  <For each={row}>
                    {(cell) => (
                      <td class="max-w-48 truncate border border-border p-1.5" title={cell}>
                        {cell}
                      </td>
                    )}
                  </For>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </Show>
    </div>
  )
}
