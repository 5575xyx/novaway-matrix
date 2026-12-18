import { Dialog as Kobalte } from "@kobalte/core/dialog"
import { createMemo, lazy, Show } from "solid-js"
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
  const step = (delta: number) => {
    if (total() === 1) return
    set({ index: (state.index + delta + total()) % total(), zoom: 0, width: 0, failed: false })
    body.scrollTo(0, 0)
  }
  const zoom = (factor: number) => {
    if (!state.width) return
    const ratio = state.zoom || image.clientWidth / state.width
    const x = (body.scrollLeft + body.clientWidth / 2) / Math.max(image.clientWidth, body.clientWidth)
    const y = (body.scrollTop + body.clientHeight / 2) / Math.max(image.clientHeight, body.clientHeight)
    set("zoom", factor ? Math.min(8, Math.max(0.01, ratio * factor)) : 0)
    body.scrollTo(image.clientWidth * x - body.clientWidth / 2, image.clientHeight * y - body.clientHeight / 2)
  }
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
            <button
              onClick={() => set("zoom", state.zoom ? 0 : 1)}
              title={state.zoom ? i18n.t("ui.imagePreview.fit") : "100%"}
            >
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
                  onLoad={(event) => set("width", event.currentTarget.naturalWidth)}
                  onError={() => set("failed", true)}
                  hidden={state.failed}
                  style={
                    state.zoom
                      ? { width: state.width * state.zoom + "px", "max-width": "none", "max-height": "none" }
                      : {}
                  }
                  onDblClick={() => set("zoom", state.zoom ? 0 : 1)}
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
