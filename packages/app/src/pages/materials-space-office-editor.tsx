import type { RevisionSource } from "./materials-space-revision"
import { EditorFilename } from "./materials-space-rename"
import { MaterialsVersions, type DuplicateFile } from "./materials-space-versions"
import { showToast } from "@novaway/ui/toast"
import { MaterialsAssist } from "./materials-space-assist"
import { onCleanup, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@novaway/ui/button"
import { IconButton } from "@novaway/ui/icon-button"
import { useLanguage } from "@/context/language"
import { officeEditorMountFor } from "./session/office-editor-host"
import { createOfficeEditorLifecycle } from "./session/office-editor-lifecycle"
import { CopyConflict, writeCopyContent, type LocalCopy } from "./materials-space-copies"

export const officeFormats = ["docx", "pptx", "xlsx"] as const
export type OfficeFormat = (typeof officeFormats)[number]

export async function workbookFile(title: string, rows: string[][]) {
  const xlsx = await import("xlsx")
  const book = xlsx.utils.book_new()
  const sheet = xlsx.utils.aoa_to_sheet(rows)
  const columns = rows.reduce((count, row) => Math.max(count, row.length), 0)
  sheet["!cols"] = Array.from({ length: columns }, (_, i) => ({ wch: i === 0 ? 40 : 20 }))
  if (sheet["!ref"]) sheet["!autofilter"] = { ref: sheet["!ref"] }
  const name =
    title
      .replace(/[\\/?*\[\]:]/g, " ")
      .trim()
      .slice(0, 31)
      .replace(/^'|'$/g, "") || "Sheet1"
  xlsx.utils.book_append_sheet(book, sheet, name)
  return new Blob([xlsx.write(book, { type: "array", bookType: "xlsx" })], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  })
}

export async function newOfficeFile(format: OfficeFormat, title: string, sections: string[] = []) {
  if (format === "xlsx") {
    if (sections.length) return workbookFile(title, [sections])
    const response = await fetch("/office/blank.xlsx")
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (!response.ok || bytes[0] !== 80 || bytes[1] !== 75) throw Error("Missing workbook")
    return new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
  }
  const { createOfficeExportFile } = await import("./session/office-export")
  const file = createOfficeExportFile(
    {
      filename: title + "." + format,
      title,
      memory: "",
      body: format === "docx" ? ["# " + title, ...sections.map((section) => "## " + section + "\n")].join("\n\n") : "",
      slides:
        format === "pptx"
          ? [title, ...sections].map((heading, i) => ({
              index: i + 1,
              title: heading,
              content: i === 0 ? sections.join("\n") : "",
            }))
          : [],
    },
    { outlineSlides: true },
  )
  return new Blob([new Uint8Array(file.bytes)], { type: file.mime })
}

