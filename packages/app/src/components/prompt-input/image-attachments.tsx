import { useLanguage } from "@/context/language"
import { Component, For, Show, createSignal } from "solid-js"
import { Icon } from "@novaway/ui/icon"
import { Tooltip } from "@novaway/ui/tooltip"
import type { ImageAttachmentPart } from "@/context/prompt"

type PromptImageAttachmentsProps = {
  attachments: ImageAttachmentPart[]
  onOpen: (attachment: ImageAttachmentPart) => void
  onRemove: (id: string) => void
  onMove: (id: string, target: string) => void
  onClear: () => void
  removeLabel: string
}

const fallbackClass = "size-16 rounded-md bg-surface flex items-center justify-center border border-border"
const imageClass = "size-16 rounded-md object-cover border border-border hover:border-border-hover transition-colors"
const removeClass =
  "absolute -top-1.5 -right-1.5 size-5 rounded-full bg-popover border border-border flex items-center justify-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity hover:bg-hover"
const nameClass =
  "pointer-events-none absolute bottom-0 left-0 right-0 rounded-b-md bg-[color-mix(in_srgb,var(--surface-raised-strong)_88%,transparent)] px-1 py-0.5"

export const PromptImageAttachments: Component<PromptImageAttachmentsProps> = (props) => {
  const language = useLanguage()
  let drag: { id: string; x: number; y: number; pointer: number } | undefined
  let suppressClick = false
  const targetAt = (event: PointerEvent) =>
    document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-attachment-id]")?.dataset
      .attachmentId ?? ""
  const [over, setOver] = createSignal("")
  return (
    <Show when={props.attachments.length > 0}>
      <div data-component="prompt-attachments" class="max-h-[min(25vh,180px)] overflow-y-auto px-3 pb-1">
        <Show when={props.attachments.length > 1}>
          <div class="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-1 bg-background py-1 text-12-regular text-foreground-subtle">
            <span>
              {props.attachments.length} · {language.t("prompt.attachment.sort")}
            </span>
            <button type="button" class="rounded-md px-2 py-1 hover:bg-hover" onClick={props.onClear}>
              {language.t("prompt.attachment.clear")}
            </button>
          </div>
        </Show>
        <div class="flex flex-wrap gap-3 pt-2">
          <For each={props.attachments}>
            {(attachment, index) => (
              <Tooltip value={attachment.filename} placement="top" contentClass="break-all">
                <div
                  class="relative group shrink-0 rounded-md"
                  data-slot="prompt-attachment"
                  classList={{ "ring-2 ring-interactive-base": over() === attachment.id }}
                  data-attachment-id={attachment.id}
                  style={{ "touch-action": "pan-y", "user-select": "none" }}
                  onPointerDown={(event) => {
                    suppressClick = false
                    if (!event.isPrimary || event.button !== 0 || props.attachments.length < 2) return
                    drag = { id: attachment.id, x: event.clientX, y: event.clientY, pointer: event.pointerId }
                    ;(event.target as Element).setPointerCapture(event.pointerId)
                  }}
                  onPointerMove={(event) => {
                    if (!drag || drag.pointer !== event.pointerId) return
                    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5 && !suppressClick) return
                    suppressClick = true
                    setOver(targetAt(event))
                  }}
                  onPointerUp={(event) => {
                    if (!drag || drag.pointer !== event.pointerId) return
                    const source = drag.id
                    drag = undefined
                    setOver("")
                    if (suppressClick) props.onMove(source, targetAt(event))
                  }}
                  onLostPointerCapture={() => {
                    drag = undefined
                    setOver("")
                  }}
                  onKeyDown={(event) => {
                    if (!event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return
                    event.preventDefault()
                    event.stopPropagation()
                    const target = props.attachments[index() + (event.key === "ArrowLeft" ? -1 : 1)]
                    if (!target) return
                    const el = event.target as HTMLElement
                    props.onMove(attachment.id, target.id)
                    el.focus()
                  }}
                >
                  <Show
                    when={attachment.mime.startsWith("image/")}
                    fallback={
                      <div class={fallbackClass}>
                        <Icon name="folder" class="size-6 text-foreground-subtle" />
                      </div>
                    }
                  >
                    <button
                      type="button"
                      class="block rounded-md focus-visible:outline-2 focus-visible:outline-interactive-base"
                      onClick={(event) => {
                        if (!suppressClick || !event.detail) props.onOpen(attachment)
                      }}
                    >
                      <img
                        draggable={false}
                        decoding="async"
                        loading="lazy"
                        src={attachment.dataUrl}
                        alt={attachment.filename}
                        class={imageClass}
                      />
                    </button>
                  </Show>
                  <button
                    type="button"
                    onClick={(event) => {
                      if (!suppressClick || !event.detail) props.onRemove(attachment.id)
                    }}
                    class={removeClass}
                    aria-label={props.removeLabel + " " + attachment.filename}
                  >
                    <Icon name="close" class="size-3 text-foreground-subtle" />
                  </button>
                  <Show when={props.attachments.length > 1}>
                    <span
                      aria-hidden="true"
                      class="pointer-events-none absolute left-1 top-1 min-w-4 rounded-full bg-black/60 px-1 text-center text-10-medium tabular-nums text-white"
                    >
                      {index() + 1}
                    </span>
                  </Show>
                  <div class={nameClass}>
                    <span class="text-10-regular text-foreground truncate block">{attachment.filename}</span>
                  </div>
                </div>
              </Tooltip>
            )}
          </For>
        </div>
      </div>
    </Show>
  )
}
