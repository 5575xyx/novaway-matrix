import { createStore } from "solid-js/store"
import { showToast } from "@novaway/ui/toast"
import { createEffect, createMemo, createSignal, For, onMount, onCleanup, Show, type Component } from "solid-js"
import { Icon } from "@novaway/ui/icon"
import { Button } from "@novaway/ui/button"
import { Dialog } from "@novaway/ui/dialog"
import { useDialog } from "@novaway/ui/context/dialog"
import { base64ToBytes } from "@/pages/session/office-preview-utils"
import {
  canvasToBase64,
  drawCropped,
  drawFlipped,
  drawRotated,
  loadImage,
  mimeOf,
  paintStroke,
  type AnnotateTool,
  type Stroke,
} from "@/pages/session/image-geometry"
import { PaneStatusBar } from "@/pages/session/pane-status-bar"

function objectUrlOf(base64: string, mime: string): string | undefined {
  if (!base64) return undefined
  try {
    return URL.createObjectURL(new Blob([base64ToBytes(base64)], { type: mime }))
  } catch {
    return undefined
  }
}

export type ImageSave = (base64: string, baseline: string) => Promise<void>

type ImageDraft = { original: string; steps: string[]; future: string[] }
// Share changes while switching tabs, without retaining entries after the file cache releases them.
const drafts = new WeakMap<object, ReturnType<typeof createSignal<ImageDraft | undefined>>>()

const IMAGE_ANNOTATION_COLORS = ["#ef4444", "#f59e0b", "#10b981", "#3b82f6", "#8b5cf6", "#111111"] as const

const TOOL_META: Array<{ tool: AnnotateTool; icon: Parameters<typeof Icon>[0]["name"]; label: string }> = [
  { tool: "pen", icon: "lu-pen-line", label: "画笔" },
  { tool: "highlighter", icon: "lu-highlighter", label: "荧光笔" },
  { tool: "arrow", icon: "lu-arrow-up-right", label: "箭头" },
  { tool: "text", icon: "lu-type", label: "文字" },
  { tool: "rect", icon: "lu-square", label: "方框" },
  { tool: "circle", icon: "lu-circle", label: "圆圈" },
]

