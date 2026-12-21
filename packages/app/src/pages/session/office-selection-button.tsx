import { For, Show, createEffect, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { showToast } from "@novaway/ui/toast"
import { officeEditorKey, readOfficeSelection } from "./office-editor-session"

const suggestions = {
  docx: [
    ["润色", "润色选中的段落，保留原意、数字和专有名词，给出修改前后对照。"],
    ["精简", "将选中段落压缩到原篇幅的一半，保留结论和关键依据。"],
    ["校对", "逐项列出错别字、语病及前后矛盾，附上修改建议。"],
    ["翻译", "将选中内容译成商务英语，保留段落结构、术语和数字。"],
  ],
  xlsx: [
    ["分析数据", "分析选中数据的趋势和异常，列出对应单元格和计算依据。"],
    ["生成公式", "根据选区给出可直接填入 Excel 的公式，说明目标单元格和填充范围。"],
    ["检查数据", "检查选区中的缺失、重复和异常值，列出位置与修正建议。"],
    ["设计图表", "根据选区推荐图表类型，标明横轴、数据系列和取数范围。"],
  ],
  pptx: [
    ["提炼要点", "将选中内容提炼为一个结论式标题和三条简洁要点。"],
    ["改写标题", "为选中内容写三个简明的演示标题，突出核心结论。"],
    ["撰写讲稿", "根据选中内容撰写一分钟口语化讲稿，保留关键数据。"],
    ["优化排版", "给出选中内容的布局建议，明确视觉层级、对齐方式和需要精简的文字。"],
  ],
}

export function OfficeSelectionButton(props: {
  directory: string
  path: string
  dirty: boolean
  onQuote: (text: string, source?: string, comment?: string) => void
}) {
  let dialog!: HTMLDialogElement
  let input!: HTMLTextAreaElement
  const [state, setState] = createStore({ busy: false, text: "", source: "", comment: "", review: true })
  const key = () => officeEditorKey(props.directory, props.path)
  const filename = () => props.path.split(/[\\/]/).pop() ?? ""
  const cells = () => /\.xlsx$/i.test(props.path) && state.text.includes("\t")
  const actions = () =>
    /\.xlsx$/i.test(props.path) ? suggestions.xlsx : /\.pptx$/i.test(props.path) ? suggestions.pptx : suggestions.docx
  let sequence = 0
  createEffect(() => {
    key()
    onCleanup(() => {
      sequence++
      dialog.close()
      setState("busy", false)
    })
  })

  const open = async () => {
    const request = ++sequence
    const current = key()
    setState("busy", true)
    const selection = await readOfficeSelection(current).catch((error: unknown) => {
      if (request === sequence)
        showToast({ title: "无法读取选区", description: error instanceof Error ? error.message : "请重新选择" })
      return false as const
    })
    if (request !== sequence || current !== key()) return
    setState("busy", false)
    if (selection === false) return
    if (!selection?.text.trim()) {
      showToast({ title: "请先选中正文、含数据的单元格或幻灯片内容" })
      return
    }
    const label = selection.label ?? ""
    const source = label.startsWith(filename() + " · ") ? label.slice(filename().length + 3) : label
    setState({ text: selection.text, source, comment: "", review: true })
    dialog.showModal()
    input.focus()
  }

  const add = () => {
    const comment = [
      state.comment.trim() || (state.review || props.dirty ? "请审阅选区内容，指出可以改进的地方。" : ""),
      props.dirty && "引用来自未保存的编辑内容，请以此快照为准。",
      (state.review || props.dirty) && "请先在对话中给出建议，等我确认后再修改文件。",
    ]
      .filter(Boolean)
      .join("\n")
    dialog.close()
    props.onQuote(state.text, state.source, comment || undefined)
  }

  return (
    <>
      <button
        type="button"
        class="nw-panel-action"
        disabled={state.busy}
        title="选中文本、单元格或幻灯片对象，再引用到对话"
        onMouseDown={(event) => event.preventDefault()}
        onClick={open}
      >
        {state.busy ? "读取中…" : "引用选区"}
      </button>
      <dialog
        ref={dialog}
        aria-label="引用选区"
        data-office-selection-menu
        class="m-auto w-[min(440px,92vw)] max-h-[85vh] overflow-auto rounded-xl border border-border bg-popover p-4 text-ui-sm text-foreground shadow-lg backdrop:bg-black/25"
      >
        <div class="flex items-center justify-between gap-3">
          <strong class="truncate">{filename()}</strong>
          <span class="shrink-0 text-ui-xs text-foreground-subtle">{state.text.length} 字符</span>
        </div>
        <div class="my-1 break-all text-ui-xs text-foreground-subtle">{state.source}</div>
        <div data-office-quote-preview class="mb-3 max-h-36 overflow-auto rounded-md bg-surface text-12-regular">
          <Show
            when={cells() && state.text.length <= 12000}
            fallback={<pre class="whitespace-pre-wrap break-words p-2 font-sans">{state.text}</pre>}
          >
            <table class="w-full border-collapse text-left">
              <tbody>
                <For each={state.text.split(/\r?\n/)}>
                  {(row) => (
                    <tr>
                      <For each={row.split("\t")}>
                        {(value) => <td class="min-w-16 whitespace-pre border border-border px-2 py-1">{value}</td>}
                      </For>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </Show>
        </div>
        <div class="mb-2 flex flex-wrap gap-1.5">
          <For each={actions()}>
            {([label, instruction]) => (
              <button
                type="button"
                class="nw-panel-action"
                onClick={() => {
                  setState("comment", instruction)
                  input.focus()
                }}
              >
                {label}
              </button>
            )}
          </For>
        </div>
        <textarea
          ref={input}
          value={state.comment}
          rows={3}
          aria-label="评论这部分需要怎么修改"
          class="block w-full resize-y rounded-md border border-border bg-background p-2 outline-none focus:border-interactive-base"
          placeholder="输入要求，或选择上方建议后修改"
          onInput={(event) => setState("comment", event.currentTarget.value)}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (!event.isComposing && event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault()
              add()
            }
          }}
        />
        <label class="mt-3 flex items-center gap-2">
          <input
            type="checkbox"
            checked={state.review || props.dirty}
            disabled={props.dirty}
            onChange={(event) => setState("review", event.currentTarget.checked)}
          />
          要求 AI 先给建议，确认后再修改
        </label>
        <Show when={props.dirty}>
          <p class="mt-1 text-ui-xs text-foreground-subtle">选区包含未保存的内容，将引用当前快照。</p>
        </Show>
        <div class="mt-4 flex flex-wrap items-center justify-end gap-2">
          <span class="mr-auto text-ui-xs text-foreground-subtle">添加后由你手动发送</span>
          <button type="button" class="nw-panel-action" onClick={() => dialog.close()}>
            取消
          </button>
          <button
            type="button"
            data-action="office-selection-add-to-task"
            class="cursor-pointer rounded-md px-3 py-1.5 font-medium hover:brightness-110"
            style={{ "background-color": "#1859b8", color: "#fff" }}
            onClick={add}
          >
            添加到对话
          </button>
        </div>
      </dialog>
    </>
  )
}
