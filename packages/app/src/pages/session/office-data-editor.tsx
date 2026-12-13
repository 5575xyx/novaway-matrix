import { createOfficeGrid } from "./office-data-grid"
import { unwrap } from "solid-js/store"
import { createSignal, For, Show, onCleanup } from "solid-js"
import { Icon } from "@novaway/ui/icon"
import { useGlobalSDK } from "@/context/global-sdk"
import { useSDK } from "@/context/sdk"
import type { OfficeArtifact } from "./office-artifact"
import { parseCsvRows, parseOfficeMarkdownTable, spreadsheetColumnName } from "./office-spreadsheet"
import { runSheetTask, type SheetTask } from "./office-sheet-task"

export function OfficeDataEditor(props: {
  artifact: OfficeArtifact
  onClose: () => void
  onSaved?: (path: string) => void
}) {
  const globalSDK = useGlobalSDK()
  const sdk = useSDK()
  const grid = createOfficeGrid(parseOfficeMarkdownTable(props.artifact.body))
  let viewport: HTMLDivElement | undefined
  const [csvInput, setCsvInput] = createSignal("")
  const [message, setMessage] = createSignal("")
  const [messageKind, setMessageKind] = createSignal<"success" | "error">("success")
  const [operation, setOperation] = createSignal<{ kind: SheetTask["kind"]; controller?: AbortController }>()
  onCleanup(() => operation()?.controller?.abort())

  function resetScroll(rows: boolean) {
    if (!viewport) return
    if (rows) viewport.scrollTop = 0
    else viewport.scrollLeft = 0
  }

  function addRow() {
    grid.add()
    setMessage("")
    queueMicrotask(() => viewport?.querySelector<HTMLInputElement>("tbody tr:last-child input")?.focus())
  }

  function notify(kind: "error" | "success", text: string) {
    setMessageKind(kind)
    setMessage(text)
  }

  async function process(kind: SheetTask["kind"]) {
    if (operation()) return
    if (kind !== "import" && !grid.state.rows.length) return notify("error", "表格为空，请先添加数据")
    const directory = sdk.directory
    const client = globalSDK.client
    const revision = grid.state.revision
    const controller = new AbortController()
    const signal = controller.signal
    setOperation({ kind, controller })
    setMessage("")
    try {
      if (kind === "import") {
        const text = csvInput()
        const result =
          text.length < 32_768
            ? { kind: "import" as const, rows: parseCsvRows(text) }
            : await runSheetTask({ kind, text }, signal)
        if (signal.aborted) return
        if (grid.state.revision !== revision || csvInput() !== text) {
          return notify("error", "导入期间数据已修改，已保留当前内容。请确认后重新导入。")
        }
        if (result.kind !== "import" || !result.rows) return notify("error", "CSV 格式错误，请检查引号是否成对")
        if (!result.rows.length) return notify("error", "CSV 为空，请先粘贴数据")
        grid.replace(result.rows)
        viewport?.scrollTo(0, 0)
        notify("success", "CSV 已导入")
        return
      }
      const filename = `${props.artifact.title || "数据分析"}.${kind}`
      const file = await runSheetTask({ kind, rows: unwrap(grid.state.rows) }, signal)
      if (signal.aborted) return
      if (file.kind !== "export") return notify("error", "文件生成失败，请重试")
      if (directory !== sdk.directory || client !== globalSDK.client) {
        return notify("error", "工作区已切换，未提交保存。请返回原工作区重试。")
      }
      // Once submitted, a server write cannot be reliably cancelled.
      setOperation({ kind })
      const result = await client.office.artifact.save({
        directory,
        kind: "data",
        filename,
        mime: kind === "csv" ? "text/csv" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        contentBase64: file.content,
      })
      const path = result.data?.path
      if (!path) return notify("error", "未能确认保存结果，请先检查项目文件夹。")
      if (directory === sdk.directory && client === globalSDK.client) props.onSaved?.(path)
      notify("success", revision === grid.state.revision ? `已保存：${path}` : `已保存：${path}，后续编辑尚未保存`)
    } catch {
      if (signal.aborted) return notify("success", "已取消处理，表格内容已保留")
      if (!operation()?.controller) return notify("error", "未能确认保存结果，请先检查项目文件夹。")
      notify("error", kind === "import" ? "导入失败，已保留原表格，请重试" : "文件生成失败，未提交保存，请重试")
    } finally {
      setOperation(undefined)
    }
  }

  return (
    <div class="flex max-h-[80vh] w-full max-w-4xl flex-col gap-4 p-5">
      <div class="flex items-center justify-between gap-3">
        <div>
          <div class="text-16-medium text-foreground">表格编辑</div>
          <div class="mt-1 text-12-regular text-foreground-subtle">编辑表格后导出 CSV 或 XLSX</div>
        </div>
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="h-8 rounded-[7px] border border-interactive-base/40 bg-surface-interactive-weak px-3 text-12-medium text-interactive-base"
            disabled={!!operation()}
            onClick={() => void process("csv")}
          >
            {operation()?.kind === "csv" ? (operation()?.controller ? "生成中…" : "保存中…") : "保存 CSV"}
          </button>
          <button
            type="button"
            class="h-8 rounded-[7px] border border-interactive-base/40 bg-surface-interactive-weak px-3 text-12-medium text-interactive-base"
            disabled={!!operation()}
            onClick={() => void process("xlsx")}
          >
            {operation()?.kind === "xlsx" ? (operation()?.controller ? "生成中…" : "保存中…") : "保存 XLSX"}
          </button>
          <button
            type="button"
            class="grid size-8 place-items-center rounded-[7px] border border-border text-foreground-subtle"
            onClick={props.onClose}
          >
            <Icon name="close" size="small" />
          </button>
        </div>
      </div>

      <div ref={viewport} class="min-h-0 overflow-auto rounded-[8px] border border-border bg-background">
        <table class="w-full min-w-[640px] border-collapse text-12-regular">
          <thead class="sticky top-0 z-10">
            <tr class="bg-surface">
              <th class="px-2 text-foreground-subtle">#</th>
              <For each={grid.columns.indices()}>
                {(index) => (
                  <th class="border-b border-border px-2 py-2 text-left font-medium text-foreground">
                    {spreadsheetColumnName(index)}
                  </th>
                )}
              </For>
              <th class="w-10 border-b border-border" />
            </tr>
          </thead>
          <tbody>
            <For each={grid.rows.indices()}>
              {(rowIndex) => (
                <tr>
                  <th class="border-b border-border px-2 font-normal text-foreground-subtle">{rowIndex + 1}</th>
                  <For each={grid.columns.indices()}>
                    {(columnIndex) => (
                      <td class="border-b border-border px-1 py-1">
                        <input
                          aria-label={`${spreadsheetColumnName(columnIndex)}${rowIndex + 1}`}
                          value={String(grid.state.rows[rowIndex]?.[columnIndex] ?? "")}
                          onInput={(event) => {
                            grid.edit(rowIndex, columnIndex, event.currentTarget.value)
                            setMessage("")
                          }}
                          class="h-8 w-full min-w-20 rounded-[5px] bg-transparent px-2 text-12-regular text-foreground outline-none focus:bg-surface"
                        />
                      </td>
                    )}
                  </For>
                  <td class="border-b border-border px-1 text-center">
                    <button
                      type="button"
                      class="grid size-7 place-items-center rounded-[6px] text-foreground-subtle hover:text-icon-critical-base"
                      title="删除行"
                      onClick={() => {
                        grid.remove(rowIndex)
                        setMessage("")
                      }}
                    >
                      <Icon name="trash" size="small" />
                    </button>
                  </td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="h-8 rounded-[7px] border border-border px-3 text-12-medium text-foreground-subtle"
          onClick={addRow}
        >
          添加行
        </button>
        <For each={[grid.rows, grid.columns]}>
          {(page) => (
            <Show when={page.start() || page.end() < page.count()}>
              <div class="flex items-center gap-2 text-12-regular text-foreground-subtle">
                <button
                  type="button"
                  class="disabled:opacity-40"
                  disabled={!page.start()}
                  onClick={() => {
                    page.previous()
                    resetScroll(page === grid.rows)
                  }}
                >
                  上一页
                </button>
                <span>
                  {page === grid.rows ? "行" : "列"}{" "}
                  <input
                    type="number"
                    aria-label={page === grid.rows ? "跳转到行所在页" : "跳转到列所在页"}
                    min={1}
                    max={page.count()}
                    value={page.start() + 1}
                    class="w-16 rounded border border-border bg-background px-1"
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return
                      event.preventDefault()
                      event.currentTarget.blur()
                    }}
                    onChange={(event) => {
                      page.jump(event.currentTarget.valueAsNumber)
                      event.currentTarget.value = String(page.start() + 1)
                      resetScroll(page === grid.rows)
                    }}
                  />
                  –{page.end()} / {page.count()}
                </span>
                <button
                  type="button"
                  class="disabled:opacity-40"
                  disabled={page.end() === page.count()}
                  onClick={() => {
                    page.next()
                    resetScroll(page === grid.rows)
                  }}
                >
                  下一页
                </button>
              </div>
            </Show>
          )}
        </For>
        <Show when={operation()?.controller}>
          {(controller) => (
            <button type="button" class="text-12-medium text-interactive-base" onClick={() => controller().abort()}>
              {operation()?.kind === "import" ? "取消导入" : "取消生成"}
            </button>
          )}
        </Show>
        <Show when={message()}>
          <span
            role={messageKind() === "error" ? "alert" : "status"}
            aria-live={messageKind() === "error" ? "assertive" : "polite"}
            class={`text-11-regular ${messageKind() === "error" ? "text-critical-base" : "text-interactive-base"}`}
          >
            {message()}
          </span>
        </Show>
      </div>

      <div class="rounded-[8px] border border-border bg-panel/60 p-3">
        <div class="text-12-medium text-foreground">粘贴 CSV 导入</div>
        <textarea
          value={csvInput()}
          onInput={(event) => setCsvInput(event.currentTarget.value)}
          class="mt-2 min-h-24 w-full resize-y rounded-[7px] border border-border bg-background p-3 text-12-regular leading-relaxed text-foreground outline-none"
          placeholder="列1,列2,列3&#10;值1,值2,值3"
        />
        <button
          type="button"
          class="mt-2 h-8 rounded-[7px] border border-interactive-base/35 bg-surface-interactive-weak px-3 text-12-medium text-interactive-base"
          disabled={!!operation()}
          onClick={() => void process("import")}
        >
          {operation()?.kind === "import" ? "导入中…" : "导入 CSV"}
        </button>
      </div>
    </div>
  )
}