export const ImageFilePreview: Component<{
  base64: string
  path: string
  imageKey?: object
  onSaveImage?: ImageSave
}> = (props) => {
  const key = props.imageKey ?? {}
  const history = drafts.get(key) ?? createSignal<ImageDraft | undefined>(undefined)
  drafts.set(key, history)
  const [draft, setDraft] = history
  const changed = () => !!draft()?.steps.length

  const [view, setView] = createStore({ width: 0, height: 0, zoom: 0, busy: false, failed: false, dragging: false })
  const [natural, setNatural] = createSignal<{ width: number; height: number }>()
  const dialog = useDialog()
  let root!: HTMLDivElement
  let area!: HTMLDivElement
  let drag: { x: number; y: number; id: number } | undefined
  const source = () => draft()?.steps.at(-1) ?? props.base64
  const mime = () => (changed() ? "image/png" : mimeOf(props.path))
  const url = createMemo(() => {
    const value = objectUrlOf(source(), mime())
    if (value) onCleanup(() => URL.revokeObjectURL(value))
    return value
  })
  createEffect(() => {
    url()
    setView("failed", !url())
  })
  onMount(() => {
    const size = new ResizeObserver(([entry]) =>
      setView({ width: entry.contentRect.width, height: entry.contentRect.height }),
    )
    size.observe(area)
    onCleanup(() => size.disconnect())
  })
  const fit = createMemo(() => {
    const original = natural()
    if (!original || !view.width || !view.height) return 100
    return (
      Math.min(1, Math.max(1, view.width - 32) / original.width, Math.max(1, view.height - 32) / original.height) * 100
    )
  })
  const scale = () => view.zoom || fit()
  const step = (increase: boolean, x = area.clientWidth / 2, y = area.clientHeight / 2) => {
    const old = scale()
    const next = Math.min(800, Math.max(Math.min(5, fit()), old * (increase ? 1.25 : 0.8)))
    const left = ((area.scrollLeft + x - area.scrollWidth / 2) * next) / old
    const top = ((area.scrollTop + y - area.scrollHeight / 2) * next) / old
    setView("zoom", next)
    area.scrollLeft = area.scrollWidth / 2 + left - x
    area.scrollTop = area.scrollHeight / 2 + top - y
  }
  const stage = (png: string, original: string) => {
    if (!png) throw new Error("图片尺寸过大，无法编码")
    const steps = [...(draft()?.steps ?? []).slice(-4), png]
    while (steps.length > 1 && steps.reduce((total, item) => total + item.length, 0) > 32 * 1024 * 1024) steps.shift()
    setDraft({ original, steps, future: [] })
  }
  const undo = () => {
    const current = draft()
    const last = current?.steps.at(-1)
    if (!current || !last) return
    setDraft({ ...current, steps: current.steps.slice(0, -1), future: [...current.future, last] })
  }
  const redo = () => {
    const current = draft()
    const next = current?.future.at(-1)
    if (!current || !next) return
    setDraft({ ...current, steps: [...current.steps, next], future: current.future.slice(0, -1) })
  }
  const run = async (work: () => Promise<void>) => {
    if (view.busy) return
    setView("busy", true)
    try {
      await work()
    } catch (error) {
      showToast({
        variant: "error",
        title: "图片处理失败",
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setView("busy", false)
    }
  }
  const transform = (draw: (img: HTMLImageElement) => HTMLCanvasElement) =>
    run(async () => {
      const original = changed() ? draft()!.original : props.base64
      const img = await loadImage(url()!)
      const canvas = draw(img)
      if (!canvas.getContext("2d")) throw new Error("无法创建画布")
      stage(canvasToBase64(canvas), original)
    })
  const save = () =>
    run(async () => {
      const current = draft()
      if (!current || !props.onSaveImage || !changed() || current.original !== props.base64) return
      const format = mimeOf(props.path)
      const canvas = format === "image/jpeg" ? drawRotated(await loadImage(url()!), 0) : undefined
      if (canvas && !canvas.getContext("2d")) throw new Error("无法创建画布")
      const output = canvas ? canvas.toDataURL(format, 0.95) : "data:image/png;base64," + source()
      if (!output.startsWith("data:" + format + ";base64,")) throw new Error("无法保持原图格式")
      await props.onSaveImage(output.split(",")[1], current.original)
      if (draft() === current) setDraft(undefined)
      showToast({ title: "图片已保存", variant: "success" })
    })
  const fullscreen = () => {
    if (document.fullscreenElement === root) void document.exitFullscreen()
    else void root.requestFullscreen().catch(() => showToast({ title: "无法进入全屏", variant: "error" }))
  }

  /** 弹裁剪框；应用返回新 base64，取消返回 undefined。 */
  const openCrop = () =>
    new Promise<string | undefined>((resolve) => {
      let settled = false
      const finish = (value: string | undefined) => {
        if (settled) return
        settled = true
        resolve(value)
      }
      void dialog.show(
        () => (
          <CropDialog
            base64={source()}
            mime={mime()}
            onCancel={() => {
              finish(undefined)
              dialog.close()
            }}
            onApply={async (base64) => {
              finish(base64)
              dialog.close()
            }}
          />
        ),
        () => finish(undefined),
      )
    })

  /** 弹标注框；应用返回新 base64，取消返回 undefined。 */
  const openAnnotate = () =>
    new Promise<string | undefined>((resolve) => {
      let settled = false
      const finish = (value: string | undefined) => {
        if (settled) return
        settled = true
        resolve(value)
      }
      void dialog.show(
        () => (
          <AnnotateDialog
            base64={source()}
            mime={mime()}
            onCancel={() => {
              finish(undefined)
              dialog.close()
            }}
            onApply={async (base64) => {
              finish(base64)
              dialog.close()
            }}
          />
        ),
        () => finish(undefined),
      )
    })

  const edit = (open: typeof openCrop) =>
    run(async () => {
      const original = changed() ? draft()!.original : props.base64
      if (document.fullscreenElement === root) await document.exitFullscreen()
      const png = await open()
      if (png) stage(png, original)
    })

  return (
    <div ref={root} class="relative flex h-full min-w-0 flex-col bg-background" data-component="pane-image-preview">
      <div data-slot="image-tools">
        <IconAction
          icon="lu-rotate-ccw"
          label="逆时针旋转 90°"
          disabled={view.busy || view.failed}
          onClick={() => void transform((img) => drawRotated(img, -1))}
        />
        <IconAction
          icon="lu-rotate-cw"
          label="顺时针旋转 90°"
          disabled={view.busy || view.failed}
          onClick={() => void transform((img) => drawRotated(img, 1))}
        />
        <IconAction
          icon="lu-flip-horizontal-2"
          label="水平翻转"
          disabled={view.busy || view.failed}
          onClick={() => void transform((img) => drawFlipped(img, true, false))}
        />
        <IconAction
          icon="lu-flip-vertical-2"
          label="垂直翻转"
          disabled={view.busy || view.failed}
          onClick={() => void transform((img) => drawFlipped(img, false, true))}
        />
        <IconAction
          icon="lu-crop"
          label="裁剪"
          disabled={view.busy || view.failed}
          onClick={() => void edit(openCrop)}
        />
        <IconAction
          icon="lu-pen-line"
          label="标注"
          disabled={view.busy || view.failed}
          onClick={() => void edit(openAnnotate)}
        />
        <IconAction icon="lu-undo" label="撤销上一步" disabled={view.busy || !changed()} onClick={undo} />
        <IconAction icon="lu-redo" label="重做" disabled={view.busy || !draft()?.future.length} onClick={redo} />
        <IconAction icon="lu-maximize" label="全屏" onClick={fullscreen} />
      </div>
      <Show when={changed()}>
        <div data-slot="image-draft">
          <span role="status">{draft()?.original !== props.base64 ? "原图已变化" : "未保存"}</span>

          <button type="button" disabled={view.busy} onClick={() => setDraft(undefined)}>
            还原
          </button>
          <a
            href={url()}
            download={(props.path.split(/[\\/]/).pop() ?? "image").replace(/\.[^.]+$/, "") + "-edited.png"}
          >
            下载副本
          </a>
          <Show when={props.onSaveImage && /\.(png|jpe?g)$/i.test(props.path)}>
            <button
              type="button"
              disabled={view.busy || draft()?.original !== props.base64}
              onClick={() => void save()}
            >
              保存原图
            </button>
          </Show>
        </div>
      </Show>
      <div
        ref={area}
        data-slot="image-viewport"
        tabIndex={0}
        aria-label="图片预览，双击切换适应与原始大小，Ctrl 加滚轮缩放"
        onKeyDown={(event) => {
          if (event.isComposing || event.altKey || view.busy) return
          const key = event.key.toLowerCase()
          if (event.ctrlKey || event.metaKey) {
            if (key !== "z" && key !== "y") return
            event.preventDefault()
            event.stopPropagation()
            if (key === "y" || event.shiftKey) redo()
            else undo()
            return
          }
          if (!["+", "=", "-", "0"].includes(key)) return
          event.preventDefault()
          if (key === "0") setView("zoom", 0)
          else step(key !== "-")
        }}
        data-dragging={view.dragging}
        on:dblclick={() => setView("zoom", view.zoom ? 0 : 100)}
        on:wheel={(event) => {
          if (!(event.ctrlKey || event.metaKey) || !event.deltaY) return
          event.preventDefault()
          const box = area.getBoundingClientRect()
          step(event.deltaY < 0, event.clientX - box.left, event.clientY - box.top)
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || drag) return
          area.setPointerCapture(event.pointerId)
          drag = { id: event.pointerId, x: event.clientX + area.scrollLeft, y: event.clientY + area.scrollTop }
          setView("dragging", true)
        }}
        onPointerMove={(event) => {
          if (!drag || drag.id !== event.pointerId) return
          area.scrollLeft = drag.x - event.clientX
          area.scrollTop = drag.y - event.clientY
        }}
        onLostPointerCapture={() => {
          drag = undefined
          setView("dragging", false)
        }}
      >
        <Show
          when={url() && !view.failed}
          fallback={
            <span role="alert" class="m-auto text-ui-xs">
              图片无法加载，请检查文件格式
            </span>
          }
        >
          <img
            src={url()}
            alt={props.path}
            draggable={false}
            onError={() => {
              setView("failed", true)
              setNatural(undefined)
            }}
            onLoad={(event) =>
              setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })
            }
            style={{ width: natural() ? (natural()!.width * scale()) / 100 + "px" : undefined }}
          />
        </Show>
      </div>
      <PaneStatusBar
        info={
          <span class="truncate" title="双击切换原始大小与适应，Ctrl + 滚轮缩放，拖动平移">
            {natural() ? natural()!.width + " × " + natural()!.height + " px" : ""}
          </span>
        }
        zoom={{
          value: () => Math.round(scale() * 10) / 10,
          onStep: step,
          onReset: () => setView("zoom", 100),
          fitLabel: "适应",
          onFit: () => setView("zoom", 0),
          fitted: () => !view.zoom,
        }}
      />
    </div>
  )
}

