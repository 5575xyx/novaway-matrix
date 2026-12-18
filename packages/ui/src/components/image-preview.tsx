import { Dialog as Kobalte } from "@kobalte/core/dialog"
import { createEffect, createMemo, For, lazy, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useI18n } from "../context/i18n"
import { IconButton } from "./icon-button"

const ImageEditor = lazy(() => import("./image-preview-editor"))
type Picture = { src: string; alt?: string }
export interface ImagePreviewProps extends Picture {
  items?: Picture[]
  initial?: number
  onAttach?: (file: File) => void
}

export function ImagePreview(props: ImagePreviewProps) {
  const i18n = useI18n()
  const total = () => props.items?.length || 1
  const [state, set] = createStore({
    index: Math.max(0, Math.min(props.initial ?? 0, total() - 1)),
    zoom: 0,
    width: 0,
    failed: false,
    editing: false,
  })
  const current = createMemo(() => props.items?.[state.index] ?? props)
  const name = () => current().alt || i18n.t("ui.imagePreview.alt")
  let body!: HTMLDivElement
  let image!: HTMLImageElement
  let close!: HTMLButtonElement
  let strip: HTMLDivElement | undefined
  createEffect(() => {
    const index = state.index
    if (state.editing || total() <= 1) return
    queueMicrotask(() => {
      if (!strip?.isConnected) return
      const item = strip.children[index] as HTMLElement | undefined
      if (!item) return
      strip.scrollLeft = item.offsetLeft - (strip.clientWidth - item.offsetWidth) / 2
    })
  })
  let drag: { id: number; x: number; y: number } | undefined
  const step = (delta: number) => {
    if (total() === 1 || !delta) return
    drag = undefined
    set({ index: (state.index + delta + total()) % total(), zoom: 0, width: 0, failed: false })
    body.scrollTo(0, 0)
  }
  const zoom = (factor: number | "actual", pointer?: MouseEvent) => {
    if (!state.width) return
    const box = image.getBoundingClientRect()
    if (!box.width || !box.height) return
    const viewport = body.getBoundingClientRect()
    const x = pointer?.clientX ?? viewport.left + body.clientWidth / 2
    const y = pointer?.clientY ?? viewport.top + body.clientHeight / 2
    const ratio = state.zoom || box.width / state.width
    const next = factor === "actual" ? 1 : factor ? Math.min(8, Math.max(0.01, ratio * factor)) : 0
    if (next === state.zoom) return
    set("zoom", next)
    const resized = image.getBoundingClientRect()
    body.scrollBy(
      resized.left + ((x - box.left) / box.width) * resized.width - x,
      resized.top + ((y - box.top) / box.height) * resized.height - y,
    )
  }
  const toggleZoom = (pointer?: MouseEvent) => zoom(state.zoom ? 0 : "actual", pointer)
  const action = (
    key: "prev" | "next" | "zoomIn" | "zoomOut",
    icon: "chevron-left" | "chevron-right" | "plus" | "minus",
    run: () => void,
  ) => (
    <IconButton
      icon={icon}
      variant="ghost"
      data-action={key}
      aria-label={i18n.t(`ui.imagePreview.${key}`)}
      title={i18n.t(`ui.imagePreview.${key}`)}
      onClick={run}
    />
  )
  return (
    <div data-component="image-preview">
      <Kobalte.Content
        data-slot="image-preview-content"
        aria-label={name()}
        onKeyDown={(event) => {
          if (state.editing || event.altKey || event.ctrlKey || event.metaKey) return
          const keys: Record<string, () => void> = {
            ArrowLeft: () => step(-1),
            ArrowRight: () => step(1),
            "+": () => zoom(1.25),
            "=": () => zoom(1.25),
            "-": () => zoom(0.8),
            "0": () => zoom(0),
          }
          if (!Object.hasOwn(keys, event.key)) return
          event.preventDefault()
          event.stopPropagation()
          keys[event.key]()
        }}
      >
        <div data-slot="image-preview-header">
          <strong title={name()}>{name()}</strong>
          <span aria-live="polite">
            {state.index + 1} / {total()}
          </span>
          <Show when={!state.editing && state.width}>
            {action("zoomOut", "minus", () => zoom(0.8))}
            <button onClick={() => toggleZoom()} title={state.zoom ? i18n.t("ui.imagePreview.fit") : "100%"}>
              {state.zoom ? Math.round(state.zoom * 100) + "%" : i18n.t("ui.imagePreview.fit")}
            </button>
            {action("zoomIn", "plus", () => zoom(1.25))}
            <button data-action="edit" onClick={() => set("editing", true)}>
              {i18n.t("ui.imagePreview.edit")}
            </button>
            <Show when={/^(data:image\/|blob:)/i.test(current().src)}>
              <a href={current().src} download={name()}>
                {i18n.t("ui.imagePreview.download")}
              </a>
            </Show>
          </Show>
          <Kobalte.CloseButton
            ref={close}
            data-slot="image-preview-close"
            as={IconButton}
            icon="close"
            variant="ghost"
            aria-label={i18n.t("ui.common.close")}
          />
        </div>
        <div data-slot="image-preview-stage" hidden={state.editing}>
          <Show when={total() > 1}>
            <div data-slot="image-arrow">{action("prev", "chevron-left", () => step(-1))}</div>
          </Show>
          <div
            data-slot="image-preview-body"
            hidden={state.editing}
            ref={body}
            on:wheel={(event) => {
              if (!event.ctrlKey && !event.metaKey) return
              event.preventDefault()
              const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? body.clientHeight : 1
              zoom(Math.exp(Math.max(-0.4, Math.min(0.4, -event.deltaY * unit * 0.003))), event)
            }}
            onClick={(event) => {
              if (event.target === body) close.click()
            }}
          >
            <Show keyed when={current()}>
              {(item) => (
                <img
                  ref={image}
                  data-slot="image-preview-image"
                  src={item.src}
                  alt={name()}
                  decoding="async"
                  draggable={false}
                  data-zoomed={!!state.zoom}
                  onLoad={(event) => {
                    if (event.currentTarget === image) set("width", image.naturalWidth)
                  }}
                  onError={(event) => {
                    if (event.currentTarget === image) set("failed", true)
                  }}
                  hidden={state.failed}
                  style={
                    state.zoom
                      ? { width: state.width * state.zoom + "px", "max-width": "none", "max-height": "none" }
                      : {}
                  }
                  onDblClick={(event) => toggleZoom(event)}
                  onPointerDown={(event) => {
                    if (!state.zoom || event.pointerType === "touch" || event.button !== 0 || drag) return
                    image.setPointerCapture(event.pointerId)
                    drag = {
                      id: event.pointerId,
                      x: body.scrollLeft + event.clientX,
                      y: body.scrollTop + event.clientY,
                    }
                  }}
                  onPointerMove={(event) => {
                    if (drag?.id !== event.pointerId) return
                    body.scrollTo(drag.x - event.clientX, drag.y - event.clientY)
                  }}
                  onLostPointerCapture={(event) => {
                    if (drag?.id === event.pointerId) drag = undefined
                  }}
                />
              )}
            </Show>
            <Show when={state.failed}>
              <span role="alert">{i18n.t("ui.imagePreview.failed")}</span>
            </Show>
          </div>
          <Show when={total() > 1}>
            <div data-slot="image-arrow">{action("next", "chevron-right", () => step(1))}</div>
          </Show>
        </div>
        <Show when={!state.editing && total() > 1}>
          <div
            ref={strip}
            data-slot="image-thumbnails"
            on:wheel={(event) => {
              if (event.ctrlKey || event.metaKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY))
                return
              event.preventDefault()
              event.currentTarget.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : 1)
            }}
          >
            <For each={props.items}>
              {(item, index) => (
                <button
                  type="button"
                  aria-label={`${index() + 1} / ${total()} · ${item.alt || i18n.t("ui.imagePreview.alt")}`}
                  title={item.alt}
                  aria-current={index() === state.index ? "true" : undefined}
                  onClick={() => step(index() - state.index)}
                >
                  <img src={item.src} alt="" loading="lazy" decoding="async" draggable={false} />
                </button>
              )}
            </For>
          </div>
        </Show>
        <Show when={state.editing}>
          <ImageEditor
            image={image}
            name={name()}
            onAttach={props.onAttach}
            onBack={() => {
              set("editing", false)
              close.focus()
            }}
          />
        </Show>
      </Kobalte.Content>
    </div>
  )
}
