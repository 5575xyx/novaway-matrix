import { createResource, createSignal, For, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@novaway/ui/button"
import { IconButton } from "@novaway/ui/icon-button"
import { useLanguage } from "@/context/language"
import { copyExtension, formatCopySize, readVersion, type LibraryDocument } from "./materials-space-copies"
import { MaterialsOffice } from "./materials-space-office"
import type { RevisionSource } from "./materials-space-revision"

export type VersionFile = { blob: Blob; document?: LibraryDocument }
export type DuplicateFile = (name: string, file: VersionFile) => Promise<boolean>

export function MaterialsVersions(props: {
  current: () => RevisionSource
  disabled: boolean
  duplicate: DuplicateFile
}) {
  const language = useLanguage()
  const [source, setSource] = createSignal<RevisionSource>()
  return (
    <>
      <Button variant="ghost" disabled={props.disabled} onClick={() => setSource(props.current())}>
        {language.t("sidebar.library.versions")}
      </Button>
      <Show when={source()} keyed>
        {(item) => <VersionDialog item={item} close={() => setSource(undefined)} duplicate={props.duplicate} />}
      </Show>
    </>
  )
}

function VersionDialog(props: { item: RevisionSource; close: () => void; duplicate: DuplicateFile }) {
  const lang = useLanguage()
  const copy = props.item.copy
  const versions = [{ savedAt: copy.savedAt, size: copy.size, reason: "current" as const }, ...(copy.versions ?? [])]
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" })
  const [state, setState] = createStore({ selected: copy.savedAt, saving: false, failed: false })
  const [file] = createResource(
    () => state.selected,
    async (time) => {
      const data =
        time === copy.savedAt
          ? { blob: props.item.blob, document: copy.document }
          : await readVersion(copy.id, time).catch(() => undefined)
      if (!data) return
      const text = data.document
        ? await data.blob
            .slice(0, 131072)
            .text()
            .catch(() => undefined)
        : undefined
      if (data.document && text === undefined) return
      return { ...data, text }
    },
  )
  let dialog!: HTMLDialogElement
  onMount(() => dialog.showModal())
  return (
    <dialog
      ref={dialog}
      class="lib-versions bg-background text-foreground"
      aria-label={lang.t("sidebar.library.versions")}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        if (state.saving) e.preventDefault()
      }}
      onClose={props.close}
    >
      <div class="flex items-center justify-between gap-3">
        <strong class="truncate">
          {lang.t("sidebar.library.versions")} · {copy.name}
        </strong>
        <IconButton
          icon="close-small"
          variant="ghost"
          disabled={state.saving}
          aria-label={lang.t("common.close")}
          onClick={() => dialog.close()}
        />
      </div>
      <div class="lib-version-body">
        <nav>
          <For each={versions}>
            {(version) => (
              <button
                disabled={state.saving}
                aria-pressed={state.selected === version.savedAt}
                onClick={() => setState({ selected: version.savedAt, failed: false })}
              >
                <b>{lang.t(`sidebar.library.version.${version.reason}`)}</b>
                <time>{date.format(version.savedAt)}</time>
                <small>{formatCopySize(version.size)}</small>
              </button>
            )}
          </For>
        </nav>
        <div class="lib-version-preview">
          <Show when={!file.loading} fallback={lang.t("common.loading")}>
            <Show when={file()} keyed fallback={lang.t("sidebar.library.readFailure")}>
              {(data) => (
                <Show
                  when={data.document}
                  fallback={
                    <MaterialsOffice blob={data.blob} format={copyExtension(copy.name).slice(1).toLowerCase()} />
                  }
                >
                  <pre>{data.text}</pre>
                  <Show when={data.blob.size > 131072}>{lang.t("sidebar.library.partial")}</Show>
                </Show>
              )}
            </Show>
          </Show>
        </div>
      </div>
      <footer class="flex flex-wrap gap-3 items-center">
        <p role="status" class="flex-1 text-ui-xs text-foreground-subtle">
          {lang.t(state.failed ? "sidebar.library.storageError" : "sidebar.library.versionHint")}
        </p>
        <Button
          variant="primary"
          disabled={state.saving || file.loading || !file()}
          onClick={async () => {
            const data = file()
            if (!data || state.saving || file.loading) return
            setState({ saving: true, failed: false })
            if (!(await props.duplicate(copy.name, data))) setState({ saving: false, failed: true })
          }}
        >
          {lang.t(state.selected === copy.savedAt ? "sidebar.library.duplicate" : "sidebar.library.recover")}
        </Button>
      </footer>
    </dialog>
  )
}
