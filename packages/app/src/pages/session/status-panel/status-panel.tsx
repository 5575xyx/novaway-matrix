import { For, Show, createEffect, createMemo, createUniqueId, onCleanup, type JSX } from "solid-js"
import { Icon } from "@novaway/ui/icon"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { useSDK } from "@/context/sdk"
import { StatusSection } from "./status-section"

export type StatusPanelSection = {
  id: string
  title: string
  summary?: JSX.Element
  /** 收起态滚动播报的实时短句（如「1 个后台任务运行中」「正在执行：xxx」）。 */
  ticker?: () => string | undefined
  defaultOpen?: boolean
  bodyHeight?: string
  children: JSX.Element
}

// 状态类信息要么有内容要么整块不出现，不给空面板留占位。
export function shouldMountStatusPanel(sections: readonly { id: string }[]): boolean {
  return sections.length > 0
}

// todo / agents 是「这一轮运行」的进度与参与者：任务停下来它们只是上一轮的残留，
// 空闲期不出现（hasContent 只认活内容）。
// git：有行级变更才算内容——clean 仓库也挂状态卡是
// 修过的 bug；有变更时空闲期必须留着，提交入口在这张卡的 body 里。
// 其余（background / plan-approval / hooks / temp-files）各自按内容出现
// （模型为 null 就不进 sections），列在这里只表达「空闲期也允许出现」。
// 「记忆与进化」已从面板移除（全局能力，不该占会话状态的位置，见 pages/session.tsx）。
// context 卡已退出面板：占用显示在输入框工具条（session-context-usage），
// 明细仍在审查面板的 context 标签里。
const ALWAYS_VISIBLE_SECTIONS = new Set([
  "git",
  "background",
  "temp-files",
  "document-review",
  "plan-approval",
  "hooks",
])

export function visibleStatusSections<T extends { id: string }>(sections: readonly T[], running: boolean): T[] {
  if (running) return [...sections]
  return sections.filter((section) => ALWAYS_VISIBLE_SECTIONS.has(section.id))
}

// 组件函数体只执行一次，挂载判定必须放在响应式 <Show> 里随 sections 变化重算，
// 否则首次渲染时 sections 为空（数据仍在异步加载）会永久停留在 null，整个状态面板再也不出现。
// 运行相关的区块在「从无到有」时自动展开一次(任务触及某块功能时,
// 用户直接看到内容,而不是一行收着的摘要)。只在出现瞬间触发:用户随后手动收起
// 不会被再次顶开;git/context 等常驻区块不自动展开,保持默认折叠。
const AUTO_EXPAND_SECTIONS = new Set(["todo", "hooks", "document-review", "plan-approval", "agents"])

export function SessionStatusPanel(props: { sections: StatusPanelSection[] }): JSX.Element {
  return (
    <Show when={shouldMountStatusPanel(props.sections)}>
      <SessionStatusPanelView sections={props.sections} />
    </Show>
  )
}

