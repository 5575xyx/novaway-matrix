import type { RevisionSource } from "./materials-space-revision"
import { EditorFilename } from "./materials-space-rename"
import { MaterialsVersions, type DuplicateFile } from "./materials-space-versions"
import { MaterialsAssist } from "./materials-space-assist"
import { For, Index, Show, createMemo, onMount, onCleanup } from "solid-js"
import { Icon } from "@novaway/ui/icon"
import { Markdown } from "@novaway/ui/markdown"
import { MaterialsConvert } from "./materials-space-convert"
import { createStore, unwrap } from "solid-js/store"
import { Button } from "@novaway/ui/button"
import { IconButton } from "@novaway/ui/icon-button"
import { useLanguage } from "@/context/language"
import {
  CopyConflict,
  documentFile,
  documentMarkdown,
  writeDocument,
  type LocalCopy,
  type LibraryDocument,
} from "./materials-space-copies"

export function MaterialsEditor(props: {
  copy: LocalCopy
  document: LibraryDocument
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
  const [doc, setDoc] = createStore(structuredClone(props.document))
  const [state, setState] = createStore({
    status: "saved" as "saving" | "saved" | "error",
    pendingOnly: false,
    conflict: false,
    preview: false,
    removed: [] as { index: number; row: string[] }[],
  })
  const status = () => state.status
  const sheet = doc.template === "plan"
  const todo = doc.template === "todo"
  const tasks = createMemo(() => doc.rows.filter((row) => row[0] !== "heading"))
  const done = createMemo(() => tasks().filter((row) => row[0] === "x").length)
  let article!: HTMLElement
  let active: HTMLTextAreaElement | undefined
  const tools = ["bold", "italic", "bullets", "checklist", "table"] as const
  const format = (tool: (typeof tools)[number]) => {
    const field = active && article.contains(active) ? active : article.querySelector("textarea")
    if (!field) return
    field.focus()
    const start = field.selectionStart
    const end = field.selectionEnd
    const text = field.value
    const replace = (from: number, to: number, value: string, offset: number, length: number) => {
      field.setSelectionRange(from, to)
      // Chromium keeps insertText in the native undo stack.
      if (!document.execCommand?.("insertText", false, value)) {
        field.setRangeText(value, from, to)
        field.dispatchEvent(new Event("input", { bubbles: true }))
      }
      field.setSelectionRange(from + offset, from + offset + length)
    }
    if (tool === "bold" || tool === "italic") {
      const mark = tool === "bold" ? "**" : "*"
      const selected = text.slice(start, end)
      const before = text.slice(0, start).match(/\*+$/)?.[0].length ?? 0
      const after = text.slice(end).match(/^\*+/)?.[0].length ?? 0
      const wrapped = [before, after].every((count) => (tool === "bold" ? count >= 2 : count % 2 === 1))
      if (wrapped && selected) return replace(start - mark.length, end + mark.length, selected, 0, selected.length)
      const value = selected || language.t("sidebar.library.formatText")
      return replace(start, end, mark + value + mark, mark.length, value.length)
    }
    if (tool === "table") {
      const prefix = end ? "\n\n" : ""
      const header = language.t("sidebar.library.tableHeader")
      const value = prefix + "| " + header + " 1 | " + header + " 2 |\n| --- | --- |\n|   |   |\n\n"
      return replace(end, end, value, prefix.length + 2, header.length + 2)
    }
    const from = text.slice(0, start).lastIndexOf("\n") + 1
    const next = text.indexOf("\n", Math.max(start, end - 1))
    const to = next < 0 ? text.length : next
    const lines = text.slice(from, to).split("\n")
    const prefix = tool === "bullets" ? "- " : "- [ ] "
    const pattern = /^- (?:\[[ xX]\] )?/
    const remove = lines.every((line) => line.match(pattern)?.[0] === prefix)
    const value = lines
      .map((line) => (remove ? line.slice(prefix.length) : prefix + line.replace(pattern, "")))
      .join("\n")
    replace(from, to, value, start === end ? value.length : 0, start === end ? 0 : value.length)
  }
  const focusRow = (index: number) => {
    const target = article.querySelectorAll<HTMLElement>(".lib-edit-row")[index]
    target?.querySelector<HTMLElement>("textarea, input:not([type=checkbox])")?.focus()
  }
  onMount(() => {
    const unload = (event: BeforeUnloadEvent) => {
      if (status() === "saved") return
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener("beforeunload", unload)
    onCleanup(() => window.removeEventListener("beforeunload", unload))
    if (doc.template === "page" && doc.rows.length === 1 && !doc.rows[0]?.[1]) focusRow(0)
  })
  let copy = props.copy
  let pending = false
  const save = async () => {
    if (state.conflict) return
    pending = true
    if (status() === "saving") return
    setState("status", "saving")
    while (pending) {
      pending = false
      const updated = await writeDocument(
        copy,
        structuredClone(unwrap(doc)),
        copy.savedAt === props.copy.savedAt,
      ).catch((error) => {
        setState("conflict", error instanceof CopyConflict)
        return undefined
      })
      if (!updated) {
        setState("status", "error")
        return
      }
      copy = updated
      props.onSave(updated)
    }
    setState("status", "saved")
  }
  const add = (index = doc.rows.length, heading = false) => {
    const row = sheet ? ["", "", "", ""] : [heading ? "heading" : "", ""]
    setDoc("rows", (rows) => rows.toSpliced(index, 0, row))
    void save()
    focusRow(index)
  }
  const move = (from: number, step: number) => {
    const to = from + step
    if (to < 0 || to >= doc.rows.length) return
    setDoc("rows", (rows) => rows.toSpliced(from, 1).toSpliced(to, 0, rows[from]!))
    void save()
    focusRow(to)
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
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault()
          e.stopPropagation()
          if (status() === "error") void save()
        }
      }}
    >
      <header class="flex flex-wrap items-center gap-3">
        <IconButton
          icon="arrow-left"
          variant="ghost"
          disabled={props.busy || status() === "saving"}
          aria-label={language.t("common.back")}
          onClick={back}
        />
        <Show when={props.undo}>
          <Button variant="ghost" disabled={props.busy || status() !== "saved"} onClick={() => props.undo?.()}>
            {language.t("sidebar.library.undo")}
          </Button>
        </Show>
        <EditorFilename
          name={copy.name}
          disabled={props.busy || status() !== "saved"}
          onRename={async (name) => {
            if (!(await props.onRename(name))) return false
            copy = { ...copy, name }
            return true
          }}
        />
        <span class="flex-1" />
        <span role="status" class="text-ui-xs text-foreground-subtle">
          {language.t(
            status() === "saved"
              ? "sidebar.library.autosaved"
              : status() === "saving"
                ? "common.saving"
                : state.conflict
                  ? "sidebar.library.copyConflict"
                  : "sidebar.library.writeError",
          )}
        </span>
        <Show when={status() === "error"}>
          <Show when={!state.conflict}>
            <Button disabled={props.busy} onClick={() => void save()}>
              {language.t("common.save")}
            </Button>
          </Show>
          <Button
            variant="primary"
            disabled={props.busy}
            onClick={() =>
              void props.duplicate(copy.name, {
                blob: documentFile(doc),
                document: structuredClone(unwrap(doc)),
              })
            }
          >
            {language.t("sidebar.library.rescueCopy")}
          </Button>
        </Show>
        <MaterialsVersions
          current={() => ({ copy, blob: documentFile(doc) })}
          disabled={props.busy || status() !== "saved"}
          duplicate={props.duplicate}
        />
        <MaterialsConvert
          current={() => ({ name: copy.name, blob: documentFile(doc), document: structuredClone(unwrap(doc)) })}
          disabled={props.busy || status() !== "saved"}
          duplicate={props.duplicate}
        />
        <Button variant="ghost" onClick={download}>
          {language.t(status() === "saved" ? "sidebar.library.download" : "sidebar.library.downloadDraft")}
        </Button>
        <Button
          variant="secondary"
          disabled={props.busy || status() !== "saved"}
          onClick={() => props.onAttach(copy, documentFile(doc))}
        >
          {language.t("sidebar.materialsAddToChat")}
        </Button>
      </header>
      <article ref={article} data-sheet={sheet} data-todo={todo} inert={props.busy}>
        <Show when={!todo && !sheet}>
          <div class="lib-writing-tools">
            <Show when={!state.preview}>
              <For each={tools}>
                {(tool) => (
                  <Button
                    variant="ghost"
                    disabled={!doc.rows.length}
                    onMouseDown={(e: MouseEvent) => e.preventDefault()}
                    onClick={() => format(tool)}
                  >
                    {language.t(`sidebar.library.format.${tool}`)}
                  </Button>
                )}
              </For>
            </Show>
            <Button
              variant="secondary"
              class="ml-auto"
              onClick={() => {
                setState("preview", !state.preview)
                if (!state.preview) active?.focus()
              }}
            >
              {language.t(state.preview ? "common.edit" : "sidebar.library.readPage")}
            </Button>
          </div>
          <Show when={state.preview}>
            <Markdown text={documentMarkdown(doc)} />
          </Show>
        </Show>
        <div hidden={state.preview}>
          <Show when={todo}>
            <div class="lib-task-icon">
              <Icon name="checklist" size="large" />
            </div>
          </Show>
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
              <progress max={tasks().length || 1} value={done()} />
              {language.t("sidebar.library.progress", {
                done: done(),
                total: tasks().length,
              })}
              <button aria-pressed={state.pendingOnly} onClick={() => setState("pendingOnly", !state.pendingOnly)}>
                {language.t(state.pendingOnly ? "sidebar.library.showDone" : "sidebar.library.hideDone")}
              </button>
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
                  <div
                    class="lib-edit-row"
                    data-heading={todo && row[0] === "heading"}
                    hidden={todo && state.pendingOnly && row[0] === "x"}
                    onKeyDown={(e) => {
                      if (!todo || !e.altKey || e.isComposing || !["ArrowUp", "ArrowDown"].includes(e.key)) return
                      e.preventDefault()
                      e.stopPropagation()
                      move(i(), e.key === "ArrowUp" ? -1 : 1)
                    }}
                  >
                    <Show
                      when={sheet}
                      fallback={
                        <>
                          <Show when={todo && row[0] !== "heading"}>
                            <input
                              type="checkbox"
                              aria-label={row[1] || language.t("sidebar.library.todo")}
                              checked={!!row[0]}
                              onChange={(e) => change(0, e.currentTarget.checked ? "x" : "")}
                            />
                          </Show>
                          <div class="flex-1 min-w-0">
                            <Show when={!todo && (doc.template === "brief" || i() > 0 || row[0])}>
                              <input
                                class="lib-heading"
                                placeholder={language.t("sidebar.library.sectionName")}
                                aria-label={language.t("sidebar.library.addSection")}
                                value={row[0]}
                                onInput={(e) => change(0, e.currentTarget.value)}
                              />
                            </Show>
                            <Show
                              when={todo && row[0] === "heading"}
                              fallback={
                                <textarea
                                  rows={todo ? 1 : 3}
                                  placeholder={language.t(
                                    todo ? "sidebar.library.addTask" : "sidebar.library.startWriting",
                                  )}
                                  aria-label={doc.title + " " + (i() + 1)}
                                  value={row[1]}
                                  onFocus={(e) => {
                                    active = e.currentTarget
                                  }}
                                  onInput={(e) => change(1, e.currentTarget.value)}
                                  onKeyDown={(e) => {
                                    if (
                                      !todo &&
                                      !e.isComposing &&
                                      (e.metaKey || e.ctrlKey) &&
                                      !e.altKey &&
                                      !e.shiftKey &&
                                      /^[bi]$/i.test(e.key)
                                    ) {
                                      e.preventDefault()
                                      e.stopPropagation()
                                      format(e.key.toLowerCase() === "b" ? "bold" : "italic")
                                      return
                                    }
                                    if (!todo || e.key !== "Enter" || e.shiftKey || e.isComposing) return
                                    e.preventDefault()
                                    add(i() + 1)
                                  }}
                                />
                              }
                            >
                              <input
                                class="lib-heading"
                                value={row[1]}
                                aria-label={language.t("sidebar.library.groupName")}
                                placeholder={language.t("sidebar.library.groupName")}
                                onInput={(e) => change(1, e.currentTarget.value)}
                                onKeyDown={(e) => {
                                  if (e.key !== "Enter" || e.isComposing) return
                                  e.preventDefault()
                                  add(i() + 1)
                                }}
                              />
                            </Show>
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
                    <Show when={todo}>
                      <IconButton
                        icon="plus"
                        size="small"
                        variant="ghost"
                        aria-label={language.t("sidebar.library.insertTask")}
                        onClick={() => add(i() + 1)}
                      />
                      <IconButton
                        icon="arrow-up"
                        size="small"
                        variant="ghost"
                        disabled={!i()}
                        aria-label={language.t("sidebar.library.moveUp")}
                        onClick={() => move(i(), -1)}
                      />
                      <IconButton
                        icon="arrow-up"
                        class="rotate-180"
                        size="small"
                        variant="ghost"
                        disabled={i() === doc.rows.length - 1}
                        aria-label={language.t("sidebar.library.moveDown")}
                        onClick={() => move(i(), 1)}
                      />
                    </Show>
                    <IconButton
                      icon="close-small"
                      variant="ghost"
                      disabled={sheet && i() === 0}
                      aria-label={language.t("common.delete")}
                      onClick={() => {
                        const index = i()
                        setState("removed", (entries) => [...entries.slice(-19), { index, row: [...row] }])
                        setDoc("rows", (rows) => rows.toSpliced(index, 1))
                        void save()
                      }}
                    />
                  </div>
                )
              }}
            </For>
          </div>
          <Button class="mt-3" variant="ghost" onClick={() => add()}>
            ＋{" "}
            {language.t(
              sheet ? "sidebar.library.addRow" : todo ? "sidebar.library.addTask" : "sidebar.library.addSection",
            )}
          </Button>
          <Show when={todo}>
            <Button class="mt-3" variant="ghost" onClick={() => add(doc.rows.length, true)}>
              ＋ {language.t("sidebar.library.addGroup")}
            </Button>
          </Show>
          <Show when={state.removed.length}>
            <Button
              class="mt-3"
              variant="ghost"
              onClick={() => {
                const last = state.removed.at(-1)!
                const index = Math.min(last.index, doc.rows.length)
                setDoc("rows", (rows) => rows.toSpliced(index, 0, [...last.row]))
                setState("removed", (entries) => entries.slice(0, -1))
                if (todo && last.row[0] === "x") setState("pendingOnly", false)
                void save()
                focusRow(index)
              }}
            >
              {language.t("sidebar.library.restoreRow")}
            </Button>
          </Show>
        </div>
      </article>
      <MaterialsAssist
        onReplace={props.onReplace}
        current={() => ({ copy, blob: documentFile(doc) })}
        copy={copy}
        disabled={props.busy || status() !== "saved"}
        onContinue={(instruction) => props.onAttach(copy, documentFile(doc), instruction)}
      />
    </section>
  )
}