export function MaterialsOfficeEditor(props: {
  copy: LocalCopy
  blob: Blob
  onSave: (copy: LocalCopy) => void
  onRename: (name: string) => Promise<boolean>
  duplicate: DuplicateFile
  onBack: () => void
  onReplace: (next: RevisionSource, previous: RevisionSource) => void
  undo?: () => void
  busy: boolean
  onAttach: (copy: LocalCopy, blob: Blob, instruction?: string) => void
}) {
  const language = useLanguage()
  const [state, setState] = createStore({
    loading: true,
    failed: false,
    dirty: false,
    saving: false,
    error: false,
    conflict: false,
    copying: false,
  })
  let host!: HTMLDivElement
  let copy = props.copy
  let blob = props.blob
  let editor: ReturnType<typeof createOfficeEditorLifecycle> | undefined
  let disposed = false
  let timer: ReturnType<typeof setTimeout>
  const save = async () => {
    clearTimeout(timer)
    if (!editor || state.saving || disposed || state.conflict || state.copying) return
    setState({ saving: true, error: false })
    await editor.save().catch(() => setState("error", true))
    setState("saving", false)
    if (state.dirty && !state.error && !disposed) {
      clearTimeout(timer)
      timer = setTimeout(() => void save(), 1300)
    }
  }
  const start = async () => {
    const mount = officeEditorMountFor(copy.name)
    if (!mount) throw Error("Unsupported format")
    const bytes = new Uint8Array(await blob.arrayBuffer())
    if (disposed) return
    editor = createOfficeEditorLifecycle({
      context: { container: host, name: copy.name, bytes },
      mount,
      onDirty(dirty) {
        setState("dirty", dirty)
        clearTimeout(timer)
        if (dirty && !disposed && !state.conflict) timer = setTimeout(() => void save(), 1300)
      },
      write: async (bytes) => {
        const next = new Blob([new Uint8Array(bytes)], { type: copy.mime })
        copy = await writeCopyContent(copy, next, undefined, "edit", copy.savedAt === props.copy.savedAt).catch(
          (error) => {
            setState({ error: true, conflict: error instanceof CopyConflict })
            throw error
          },
        )
        blob = next
        setState("error", false)
        props.onSave(copy)
      },
    })
    await editor.ready
  }
  let discard = false
  const rescue = async () => {
    if (!editor || editor.busy() || state.copying || props.busy) return
    clearTimeout(timer)
    setState("copying", true)
    const bytes = await editor.snapshot().catch(() => undefined)
    if (disposed) return
    if (!bytes) {
      setState("copying", false)
      return showToast({ variant: "error", title: language.t("sidebar.library.exportFailed") })
    }
    discard = true
    const created = await props.duplicate(copy.name, { blob: new Blob([new Uint8Array(bytes)], { type: copy.mime }) })
    if (!created) {
      discard = false
      setState("copying", false)
    }
  }
  const leave = async (attach = false, instruction?: string) => {
    if (state.saving || state.copying || props.busy || editor?.busy()) return
    if (state.dirty) await save()
    if (state.dirty && (attach || !window.confirm(language.t("sidebar.library.discard")))) return
    if (attach) return props.onAttach(copy, blob, instruction)
    discard = state.dirty
    props.onBack()
  }
  const download = async () => {
    if (state.saving || editor?.busy()) return
    const snapshot = state.dirty ? await editor?.snapshot().catch(() => undefined) : undefined
    if (state.dirty && !snapshot) {
      showToast({ variant: "error", title: language.t("sidebar.library.exportFailed") })
      return
    }
    const link = document.createElement("a")
    link.href = URL.createObjectURL(snapshot ? new Blob([new Uint8Array(snapshot)], { type: copy.mime }) : blob)
    link.download = copy.name
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  }
  const unload = (e: BeforeUnloadEvent) => {
    if (!state.dirty) return
    e.preventDefault()
    e.returnValue = true
  }
  onMount(() => {
    window.addEventListener("beforeunload", unload)
    void start()
      .catch(() => setState("failed", true))
      .finally(() => setState("loading", false))
  })
  onCleanup(() => {
    disposed = true
    clearTimeout(timer)
    window.removeEventListener("beforeunload", unload)
    const active = editor
    if (!active) return
    if (discard || (!active.dirty() && !active.busy())) return active.dispose()
    void active
      .save()
      .then(async () => {
        if (active.dirty()) await active.save()
        if (active.dirty()) throw Error("Unsaved changes")
      })
      .catch(() =>
        showToast({ variant: "error", title: language.t("sidebar.library.writeError"), description: copy.name }),
      )
      .finally(() => active.dispose())
  })
  return (
    <section
      class="flex flex-col h-full min-h-0"
      data-library-office
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault()
          e.stopPropagation()
          void save()
        }
      }}
    >
      <header class="flex items-center flex-wrap gap-2 p-2 border-b border-border">
        <IconButton
          icon="arrow-left"
          variant="ghost"
          disabled={state.saving || props.busy || state.copying}
          aria-label={language.t("common.back")}
          onClick={() => void leave()}
        />
        <Show when={props.undo}>
          <Button
            variant="ghost"
            disabled={props.busy || state.dirty || state.saving || state.loading}
            onClick={() => props.undo?.()}
          >
            {language.t("sidebar.library.undo")}
          </Button>
        </Show>
        <EditorFilename
          name={copy.name}
          disabled={props.busy || state.saving || state.dirty || state.loading}
          onRename={async (name) => {
            if (!(await props.onRename(name))) return false
            copy = { ...copy, name }
            return true
          }}
        />
        <span class="flex-1" />
        <span role="status" class="text-ui-xs text-foreground-subtle">
          {language.t(
            state.failed
              ? "sidebar.library.editorError"
              : state.loading
                ? "common.loading"
                : state.saving
                  ? "common.saving"
                  : state.error
                    ? state.conflict
                      ? "sidebar.library.copyConflict"
                      : "sidebar.library.writeError"
                    : state.dirty
                      ? "common.unsaved"
                      : "sidebar.library.autosaved",
          )}
        </span>
        <Show when={state.error && state.dirty}>
          <Button
            variant="primary"
            disabled={state.saving || props.busy || state.copying}
            onClick={() => void rescue()}
          >
            {language.t("sidebar.library.rescueCopy")}
          </Button>
        </Show>
        <Button disabled={state.saving || !state.dirty || state.conflict || state.copying} onClick={() => void save()}>
          {language.t("common.save")}
        </Button>
        <MaterialsVersions
          current={() => ({ copy, blob })}
          disabled={props.busy || state.saving || state.dirty || state.loading}
          duplicate={props.duplicate}
        />
        <Button variant="ghost" disabled={state.saving} onClick={() => void download()}>
          {language.t(state.dirty ? "sidebar.library.downloadDraft" : "sidebar.library.download")}
        </Button>
        <Button
          variant="secondary"
          disabled={props.busy || state.saving || state.copying || state.conflict}
          onClick={() => void leave(true)}
        >
          {language.t("sidebar.materialsAddToChat")}
        </Button>
      </header>
      <div data-office-editor-host="" inert={state.copying || props.busy} class="relative min-h-0 min-w-0 flex-1">
        <div ref={host} class="h-full w-full" />
      </div>
      <MaterialsAssist
        onReplace={props.onReplace}
        current={() => ({ copy, blob: blob })}
        copy={copy}
        disabled={props.busy || state.loading || state.failed || state.saving || state.dirty}
        onContinue={(instruction) => void leave(true, instruction)}
      />
    </section>
  )
}
