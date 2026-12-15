import { For, Show, createMemo, createSignal, type JSX } from "solid-js"
import { useI18n } from "../context/i18n"
import { Icon } from "./icon"

export type ChangeOrder = "original" | "size" | "path" | "extension"

export function filterChanges<T extends { file: string; additions?: number; deletions?: number }>(
  files: readonly T[], query: string, order: ChangeOrder = "original",
) {
  const normalize = (text: string) => text.toLocaleLowerCase().replaceAll("\\", "/")
  const terms = normalize(query).trim().split(/\s+/)
  const matches = !terms[0] ? files : files.filter((entry) => {
    const path = normalize(entry.file)
    return terms.every((term) => path.includes(term))
  })
  if (order === "original") return matches
  const size = (item: T) => (item.additions ?? 0) + (item.deletions ?? 0)
  const ext = (file: string) => normalize(file).match(/\.([^./]+)$/)?.[1] ?? ""
  return [...matches].sort((a, b) => {
    if (order === "size") return size(b) - size(a)
    if (order === "extension") {
      const delta = ext(a.file).localeCompare(ext(b.file))
      if (delta) return delta
    }
    return normalize(a.file).localeCompare(normalize(b.file), undefined, { numeric: true })
  })
}

export function ChangeFilter(props: {
  query: string
  order: ChangeOrder
  onOrder: (order: ChangeOrder) => void
  navigate?: (direction: 1 | -1) => void
  total: number
  count: number
  onInput: (query: string) => void
}) {
  const i18n = useI18n()
  return (
    <Show when={props.total > 1 || props.query}>
      <div data-component="change-filter">
        <Icon name="magnifying-glass" size="small" />
        <input
          type="search"
          aria-label={i18n.t("ui.sessionReview.filter")}
          placeholder={i18n.t("ui.sessionReview.filter")}
          value={props.query}
          onInput={(event) => props.onInput(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && props.navigate && !event.isComposing && event.keyCode !== 229) {
              event.preventDefault()
              event.stopPropagation()
              props.navigate(event.shiftKey ? -1 : 1)
              return
            }
            if (event.key !== "Escape" || event.isComposing || !props.query) return
            event.preventDefault()
            event.stopPropagation()
            props.onInput("")
          }}
        />
        <span role="status">
          {props.count ? props.count + " / " + props.total : i18n.t("ui.sessionReview.noMatch")}
        </span>
        <select aria-label={i18n.t("ui.sessionReview.sort")} value={props.order}
          onChange={(event) => props.onOrder(event.currentTarget.value as ChangeOrder)}>
          <option value="original">{i18n.t("ui.sessionReview.original")}</option>
          <option value="size">{i18n.t("ui.sessionReview.size")}</option>
          <option value="path">{i18n.t("ui.sessionReview.path")}</option>
          <option value="extension">{i18n.t("ui.sessionReview.extension")}</option>
        </select>
        <Show when={props.navigate}>
          <button type="button" disabled={!props.count} onClick={() => props.navigate?.(-1)}
            aria-label={i18n.t("ui.sessionReview.previous")} title={i18n.t("ui.sessionReview.previous") + " · Shift+Enter"}>
            <Icon name="arrow-up" size="small" />
          </button>
          <button type="button" disabled={!props.count} onClick={() => props.navigate?.(1)}
            aria-label={i18n.t("ui.sessionReview.next")} title={i18n.t("ui.sessionReview.next") + " · Enter"}>
            <Icon name="arrow-up" size="small" class="rotate-180" />
          </button>
        </Show>
      </div>
    </Show>
  )
}

type ReviewEntry = { file: string; patch?: string }
type Folder = { folders: Map<string, Folder>; files: ReviewEntry[] }

function folder(): Folder {
  return { folders: new Map(), files: [] }
}

// Only fingerprints go to disk. Never persist file paths, source or patch contents.
function fingerprint(text: string) {
  let a = 2166136261
  let b = 5381
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    a = Math.imul(a ^ unit, 16777619)
    b = Math.imul(b, 33) ^ unit
  }
  return (a >>> 0).toString(36) + "-" + (b >>> 0).toString(36)
}

function readProgress(key: string) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "[]")
    if (Array.isArray(value)) return new Set<string>(value.filter((id) => typeof id === "string"))
  } catch {
    // A private or read-only profile can still track progress in memory.
  }
  return new Set<string>()
}

