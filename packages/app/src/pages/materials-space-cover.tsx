import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { FileIcon } from "@novaway/ui/file-icon"
import { MaterialsOffice } from "./materials-space-office"
import { materialCategory, type MaterialsAsset } from "./materials-space-model"

// Limit simultaneous reads to two, even when the grid is being scrolled quickly.
const pending = new Set<() => Promise<void>>()
let active = 0
function pump() {
  const job = pending.values().next().value
  if (!job || active >= 2) return
  pending.delete(job)
  active++
  void job().finally(() => {
    active--
    pump()
  })
}

export function MaterialsCover(props: { asset: MaterialsAsset; read: () => Promise<Blob | string>; open: () => void }) {
  const category = materialCategory(props.asset)
  const office = category === "pdf" ? "pdf" : /\.(docx|xlsx|pptx)$/i.exec(props.asset.name)?.[1]?.toLowerCase()
  const [content, setContent] = createSignal<{ image?: string; text?: string; file?: Blob }>()
  let root!: HTMLButtonElement
  let generation = 0
  const clear = () => {
    generation++
    pending.delete(load)
    const url = content()?.image
    if (url) URL.revokeObjectURL(url)
    setContent(undefined)
  }
  const load = async () => {
    const current = generation
    const file = await props.read().catch(() => undefined)
    if (current !== generation || !file || typeof file === "string" || file.size > 12 * 1024 * 1024) return
    if (office) return void setContent({ file })
    if (/^image\/(png|jpeg|gif|webp|bmp|avif)$/i.test(file.type))
      return void setContent({ image: URL.createObjectURL(file) })
    if (
      file.type.startsWith("text/") ||
      /\.(txt|md|csv|tsv)$/i.test(props.asset.name) ||
      category === "code" ||
      category === "web"
    ) {
      const text = await file
        .slice(0, 1600)
        .text()
        .catch(() => "")
      if (current === generation && text.trim()) setContent({ text })
    }
  }
  onMount(() => {
    if (
      !office &&
      !["image", "code", "web"].includes(category) &&
      !props.asset.mime.startsWith("text/") &&
      !/\.(txt|md|csv|tsv)$/i.test(props.asset.name)
    )
      return
    if ("size" in props.asset && typeof props.asset.size === "number" && props.asset.size > 12 * 1024 * 1024) return
    const observer = new IntersectionObserver((entries) => {
      if (!entries.at(-1)?.isIntersecting) return clear()
      pending.add(load)
      pump()
    })
    observer.observe(root)
    onCleanup(() => {
      observer.disconnect()
      clear()
    })
  })
  return (
    <button type="button" class="lib-thumbnail" ref={root} onClick={props.open} aria-label={props.asset.name}>
      <Show when={content()} fallback={<FileIcon node={{ path: props.asset.name, type: "file" }} class="size-12" />}>
        {(item) => (
          <>
            <Show when={item().image}>{(url) => <img src={url()} alt="" onError={clear} />}</Show>
            <Show when={item().text}>{(text) => <pre>{text()}</pre>}</Show>
            <Show when={item().file}>{(blob) => <MaterialsOffice blob={blob()} format={office!} compact />}</Show>
          </>
        )}
      </Show>
    </button>
  )
}
