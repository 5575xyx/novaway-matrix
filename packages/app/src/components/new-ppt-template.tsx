import { createMemo, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { officePptTemplates, officePptTemplateSlidePreview } from "@/pages/session/office-ppt-template-catalog"

const templates = officePptTemplates.flatMap((item) =>
  item.template && item.preview ? [{ ...item, template: item.template, preview: item.preview }] : [],
)
export type NewPptTemplate = (typeof templates)[number]
const roles = ["cover", "overview", "content", "cards", "data", "closing"]

export function NewPptTemplatePicker(props: {
  selected?: NewPptTemplate
  choose: (item: NewPptTemplate) => void
  hasDraft: boolean
}) {
  const [state, set] = createStore({ query: "", page: 0 })
  const matches = createMemo(() =>
    templates.filter((item) =>
      (item.name + " " + item.description).toLowerCase().includes(state.query.trim().toLowerCase()),
    ),
  )
  return (
    <div data-component="ppt-template-picker" class="mt-2 flex flex-col gap-2 text-12-regular text-foreground">
      <div class="flex items-center gap-2">
        <input
          type="search"
          aria-label="搜索 PPT 模板"
          placeholder="搜索模板或用途，如财务、教育、科技"
          class="min-w-0 flex-1 rounded-md border border-border bg-surface px-3 py-2"
          value={state.query}
          onInput={(e) => set("query", e.currentTarget.value)}
        />
        <span>{matches().length} 套</span>
      </div>
      <div class="grid max-h-60 grid-cols-3 gap-2 overflow-y-auto p-1">
        <For
          each={matches()}
          fallback={<span class="col-span-3 py-3 text-center">没有匹配的模板，请更换关键词。</span>}
        >
          {(item) => (
            <button
              type="button"
              aria-pressed={props.selected?.id === item.id}
              title={item.description}
              class="overflow-hidden rounded-lg border border-border bg-surface text-left hover:bg-hover aria-pressed:border-interactive-focus aria-pressed:ring-1 aria-pressed:ring-interactive-focus"
              onClick={() => {
                set("page", 0)
                props.choose(item)
              }}
            >
              <img loading="lazy" src={item.preview} alt="" class="aspect-video w-full object-contain" />
              <span class="block truncate px-2 py-1">{item.name}</span>
            </button>
          )}
        </For>
      </div>
      <Show when={props.selected} keyed>
        {(item) => (
          <div class="flex flex-wrap items-center gap-3 rounded-lg border border-border p-2">
            <img
              class="aspect-video w-64 max-w-full rounded object-contain"
              alt={item.name + " 第 " + (state.page + 1) + " 页预览"}
              src={officePptTemplateSlidePreview(item.id, roles[state.page]!)}
            />
            <div class="min-w-40 flex-1">
              <div class="text-13-medium">{item.name}</div>
              <p class="my-1 text-foreground-subtle">{item.description}</p>
              <div class="flex gap-1">
                <For each={roles}>
                  {(_, i) => (
                    <button
                      type="button"
                      class="size-6 rounded border border-border aria-pressed:bg-hover aria-pressed:border-interactive-focus"
                      aria-label={"预览第 " + (i() + 1) + " 页"}
                      aria-pressed={state.page === i()}
                      onClick={() => set("page", i())}
                    >
                      {i() + 1}
                    </button>
                  )}
                </For>
              </div>
            </div>
          </div>
        )}
      </Show>
      <p>
        创建含 6 页示例内容的可编辑副本，可在右侧替换文字和图片。
        {props.hasDraft && "当前大纲不会写入副本，切回大纲可继续编辑。"}
      </p>
    </div>
  )
}