function IconAction(props: {
  icon: Parameters<typeof Icon>[0]["name"]
  label: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      data-action={`image-${props.label}`}
      class="grid size-6 place-items-center rounded text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <Icon name={props.icon} size="small" />
    </button>
  )
}

/** 把 canvas 的绘制面按真实像素画布渲染（图片 + 已有笔画 + 正在画的笔画）。 */
function useCanvasRepaint(
  surface: () => HTMLCanvasElement | undefined,
  img: () => HTMLImageElement | undefined,
  strokes: () => Stroke[],
  draft: () => Stroke | undefined,
) {
  createEffect(() => {
    const el = surface()
    const picture = img()
    if (!el || !picture) return
    const ctx = el.getContext("2d")
    if (!ctx) return
    ctx.clearRect(0, 0, el.width, el.height)
    ctx.drawImage(picture, 0, 0)
    for (const stroke of strokes()) paintStroke(ctx, stroke)
    const active = draft()
    if (active) paintStroke(ctx, active)
  })
}

function CropDialog(props: {
  base64: string
  mime: string
  onCancel: () => void
  onApply: (base64: string) => Promise<void>
}) {
  const [img, setImg] = createSignal<HTMLImageElement>()
  const [drag, setDrag] = createSignal<{ x: number; y: number; w: number; h: number } | undefined>()
  const [start, setStart] = createSignal<[number, number] | undefined>()
  const [busy, setBusy] = createSignal(false)
  let surface: HTMLCanvasElement | undefined

  createEffect(() => {
    const src = objectUrlOf(props.base64, props.mime)
    if (!src) return
    let cancelled = false
    void loadImage(src).then((loaded) => {
      if (cancelled) {
        URL.revokeObjectURL(src)
        return
      }
      setImg(loaded)
    })
    onCleanup(() => {
      cancelled = true
      URL.revokeObjectURL(src)
    })
  })

  const toNatural = (event: PointerEvent): [number, number] => {
    const el = surface
    const picture = img()
    if (!el || !picture) return [0, 0]
    const rect = el.getBoundingClientRect()
    return [
      ((event.clientX - rect.left) / rect.width) * picture.naturalWidth,
      ((event.clientY - rect.top) / rect.height) * picture.naturalHeight,
    ]
  }

  const begin = (event: PointerEvent) => {
    const picture = img()
    if (!picture) return
    const [x, y] = toNatural(event)
    setStart([x, y])
    setDrag({ x, y, w: 0, h: 0 })
    surface?.setPointerCapture(event.pointerId)
  }

  const move = (event: PointerEvent) => {
    const origin = start()
    const picture = img()
    if (!origin || !picture) return
    const [x, y] = toNatural(event)
    setDrag({
      x: Math.min(origin[0], x),
      y: Math.min(origin[1], y),
      w: Math.abs(x - origin[0]),
      h: Math.abs(y - origin[1]),
    })
  }

  const end = () => {
    setStart(undefined)
    const d = drag()
    if (d && d.w < 8 && d.h < 8) setDrag(undefined)
  }

  const apply = async () => {
    const picture = img()
    const d = drag()
    if (!picture || !d || d.w < 8 || d.h < 8 || busy()) return
    setBusy(true)
    try {
      const canvas = drawCropped(picture, d)
      if (!canvas.getContext("2d")) return
      await props.onApply(canvasToBase64(canvas))
    } finally {
      setBusy(false)
    }
  }

  const valid = () => (drag()?.w ?? 0) >= 8 && (drag()?.h ?? 0) >= 8

  return (
    <Dialog
      title="裁剪图片"
      description="拖动选择要保留的区域"
      footer={
        <>
          <Button variant="ghost" size="large" onClick={props.onCancel}>
            取消
          </Button>
          <Button variant="primary" size="large" disabled={busy() || !valid()} onClick={() => void apply()}>
            {busy() ? "处理中…" : "应用裁剪"}
          </Button>
        </>
      }
    >
      <div class="relative p-5">
        <canvas
          ref={(el) => {
            surface = el
          }}
          width={img()?.naturalWidth ?? 0}
          height={img()?.naturalHeight ?? 0}
          class="block max-h-[60vh] max-w-full cursor-crosshair touch-none rounded border border-border"
          onPointerDown={begin}
          onPointerMove={move}
          onPointerUp={end}
        />
        <Show when={drag()}>
          {(d) => (
            <div
              class="pointer-events-none absolute border-2 border-interactive-selected/80"
              style={{
                left: `${(d().x / (img()?.naturalWidth ?? 1)) * 100}%`,
                top: `${(d().y / (img()?.naturalHeight ?? 1)) * 100}%`,
                width: `${(d().w / (img()?.naturalWidth ?? 1)) * 100}%`,
                height: `${(d().h / (img()?.naturalHeight ?? 1)) * 100}%`,
              }}
            />
          )}
        </Show>
      </div>
    </Dialog>
  )
}

