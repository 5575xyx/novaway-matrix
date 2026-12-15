import { Icon } from "@novaway/ui/icon"
import { For, Show, type Component } from "solid-js"

export type TextFindOption = {
  id: "case" | "regex" | "word"
  label: string
  title: string
  active: () => boolean
  toggle: (value: boolean) => void
}

export const FilePreviewTextFindBar: Component<{
  inputRef: (element: HTMLInputElement) => void
  query: string
  onQueryInput: (value: string) => void
  onQueryKeyDown: (event: KeyboardEvent) => void
  invalid: boolean
  matchCount: number
  matchIndex: number
  onStep: (direction: 1 | -1) => void
  options: TextFindOption[]
  replaceOpen: boolean
  replacement: string
  onReplacementInput: (value: string) => void
  onReplacementKeyDown: (event: KeyboardEvent) => void
  onReplaceCurrent: () => void
  onReplaceAll: () => void
  onToggleReplace: () => void
  onClose: () => void
}> = (props) => {
  return (
    <div data-component="preview-find" class="shrink-0">
      <div data-slot="find-row">
        <button
          type="button"
          data-action="text-find-toggle-replace"
          title={props.replaceOpen ? "收起替换" : "展开替换"}
          aria-expanded={props.replaceOpen}
          onClick={props.onToggleReplace}
        >
          <Icon name="chevron-down" size="small" class={props.replaceOpen ? "" : "-rotate-90"} />
        </button>
        <div data-slot="find-field">
          <Icon name="magnifying-glass" size="small" />
          <input
            ref={props.inputRef}
            type="text"
            data-action="text-find-query"
            placeholder="查找"
            aria-label="查找"
            aria-invalid={props.invalid}
            value={props.query}
            onInput={(event) => props.onQueryInput(event.currentTarget.value)}
            onKeyDown={props.onQueryKeyDown}
          />
          <span role="status">
            {props.invalid
              ? "正则无效"
              : props.query
                ? props.matchCount === 0
                  ? "无结果"
                  : `${props.matchIndex + 1}/${props.matchCount}`
                : ""}
          </span>
        </div>
        <div data-slot="find-options">
          <For each={props.options}>
            {(item) => (
              <button
                type="button"
                data-action={`text-find-${item.id}`}
                title={item.title}
                aria-pressed={item.active()}
                aria-label={item.title}
                onClick={() => item.toggle(!item.active())}
              >
                {item.label}
              </button>
            )}
          </For>
        </div>
        <div data-slot="find-actions">
          <button
            type="button"
            data-action="text-find-prev"
            title="上一个（Shift+Enter）"
            disabled={props.matchCount === 0}
            onClick={() => props.onStep(-1)}
          >
            <Icon name="arrow-up" size="small" />
          </button>
          <button
            type="button"
            data-action="text-find-next"
            title="下一个（Enter）"
            disabled={props.matchCount === 0}
            onClick={() => props.onStep(1)}
          >
            <Icon name="arrow-up" size="small" class="rotate-180" />
          </button>

          <button type="button" data-action="text-find-close" title="关闭（Esc）" onClick={props.onClose}>
            <Icon name="close-small" size="small" />
          </button>
        </div>
      </div>
      <Show when={props.replaceOpen}>
        <div data-slot="replace-row">
          <div data-slot="find-field">
            <input
              type="text"
              data-action="text-find-replacement"
              placeholder="替换为"
              aria-label="替换为"
              value={props.replacement}
              onInput={(event) => props.onReplacementInput(event.currentTarget.value)}
              onKeyDown={props.onReplacementKeyDown}
            />
          </div>
          <button
            type="button"
            data-action="text-find-replace"
            disabled={props.matchCount === 0}
            onClick={props.onReplaceCurrent}
          >
            替换
          </button>
          <button
            type="button"
            data-action="text-find-replace-all"
            disabled={props.matchCount === 0}
            onClick={props.onReplaceAll}
          >
            全部替换
          </button>
        </div>
      </Show>
    </div>
  )
}
