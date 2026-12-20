import { createMemo, For, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@novaway/ui/button"
import { IconButton } from "@novaway/ui/icon-button"
import { FileIcon } from "@novaway/ui/file-icon"
import { useLanguage } from "@/context/language"
import { formatCopySize, versionSize, type TrashedCopy } from "./materials-space-copies"

export function MaterialsTrash(props: {
  items: TrashedCopy[]
  busy: boolean
  close: () => void
  restore: (entry: TrashedCopy) => Promise<boolean>
  purge: (entries: TrashedCopy[]) => Promise<boolean>
}) {
  const lang = useLanguage()
  const [state, setState] = createStore({ query: "", status: "" })
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })
  const size = (entry: TrashedCopy) => entry.copy.size + versionSize(entry.copy)
  const total = createMemo(() => formatCopySize(props.items.reduce((sum, entry) => sum + size(entry), 0)))
  const matches = createMemo(() => {
    const query = state.query.trim().normalize("NFKC").toLocaleLowerCase()
    return props.items
      .filter((entry) => entry.copy.name.normalize("NFKC").toLocaleLowerCase().includes(query))
      .sort((a, b) => b.deletedAt - a.deletedAt)
  })
  let dialog!: HTMLDialogElement
  onMount(() => dialog.showModal())
  const purge = async (entry?: TrashedCopy) => {
    const items = entry ? [entry] : props.items
    const message = entry
      ? lang.t("sidebar.library.confirm", { name: entry.copy.name })
      : lang.t("sidebar.library.emptyConfirm", { count: items.length })
    if (!items.length || props.busy || !window.confirm(message)) return
    setState("status", (await props.purge(items)) ? "" : lang.t("sidebar.library.storageError"))
  }
  return (
    <dialog
      ref={dialog}
      class="lib-trash bg-background text-foreground"
      aria-label={lang.t("sidebar.library.trash")}
      onClose={props.close}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        if (props.busy) e.preventDefault()
      }}
    >
      <div class="flex items-center justify-between gap-2">
        <strong>
          {lang.t("sidebar.library.trash")} · {props.items.length} · {total()}
        </strong>
        <IconButton
          icon="close-small"
          variant="ghost"
          disabled={props.busy}
          aria-label={lang.t("common.close")}
          onClick={() => dialog.close()}
        />
      </div>
      <input
        type="search"
        class="rounded-lg border border-border px-3 py-2"
        value={state.query}
        placeholder={lang.t("sidebar.library.searchTrash")}
        aria-label={lang.t("sidebar.library.searchTrash")}
        onInput={(e) => setState("query", e.currentTarget.value)}
      />
      <div class="lib-trash-list">
        <For
          each={matches()}
          fallback={
            <p class="py-10 text-center">
              {lang.t(props.items.length ? "sidebar.materialsNoMatches" : "sidebar.library.trashEmpty")}
            </p>
          }
        >
          {(entry) => (
            <div class="flex items-center gap-2 flex-wrap py-3 border-b border-border">
              <FileIcon node={{ path: entry.copy.name, type: "file" }} class="size-7 shrink-0" />
              <div class="flex-1 min-w-32">
                <div class="truncate" title={entry.copy.name}>
                  {entry.copy.name}
                </div>
                <small class="text-foreground-subtle">
                  {[date.format(entry.deletedAt), formatCopySize(size(entry)), entry.group?.folder]
                    .filter(Boolean)
                    .join(" · ")}
                </small>
              </div>
              <Button
                size="small"
                variant="secondary"
                disabled={props.busy}
                onClick={async () => {
                  const ok = await props.restore(entry)
                  setState("status", ok ? lang.t("sidebar.library.restored") : lang.t("sidebar.library.storageError"))
                }}
              >
                {lang.t("sidebar.library.restoreCopy")}
              </Button>
              <Button size="small" variant="ghost" disabled={props.busy} onClick={() => void purge(entry)}>
                {lang.t("sidebar.library.permanent")}
              </Button>
            </div>
          )}
        </For>
      </div>
      <div class="flex flex-wrap gap-3 items-center">
        <p class="flex-1 text-ui-xs text-foreground-subtle" role="status">
          {state.status || lang.t("sidebar.library.trashHint")}
        </p>
        <Show when={!state.query.trim() && props.items.length}>
          <Button variant="ghost" disabled={props.busy} onClick={() => void purge()}>
            {lang.t("sidebar.library.emptyTrash")}
          </Button>
        </Show>
      </div>
    </dialog>
  )
}