export function ReviewNavigator(props: {
  files: readonly ReviewEntry[]
  matches: readonly ReviewEntry[]
  scope?: string
  revision?: string
  select: (file: string) => void
}) {
  const i18n = useI18n()
  const [tree, setTree] = createSignal(true)
  const [opened, setOpened] = createSignal(false)
  const progress = createMemo(() => {
    const key = props.scope ? "novaway.review.v1." + fingerprint(props.scope) : undefined
    const [checked, setChecked] = createSignal(key ? readProgress(key) : new Set<string>())
    return { key, checked, setChecked }
  })
  const versions = createMemo(() => {
    const revision = props.revision
    return new Map(props.files.map((item) => [
      item.file, fingerprint(item.file) + "." + fingerprint(revision ?? item.patch ?? ""),
    ]))
  })
  const reviewed = (item: ReviewEntry) => progress().checked().has(versions().get(item.file)!)
  const mark = (item: ReviewEntry, enabled: boolean) => {
    const id = versions().get(item.file)
    if (!id) return
    const state = progress()
    const next = new Set(state.checked())
    if (enabled) next.add(id)
    else next.delete(id)
    state.setChecked(next)
    if (!state.key) return
    try {
      if (!next.size) localStorage.removeItem(state.key)
      else localStorage.setItem(state.key, JSON.stringify([...next].slice(-4096)))
    } catch {
      // Keep the in-memory result even if the local storage quota is exhausted.
    }
  }
  const remaining = createMemo(() => props.files.filter((item) => !reviewed(item)).length)
  const groups = createMemo(() => {
    const root = folder()
    if (!opened()) return root
    for (const item of props.matches) {
      let current = root
      if (tree()) {
        for (const name of item.file.split(/[\\/]/).slice(0, -1).filter(Boolean)) {
          const child = current.folders.get(name) ?? folder()
          current.folders.set(name, child)
          current = child
        }
      }
      current.files.push(item)
    }
    return root
  })
  const branch = (group: Folder): JSX.Element => (
    <>
      <For each={[...group.folders]}>
        {([name, child]) => (
          <details open>
            <summary class="cursor-pointer truncate py-1" title={name}>{name}</summary>
            <div class="ml-2 border-l border-border pl-1">{branch(child)}</div>
          </details>
        )}
      </For>
      <For each={group.files}>
        {(item) => (
          <div class="flex min-w-0 items-center gap-2 px-1">
            <input type="checkbox" checked={reviewed(item)} aria-label={i18n.t("ui.sessionReview.reviewed") + " " + item.file}
              onChange={(event) => mark(item, event.currentTarget.checked)} />
            <button type="button" title={item.file} class="min-w-0 flex-1 truncate rounded px-1 py-1 text-left hover:bg-hover"
              classList={{ "text-foreground-subtle": reviewed(item) }}
              onClick={() => { setOpened(false); props.select(item.file) }}>
              {tree() ? item.file.split(/[\\/]/).at(-1) : item.file}
            </button>
          </div>
        )}
      </For>
    </>
  )
  return (
    <Show when={props.files.length}>
      <div data-component="review-navigator" class="min-w-0 shrink-0 px-2 text-12-regular">
        <div class="flex flex-wrap items-center gap-1">
          <button type="button" class="flex min-w-0 items-center gap-1 rounded-md px-2 py-1 hover:bg-hover"
            aria-expanded={opened()} onClick={() => setOpened(!opened())}>
            <Icon name="tree-structure" size="small" />
            {i18n.t("ui.sessionReview.remaining")} {remaining()} / {props.files.length}
          </button>
          <progress
            data-slot="review-progress"
            aria-label={i18n.t("ui.sessionReview.reviewed")}
            max={props.files.length}
            value={props.files.length - remaining()}
          />
          <Show when={opened()}>
            <button type="button" class="ml-auto rounded-md px-2 py-1 hover:bg-hover" onClick={() => setTree(!tree())}>
              {i18n.t(tree() ? "ui.sessionReview.flat" : "ui.sessionReview.tree")}
            </button>
          </Show>
        </div>
        <Show when={opened()}>
          <div class="max-h-[min(26vh,240px)] overflow-auto overscroll-contain rounded-md border border-border p-1">
            {branch(groups())}
          </div>
        </Show>
      </div>
    </Show>
  )
}
