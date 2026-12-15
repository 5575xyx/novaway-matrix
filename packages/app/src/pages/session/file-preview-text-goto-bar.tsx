import { Icon } from "@novaway/ui/icon"
import type { Component } from "solid-js"

export const FilePreviewTextGotoBar: Component<{
  inputRef: (element: HTMLInputElement) => void
  value: string
  lineCount: number
  onInput: (value: string) => void
  onKeyDown: (event: KeyboardEvent) => void
  onClose: () => void
}> = (props) => {
  return (
    <div data-component="preview-goto" class="flex shrink-0 flex-wrap items-center gap-2">
      <label data-slot="find-field">
        跳到行
        <input
          ref={props.inputRef}
          type="text"
          inputmode="numeric"
          data-action="text-goto-input"
          value={props.value}
          placeholder={`1–${props.lineCount}`}
          onInput={(event) => props.onInput(event.currentTarget.value)}
          onKeyDown={props.onKeyDown}
        />
      </label>
      <span>共 {props.lineCount} 行</span>
      <button type="button" class="ml-auto" data-action="text-goto-close" title="关闭（Esc）" onClick={props.onClose}>
        <Icon name="close-small" size="small" />
      </button>
    </div>
  )
}