function SessionStatusPanelView(props: { sections: StatusPanelSection[] }): JSX.Element {
  const language = useLanguage()
  const layout = useLayout()
  const sdk = useSDK()
  const directory = createMemo(() => sdk.directory)

  const collapsed = () => layout.statusPanel.collapsed(directory())()
  const panelID = createUniqueId()
  const [state, setState] = createStore({ preview: false })
  const visible = () => state.preview || !collapsed()
  let trigger!: HTMLButtonElement
  let root!: HTMLElement
  let timer: number | undefined
  const cancelPreview = () => {
    window.clearTimeout(timer)
    setState("preview", false)
  }
  const close = () => {
    cancelPreview()
    if (!collapsed()) layout.statusPanel.setCollapsed(directory(), true)
  }
  const toggle = () => {
    cancelPreview()
    layout.statusPanel.toggleCollapsed(directory())
  }
  const label = () => language.t(collapsed() ? "statusPanel.expand" : "statusPanel.collapse")
  onCleanup(() => window.clearTimeout(timer))
  createEffect(() => {
    if (!visible()) return
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || root.contains(event.target)) return
      // Menus and dialogs opened by Git controls live in portals.
      if (event.target.closest('[data-component="conv-frame"]')) close()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return
      if (event.target instanceof Element && !root.contains(event.target) && !state.preview) return
      event.preventDefault()
      if (root.contains(document.activeElement)) trigger.focus({ preventScroll: true })
      close()
    }
    document.addEventListener("pointerdown", dismiss, true)
    document.addEventListener("keydown", escape)
    onCleanup(() => {
      document.removeEventListener("pointerdown", dismiss, true)
      document.removeEventListener("keydown", escape)
    })
  })
  const summaries = createMemo(() => props.sections.filter((section) => section.summary !== undefined))

  // 区块「从无到有」时按需自动展开一次(todo/hooks/plan-approval/agents)。
  // todo、hooks 只在任务运行期间出现(visibleStatusSections),所以重新出现
  // 恰好对应新一轮任务触及该功能;已看过的 id 不再触发,手动收起后保持收起。
  const seenSections = new Set<string>()
  createEffect(() => {
    const dir = directory()
    for (const section of props.sections) {
      const key = `${dir}:${section.id}`
      if (seenSections.has(key)) continue
      seenSections.add(key)
      if (AUTO_EXPAND_SECTIONS.has(section.id)) layout.statusPanel.setOpen(dir, section.id, true)
    }
  })

  return (
    <aside
      ref={root}
      data-component="status-panel"
      data-visible={visible()}
      onPointerEnter={(event) => {
        if (event.pointerType !== "mouse" || !collapsed()) return
        timer = window.setTimeout(() => setState("preview", true), 220)
      }}
      onPointerLeave={() => {
        window.clearTimeout(timer)
        if (trigger === document.activeElement || !root.contains(document.activeElement)) cancelPreview()
      }}
      onFocusOut={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) cancelPreview()
      }}
    >
      <button
        type="button"
        ref={trigger}
        data-component="status-panel-expand"
        aria-expanded={visible()}
        aria-controls={panelID}
        aria-label={label()}
        title={label()}
        onClick={toggle}
      >
        <span data-component="status-panel-mini">
          <Icon
            name={props.sections.length === 1 && props.sections[0]?.id === "git" ? "branch" : "status"}
            size="small"
          />
          <Show when={summaries().length > 0}>
            <CapsuleBody sections={summaries()} />
          </Show>
        </span>
        <Show when={summaries().length > 0}>
          <Icon name="chevron-down" size="small" />
        </Show>
      </button>
      <div id={panelID} data-component="status-panel-expanded" inert={!visible()} aria-hidden={!visible()}>
        <div class="status-panel-scroll flex-1 min-h-0 overflow-y-auto flex flex-col gap-1.5">
          {/*
            按 id 而不是按对象做 key：sections 数组每次重建都是新对象，直接 <For each={props.sections}>
            会把所有区块的 DOM 整体重挂 —— 后台任务每 2 秒的心跳、git 每 5 秒的轮询都会让
            正在输入的分支名输入框被销毁（表现为"鼠标还在菜单里，菜单自己关了"）。
            这里只把 id 当 key，区块内容用 memo 按 id 查；对象没变时 memo 不通知，子树保持挂载。
          */}
          <For each={props.sections.map((section) => section.id)}>
            {(id) => {
              const section = createMemo(() => props.sections.find((item) => item.id === id))
              const isOpen = layout.statusPanel.open(directory(), id, section()?.defaultOpen)
              // shrink-0：卡片不能被 flex 压扁。之前总高度超限时每张卡都被压缩，
              // 卡片体被裁掉，看起来"挤在一起、显示不全"。让外层滚动条承担溢出。
              // 无边框半透明卡:圆角悬浮,不带 border。
              return (
                <div class="shrink-0 overflow-hidden rounded-xl bg-background/85">
                  <StatusSection
                    id={id}
                    title={section()?.title ?? ""}
                    summary={section()?.summary}
                    open={isOpen()}
                    onToggle={() => layout.statusPanel.toggleOpen(directory(), id, section()?.defaultOpen)}
                    bodyHeight={section()?.bodyHeight}
                  >
                    {section()?.children}
                  </StatusSection>
                </div>
              )
            }}
          </For>
        </div>
      </div>
    </aside>
  )
}

const CapsuleBody = (props: { sections: StatusPanelSection[] }): JSX.Element => {
  // 收起态优先播报"现在正在干什么"；没有实时短句时退回原来的数字摘要。
  const tickerText = createMemo(() =>
    props.sections
      .map((section) => section.ticker?.())
      .filter((value): value is string => !!value)
      .join(" · "),
  )
  return (
    <>
      <Show
        when={tickerText()}
        fallback={
          <For each={props.sections}>
            {(section) => (
              <span class="min-w-0 truncate text-ui-sm tabular-nums text-foreground-subtle">{section.summary}</span>
            )}
          </For>
        }
      >
        <span data-component="status-panel-ticker" class="w-[min(24vw,9rem)] min-w-0 overflow-hidden">
          <span
            data-component="status-panel-ticker-track"
            style={{ "--ticker-ms": `${Math.max(9, Math.ceil(tickerText().length * 0.4))}s` }}
          >
            <span class="pr-6">{tickerText()}</span>
            <span class="pr-6" aria-hidden="true">
              {tickerText()}
            </span>
          </span>
        </span>
      </Show>
    </>
  )
}
