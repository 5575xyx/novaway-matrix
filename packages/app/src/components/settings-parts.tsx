import { Icon, type IconProps } from "@novaway/ui/icon"
import { TextField } from "@novaway/ui/text-field"
import { createSignal, For, onCleanup, onMount, Show, type Component, type JSX } from "solid-js"

/**
 * 命令等工具资源行使用 tool-category 分类色：同一个条目永远同色，不同条目便于扫读。
 */
const rowAccentPalette = [
  "var(--tool-category-0)",
  "var(--tool-category-1)",
  "var(--tool-category-2)",
  "var(--tool-category-3)",
]

export function rowAccent(seed: string) {
  let hash = 0
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) | 0
  }
  return rowAccentPalette[Math.abs(hash) % rowAccentPalette.length]!
}

/** 把强调色兑进底色，得到图标块 / 头像圈的浅色背景。 */
export function rowAccentTint(color: string, percent = 14) {
  return `color-mix(in srgb, ${color} ${percent}%, var(--background))`
}

// 设置页的行式布局：
// 一个圆角分组卡片里排若干行，行与行之间用 1px 分隔线，左侧是标题 + 说明，
// 右侧是控件（开关 / 输入框 / 按钮）。旧实现是「每项一张竖排小卡片」，
// 开关被放到说明下方，视觉上更像表单而不像设置项，这里统一掉。
export const SettingsPage: Component<{
  title: string | JSX.Element
  icon?: IconProps["name"]
  description?: string | JSX.Element
  sections?: Record<string, string>
  children: JSX.Element
  class?: string
}> = (props) => {
  let page: HTMLDivElement | undefined
  let header: HTMLElement | undefined
  const [current, setCurrent] = createSignal<string>()
  const trackSection = () => {
    const sections = props.sections
    if (!sections || !page || !header || !page.clientHeight) return
    const anchors = Array.from(page.querySelectorAll<HTMLElement>("[data-settings-anchor]")).filter(
      (item) => item.offsetHeight && Object.hasOwn(sections, item.dataset.settingsAnchor ?? ""),
    )
    const bottom = page.scrollTop > 0 && page.scrollHeight - page.clientHeight - page.scrollTop < 2
    const edge = Math.max(page.getBoundingClientRect().top, header.getBoundingClientRect().bottom) + 18
    const visible = bottom ? anchors.at(-1) : anchors.findLast((item) => item.getBoundingClientRect().top <= edge)
    setCurrent((visible ?? anchors[0])?.dataset.settingsAnchor)
  }
  onMount(() => {
    if (!props.sections || !page || !header) return
    const observer = new ResizeObserver(trackSection)
    observer.observe(page)
    observer.observe(header)
    if (header.nextElementSibling) observer.observe(header.nextElementSibling)
    onCleanup(() => observer.disconnect())
  })
  const jump = (key: string) => {
    if (!page || !header) return
    const target = page.querySelector<HTMLElement>(`[data-settings-anchor="${key}"]`)
    if (!target) return
    target.tabIndex = -1
    target.focus({ preventScroll: true })
    const top = page.getBoundingClientRect().top
    const offset = getComputedStyle(header).position === "sticky" ? header.offsetHeight : 0
    page.scrollTop += target.getBoundingClientRect().top - top - offset - 16
  }
  return (
    <div
      ref={page}
      onScroll={trackSection}
      data-wb="settings-page"
      data-setting-icon={props.icon}
      class={`flex h-full flex-col overflow-y-auto no-scrollbar px-4 pb-10 sm:px-8 lg:px-10 ${props.class ?? ""}`}
    >
      <header ref={header} class="sticky top-0 z-10">
        <div class="mx-auto w-full max-w-[1040px]">
          <div data-wb="setting-title">
            <Show when={props.icon}>
              {(icon) => (
                <span aria-hidden="true">
                  <Icon name={icon()} size="normal" />
                </span>
              )}
            </Show>
            <div class="min-w-0">
              <h2 class="text-24-semibold tracking-tight text-foreground">{props.title}</h2>
              <Show when={props.description}>
                <p class="mt-1 text-13-regular text-foreground-subtle">{props.description}</p>
              </Show>
            </div>
            <svg data-wb="constellation" viewBox="0 0 152 56" aria-hidden="true" fill="currentColor">
              <Show
                when={props.icon === "microphone"}
                fallback={
                  <Show
                    when={props.icon === "chart"}
                    fallback={<rect data-wb="setting-wave" width="152" height="56" />}
                  >
                    <path d="M8 44 44 26 74 35 106 12 142 21V52H8Z" opacity=".1" />
                    <path d="M8 44 44 26 74 35 106 12 142 21" stroke="currentColor" stroke-width="2" fill="none" />
                    <circle cx="106" cy="12" r="10" opacity=".18" />
                    <circle cx="106" cy="12" r="4" />
                  </Show>
                }
              >
                <For each={[4, 8, 16, 10, 26, 38, 18, 8, 24, 46, 32, 16, 10, 20, 28, 14, 8, 4]}>
                  {(height, index) => (
                    <rect
                      x={6 + index() * 8}
                      y={28 - height / 2}
                      width="4"
                      height={height}
                      rx="2"
                      opacity={0.3 + height / 70}
                    />
                  )}
                </For>
              </Show>
            </svg>
          </div>
          <Show when={props.sections}>
            {(sections) => (
              <div data-wb="section-links">
                <For each={Object.keys(sections())}>
                  {(key) => (
                    <button
                      type="button"
                      aria-current={current() === key ? "location" : undefined}
                      onClick={() => jump(key)}
                    >
                      {sections()[key]}
                    </button>
                  )}
                </For>
              </div>
            )}
          </Show>
        </div>
      </header>
      <div class="mx-auto flex w-full max-w-[1040px] flex-col gap-6">{props.children}</div>
    </div>
  )
}

