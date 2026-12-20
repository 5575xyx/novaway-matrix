import { createResource, createSignal, For, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@novaway/ui/button"
import { useLanguage } from "@/context/language"
import { MaterialsOffice } from "./materials-space-office"
import { workbookFile, type OfficeFormat } from "./materials-space-office-editor"
import type { DuplicateFile, VersionFile } from "./materials-space-versions"
import { copyExtension } from "./materials-space-copies"

type Source = VersionFile & { name: string }

export function MaterialsConvert(props: { current: () => Source; disabled: boolean; duplicate: DuplicateFile }) {
  const lang = useLanguage()
  const [source, setSource] = createSignal<Source>()
  return (
    <>
      <Button variant="ghost" disabled={props.disabled} onClick={() => setSource(props.current())}>
        {lang.t("sidebar.library.convert")}
      </Button>
      <Show when={source()} keyed>
        {(item) => <ConvertDialog item={item} duplicate={props.duplicate} close={() => setSource(undefined)} />}
      </Show>
    </>
  )
}

function ConvertDialog(props: { item: Source; duplicate: DuplicateFile; close: () => void }) {
  const lang = useLanguage()
  const item = props.item
  const ext = copyExtension(item.name)
  const stem = item.name.slice(0, item.name.length - ext.length)
  const doc = item.document
  const title = doc?.title.trim() || stem
  const formats: OfficeFormat[] = /^\.(csv|tsv)$/i.test(ext)
    ? ["xlsx"]
    : doc?.template === "todo"
      ? ["docx", "xlsx", "pptx"]
      : ["docx", "pptx"]
  const [state, setState] = createStore({ format: formats[0]!, saving: false, failed: false })
  let dialog!: HTMLDialogElement
  onMount(() => dialog.showModal())
  const convert = async (format: OfficeFormat) => {
    if (item.blob.size > 2 * 1024 * 1024) throw Error("Too large")
    const body = new TextDecoder("utf-8", { fatal: true }).decode(await item.blob.arrayBuffer()).replace(/\r\n?/g, "\n")
    if (format === "xlsx") {
      if (doc?.template === "plan") return workbookFile(title, doc.rows)
      if (doc?.template === "todo") {
        const rows = [lang.t("sidebar.library.taskColumns").split(",")]
        let group = ""
        for (const [key, text] of doc.rows) {
          if (key === "heading") group = text
          else rows.push([text, group, lang.t(key === "x" ? "sidebar.library.done" : "sidebar.library.pending")])
        }
        return workbookFile(title, rows)
      }
      return workbookFile(title, parseDelimited(body, ext.toLowerCase() === ".tsv" ? "\t" : ","))
    }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body)) throw Error("Invalid text")
    const { createOfficeExportFile } = await import("./session/office-export")
    const slides = format === "pptx" ? outline(title, body) : []
    const file = createOfficeExportFile(
      { filename: stem + "." + format, title, memory: "", body, slides },
      { outlineSlides: true },
    )
    return new Blob([new Uint8Array(file.bytes)], { type: file.mime })
  }
  const [output] = createResource(
    () => state.format,
    (format) => convert(format).catch(() => undefined),
  )
  return (
    <dialog
      ref={dialog}
      class="lib-convert bg-background text-foreground"
      aria-label={lang.t("sidebar.library.convert")}
      onCancel={(e) => {
        if (state.saving) e.preventDefault()
      }}
      onClose={props.close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <strong class="truncate">
        {stem}.{state.format}
      </strong>
      <div class="flex flex-wrap gap-2">
        <For each={formats}>
          {(format) => (
            <button
              class="lib-tab"
              disabled={state.saving}
              aria-pressed={state.format === format}
              onClick={() => setState({ format, failed: false })}
            >
              {lang.t(`sidebar.library.${format}`)}
            </button>
          )}
        </For>
      </div>
      <div class="lib-version-preview">
        <Show when={!output.loading} fallback={lang.t("common.loading")}>
          <Show when={output()} keyed fallback={lang.t("sidebar.library.convertError")}>
            {(blob) => <MaterialsOffice blob={blob} format={state.format} />}
          </Show>
        </Show>
      </div>
      <footer class="flex flex-wrap gap-2 items-center">
        <p class="flex-1 min-w-40 text-ui-xs text-foreground-subtle" role="status">
          {lang.t(state.failed ? "sidebar.library.storageError" : "sidebar.library.convertHint")}
        </p>
        <Button variant="ghost" disabled={state.saving} onClick={() => dialog.close()}>
          {lang.t("common.cancel")}
        </Button>
        <Button
          variant="primary"
          disabled={state.saving || output.loading || !output()}
          onClick={async () => {
            const blob = output()
            if (!blob || state.saving || output.loading) return
            setState({ saving: true, failed: false })
            if (!(await props.duplicate(stem + "." + state.format, { blob }))) setState({ saving: false, failed: true })
          }}
        >
          {lang.t("sidebar.library.createAndEdit")}
        </Button>
      </footer>
    </dialog>
  )
}

function outline(title: string, body: string) {
  const lines = body.split("\n")
  const cover = lines[0]?.match(/^#\s+(.+)/)
  if (cover) lines.shift()
  const slides = [{ index: 1, title: cover?.[1] || title, content: "" }]
  let heading = ""
  let page: string[] = []
  const flush = () => {
    if (slides.length >= 200) throw Error("Too many slides")
    slides.push({ index: slides.length + 1, title: heading || title, content: page.join("\n") })
    page = []
  }
  for (const line of lines) {
    if (!line.trim()) continue
    const section = line.match(/^#{1,3}\s+(.+)/)
    if (section) {
      if (page.length || heading) flush()
      heading = section[1]!
      continue
    }
    for (const part of line.match(/.{1,32}/gu) ?? []) {
      if (page.length === 8) flush()
      page.push(part)
    }
  }
  if (page.length || heading) flush()
  return slides
}

function parseDelimited(body: string, separator: string) {
  const rows: string[][] = []
  let row: string[] = []
  let quoted = false
  let value = ""
  let count = 0
  const push = () => {
    if (++count > 100000 || row.length >= 16384 || value.length > 32767) throw Error("Sheet too large")
    row.push(value)
    value = ""
  }
  for (let i = 0; i < body.length; i++) {
    const char = body[i]
    if (char === '"' && (quoted || !value)) {
      if (quoted && body[i + 1] === '"') {
        value += '"'
        i++
      } else quoted = !quoted
      continue
    }
    if (!quoted && (char === separator || char === "\n")) {
      push()
      if (char === "\n") {
        rows.push(row)
        row = []
      }
      continue
    }
    value += char
  }
  if (quoted) throw Error("Unclosed field")
  if (row.length || !body.endsWith("\n")) {
    push()
    rows.push(row)
  }
  return rows
}
