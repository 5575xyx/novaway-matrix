import { createEffect, createMemo, createSelector, createSignal, For, onCleanup, Show, type Accessor } from "solid-js"
import { Button } from "@novaway/ui/button"
import type { AssistantMessage, Part as PartType, UserMessage } from "@novaway/sdk/v2"
import { useSync } from "@/context/sync"

const PREVIEW_CHARS = 220
const PREVIEW_PARAGRAPHS = 2
// Track visibility for a strip of marks at a time. Per-mark display locking
// makes Chromium check every turn on each frame of the main chat scroll.
const BARS_PER_GROUP = 32
const emptyParts: PartType[] = []
const emptyAssistantMessages: AssistantMessage[] = []

function collapseWhitespace(text: string) {
  return text.replace(/\s+/gu, " ").trim()
}

function previewText(texts: string[], fallback: string) {
  const joined = texts.filter(Boolean).join("\n\n").trim()
  if (!joined) return fallback
  const text = joined
    .split(/\n\s*\n/u)
    .map(collapseWhitespace)
    .filter(Boolean)
    .slice(0, PREVIEW_PARAGRAPHS)
    .join("\n")
  return text.length <= PREVIEW_CHARS ? text : `${text.slice(0, PREVIEW_CHARS - 3).trimEnd()}...`
}

// Turn Navigator 的视觉:悬停条区时按与聚焦条的距离衰减宽度/透明度;
// 未悬停时全部保持短条,只有当前激活条稍深,方便定位。
// 伸长封顶 2 倍(24px):条区落在聊天列与状态卡片的空隙里,伸长后不压聊天正文。
function barVisual(distance: number, extended: boolean, isActive: boolean) {
  if (!extended) return { opacity: isActive ? 0.85 : 0.45, scaleX: 1 }
  if (distance === 0) return { opacity: 1, scaleX: 2 }
  if (distance === 1) return { opacity: 0.86, scaleX: 1.6 }
  return { opacity: 0.6, scaleX: 1.3 }
}

