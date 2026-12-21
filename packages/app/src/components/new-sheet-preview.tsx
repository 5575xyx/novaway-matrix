import { createMemo, createSignal, For, Show } from "solid-js"
import { indexToColumn } from "@novaway/core/office/engine/contract"
import type { sheetImport } from "@novaway/core/office/sheet-import"

export function NewSheetPreview(props: {
  data: ReturnType<typeof sheetImport>
  textColumns: number[]
  setTextColumns: (columns: number[]) => void
}) {
  const [page, setPage] = createSignal(0)
  const start = () => Math.min(page(), Math.max(0, Math.ceil(props.data.width / 16) - 1)) * 16
  const columns = createMemo(() => {
    const result = Array.from({ length: Math.min(16, props.data.width - start()) }, (_, index) => ({
      index: start() + index,
      label: indexToColumn(start() + index),
      count: 0,
      sum: 0,
      correction: 0,
    }))
    for (const row of props.data.rows) {
      for (const col of result) {
        const value = row[col.index]?.value
        if (typeof value !== "number") continue
        col.count++
        const next = col.sum + value
        col.correction += Math.abs(col.sum) >= Math.abs(value) ? col.sum - next + value : value - next + col.sum
        col.sum = next
      }
    }
    return result
  })
  const format = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 15 })
  return (
    <Show
      when={!props.data.problem}
      fallback={
        <p role="alert" class="mt-2 text-12-regular text-critical-base">
          {props.data.problem}
        </p>
      }
    >
      <div class="mt-2 text-12-regular text-foreground-subtle" data-component="new-sheet-preview">
        <div class="mb-1 flex flex-wrap justify-between gap-1">
          <span>
            {props.data.rows.length} 行 × {props.data.width} 列 · 从 A2 写入
          </span>
          <Show when={props.data.width > 16}>
            <button type="button" disabled={!start()} onClick={() => setPage(start() / 16 - 1)}>
              上一组列
            </button>
            <button type="button" disabled={start() + 16 >= props.data.width} onClick={() => setPage(start() / 16 + 1)}>
              下一组列
            </button>
          </Show>
          <span>
            {props.data.delimiter === "\t" ? "制表符分列" : "逗号分列"}
            {props.data.rows.length > 5 ? " · 仅预览前 5 行" : ""}
          </span>
        </div>
        <div class="max-h-52 overflow-auto rounded-lg border border-border">
          <table class="w-full border-collapse text-left tabular-nums">
            <thead class="sticky top-0 bg-surface">
              <tr>
                <th class="px-2 py-1">行</th>
                <For each={columns()}>
                  {(column) => (
                    <th class="whitespace-nowrap px-2 py-1 font-medium">
                      {column.label}
                      <Show when={column.count}>
                        <label class="ml-2 inline-flex items-center gap-1 font-normal">
                          <input
                            type="checkbox"
                            aria-label={column.label + " 列保留文本"}
                            checked={props.textColumns.includes(column.index)}
                            onChange={(event) =>
                              props.setTextColumns(
                                event.currentTarget.checked
                                  ? [...props.textColumns, column.index]
                                  : props.textColumns.filter((i) => i !== column.index),
                              )
                            }
                          />
                          保留文本
                        </label>
                      </Show>
                    </th>
                  )}
                </For>
              </tr>
            </thead>
            <tbody>
              <For each={props.data.rows.slice(0, 5)}>
                {(row, index) => (
                  <tr class="border-t border-border">
                    <th class="px-2 py-1 font-normal">{index() + 2}</th>
                    <For each={columns()}>
                      {(col) => {
                        const cell = row[col.index]
                        const numeric = () => typeof cell?.value === "number" && !props.textColumns.includes(col.index)
                        return (
                          <td
                            title={cell?.text}
                            class="max-w-44 truncate px-2 py-1 text-foreground"
                            classList={{ "text-right": numeric() }}
                          >
                            {numeric() ? cell.value : cell?.text}
                          </td>
                        )
                      }}
                    </For>
                  </tr>
                )}
              </For>
            </tbody>
            <tfoot class="border-t border-border bg-surface">
              <tr>
                <th class="whitespace-nowrap px-2 py-1 font-medium">全列合计</th>
                <For each={columns()}>
                  {(col) => (
                    <td class="whitespace-nowrap px-2 py-1 text-right text-foreground">
                      {col.count && !props.textColumns.includes(col.index)
                        ? format.format(col.sum + col.correction)
                        : "—"}
                    </td>
                  )}
                </For>
              </tr>
            </tfoot>
          </table>
        </div>
        <p class="mt-1">合计仅供核对，不写入表格。编号列可勾选保留文本，粘贴的公式按文本处理。</p>
      </div>
    </Show>
  )
}
