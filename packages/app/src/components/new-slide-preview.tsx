import { createMemo, createSignal, Index, Show } from "solid-js"
import { slideOutline, splitSlide } from "@novaway/core/office/slide-outline"
import { slideFrames, slideLayouts, type SlideLayout } from "@novaway/core/office/slide-layout"

export function NewSlidePreview(props: {
  title: string
  body: string
  update: (value: string) => void
  input: HTMLTextAreaElement
  layout: SlideLayout
  setLayout: (layout: SlideLayout) => void
}) {
  const slides = createMemo(() => slideOutline(props.title || "未命名演示文稿", props.body))
  const pages = createMemo(() => slides().map((slide) => splitSlide(slide.lines)))
  const [selected, select] = createSignal(0)
  const current = () => Math.min(selected(), slides().length - 1)
  const frames = createMemo(() => {
    const slide = slides()[current()]!
    return slideFrames(slide.title, slide.lines, props.layout)
  })
  const [undo, setUndo] = createSignal<{ before: string; after: string }>()
  const edit = (index: number, action: "add" | "copy" | "delete" | "up" | "down" | "split") => {
    const parts = slides().map((slide) => slide.source)
    if (action === "split") {
      const title = slides()[index]!.title
      const chunks = pages()[index]!.map((page, i) =>
        ["# " + title + (i ? "（续 " + i + "）" : ""), ...page.map((line) => "- " + line)].join("\n"),
      )
      parts.splice(index, 1, ...chunks)
    }
    const target = action === "up" ? index - 1 : action === "down" || action === "copy" ? index + 1 : index
    if (action === "add") parts.push("# 新幻灯片\n")
    if (action === "copy") parts.splice(target, 0, parts[index]!)
    if (action === "delete") parts.splice(index, 1)
    if (action === "up" || action === "down") parts.splice(target, 0, ...parts.splice(index, 1))
    const after = parts.join("\n")
    setUndo({ before: props.body, after })
    props.update(after)
    select(Math.min(target, parts.length - 1))
    if (action === "delete") return
    const start = parts.slice(0, target).reduce((sum, part) => sum + part.length + 1, 0)
    const end = start + parts[target]!.split("\n")[0]!.length
    props.input.focus()
    props.input.setSelectionRange(Math.min(start + 2, end), end)
  }

  return (
    <div data-component="new-slide-preview" class="mt-2 text-12-regular text-foreground">
      <div class="mb-2 flex flex-wrap items-center gap-3">
        <div class="min-w-36 flex-1">
          <div class="mb-1 text-13-medium">整套版式</div>
          <Index each={Object.keys(slideLayouts) as SlideLayout[]}>
            {(id) => (
              <button
                type="button"
                aria-pressed={props.layout === id()}
                onClick={() => props.setLayout(id())}
                class="mr-1 mb-1 rounded-md border border-border px-2 py-1 hover:bg-hover aria-pressed:border-interactive-focus aria-pressed:bg-hover"
              >
                {slideLayouts[id()]}
              </button>
            )}
          </Index>
          <div class="text-foreground-subtle">
            {props.layout === "compare"
              ? "正文前半放左栏，后半放右栏。单行正文通栏显示。"
              : props.layout === "brief"
                ? "左侧突出结论，右侧列出依据。"
                : "上方标题，下方通栏展示正文。"}
          </div>
          <div class="mt-1 flex items-center gap-2">
            <button
              type="button"
              disabled={!current()}
              class="disabled:opacity-40"
              onClick={() => select(current() - 1)}
            >
              上一页
            </button>
            <span>
              {current() + 1} / {slides().length}
            </span>
            <button
              type="button"
              disabled={current() >= slides().length - 1}
              class="disabled:opacity-40"
              onClick={() => select(current() + 1)}
            >
              下一页
            </button>
          </div>
          <Show when={frames().some((frame) => frame.overflow)}>
            <div role="status" class="mt-1 text-foreground">
              本页文字可能超出文本框，建议拆页或缩短标题。
            </div>
          </Show>
        </div>
        <div
          data-component="slide-thumbnail"
          aria-label={"第 " + (current() + 1) + " 页预览"}
          class="relative aspect-video w-64 max-w-full overflow-hidden rounded-md border border-border bg-white"
          style={{ "container-type": "inline-size" }}
        >
          <Index each={frames()}>
            {(frame) => (
              <div
                class="absolute overflow-hidden whitespace-pre-wrap break-words"
                style={{
                  left: frame().x / 9.6 + "%",
                  top: frame().y / 5.4 + "%",
                  width: frame().w / 9.6 + "%",
                  height: frame().h / 5.4 + "%",
                  "font-size": frame().size / 9.6 + "cqw",
                  "font-weight": frame().bold ? 700 : 400,
                  "line-height": 1.3,
                  color: "#" + frame().color,
                }}
              >
                {frame().texts.join("\n")}
              </div>
            )}
          </Index>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <span class="mr-auto">共 {slides().length} 页 · 每行开头输入「# 标题」另起一页</span>
        <Show when={undo()?.after === props.body}>
          <button
            type="button"
            class="rounded px-2 py-1 hover:bg-hover"
            onClick={() => {
              props.update(undo()!.before)
              setUndo(undefined)
            }}
          >
            撤销调整
          </button>
        </Show>
        <button
          type="button"
          class="rounded border border-border px-2 py-1 hover:bg-hover"
          onClick={() => edit(slides().length, "add")}
        >
          添加幻灯片
        </button>
      </div>
      <ol class="mt-1 max-h-44 overflow-auto rounded-lg border border-border bg-surface">
        <Index each={slides()}>
          {(slide, index) => (
            <li class="flex items-center gap-1 border-b border-border px-2 py-1 last:border-0">
              <span class="w-6 text-center text-foreground-subtle">{index + 1}</span>
              <div class="min-w-0 flex-1">
                <button
                  type="button"
                  class="block w-full truncate text-left text-13-medium hover:underline"
                  title={slide().title}
                  aria-current={current() === index ? "page" : undefined}
                  onClick={() => select(index)}
                >
                  {slide().title}
                </button>
                <div class="truncate text-foreground-subtle">{slide().lines.join(" · ") || "仅标题"}</div>
                <Show when={pages()[index]?.length > 1}>
                  <button type="button" class="underline" onClick={() => edit(index, "split")}>
                    内容较多，拆为 {pages()[index]!.length} 页
                  </button>
                </Show>
              </div>
              <Index each={["up", "down", "copy", "delete"] as const}>
                {(action, i) => (
                  <button
                    type="button"
                    class="rounded px-1.5 py-1 hover:bg-hover disabled:opacity-30"
                    aria-label={["上移", "下移", "复制", "删除"][i] + "第 " + (index + 1) + " 页"}
                    disabled={
                      (i === 0 && index === 0) ||
                      (i === 1 && index === slides().length - 1) ||
                      (i === 3 && slides().length === 1)
                    }
                    onClick={() => edit(index, action())}
                  >
                    {["上移", "下移", "复制", "删除"][i]}
                  </button>
                )}
              </Index>
            </li>
          )}
        </Index>
      </ol>
    </div>
  )
}