export function TurnNavigator(props: {
  sessionID: Accessor<string | undefined>
  userMessages: UserMessage[]
  scrollRoot: Accessor<HTMLDivElement | undefined>
  hasScrollGesture: Accessor<boolean>
  // 条区贴会话区左缘,与右侧悬浮状态卡片互不干扰。
  // 注意:组件必须挂在 session.tsx 的 conv 内容行那一层 —— 时间线内部有 overflow-hidden
  // 祖先(边界在聊天列内容边缘),挂在里面会被裁剪。
  onJumpToMessage: (message: UserMessage, behavior: ScrollBehavior) => void
  /** 统一回滚入口：条区已经按顺序列出本会话全部提问，选中一条即回滚到它发出之前。 */
  onRevert: (message: UserMessage) => void
}) {
  const sync = useSync()
  const getMsgParts = (messageID: string) => sync.data.part[messageID] ?? emptyParts

  const [navigatorWideEnough, setNavigatorWideEnough] = createSignal(false)
  // 只展示真正会在时间线渲染出一行的提问(纯 synthetic 输入没有可跳转的行)。
  const items = createMemo(() => {
    if (!navigatorWideEnough()) return []
    return props.userMessages.filter((message) =>
      getMsgParts(message.id).some((part) => {
        if (part.type === "text") return !part.synthetic && !part.ignored && part.text.trim().length > 0
        return part.type === "file" || part.type === "agent" || part.type === "compaction"
      }),
    )
  })

  const busy = createMemo(() => {
    const id = props.sessionID()
    if (!id) return false
    return (sync.data.session_status[id]?.type ?? "idle") !== "idle"
  })

  createEffect(() => {
    const root = props.scrollRoot()
    if (!root) return
    const update = () => setNavigatorWideEnough(root.clientWidth >= 768)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(root)
    onCleanup(() => observer.disconnect())
  })

  const [activeIndex, setActiveIndex] = createSignal(-1)
  const [hovered, setHovered] = createSignal<number>()
  const [stripHover, setStripHover] = createSignal(false)
  const [hoverTop, setHoverTop] = createSignal(0)
  let nav: HTMLElement | undefined
  const isActive = createSelector(activeIndex)
  const isFocused = createSelector(() => hovered() ?? activeIndex())
  // 鼠标指上条区才伸长,平时保持短条不占视觉。
  const extended = createMemo(() => stripHover() || hovered() !== undefined)

  const itemOrder = createMemo(() => new Map(items().map((message, index) => [message.id, index])))
  const groups = createMemo(() => Array.from({ length: Math.ceil(items().length / BARS_PER_GROUP) }, (_, i) => i * BARS_PER_GROUP))
  // Reuse the index across bars, then release it when the strip collapses.
  const assistantMessagesByParent = createMemo(() => {
    if (!navigatorWideEnough() || !extended()) return
    const id = props.sessionID()
    if (!id) return
    const result = new Map<string, AssistantMessage[]>()
    for (const message of sync.data.message[id] ?? []) {
      if (message.role !== "assistant" || !message.parentID) continue
      const list = result.get(message.parentID) ?? []
      list.push(message)
      result.set(message.parentID, list)
    }
    return result
  })
  const hoveredPreview = createMemo(() => {
    const index = hovered()
    if (index === undefined) return
    const message = items()[index]
    if (!message) return
    const userText = previewText(
      getMsgParts(message.id)
        .filter(
          (part): part is Extract<PartType, { type: "text" }> =>
            part.type === "text" && !part.synthetic && !part.ignored,
        )
        .map((part) => part.text),
      "用户输入",
    )
    const texts = (assistantMessagesByParent()?.get(message.id) ?? emptyAssistantMessages)
      .flatMap((assistant) => getMsgParts(assistant.id))
      .filter((part): part is Extract<PartType, { type: "text" }> => part.type === "text" && !part.synthetic)
      .map((part) => part.text)
    const assistant = texts.some(Boolean)
      ? { kind: "text" as const, text: previewText(texts, "") }
      : busy() && index === items().length - 1
        ? { kind: "running" as const, text: "助手仍在回复中…" }
        : { kind: "empty" as const, text: "暂无回复内容" }
    return { index, message, userText, assistant }
  })
  const hoverBar = (index: number | undefined, element?: HTMLElement) => {
    setHovered(index)
    if (index === undefined || !element) return
    const parent = nav?.getBoundingClientRect()
    const rect = element.getBoundingClientRect()
    if (!parent) return
    setHoverTop(Math.max(52, Math.min(parent.height - 52, rect.top - parent.top + rect.height / 2)))
  }

  const computeActive = () => {
    const root = props.scrollRoot()
    const order = itemOrder()
    if (!root || order.size === 0) {
      setActiveIndex(-1)
      return
    }

    const box = root.getBoundingClientRect()
    const line = box.top + 100
    if (line < box.bottom) {
      const pointX = box.left + box.width / 2
      for (const element of root.ownerDocument.elementsFromPoint(pointX, line)) {
        const row = element.closest<HTMLElement>("[data-message-id]")
        const id = row?.dataset.messageId
        if (id) {
          const index = order.get(id)
          if (index !== undefined) {
            setActiveIndex(index)
            return
          }
        }
      }
    }
    // Preserve the last active turn when the probe lands on a gap or overlay.
  }

  createEffect(() => {
    const root = props.scrollRoot()
    if (!root || !navigatorWideEnough() || !items().length) return
    // Hit testing after Virtua mounts rows forces synchronous layout. The
    // navigator only needs the final reading position, not every wheel tick.
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      if (!props.hasScrollGesture()) return
      clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        computeActive()
      }, 140)
    }
    if (props.hasScrollGesture()) schedule()
    else computeActive()
    root.addEventListener("scroll", schedule, { passive: true })
    onCleanup(() => {
      root.removeEventListener("scroll", schedule)
      clearTimeout(timer)
    })
  })

  let strip: HTMLDivElement | undefined
  createEffect(() => {
    const index = activeIndex()
    if (index < 0 || !strip) return
    const el = strip.querySelector<HTMLElement>(`[data-bar-index="${index}"]`)
    if (!el) return
    const rect = el.getBoundingClientRect()
    const box = strip.getBoundingClientRect()
    if (rect.top < box.top) strip.scrollTop += rect.top - box.top
    else if (rect.bottom > box.bottom) strip.scrollTop += rect.bottom - box.bottom
  })

  return (
    <Show when={navigatorWideEnough() && items().length >= 1}>
      <nav
        ref={(el) => (nav = el)}
        data-component="turn-navigator"
        aria-label="对话问题导航"
        class="pointer-events-none absolute inset-y-0 left-0 z-20 hidden w-12 @min-[768px]:block"
        onPointerLeave={() => {
          setStripHover(false)
          setHovered(undefined)
        }}
      >
        <div
          ref={(el) => {
            strip = el
          }}
          class="pointer-events-auto absolute left-1 top-1/2 max-h-[calc(100%-6rem)] w-6 -translate-y-1/2 overflow-x-hidden overflow-y-auto py-1"
          style={{ "scrollbar-width": "none" }}
          onPointerEnter={() => setStripHover(true)}
          onScroll={() => setHovered(undefined)}
        >
          <div class="relative w-6">
            <For each={groups()}>
              {(start) => {
                const group = createMemo(() => items().slice(start, start + BARS_PER_GROUP))
                return (
                  <div style={{ "content-visibility": "auto", height:String(group().length * 0.625) + "rem" }}>
                    <For each={group()}>
                      {(message, offset) => {
                        const index = () => start + offset()
                        return (
                          <TurnNavigatorBar
                            index={index()}
                            setSize={items().length}
                            isActive={isActive(index())}
                            extended={extended()}
                            isFocused={isFocused}
                            onHover={hoverBar}
                            onJump={() => {
                              setActiveIndex(index())
                              setHovered(undefined)
                              props.onJumpToMessage(
                                message,
                                window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
                              )
                            }}
                          />
                        )
                      }}
                    </For>
                  </div>
                )
              }}
            </For>
          </div>
        </div>
        <Show when={hoveredPreview()}>
          {(preview) => (
            <div
              class="pointer-events-auto absolute left-8 z-50 w-72 -translate-y-1/2 rounded-lg border border-border bg-popover p-2.5 shadow-md"
              style={{ top: `${hoverTop()}px` }}
            >
              <p class="line-clamp-2 whitespace-pre-line text-12-medium leading-5 text-foreground">
                {preview().userText}
              </p>
              <p
                classList={{
                  "mt-1.5 line-clamp-3 whitespace-pre-line text-12-regular leading-5": true,
                  "text-foreground-subtle": preview().assistant.kind === "text",
                  "text-foreground-subtlest": preview().assistant.kind !== "text",
                }}
              >
                {preview().assistant.text}
              </p>
              <div class="mt-2 flex items-center justify-between gap-3 border-t border-border pt-2">
                <span class="min-w-0 truncate text-12-regular text-foreground-subtlest">
                  {`第 ${preview().index + 1} 条 · 撤销这条之后的回复与改动`}
                </span>
                <Button variant="ghost" size="small" onClick={() => props.onRevert(preview().message)}>
                  回滚到这里
                </Button>
              </div>
            </div>
          )}
        </Show>
      </nav>
    </Show>
  )
}

