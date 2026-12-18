import { onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useI18n } from "../context/i18n"

type Point = { x: number; y: number }
type Mark = { tool: "pen" | "erase" | "note"; points: Point[]; text: string } | { tool: "background" }

export default function ImageEditor(props: {
  image: HTMLImageElement
  name: string
  onAttach?: (file: File) => void
  onBack: () => void
}) {
  const { t } = useI18n()
  const w = props.image.naturalWidth
  const h = props.image.naturalHeight
  const limit = Math.min(8192, Math.floor((8192 * w) / h), Math.floor(Math.sqrt((16000000 * w) / h)))
  const [state, set] = createStore({
    width: Math.min(w, limit),
    tool: "pen" as "pen" | "erase" | "note",
    note: "",
    count: 0,
    error: false,
    busy: false,
  })
  const marks: Mark[] = []
  let canvas!: HTMLCanvasElement
  let ctx: CanvasRenderingContext2D
  let pointer: number | undefined
  const valid = w > 0 && h > 0 && w * h <= 16000000 && Math.max(w, h) <= 8192
  const draw = (mark: Mark, tail = false) => {
    if (mark.tool === "background") {
      const pixels = ctx.getImageData(0, 0, w, h)
      const data = pixels.data
      const stack = new Uint32Array(w * h)
      let size = 0
      const visit = (i: number) => {
        const offset = i * 4
        if (
          !data[offset + 3] ||
          Math.max(
            Math.abs(data[offset] - data[0]),
            Math.abs(data[offset + 1] - data[1]),
            Math.abs(data[offset + 2] - data[2]),
          ) > 24
        )
          return
        data[offset + 3] = 0
        stack[size++] = i
      }
      visit(0)
      while (size) {
        const i = stack[--size]
        if (i % w) visit(i - 1)
        if (i % w < w - 1) visit(i + 1)
        if (i >= w) visit(i - w)
        if (i + w < w * h) visit(i + w)
      }
      ctx.putImageData(pixels, 0, 0)
      return
    }
    ctx.save()
    ctx.globalCompositeOperation = mark.tool === "erase" ? "destination-out" : "source-over"
    ctx.strokeStyle = ctx.fillStyle = "#ef3434"
    ctx.lineWidth = Math.max(2, w / 360) * (mark.tool === "erase" ? 6 : 1)
    ctx.lineCap = ctx.lineJoin = "round"
    const start = mark.points[0]
    if (mark.tool === "note") {
      ctx.font = Math.max(14, w / 42) + "px sans-serif"
      ctx.fillText(mark.text, start.x, start.y)
    } else {
      const points = tail ? mark.points.slice(-2) : mark.points
      ctx.beginPath()
      ctx.moveTo(points[0].x, points[0].y)
      for (const p of points) ctx.lineTo(p.x, p.y)
      ctx.stroke()
    }
    ctx.restore()
  }
  const reset = () => {
    ctx.clearRect(0, 0, w, h)
    ctx.drawImage(props.image, 0, 0)
    marks.forEach((mark) => draw(mark))
    set("count", marks.length)
  }
  onMount(() => {
    if (!valid) return
    const context = canvas.getContext("2d")
    if (!context) return set("error", true)
    ctx = context
    reset()
    try {
      ctx.getImageData(0, 0, 1, 1)
    } catch {
      set("error", true)
    }
  })
  const point = (e: PointerEvent) => {
    const rect = canvas.getBoundingClientRect()
    return { x: ((e.clientX - rect.left) * w) / rect.width, y: ((e.clientY - rect.top) * h) / rect.height }
  }
  const height = () => Math.max(1, Math.round((state.width * h) / w))
  const save = (attach: boolean) => {
    const output = document.createElement("canvas")
    output.width = state.width
    output.height = height()
    const context = output.getContext("2d")
    if (!context) return set("error", true)
    context.drawImage(canvas, 0, 0, output.width, output.height)
    set("busy", true)
    output.toBlob((blob) => {
      set("busy", false)
      if (!canvas.isConnected) return
      if (!blob) return set("error", true)
      const name = props.name.replace(/\.[^.]+$/, "") + "-edited.png"
      if (attach) return props.onAttach?.(new File([blob], name, { type: "image/png" }))
      const link = document.createElement("a")
      link.href = URL.createObjectURL(blob)
      link.download = name
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    })
  }
  return (
    <>
      <Show when={valid && !state.error} fallback={<span role="alert">{t("ui.imagePreview.error")}</span>}>
        <div data-slot="image-edit-stage">
          <canvas
            ref={canvas}
            width={w}
            height={h}
            onPointerDown={(e) => {
              if (!e.isPrimary || e.button !== 0 || (state.tool === "note" && !state.note.trim())) return
              canvas.setPointerCapture(e.pointerId)
              pointer = e.pointerId
              const mark = { tool: state.tool, points: [point(e)], text: state.note }
              marks.push(mark)
              draw(mark)
              set("count", marks.length)
            }}
            onPointerMove={(e) => {
              const mark = marks.at(-1)
              if (e.pointerId !== pointer || !mark || mark.tool === "note" || mark.tool === "background") return
              mark.points.push(point(e))
              draw(mark, true)
            }}
            onLostPointerCapture={() => (pointer = undefined)}
          />
        </div>
      </Show>
      <div data-slot="image-edit-tools">
        <button onClick={props.onBack}>{t("ui.imagePreview.cancel")}</button>
        <Show when={valid && !state.error}>
          {(["pen", "note", "erase"] as const).map((tool) => (
            <button aria-pressed={state.tool === tool} onClick={() => set("tool", tool)}>
              {t(`ui.imagePreview.${tool}`)}
            </button>
          ))}
          <Show when={state.tool === "note"}>
            <input
              autofocus
              placeholder={t("ui.imagePreview.note")}
              value={state.note}
              onInput={(e) => set("note", e.currentTarget.value)}
            />
          </Show>
          <Show when={w * h <= 4000000}>
            <button
              onClick={() => {
                marks.push({ tool: "background" })
                draw({ tool: "background" })
                set("count", marks.length)
              }}
            >
              {t("ui.imagePreview.background")}
            </button>
          </Show>
          <button
            disabled={!state.count}
            onClick={() => {
              marks.pop()
              reset()
            }}
          >
            {t("ui.imagePreview.undo")}
          </button>
          <label>
            {t("ui.imagePreview.width")}{" "}
            <input
              type="number"
              min="1"
              max={limit}
              value={state.width}
              onInput={(e) => set("width", e.currentTarget.valueAsNumber)}
            />{" "}
            × {height()}
          </label>
          <button
            disabled={state.busy || !Number.isInteger(state.width) || state.width < 1 || state.width > limit}
            onClick={() => save(false)}
          >
            {t("ui.imagePreview.download")}
          </button>
          <Show when={props.onAttach}>
            <button
              data-action="attach"
              disabled={state.busy || !Number.isInteger(state.width) || state.width < 1 || state.width > limit}
              onClick={() => save(true)}
            >
              {t("ui.imagePreview.attach")}
            </button>
          </Show>
        </Show>
      </div>
    </>
  )
}
