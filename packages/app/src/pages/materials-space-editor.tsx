import type { RevisionSource } from "./materials-space-revision"
import { MaterialsAssist } from "./materials-space-assist"
import { For, Index, Show, createSignal } from "solid-js"
import { createStore, unwrap } from "solid-js/store"
import { Button } from "@novaway/ui/button"
import { IconButton } from "@novaway/ui/icon-button"
import { useLanguage } from "@/context/language"
import { documentFile, writeDocument, type LocalCopy, type LibraryDocument } from "./materials-space-copies"

export function MaterialsEditor(props: {
  copy: LocalCopy
  document: LibraryDocument
  onSave: (copy: LocalCopy) => void
  onBack: () => void
  onReplace: (next: RevisionSource, previous: RevisionSource) => void
  undo?: () => void
  busy: boolean
  onAttach: (copy: LocalCopy, instruction?: string) => void
}) {
  const language = useLanguage()
  const [doc, setDoc] = createStore(structuredClone(props.document))
  const [status, setStatus] = createSignal<"saving" | "saved" | "error">("saved")
  const sheet = doc.template === "plan"
  const todo = doc.template === "todo"
  let copy = props.copy
  let pending = false
  const save = async () => {
    pending = true
    if (status() === "saving") return
    setStatus("saving")
    while (pending) {
      pending = false
      const updated = await writeDocument(copy, structuredClone(unwrap(doc))).catch(() => undefined)
      if (!updated) {
        setStatus("error")
        return
      }
      copy = updated
      props.onSave(updated)
    }
    setStatus("saved")
  }
  const add = () => {
    setDoc("rows", doc.rows.length, sheet ? ["", "", "", ""] : ["", ""])
    void save()
  }
  const download = () => {
    const link = window.document.createElement("a")
    link.href = URL.createObjectURL(documentFile(doc))
    link.download = copy.name
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  }
  const back = () => {
    if (status() === "error" && !window.confirm(language.t("sidebar.library.discard"))) return
    props.onBack()
  }
  return (
    <section
      class="lib-editor"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === "s") {
          e.preventDefault()
          void save()
        }
      }}
    >
      <header class="flex flex-wrap items-center gap-3">
        <IconButton
          icon="arrow-left"
          variant="ghost"
          disabled={status() === "saving"}
          aria-label={language.t("common.back")}
          onClick={back}
        />
        <Show when={props.undo}>
          <Button variant="ghost" disabled={props.busy || status() !== "saved"} onClick={() => props.undo?.()}>
            {language.t("sidebar.library.undo")}
          </Button>
        </Show>
        <strong class="truncate">{props.copy.name}</strong>
        <span class="flex-1" />
        <span role="status" class="text-ui-xs text-foreground-subtle">
          {language.t(
            status() === "saved"
              ? "sidebar.library.autosaved"
              : status() === "saving"
                ? "common.saving"
                : "sidebar.library.writeError",
          )}
        </span>
        <Show when={status() === "error"}>
          <Button onClick={() => void save()}>{language.t("common.save")}</Button>
        </Show>
        <Button variant="ghost" onClick={download}>
          {language.t("sidebar.library.download")}
        </Button>
        <Button variant="secondary" disabled={status() !== "saved"} onClick={() => props.onAttach(copy)}>
          {language.t("sidebar.materialsAddToChat")}
        </Button>
      </header>
      <article data-sheet={sheet}>
        <Show when={!sheet}>
          <input
            class="lib-title"
            aria-label={props.copy.name}
            value={doc.title}
            onInput={(e) => {
              setDoc("title", e.currentTarget.value)
              void save()
            }}
          />
        </Show>
        <Show when={todo}>
          <div class="lib-progress">
            <progress max={doc.rows.length || 1} value={doc.rows.filter((row) => row[0]).length} />
            {language.t("sidebar.library.progress", {
              done: doc.rows.filter((row) => row[0]).length,
              total: doc.rows.length,
            })}
          </div>
        </Show>
        <div class="overflow-x-auto">
          <For each={doc.rows}>
            {(row, i) => {
              const change = (column: number, value: string) => {
                setDoc("rows", i(), column, value)
                void save()
              }
              return (
                <div class="lib-edit-row">
                  <Show
                    when={sheet}
                    fallback={
                      <>
                        <Show when={todo}>
                          <input
                            type="checkbox"
                            aria-label={row[1] || language.t("sidebar.library.todo")}
                            checked={!!row[0]}
                            onChange={(e) => change(0, e.currentTarget.checked ? "x" : "")}
                          />
                        </Show>
                        <div class="flex-1 min-w-0">
                          <Show when={!todo && (doc.template === "brief" || i() > 0)}>
                            <input
                              class="lib-heading"
                              aria-label={language.t("sidebar.library.addSection")}
                              value={row[0]}
                              onInput={(e) => change(0, e.currentTarget.value)}
                            />
                          </Show>
                          <textarea
                            rows={todo ? 1 : 3}
                            aria-label={doc.title + " " + (i() + 1)}
                            value={row[1]}
                            onInput={(e) => change(1, e.currentTarget.value)}
                            onKeyDown={(e) => {
                              if (!todo || e.key !== "Enter" || e.shiftKey || e.isComposing) return
                              e.preventDefault()
                              const container = e.currentTarget.closest("article")
                              setDoc("rows", (rows) => rows.toSpliced(i() + 1, 0, ["", ""]))
                              void save()
                              container?.querySelectorAll("textarea")[i() + 1]?.focus()
                            }}
                          />
                        </div>
                      </>
                    }
                  >
                    <Index each={row}>
                      {(cell, j) => (
                        <input
                          aria-label={String.fromCharCode(65 + j) + (i() + 1)}
                          value={cell()}
                          onInput={(e) => change(j, e.currentTarget.value)}
                        />
                      )}
                    </Index>
                  </Show>
                  <IconButton
                    icon="close-small"
                    variant="ghost"
                    disabled={sheet && i() === 0}
                    aria-label={language.t("common.delete")}
                    onClick={() => {
                      setDoc("rows", (rows) => rows.filter((_, index) => index !== i()))
                      void save()
                    }}
                  />
                </div>
              )
            }}
          </For>
        </div>
        <Button class="mt-3" variant="ghost" onClick={add}>
          ＋{" "}
          {language.t(
            sheet ? "sidebar.library.addRow" : todo ? "sidebar.library.addTask" : "sidebar.library.addSection",
          )}
        </Button>
      </article>
      <MaterialsAssist
        onReplace={props.onReplace}
        current={() => ({ copy, blob: documentFile(doc) })}
        copy={copy}
        disabled={props.busy || status() !== "saved"}
        onContinue={(instruction) => props.onAttach(copy, instruction)}
      />
    </section>
  )
}