function TurnNavigatorBar(props: {
  index: number
  setSize: number
  isActive: boolean
  extended: boolean
  isFocused: (index: number) => boolean
  onHover: (index: number | undefined, element?: HTMLElement) => void
  onJump: () => void
}) {
  const distance = createMemo(() => {
    const index = props.index
    if (props.isFocused(index)) return 0
    if (props.extended && (props.isFocused(index - 1) || props.isFocused(index + 1))) return 1
    return 2
  })
  const visual = createMemo(() => barVisual(distance(), props.extended, props.isActive))

  return (
      <button
        type="button"
        data-bar-index={props.index}
        aria-label={`跳转到第 ${props.index + 1} 条提问`}
        aria-posinset={props.index + 1}
        aria-setsize={props.setSize}
        aria-current={props.isActive ? "location" : undefined}
        data-bar-active={props.isActive ? "true" : "false"}
        class="flex h-2.5 w-6 cursor-pointer items-center justify-start rounded-sm border-none bg-transparent p-0 outline-none"
        onPointerEnter={(event) => props.onHover(props.index, event.currentTarget)}
        onFocus={(event) => props.onHover(props.index, event.currentTarget)}
        onBlur={() => props.onHover(undefined)}
        onClick={props.onJump}
      >
        <span
          class="block h-0.5 w-3 origin-left rounded-full transition-[opacity,transform,background-color] duration-150 ease-out"
          classList={{
            "bg-surface-interactive-base": distance() === 0,
            "bg-foreground-subtlest": distance() !== 0,
          }}
          style={{ opacity: visual().opacity, transform: `scaleX(${visual().scaleX})` }}
        />
      </button>
  )
}
