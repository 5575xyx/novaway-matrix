import { For, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@novaway/ui/button"
import { useLanguage } from "@/context/language"

export type Classification = { folder: string; tags: string[] }
export type Labels = Record<string, Classification>
const storageKey = "novaway.materials.labels.v1"

export function readLabels(): Labels {
  try {
    const entries = Object.entries(JSON.parse(localStorage.getItem(storageKey) ?? "{}") as Labels)
    return Object.fromEntries(
      entries.filter(
        ([, item]) =>
          typeof item?.folder === "string" &&
          Array.isArray(item.tags) &&
          item.tags.every((tag) => typeof tag === "string"),
      ),
    )
  } catch {
    return {}
  }
}

export function moveMaterials(ids: string[], folder: string) {
  const next = readLabels()
  for (const id of ids) {
    const tags = next[id]?.tags ?? []
    if (folder || tags.length) next[id] = { folder, tags }
    else delete next[id]
  }
  localStorage.setItem(storageKey, JSON.stringify(next))
  return next
}

export function updateCopyLabels(ids: string[], group?: Classification) {
  const next = readLabels()
  for (const id of ids) {
    if (group) next["copy:" + id] = group
    else delete next["copy:" + id]
  }
  localStorage.setItem(storageKey, JSON.stringify(next))
  return next
}

export function OrganizeMaterials(props: {
  ids: string[]
  labels: Labels
  folders: string[]
  onClose: () => void
  onSave: (labels: Labels) => void
}) {
  const language = useLanguage()
  const first = props.labels[props.ids[0]!]
  const multiple = props.ids.length > 1
  const [form, setForm] = createStore({
    folder: multiple ? "" : (first?.folder ?? ""),
    tags: multiple ? "" : (first?.tags.join(", ") ?? ""),
    clearFolder: false,
    replace: false,
    error: false,
  })
  let dialog!: HTMLDialogElement
  onMount(() => dialog.showModal())
  const save = () => {
    const next = { ...props.labels }
    const tags = form.tags
      .split(/[,，]/)
      .map((value) => value.trim())
      .filter(Boolean)
    for (const id of props.ids) {
      const current = next[id]
      const folder = form.clearFolder ? "" : form.folder.trim() || (multiple ? (current?.folder ?? "") : "")
      const merged = [...new Set([...(multiple && !form.replace ? (current?.tags ?? []) : []), ...tags])]
      if (folder || merged.length) next[id] = { folder, tags: merged }
      else delete next[id]
    }
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      setForm("error", true)
      return
    }
    props.onSave(next)
    dialog.close()
  }
  return (
    <dialog
      ref={dialog}
      class="lib-preview rounded-xl border border-border bg-background text-foreground"
      style={{ width: "min(420px,92vw)" }}
      onClose={props.onClose}
    >
      <form
        class="flex flex-col gap-4 p-5"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <strong>
          {language.t("sidebar.library.organize")} · {props.ids.length}
        </strong>
        <label>
          {language.t("sidebar.library.folder")}
          <input
            class="mt-2 block w-full h-9 px-3 bg-background rounded-lg border border-border"
            list="lib-folders"
            maxLength={80}
            value={form.folder}
            disabled={form.clearFolder}
            onInput={(e) => setForm("folder", e.currentTarget.value)}
          />
        </label>
        <datalist id="lib-folders">
          <For each={props.folders}>{(name) => <option value={name} />}</For>
        </datalist>
        <Show when={multiple}>
          <label>
            <input
              type="checkbox"
              checked={form.clearFolder}
              onChange={(e) => setForm("clearFolder", e.currentTarget.checked)}
            />{" "}
            {language.t("sidebar.library.clearFolder")}
          </label>
        </Show>
        <label>
          {language.t("sidebar.library.tags")}
          <input
            class="mt-2 block w-full h-9 px-3 bg-background rounded-lg border border-border"
            value={form.tags}
            onInput={(e) => setForm("tags", e.currentTarget.value)}
          />
        </label>
        <Show when={multiple}>
          <label>
            <input
              type="checkbox"
              checked={form.replace}
              onChange={(e) => setForm("replace", e.currentTarget.checked)}
            />{" "}
            {language.t("sidebar.library.replaceTags")}
          </label>
        </Show>
        <p class="text-ui-xs text-foreground-subtle">{language.t("sidebar.library.organizeHint")}</p>
        <Show when={form.error}>
          <p role="alert">{language.t("sidebar.library.storageError")}</p>
        </Show>
        <div class="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => dialog.close()}>
            {language.t("common.cancel")}
          </Button>
          <Button type="submit" variant="secondary">
            {language.t("common.save")}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
