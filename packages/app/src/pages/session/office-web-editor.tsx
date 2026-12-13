import { createMemo, createSignal, Show } from "solid-js"
import { Icon } from "@novaway/ui/icon"
import { useGlobalSDK } from "@/context/global-sdk"
import { useSDK } from "@/context/sdk"
import type { OfficeArtifact } from "./office-artifact"
import { bytesToBase64 } from "./office-export"

export function OfficeWebEditor(props: {
  artifact: OfficeArtifact
  onClose: () => void
  onSaved?: (path: string) => void
}) {
  const globalSDK = useGlobalSDK()
  const sdk = useSDK()
  const [html, setHtml] = createSignal(extractHtml(props.artifact.body))
  const [message, setMessage] = createSignal("")
  const [messageKind, setMessageKind] = createSignal<"success" | "error">("success")
  const [saving, setSaving] = createSignal(false)
  const preview = createMemo(() => html())

  async function save() {
    const bytes = new TextEncoder().encode(preview())
    const filename = `${props.artifact.title || "网页看板"}.html`
    const result = await globalSDK.client.office.artifact.save({
      directory: sdk.directory,
      kind: "web",
      filename,
      mime: "text/html",
      contentBase64: bytesToBase64(bytes),
    })
    const path = result.data?.path ?? filename
    props.onSaved?.(path)
    return path
  }

  function saveFile() {
    if (saving()) return
    setSaving(true)
    setMessage("")
    void save().then(
      (path) => {
        setSaving(false)
        setMessageKind("success")
        setMessage(`已保存：${path}`)
      },
      () => {
        setSaving(false)
        setMessageKind("error")
        setMessage("保存失败，请检查连接后重试")
      },
    )
  }

  return (
    <div class="flex max-h-[80vh] w-full max-w-5xl flex-col gap-4 p-5">
      <div class="flex items-center justify-between gap-3">
        <div>
          <div class="text-16-medium text-foreground">网页看板预览</div>
          <div class="mt-1 text-12-regular text-foreground-subtle">修改 HTML 后实时预览，可保存到办公产物库</div>
        </div>
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="h-8 rounded-[7px] border border-interactive-base/40 bg-surface-interactive-weak px-3 text-12-medium text-interactive-base"
            disabled={saving()}
            onClick={saveFile}
          >
            {saving() ? "保存中…" : "保存 HTML"}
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

      <div class="grid min-h-[520px] grid-cols-1 gap-4 lg:grid-cols-2">
        <div class="flex flex-col gap-2">
          <div class="text-12-medium text-foreground">HTML</div>
          <textarea
            value={html()}
            onInput={(event) => setHtml(event.currentTarget.value)}
            class="min-h-[480px] w-full flex-1 resize-y rounded-[8px] border border-border bg-background p-3 font-mono text-12-regular leading-relaxed text-foreground outline-none"
          />
        </div>
        <div class="flex flex-col gap-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-12-medium text-foreground">实时预览</span>
            <Show when={message()}>
              <span
                role={messageKind() === "error" ? "alert" : "status"}
                aria-live={messageKind() === "error" ? "assertive" : "polite"}
                class={`text-11-regular ${messageKind() === "error" ? "text-critical-base" : "text-interactive-base"}`}
              >
                {message()}
              </span>
            </Show>
          </div>
          {/* iframe 展示网页文档本身，白底与内嵌 HTML 的纸面内容一致，不跟随 App 主题。 */}
          <iframe
            title="网页看板预览"
            sandbox=""
            referrerPolicy="no-referrer"
            class="min-h-[480px] w-full flex-1 rounded-[8px] border border-border bg-white"
            srcdoc={preview()}
          />
        </div>
      </div>
    </div>
  )
}

function extractHtml(body: string) {
  const fenced = body.match(/```html\s*([\s\S]*?)```/i)
  if (fenced?.[1]?.trim()) return fenced[1].trim()
  const direct = body.match(/^<!DOCTYPE html[\s\S]*<\/html>\s*$/im)
  if (direct?.[0]) return direct[0].trim()
  // These defaults style the generated HTML document shown inside the sandboxed iframe;
  // they are document content colors, not App surfaces, and intentionally remain theme-independent.
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(propsTitle(body))}</title>
<style>
body { font-family: -apple-system, "Segoe UI", sans-serif; margin: 0; padding: 32px; background: #f8fafc; color: #0f172a; }
.card { max-width: 960px; margin: 0 auto; background: white; border: 1px solid #e2e8f0; border-radius: 12px; padding: 24px; }
table { width: 100%; border-collapse: collapse; margin-top: 16px; }
th, td { text-align: left; padding: 10px 12px; border-bottom: 1px solid #e2e8f0; }
</style>
</head>
<body>
<div class="card"><pre>${escapeHtml(body.replace(/#{1,6}\s*/g, ""))}</pre></div>
</body>
</html>`
}

function propsTitle(body: string) {
  return (
    body
      .split("\n")
      .map((line) => line.trim().match(/^#\s+(.+)$/)?.[1])
      .find(Boolean) ?? "网页看板"
  )
}

function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}
