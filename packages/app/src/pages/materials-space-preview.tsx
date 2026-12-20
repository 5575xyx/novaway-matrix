import { MaterialsOffice } from "./materials-space-office"
import { MaterialsConvert } from "./materials-space-convert"
import type { DuplicateFile } from "./materials-space-versions"
import { createResource, onCleanup, onMount, Show } from "solid-js"
import { Button } from "@novaway/ui/button"
import { IconButton } from "@novaway/ui/icon-button"
import { useLanguage } from "@/context/language"
import { materialCategory, type MaterialsAsset } from "./materials-space-model"

export function MaterialsPreview(props: {
  asset: MaterialsAsset
  blob: Blob
  existing: boolean
  saved: boolean
  busy: boolean
  onEdit?: () => void
  duplicate?: DuplicateFile
  onSave: () => void
  onAttach: () => void
  onDelete: () => void
  onClose: () => void
}) {
  const language = useLanguage()
  const blob = props.blob
  const category = materialCategory(props.asset)
  const image = /^image\/(png|jpeg|gif|webp|bmp|avif)$/i.test(blob.type)
  const office = category === "pdf" ? "pdf" : /\.(docx|pptx|xlsx)$/i.exec(props.asset.name)?.[1]?.toLowerCase()
  const readable =
    !office &&
    (blob.type.startsWith("text/") ||
      ["web", "code"].includes(category) ||
      /\.(md|txt|csv|tsv)$/i.test(props.asset.name))
  const limit = 128 * 1024
  const [text] = createResource(async () => (readable ? blob.slice(0, limit).text() : ""))
  const url = URL.createObjectURL(blob)
  let dialog!: HTMLDialogElement
  onMount(() => dialog.showModal())
  onCleanup(() => URL.revokeObjectURL(url))
  return (
    <dialog
      ref={dialog}
      class="lib-preview rounded-xl border border-border bg-background text-foreground"
      aria-label={props.asset.name}
      onClose={props.onClose}
    >
      <header class="flex items-center gap-3 p-4 border-b border-border">
        <strong class="truncate flex-1">{props.asset.name}</strong>
        <span class="text-ui-xs text-foreground-subtle">
          {(blob.size / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} KB
        </span>
        <IconButton
          icon="close-small"
          variant="ghost"
          aria-label={language.t("common.close")}
          onClick={() => dialog.close()}
        />
      </header>
      <div class="overflow-auto p-5" style={{ "max-height": "55vh" }}>
        <Show when={image}>
          <img class="max-w-full max-h-[50vh] mx-auto object-contain" src={url} alt={props.asset.name} />
        </Show>
        <Show when={readable}>
          <pre class="whitespace-pre-wrap break-all text-ui-sm">{text()}</pre>
          <Show when={blob.size > limit}>
            <p>{language.t("sidebar.library.partial")}</p>
          </Show>
        </Show>
        <Show when={office}>{(format) => <MaterialsOffice blob={blob} format={format()} />}</Show>
        <Show when={!image && !readable && !office}>
          <p class="text-center py-10">{language.t("sidebar.library.noPreview")}</p>
        </Show>
      </div>
      <footer class="flex flex-wrap items-center gap-3 p-4 border-t border-border">
        <Show when={/\.(md|txt|csv|tsv)$/i.test(props.asset.name) && props.duplicate}>
          {(duplicate) => (
            <MaterialsConvert
              current={() => ({ name: props.asset.name, blob })}
              disabled={props.busy}
              duplicate={duplicate()}
            />
          )}
        </Show>
        <Show when={props.onEdit && office && office !== "pdf"}>
          <Button variant="secondary" disabled={props.busy} onClick={() => props.onEdit?.()}>
            {language.t(props.saved ? "sidebar.library.openEditor" : "sidebar.library.editNewCopy")}
          </Button>
        </Show>
        <Button variant="primary" disabled={props.busy} onClick={props.onAttach}>
          {language.t("sidebar.materialsAddToChat")}
        </Button>
        <Show
          when={props.saved}
          fallback={
            <Button disabled={props.busy || props.existing} variant="secondary" onClick={props.onSave}>
              {language.t(props.existing ? "sidebar.library.saved" : "sidebar.library.save")}
            </Button>
          }
        >
          <Button variant="ghost" disabled={props.busy} onClick={props.onDelete}>
            {language.t("sidebar.library.erase")}
          </Button>
        </Show>
        <span class="flex-1" />
        <a class="underline" download={props.asset.name} href={url}>
          {language.t("sidebar.library.download")}
        </a>
      </footer>
    </dialog>
  )
}
