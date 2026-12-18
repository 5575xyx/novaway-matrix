import { For, Show, createMemo, createSignal, type JSX } from "solid-js"
import { useI18n } from "../context/i18n"
import { Icon } from "./icon"
import { DiffChanges } from "./diff-changes"
import { FileIcon } from "./file-icon"

export type ChangeOrder = "original" | "size" | "path" | "extension"

export function filterChanges<T extends { file: string; additions?: number; deletions?: number }>(
  files: readonly T[],
  query: string,
  order: ChangeOrder = "original",
) {
  const normalize = (text: string) => text.toLocaleLowerCase().replaceAll("\\", "/")
  const terms = normalize(query).trim().split(/\s+/)
  const matches = !terms[0]
    ? files
    : files.filter((entry) => {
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
        <select
          aria-label={i18n.t("ui.sessionReview.sort")}
          value={props.order}
          onChange={(event) => props.onOrder(event.currentTarget.value as ChangeOrder)}
        >
          <option value="original">{i18n.t("ui.sessionReview.original")}</option>
          <option value="size">{i18n.t("ui.sessionReview.size")}</option>
          <option value="path">{i18n.t("ui.sessionReview.path")}</option>
          <option value="extension">{i18n.t("ui.sessionReview.extension")}</option>
        </select>
        <Show when={props.navigate}>
          <button
            type="button"
            disabled={!props.count}
            onClick={() => props.navigate?.(-1)}
            aria-label={i18n.t("ui.sessionReview.previous")}
            title={i18n.t("ui.sessionReview.previous") + " · Shift+Enter"}
          >
            <Icon name="arrow-up" size="small" />
          </button>
          <button
            type="button"
            disabled={!props.count}
            onClick={() => props.navigate?.(1)}
            aria-label={i18n.t("ui.sessionReview.next")}
            title={i18n.t("ui.sessionReview.next") + " · Enter"}
          >
            <Icon name="arrow-up" size="small" class="rotate-180" />
          </button>
        </Show>
      </div>
    </Show>
  )
}

type ReviewEntry = { status?: string; file: string; patch?: string; additions?: number; deletions?: number }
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
  docked?: boolean
  current?: string
  files: readonly ReviewEntry[]
  matches: readonly ReviewEntry[]
  scope?: string
  revision?: string
  query?: string
  onQuery?: (query: string) => void
  order?: ChangeOrder
  onOrder?: (order: ChangeOrder) => void
  navigate?: (direction: 1 | -1) => void
  select: (file: string) => void
}) {
  const i18n = useI18n()
  const [pendingOnly, setPendingOnly] = createSignal(false)
  const [tree, setTree] = createSignal(true)
  const [expanded, setOpened] = createSignal(false)
  const [collapsed, setCollapsed] = createSignal(false)
  const docked = () => props.docked && !collapsed()
  const opened = () => (props.docked ? !collapsed() : expanded())
  const progress = createMemo(() => {
    const key = props.scope ? "novaway.review.v1." + fingerprint(props.scope) : undefined
    const [checked, setChecked] = createSignal(key ? readProgress(key) : new Set<string>())
    return { key, checked, setChecked }
  })
  const versions = createMemo(() => {
    const revision = props.revision == null ? undefined : fingerprint(props.revision)
    return new Map(
      props.files.map((item) => [
        item.file,
        fingerprint(item.file) + "." + (revision ?? fingerprint(item.patch ?? "")),
      ]),
    )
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
  const visible = createMemo(() => (pendingOnly() ? props.matches.filter((item) => !reviewed(item)) : props.matches))
  const navigate = (direction: 1 | -1) => {
    if (!pendingOnly()) return props.navigate?.(direction)
    const files = visible()
    if (!files.length) return
    const current = files.findIndex((item) => item.file === props.current)
    const start = current < 0 && direction < 0 ? 0 : current
    props.select(files[(start + direction + files.length) % files.length].file)
  }
  const groups = createMemo(() => {
    const root = folder()
    if (!opened()) return root
    for (const item of visible()) {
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
  const changeStatus = (item: ReviewEntry) => {
    if (item.status === "modified" || item.status === "added" || item.status === "deleted") return item.status
    const additions = item.additions ?? 0
    const deletions = item.deletions ?? 0
    if (additions > 0 && deletions > 0) return "modified"
    if (additions > 0) return "added"
    if (deletions > 0) return "deleted"
    return "modified"
  }
  const branch = (group: Folder): JSX.Element => (
    <>
      <For each={[...group.folders]}>
        {([name, child]) => (
          <details data-slot="review-tree-folder" open>
            <summary class="cursor-pointer truncate" title={name}>
              <Icon name="chevron-down" size="small" />
              <Icon name="folder" size="small" />
              <span>{name}</span>
            </summary>
            <div data-slot="review-tree-children">{branch(child)}</div>
          </details>
        )}
      </For>
      <For each={group.files}>
        {(item) => (
          <div data-slot="review-tree-file" data-file-status={changeStatus(item)} class="min-w-0">
            <input
              type="checkbox"
              checked={reviewed(item)}
              aria-label={i18n.t("ui.sessionReview.reviewed") + " " + item.file}
              onChange={(event) => mark(item, event.currentTarget.checked)}
            />
            <FileIcon node={{ path: item.file, type: "file" }} class="size-4 shrink-0" />
            <button
              type="button"
              title={item.file}
              aria-current={props.current === item.file ? "page" : undefined}
              aria-keyshortcuts="ArrowDown ArrowUp"
              onKeyDown={(event) => {
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
                const tree = event.currentTarget.closest('[data-slot="review-tree"]')
                if (!tree) return
                const buttons = Array.from(
                  tree.querySelectorAll<HTMLButtonElement>('[data-slot="review-tree-file"] > button'),
                ).filter((button) => button.getClientRects().length > 0)
                const next = buttons[buttons.indexOf(event.currentTarget) + (event.key === "ArrowDown" ? 1 : -1)]
                event.preventDefault()
                event.stopPropagation()
                next?.focus()
              }}
              class="flex min-w-0 flex-1 items-center gap-2 text-left"
              classList={{ "text-foreground-subtle": reviewed(item) }}
              onClick={() => {
                if (!props.docked) setOpened(false)
                props.select(item.file)
              }}
            >
              <span class="min-w-0 flex-1 truncate">{tree() ? item.file.split(/[\\/]/).at(-1) : item.file}</span>
              <Show when={item.additions !== undefined && item.deletions !== undefined}>
                <span data-slot="review-tree-file-changes">
                  <DiffChanges changes={{ additions: item.additions ?? 0, deletions: item.deletions ?? 0 }} />
                </span>
              </Show>
            </button>
          </div>
        )}
      </For>
    </>
  )
  return (
    <Show when={props.files.length}>
      <div
        data-component="review-navigator"
        data-docked={docked() ? "true" : undefined}
        class="min-w-0 shrink-0 px-2 text-12-regular"
      >
        <div data-slot="review-navigator-toolbar" class="flex min-w-0 items-center gap-2">
          <button
            type="button"
            class="flex min-w-0 items-center gap-1 rounded-md px-2 py-1 hover:bg-hover"
            aria-expanded={opened()}
            onClick={() => (props.docked ? setCollapsed(!collapsed()) : setOpened(!expanded()))}
          >
            <Icon name="tree-structure" size="small" />
            <span>
              {i18n.t("ui.sessionReview.remaining")} {remaining()} / {props.files.length}
            </span>
          </button>
          <progress
            data-slot="review-progress"
            aria-label={i18n.t("ui.sessionReview.reviewed")}
            max={props.files.length}
            value={props.files.length - remaining()}
          />
          <Show when={opened()}>
            <button
              type="button"
              data-slot="review-pending"
              aria-pressed={pendingOnly()}
              title={i18n.t("ui.sessionReview.pendingOnly")}
              aria-label={i18n.t("ui.sessionReview.pendingOnly")}
              onClick={() => setPendingOnly(!pendingOnly())}
            >
              <Icon name="filter" size="small" />
            </button>
            <button
              type="button"
              data-slot="review-navigator-layout"
              title={i18n.t(tree() ? "ui.sessionReview.flat" : "ui.sessionReview.tree")}
              aria-label={i18n.t(tree() ? "ui.sessionReview.flat" : "ui.sessionReview.tree")}
              onClick={() => setTree(!tree())}
            >
              <Icon name={tree() ? "tree-structure" : "lu-list-checks"} size="small" />
            </button>
          </Show>
        </div>
        <Show when={docked() && props.onQuery}>
          <label data-slot="review-navigator-search">
            <Icon name="magnifying-glass" size="small" />
            <input
              type="search"
              value={props.query ?? ""}
              placeholder={i18n.t("ui.sessionReview.filter")}
              aria-label={i18n.t("ui.sessionReview.filter")}
              onInput={(event) => props.onQuery?.(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && props.navigate && !event.isComposing && event.keyCode !== 229) {
                  event.preventDefault()
                  event.stopPropagation()
                  navigate(event.shiftKey ? -1 : 1)
                  return
                }
                if (event.key !== "Escape" || event.isComposing) return
                event.preventDefault()
                event.stopPropagation()
                props.onQuery?.("")
              }}
            />
            <Show when={props.onOrder}>
              <select
                aria-label={i18n.t("ui.sessionReview.sort")}
                value={props.order}
                onChange={(event) => props.onOrder?.(event.currentTarget.value as ChangeOrder)}
              >
                <option value="original">{i18n.t("ui.sessionReview.original")}</option>
                <option value="size">{i18n.t("ui.sessionReview.size")}</option>
                <option value="path">{i18n.t("ui.sessionReview.path")}</option>
                <option value="extension">{i18n.t("ui.sessionReview.extension")}</option>
              </select>
            </Show>
          </label>
        </Show>
        <Show when={opened()}>
          <div data-slot="review-tree" class="overflow-auto overscroll-contain">
            <Show
              when={visible().length}
              fallback={
                <div role="status" class="p-3 text-center text-foreground-subtle">
                  {i18n.t(
                    pendingOnly() && props.matches.length ? "ui.sessionReview.allReviewed" : "ui.sessionReview.noMatch",
                  )}
                </div>
              }
            >
              {branch(groups())}
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  )
}
