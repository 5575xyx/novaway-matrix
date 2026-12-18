import { For, onMount, Show } from "solid-js"
import { Button } from "@novaway/ui/button"
import { IconButton } from "@novaway/ui/icon-button"
import { FileIcon } from "@novaway/ui/file-icon"
import { useLanguage } from "@/context/language"
import { formatCopySize, type LocalCopy } from "./materials-space-copies"
import { materialCategory, type MaterialsAsset } from "./materials-space-model"
import type { Classification } from "./materials-space-labels"

export function MaterialsDetails(props: {
  item: MaterialsAsset
  copy?: LocalCopy
  local: boolean
  group?: Classification
  close: () => void
  preview: () => void
  organize: () => void
  openSource: () => void
  openFile: () => void
  remove: () => void
  filterTag: (tag: string) => void
  filterFolder: (folder: string) => void
}) {
  const lang = useLanguage()
  const item = props.item
  const category = materialCategory(item)
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })
  let drawer!: HTMLDialogElement
  onMount(() => drawer.showModal())
  return (
    <dialog
      ref={drawer}
      aria-label={lang.t("sidebar.library.details")}
      class="lib-details bg-background text-foreground"
      onClose={props.close}
      onClick={(event) => {
        if (event.target === drawer && event.clientX < drawer.getBoundingClientRect().left) drawer.close()
      }}
    >
      <div class="flex items-center justify-between">
        <strong>{lang.t("sidebar.library.details")}</strong>
        <IconButton
          icon="close-small"
          variant="ghost"
          aria-label={lang.t("common.close")}
          onClick={() => drawer.close()}
        />
      </div>
      <div class="lib-detail-heading">
        <FileIcon node={{ path: item.name, type: "file" }} class="size-12 shrink-0" />
        <div class="min-w-0">
          <strong>{item.name}</strong>
          <p class="text-ui-xs text-foreground-subtle">
            {category !== "all" && lang.t(`sidebar.library.${category}`)} ·{" "}
            {props.local ? lang.t("sidebar.library.copies") : lang.t("sidebar.library.history")}
          </p>
        </div>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button variant="primary" onClick={props.preview}>
          {lang.t("sidebar.library.preview")}
        </Button>
        <Button variant="secondary" onClick={props.organize}>
          {lang.t("sidebar.library.organize")}
        </Button>
      </div>
      <dl>
        <dt>{lang.t("sidebar.library.origin")}</dt>
        <dd>{item.sessionID ? lang.t(`sidebar.materialsFilter.${item.kind}`) : lang.t("sidebar.library.device")}</dd>
        <Show when={item.sessionID}>
          <dt>{lang.t("sidebar.library.conversation")}</dt>
          <dd>
            <button class="underline" onClick={props.openSource}>
              {item.sessionTitle || lang.t("sidebar.materialsOpenConversation")}
            </button>
          </dd>
        </Show>
        <Show when={item.directory}>
          <dt>{lang.t("sidebar.library.workspace")}</dt>
          <dd>{item.directory}</dd>
        </Show>
        <Show when={item.path}>
          <dt>{lang.t("sidebar.library.original")}</dt>
          <dd>
            <button class="underline" onClick={props.openFile}>
              {item.path}
            </button>
          </dd>
        </Show>
        <dt>{lang.t("sidebar.library.created")}</dt>
        <dd>{date.format(item.createdAt)}</dd>
        <Show when={props.copy}>
          {(copy) => (
            <>
              <dt>{lang.t("sidebar.library.savedAt")}</dt>
              <dd>
                {date.format(copy().savedAt)} · {formatCopySize(copy().size)}
              </dd>
              <Show when={!props.local}>
                <dt>{lang.t("sidebar.library.copies")}</dt>
                <dd>{copy().name}</dd>
              </Show>
            </>
          )}
        </Show>
        <Show when={props.group?.folder}>
          {(folder) => (
            <>
              <dt>{lang.t("sidebar.library.folder")}</dt>
              <dd>
                <button class="underline" onClick={() => props.filterFolder(folder())}>
                  {folder()}
                </button>
              </dd>
            </>
          )}
        </Show>
        <Show when={props.group?.tags.length}>
          <dt>{lang.t("sidebar.library.tagTitle")}</dt>
          <dd class="flex flex-wrap gap-2">
            <For each={props.group?.tags}>
              {(tag) => (
                <button class="lib-tab" aria-pressed="true" onClick={() => props.filterTag(tag)}>
                  #{tag}
                </button>
              )}
            </For>
          </dd>
        </Show>
      </dl>
      <Show when={!props.local}>
        <Button variant="ghost" onClick={props.remove}>
          {lang.t("sidebar.library.remove")}
        </Button>
      </Show>
    </dialog>
  )
}
