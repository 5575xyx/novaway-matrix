import { createEffect, createSignal, Show } from "solid-js"
import { Icon } from "@novaway/ui/icon"
import { useGlobalSDK } from "@/context/global-sdk"
import { useSDK } from "@/context/sdk"
import type { OfficeArtifact } from "./office-artifact"

export function OfficeDesignEditor(props: {
  artifact: OfficeArtifact
  onClose: () => void
  onSaved?: (path: string) => void
}) {
  const globalSDK = useGlobalSDK()
  const sdk = useSDK()
  const [title, setTitle] = createSignal(props.artifact.title || "新品发布")
  const [subtitle, setSubtitle] = createSignal("2026 秋季新品 · 抢先体验")
  // 下列颜色是生成内容的初始画布配色，会写入 Office 文档，不属于 App UI 主题。
  const [accent, setAccent] = createSignal("#10b981")
  const [background, setBackground] = createSignal("#0f172a")
  const [textColor, setTextColor] = createSignal("#ffffff")
  const [layout, setLayout] = createSignal<"landscape" | "portrait">("landscape")
  const [message, setMessage] = createSignal("")
  const [messageKind, setMessageKind] = createSignal<"success" | "error">("success")
  const [saving, setSaving] = createSignal(false)
  let canvasRef: HTMLCanvasElement | undefined

  createEffect(() => {
    const canvas = canvasRef
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    const width = layout() === "landscape" ? 1280 : 720
    const height = layout() === "landscape" ? 720 : 1280
    canvas.width = width
    canvas.height = height
    ctx.fillStyle = background()
    ctx.fillRect(0, 0, width, height)

    ctx.fillStyle = accent()
    ctx.fillRect(0, 0, 16, height)
    ctx.fillRect(width - 16, 0, 16, height)

    ctx.textBaseline = "middle"
    ctx.textAlign = "center"
    ctx.fillStyle = textColor()
    ctx.font = layout() === "landscape" ? "700 76px sans-serif" : "700 68px sans-serif"
    const titleLineHeight = 92
    const titleLines = wrapText(ctx, title(), width * 0.72)
    const titleY = Math.max(
      height * 0.2,
      height * 0.38 - ((titleLines.length - 1) * titleLineHeight) / 2,
    )
    titleLines.forEach((line, index) => ctx.fillText(line, width / 2, titleY + index * titleLineHeight))

    const dividerY = Math.max(height * 0.58, titleY + (titleLines.length - 1) * titleLineHeight + 56)
    ctx.fillStyle = accent()
    ctx.fillRect(width * 0.22, dividerY, width * 0.56, 6)

    ctx.fillStyle = textColor()
    ctx.font = "500 30px sans-serif"
    const subtitleLayout = (() => {
      const lines = wrapText(ctx, subtitle(), width * 0.64)
      if (lines.length <= 2) return { lines, lineHeight: 42 }
      ctx.font = "500 24px sans-serif"
      return { lines: wrapText(ctx, subtitle(), width * 0.64), lineHeight: 34 }
    })()
    subtitleLayout.lines.forEach((line, index) =>
      ctx.fillText(line, width / 2, dividerY + 64 + index * subtitleLayout.lineHeight),
    )

    ctx.fillStyle = "rgba(255,255,255,0.68)"
    ctx.font = "500 20px sans-serif"
    ctx.fillText("NovaWay Office", width / 2, height * 0.9)
  })

  function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number) {
    return text.split(/\r?\n/).flatMap((paragraph) => {
      const wrapped: string[] = []
      let line = ""
      for (const character of Array.from(paragraph)) {
        const candidate = line + character
        if (line && ctx.measureText(candidate).width > maxWidth) {
          const space = line.lastIndexOf(" ")
          if (space > 0) {
            wrapped.push(line.slice(0, space).trimEnd())
            line = line.slice(space + 1) + character
            continue
          }
          wrapped.push(line)
          line = character
          continue
        }
        line = candidate
      }
      wrapped.push(line.trimEnd())
      return wrapped
    })
  }

  async function exportPng() {
    const canvas = canvasRef
    if (!canvas) return
    const dataUrl = canvas.toDataURL("image/png")
    const base64 = dataUrl.split(",")[1] ?? ""
    const filename = `${title() || "视觉设计"}.png`
    const result = await globalSDK.client.office.artifact.save({
      directory: sdk.directory,
      kind: "design",
      filename,
      mime: "image/png",
      contentBase64: base64,
    })
    const path = result.data?.path ?? filename
    props.onSaved?.(path)
    return path
  }

  function savePng() {
    if (saving()) return
    setSaving(true)
    setMessage("")
    void exportPng().then(
      (path) => {
        setSaving(false)
        setMessageKind(path ? "success" : "error")
        setMessage(path ? `已保存：${path}` : "无法生成 PNG，请重试")
      },
      () => {
        setSaving(false)
        setMessageKind("error")
        setMessage("保存失败，请检查连接后重试")
      },
    )
  }

  return (
    <div class="flex max-h-[84vh] w-full max-w-4xl flex-col gap-4 p-5">
      <div class="flex items-center justify-between gap-3">
        <div>
          <div class="text-16-medium text-foreground">视觉设计画布</div>
          <div class="mt-1 text-12-regular text-foreground-subtle">调整文案与配色后导出 PNG</div>
        </div>
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="h-8 rounded-[7px] border border-interactive-base/40 bg-surface-interactive-weak px-3 text-12-medium text-interactive-base"
            disabled={saving()}
            onClick={savePng}
          >
            {saving() ? "保存中…" : "保存 PNG"}
          </button>
          <button
            type="button"
            class="grid size-8 place-items-center rounded-[7px] border border-border text-foreground-subtle"
            onClick={props.onClose}
          >
            <Icon name="close" size="small" />
          </button>
        </div>
      </div>

      <Show when={message()}>
        <div
          role={messageKind() === "error" ? "alert" : "status"}
          aria-live={messageKind() === "error" ? "assertive" : "polite"}
          class={`text-11-regular ${messageKind() === "error" ? "text-critical-base" : "text-interactive-base"}`}
        >
          {message()}
        </div>
      </Show>

      <div class="grid grid-cols-1 gap-4 lg:grid-cols-[260px_1fr]">
        <div class="flex flex-col gap-3">
          <label class="flex flex-col gap-1 text-12-medium text-foreground-subtle">
            主标题
            <input
              value={title()}
              onInput={(event) => setTitle(event.currentTarget.value)}
              class="h-9 rounded-[7px] border border-border bg-background px-3 text-12-regular text-foreground outline-none"
            />
          </label>
          <label class="flex flex-col gap-1 text-12-medium text-foreground-subtle">
            副标题
            <input
              value={subtitle()}
              onInput={(event) => setSubtitle(event.currentTarget.value)}
              class="h-9 rounded-[7px] border border-border bg-background px-3 text-12-regular text-foreground outline-none"
            />
          </label>
          <label class="flex flex-col gap-1 text-12-medium text-foreground-subtle">
            强调色
            <input
              type="color"
              value={accent()}
              onInput={(event) => setAccent(event.currentTarget.value)}
              class="h-9 rounded-[7px] border border-border bg-background"
            />
          </label>
          <label class="flex flex-col gap-1 text-12-medium text-foreground-subtle">
            背景色
            <input
              type="color"
              value={background()}
              onInput={(event) => setBackground(event.currentTarget.value)}
              class="h-9 rounded-[7px] border border-border bg-background"
            />
          </label>
          <label class="flex flex-col gap-1 text-12-medium text-foreground-subtle">
            文字色
            <input
              type="color"
              value={textColor()}
              onInput={(event) => setTextColor(event.currentTarget.value)}
              class="h-9 rounded-[7px] border border-border bg-background"
            />
          </label>
          <div class="grid grid-cols-2 gap-2">
            <button
              type="button"
              class="h-9 rounded-[7px] border border-border text-12-medium text-foreground-subtle"
              classList={{
                "border-interactive-base/40 bg-surface-interactive-weak text-interactive-base":
                  layout() === "landscape",
              }}
              onClick={() => setLayout("landscape")}
            >
              横版
            </button>
            <button
              type="button"
              class="h-9 rounded-[7px] border border-border text-12-medium text-foreground-subtle"
              classList={{
                "border-interactive-base/40 bg-surface-interactive-weak text-interactive-base": layout() === "portrait",
              }}
              onClick={() => setLayout("portrait")}
            >
              竖版
            </button>
          </div>
          <Show when={message()}>
            <span class="text-11-regular text-interactive-base">{message()}</span>
          </Show>
        </div>

        <div class="overflow-auto rounded-[8px] border border-border bg-[var(--background-weak)] p-4">
          <canvas
            ref={canvasRef}
            class="mx-auto max-w-full rounded-[8px] shadow-[0_20px_60px_color-mix(in_srgb,var(--shadow-color)_35%,transparent)]"
          />
        </div>
      </div>
    </div>
  )
}