/**
 * 行内数字输入：失焦或回车时写入，非法值直接丢弃。
 * `step` 小于 1 时保留小数（比例类配置），否则按整数处理。
 */
export const SettingsNumberField: Component<{
  value: number | undefined
  fallback: number
  onSave: (value: number) => void
  min?: number
  max?: number
  step?: number
  disabled?: boolean
}> = (props) => {
  const step = () => props.step ?? 1
  return (
    <TextField
      type="number"
      min={String(props.min ?? 0)}
      max={props.max === undefined ? undefined : String(props.max)}
      step={String(step())}
      value={String(props.value ?? props.fallback)}
      label=""
      hideLabel
      disabled={props.disabled}
      onBlur={(event: FocusEvent & { currentTarget: HTMLInputElement }) => {
        const parsed = Number(event.currentTarget.value)
        if (!Number.isFinite(parsed)) return
        const next = step() < 1 ? parsed : Math.floor(parsed)
        props.onSave(Math.min(props.max ?? Number.POSITIVE_INFINITY, Math.max(props.min ?? 0, next)))
      }}
      onKeyDown={(event: KeyboardEvent & { currentTarget: HTMLInputElement }) => {
        if (event.key === "Enter") event.currentTarget.blur()
      }}
    />
  )
}

export const SettingsGroup: Component<{ children: JSX.Element; class?: string; anchor?: string }> = (props) => (
  <div
    data-settings-anchor={props.anchor}
    data-wb="settings-group"
    class={`overflow-hidden rounded-xl border border-border/80 bg-surface shadow-sm ${props.class ?? ""}`}
  >
    {props.children}
  </div>
)

export const SettingsRow: Component<{
  label: string
  description?: JSX.Element
  control: JSX.Element
  /** 行下方整行展开的补充内容（如状态块、说明文档）。 */
  detail?: JSX.Element
  /** `wide`：右侧控件更宽（输入框、分段按钮等）；默认 192px。 */
  layout?: "default" | "wide"
  class?: string
}> = (props) => (
  <div
    data-row-hover
    data-setting-label={props.label}
    class={`group border-t border-border/80 px-4 py-4 transition-colors first:border-t-0 hover:bg-hover/40 ${
      props.layout === "wide" ? "flex flex-col gap-3" : ""
    } ${props.class ?? ""}`}
  >
    <div
      class={`grid items-center gap-4 ${
        props.layout === "wide"
          ? "grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,280px)]"
          : "grid-cols-1 sm:grid-cols-[minmax(0,1fr)_192px]"
      }`}
    >
      <div class="min-w-0">
        <div class="text-13-medium text-foreground">{props.label}</div>
        {props.description ? (
          <div class="mt-1 text-12-regular leading-5 text-foreground-subtle">{props.description}</div>
        ) : null}
      </div>
      <div class="flex w-full min-w-0 flex-wrap items-center justify-end gap-2">{props.control}</div>
    </div>
    {props.detail ? <div class="mt-3">{props.detail}</div> : null}
  </div>
)