function AnnotateDialog(props: {
  base64: string
  mime: string
  onCancel: () => void
  onApply: (base64: string) => Promise<void>
}) {
  const [tool, setTool] = createSignal<AnnotateTool>("pen")
  // 标注色属于用户写入图片的内容数据，故保持与应用界面主题色相互独立。
  const [color, setColor] = createSignal<(typeof IMAGE_ANNOTATION_COLORS)[number]>(IMAGE_ANNOTATION_COLORS[0])
  const [size, setSize] = createSignal(4)
  const [strokes, setStrokes] = createSignal<Stroke[]>([])
  const [draft, setDraft] = createSignal<Stroke | undefined>()
  const [img, setImg] = createSignal<HTMLImageElement>()
  const [busy, setBusy] = createSignal(false)
  const [surface, setSurface] = createSignal<HTMLCanvasElement | undefined>()

  createEffect(() => {
    const src = objectUrlOf(props.base64, props.mime)
    if (!src) return
    let cancelled = false
    void loadImage(src).then((loaded) => {
      if (cancelled) {
        URL.revokeObjectURL(src)
        return
      }
      setImg(loaded)
    })
    onCleanup(() => {
      cancelled = true
      URL.revokeObjectURL(src)
    })
  })

  const toPoint = (event: PointerEvent): [number, number] => {
    const el = surface()
    const picture = img()
    if (!el || !picture) return [0, 0]
    const rect = el.getBoundingClientRect()
    return [
      ((event.clientX - rect.left) / rect.width) * picture.naturalWidth,
      ((event.clientY - rect.top) / rect.height) * picture.naturalHeight,
    ]
  }

  const begin = (event: PointerEvent) => {
    if (!img()) return
    setDraft({ tool: tool(), color: color(), size: size(), points: [toPoint(event)] })
    surface()?.setPointerCapture(event.pointerId)
  }

  const move = (event: PointerEvent) => {
    const current = draft()
    if (!current) return
    setDraft({ ...current, points: [...current.points, toPoint(event)] })
  }

  const end = () => {
    const current = draft()
    if (!current) return
    if (current.points.length > 0) setStrokes((list) => [...list, current])
    setDraft(undefined)
  }

  const undo = () => setStrokes((list) => list.slice(0, -1))

  const apply = async () => {
    const picture = img()
    if (!picture || busy()) return
    setBusy(true)
    try {
      const canvas = document.createElement("canvas")
      canvas.width = picture.naturalWidth
      canvas.height = picture.naturalHeight
      const ctx = canvas.getContext("2d")
      if (!ctx) return
      ctx.drawImage(picture, 0, 0)
      for (const stroke of strokes()) paintStroke(ctx, stroke)
      await props.onApply(canvasToBase64(canvas))
    } finally {
      setBusy(false)
    }
  }

  useCanvasRepaint(surface, img, strokes, draft)

  return (
    <Dialog
      title="标注图片"
      description="在图片上绘制，应用后写入文件"
      size="x-large"
      footer={
        <>
          <Button variant="ghost" size="large" onClick={props.onCancel}>
            取消
          </Button>
          <Button variant="ghost" size="large" disabled={strokes().length === 0} onClick={undo}>
            撤销
          </Button>
          <Button
            variant="primary"
            size="large"
            disabled={busy() || strokes().length === 0}
            onClick={() => void apply()}
          >
            {busy() ? "处理中…" : "应用标注"}
          </Button>
        </>
      }
    >
      <div class="flex flex-col gap-3 p-5">
        <div class="flex flex-wrap items-center gap-1">
          <For each={TOOL_META}>
            {(meta) => (
              <button
                type="button"
                data-action={`annotate-${meta.tool}`}
                class="grid size-8 place-items-center rounded transition-colors hover:bg-hover"
                classList={{
                  "bg-hover text-foreground": tool() === meta.tool,
                  "text-foreground-subtle": tool() !== meta.tool,
                }}
                aria-label={meta.label}
                title={meta.label}
                onClick={() => setTool(meta.tool)}
              >
                <Icon name={meta.icon} size="small" />
              </button>
            )}
          </For>
          <div class="mx-2 h-5 w-px bg-border" />
          {/* 固定调色板用于标注内容，不是 App 状态色或品牌色。 */}
          <For each={IMAGE_ANNOTATION_COLORS}>
            {(swatch) => (
              <button
                type="button"
                data-action={`annotate-color-${swatch}`}
                class="size-6 rounded-full border transition-transform hover:scale-110"
                classList={{ "border-foreground ring-2 ring-offset-1": color() === swatch }}
                style={{ background: swatch }}
                aria-label={`颜色 ${swatch}`}
                onClick={() => setColor(swatch)}
              />
            )}
          </For>
          <div class="mx-2 h-5 w-px bg-border" />
          <input
            type="range"
            min={2}
            max={20}
            value={size()}
            class="w-28 accent-primary"
            aria-label="画笔大小"
            onInput={(event) => setSize(Number(event.currentTarget.value))}
          />
        </div>
        <canvas
          ref={setSurface}
          width={img()?.naturalWidth ?? 0}
          height={img()?.naturalHeight ?? 0}
          class="block max-h-[60vh] max-w-full cursor-crosshair touch-none rounded border border-border"
          onPointerDown={begin}
          onPointerMove={move}
          onPointerUp={end}
          onPointerLeave={end}
        />
      </div>
    </Dialog>
  )
}
