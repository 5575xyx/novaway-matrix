import { onCleanup, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { IconButton } from "@novaway/ui/icon-button"
import { useLanguage } from "@/context/language"

export function MaterialsOffice(props: { blob: Blob; format: string; compact?: boolean }) {
  const language = useLanguage()
  const [state, setState] = createStore({ index: 0, count: 0, label: "", pending: true, error: false })
  let viewport!: HTMLDivElement
  let disposed = false
  let close = () => {}
  let release = () => {}
  let draw: (index: number, host: HTMLElement) => Promise<string>
  onCleanup(() => {
    disposed = true
    release()
    close()
  })
  const display = async (index: number) => {
    if (disposed) return
    release()
    release = () => {}
    const host = document.createElement("div")
    host.inert = true
    viewport.replaceChildren(host)
    viewport.scrollTop = 0
    viewport.scrollLeft = 0
    setState({ pending: true, index, label: "", error: false })
    const label = await draw(index, host).catch(() => undefined)
    if (disposed) return
    if (label === undefined) host.remove()
    setState({ pending: false, error: label === undefined, label: label ?? "" })
  }
  const open = async () => {
    if (props.blob.size > 32 * 1024 * 1024) throw Error("Preview limit")
    const data = await props.blob.arrayBuffer()
    if (disposed) return
    if (props.format === "pdf") {
      const [pdf, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")])
      if (disposed) return
      pdf.GlobalWorkerOptions.workerSrc = worker.default
      const base = new URL("/office/pdfjs/", location.href).href
      const task = pdf.getDocument({
        data,
        cMapUrl: base + "cmaps/",
        cMapPacked: true,
        standardFontDataUrl: base + "standard_fonts/",
        wasmUrl: base + "wasm/",
        maxImageSize: 16000000,
      })
      close = () => void task.destroy().catch(() => {})
      const doc = await task.promise
      setState("count", doc.numPages)
      draw = async (index, host) => {
        const page = await doc.getPage(index + 1)
        if (disposed) return ""
        const size = page.getViewport({ scale: 1 })
        const scale = props.compact
          ? Math.min(540 / size.width, 760 / size.height)
          : Math.min(1800 / size.width, 2600 / size.height)
        const view = page.getViewport({ scale })
        const canvas = document.createElement("canvas")
        canvas.width = Math.ceil(view.width)
        canvas.height = Math.ceil(view.height)
        canvas.style.width = "100%"
        host.append(canvas)
        const render = page.render({ canvas, viewport: view })
        release = () => {
          render.cancel()
          page.cleanup()
          canvas.width = 0
        }
        await render.promise
        return ""
      }
    } else if (props.format === "pptx") {
      const ppt = await import("@aiden0z/pptx-renderer")
      const files = await ppt.parseZipLazyMedia(data, ppt.RECOMMENDED_ZIP_LIMITS)
      const deck = await ppt.buildPresentation(files, { lazySlides: true })
      setState("count", deck.slides.length)
      draw = async (index, host) => {
        const slide = deck.slides[index]!
        ppt.materializeSlideNodes(deck, slide)
        const handle = ppt.renderSlide(deck, slide, { externalMedia: "block" })
        host.style.width = deck.width + "px"
        host.style.height = deck.height + "px"
        host.append(handle.element)
        const fit = () => {
          host.style.zoom = String(viewport.clientWidth / deck.width)
        }
        const observer = new ResizeObserver(fit)
        observer.observe(viewport)
        fit()
        release = () => {
          observer.disconnect()
          handle.dispose()
        }
        await handle.ready
        return ""
      }
    } else if (props.format === "docx") {
      const word = await import("docx-preview")
      setState("count", 1)
      draw = async (_, host) => {
        const body = document.createElement("div")
        await word.renderAsync(data, body, body, {
          renderAltChunks: false,
          ignoreFonts: true,
          useBase64URL: true,
          ignoreWidth: true,
          ignoreHeight: true,
          inWrapper: false,
        })
        if (disposed) return ""
        body.querySelectorAll("iframe,object,embed,script,link").forEach((node) => node.remove())
        body.querySelectorAll("a").forEach((node) => node.removeAttribute("href"))
        host.attachShadow({ mode: "open" }).append(body)
        return ""
      }
    } else {
      const xlsx = await import("xlsx")
      const book = xlsx.read(data, {
        type: "array",
        sheetRows: props.compact ? 12 : 100,
        cellHTML: false,
        cellFormula: false,
      })
      setState("count", book.SheetNames.length)
      draw = async (index, host) => {
        const name = book.SheetNames[index]!
        const sheet = book.Sheets[name]!
        const range = xlsx.utils.decode_range(sheet["!ref"] ?? "A1")
        range.e.c = Math.min(range.e.c, range.s.c + (props.compact ? 7 : 25))
        range.e.r = Math.min(range.e.r, range.s.r + 99)
        const table = document.createElement("table")
        const header = table.createTHead().insertRow()
        header.insertCell()
        for (let c = range.s.c; c <= range.e.c; c++) header.insertCell().textContent = xlsx.utils.encode_col(c)
        const body = table.createTBody()
        for (let r = range.s.r; r <= range.e.r; r++) {
          const row = body.insertRow()
          row.insertCell().textContent = String(r + 1)
          for (let c = range.s.c; c <= range.e.c; c++) {
            const cell = sheet[xlsx.utils.encode_cell({ r, c })]
            row.insertCell().textContent = cell ? xlsx.utils.format_cell(cell) : ""
          }
        }
        host.append(table)
        return name + " · " + language.t("sidebar.library.sheetLimit")
      }
    }
    if (!state.count) throw Error("Empty document")
    await display(0)
  }
  onMount(
    () =>
      void open().catch(() => {
        if (!disposed) setState({ pending: false, error: true })
      }),
  )
  return (
    <section data-office-preview={props.format}>
      <Show when={!props.compact}>
        <div class="flex items-center gap-2 mb-2 text-ui-xs text-foreground-subtle" role="status">
          <span class="truncate flex-1">{state.pending ? language.t("common.loading") : state.label}</span>
          <Show when={state.count > 1}>
            <IconButton
              icon="arrow-left"
              size="small"
              variant="ghost"
              aria-label={language.t("sidebar.library.previous")}
              disabled={state.pending || !state.index}
              onClick={() => void display(state.index - 1)}
            />
            {state.index + 1} / {state.count}
            <IconButton
              icon="arrow-right"
              size="small"
              variant="ghost"
              aria-label={language.t("sidebar.library.next")}
              disabled={state.pending || state.index + 1 >= state.count}
              onClick={() => void display(state.index + 1)}
            />
          </Show>
        </div>
      </Show>
      <Show when={state.error}>
        <p class="text-center py-6">{language.t("sidebar.library.noPreview")}</p>
      </Show>
      <div ref={viewport} class="lib-office" hidden={state.error} />
    </section>
  )
}
