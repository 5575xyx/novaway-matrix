import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import type { Session } from "@novaway/sdk/v2/client"
import { Button } from "@novaway/ui/button"
import { Icon } from "@novaway/ui/icon"
import { IconButton } from "@novaway/ui/icon-button"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"
import { archivedRows, type ArchiveFilter } from "./archive-model"
import "./archive-management.css"

const initial: ArchiveFilter = { query: "", directory: "", days: 0, order: "newest" }

export function ArchiveManagementPage(props: {
  onBack: () => void
  onRestoreMany: (sessions: Session[]) => Promise<Session[]>
  onOpen: (session: Session) => void
  files: (sessions: Session[], back: () => void) => JSX.Element
}) {
  const language = useLanguage()
  const sdk = useGlobalSDK()
  const [items, setItems] = createSignal<Session[]>([])
  const [scope, setScope] = createSignal<Session[]>()
  const [filter, setFilter] = createStore({ ...initial })
  const [state, setState] = createStore({
    scanning: false,
    loading: false,
    failed: false,
    more: undefined as number | undefined,
    retry: undefined as number | undefined,
    selected: [] as string[],
    restoring: false,
    failedIds: [] as string[],
    restored: 0,
  })
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  const busy = () => state.loading || state.restoring || state.scanning
  const rows = createMemo(() => archivedRows(items(), filter))
  const dirs = createMemo(() =>
    [
      ...new Set(
        items()
          .map((s) => s.directory)
          .filter(Boolean),
      ),
    ].sort(),
  )
  const chosen = createMemo(() => new Set(state.selected))
  const selection = createMemo(() => rows().filter((row) => chosen().has(row.id)))
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })
  const change = (value: Partial<ArchiveFilter>) => {
    setFilter(value)
    setState({ selected: [], restored: 0, failedIds: [] })
  }
  const load = async (cursor?: number) => {
    if (state.loading || state.restoring) return
    setState({ loading: true, failed: false })
    const page = await sdk.client.experimental.session
      .list(
        { archived: true, roots: true, limit: 100, cursor },
        { throwOnError: true, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]) },
      )
      .catch(() => undefined)
    if (controller.signal.aborted) return
    if (!page) {
      setState({ loading: false, failed: true, retry: cursor })
      return
    }
    const next = Number(page.response.headers.get("x-next-cursor"))
    const list = cursor ? [...items(), ...page.data] : page.data
    const unique = new Map(list.filter((s) => s.time.archived != null && !s.parentID).map((s) => [s.id, s]))
    setItems([...unique.values()])
    if (!cursor && filter.directory && !dirs().includes(filter.directory)) setFilter("directory", "")
    setState({
      loading: false,
      more: next > 0 && (!cursor || next < cursor) ? next : undefined,
      selected: state.selected.filter((id) => unique.has(id)),
      failedIds: [],
      restored: 0,
    })
  }
  const loadAll = async () => {
    if (busy()) return
    setState("scanning", true)
    while (state.scanning && state.more && !state.failed && !controller.signal.aborted) await load(state.more)
    setState("scanning", false)
  }
  onMount(() => void load())
  const restore = async (tasks: Session[]) => {
    if (!tasks.length || busy()) return
    setState({ restoring: true, failedIds: [], restored: 0 })
    const failed = await props.onRestoreMany(tasks).catch(() => tasks)
    if (controller.signal.aborted) return
    const failures = new Set(failed.map((s) => s.id))
    const success = new Set(tasks.filter((s) => !failures.has(s.id)).map((s) => s.id))
    setItems((current) => current.filter((s) => !success.has(s.id)))
    setState({
      restoring: false,
      restored: success.size,
      failedIds: [...failures],
      selected: [...new Set([...state.selected.filter((id) => !success.has(id)), ...failures])],
    })
    if (filter.directory && !dirs().includes(filter.directory)) setFilter("directory", "")
  }
  let list!: HTMLDivElement
  let scroll = 0
  const files = (sessions: Session[]) => {
    scroll = list.scrollTop
    setScope(sessions)
  }
  const back = () => {
    setScope(undefined)
    list.scrollTop = scroll
  }
  return (
    <>
      <main class="archive-page text-ui-sm text-foreground" hidden={!!scope()}>
        <header>
          <IconButton
            icon="arrow-left"
            variant="ghost"
            aria-label={language.t("sidebar.backToTasks")}
            onClick={props.onBack}
          />
          <h1>{language.t("sidebar.archiveRecords")}</h1>
          <span class="archive-count">
            {rows().length} / {items().length}
            {state.more ? "+" : ""}
          </span>
          <label class="archive-search">
            <Icon name="magnifying-glass" size="small" />
            <input
              type="search"
              aria-label={language.t("sidebar.archiveSearch")}
              placeholder={language.t("sidebar.archiveSearch")}
              value={filter.query}
              onInput={(e) => change({ query: e.currentTarget.value })}
            />
          </label>
          <IconButton
            icon="refresh"
            variant="ghost"
            disabled={busy()}
            aria-label={language.t("git.refresh")}
            onClick={() => void load()}
          />
        </header>
        <div class="archive-filters">
          <For each={[0, 7, 30, 90]}>
            {(days) => (
              <button aria-pressed={filter.days === days} onClick={() => change({ days })}>
                {days ? language.t("sidebar.archiveDays", { days }) : language.t("sidebar.archiveAnyTime")}
              </button>
            )}
          </For>
          <span class="flex-1" />
          <select
            aria-label={language.t("sidebar.materialsWorkspaceFilter")}
            value={filter.directory}
            onChange={(e) => change({ directory: e.currentTarget.value })}
          >
            <option value="">{language.t("sidebar.materialsAllWorkspaces")}</option>
            <For each={dirs()}>{(dir) => <option value={dir}>{dir}</option>}</For>
          </select>
          <select
            aria-label={language.t("sidebar.library.sort")}
            value={filter.order}
            onChange={(e) => setFilter("order", e.currentTarget.value as ArchiveFilter["order"])}
          >
            <For each={["newest", "oldest", "byName"] as const}>
              {(key) => <option value={key}>{language.t(`sidebar.library.${key}`)}</option>}
            </For>
          </select>
        </div>
        <div class="archive-selection">
          <label>
            <input
              type="checkbox"
              disabled={!rows().length || state.restoring}
              checked={!!rows().length && selection().length === rows().length}
              ref={(node) =>
                createEffect(() => {
                  node.indeterminate = selection().length > 0 && selection().length < rows().length
                })
              }
              onChange={(e) => setState("selected", e.currentTarget.checked ? rows().map((s) => s.id) : [])}
            />
            {language.t("sidebar.archiveSelectAll")}
          </label>
          <span class="flex-1" />
          <Show when={state.more && !state.failed}>
            <Button
              variant="ghost"
              size="small"
              disabled={busy() && !state.scanning}
              onClick={() => (state.scanning ? setState("scanning", false) : void loadAll())}
            >
              {language.t(state.scanning ? "common.cancel" : "sidebar.archiveAllPages")}
            </Button>
          </Show>
          <Show
            when={selection().length}
            fallback={
              <span class="archive-date-label text-foreground-subtle">{language.t("sidebar.archiveTime")}</span>
            }
          >
            <Button variant="secondary" size="small" disabled={state.restoring} onClick={() => files(selection())}>
              {language.t("sidebar.archiveFiles")}
            </Button>
            <Button variant="primary" size="small" disabled={busy()} onClick={() => void restore(selection())}>
              {language.t("sidebar.archiveRestoreSelected", { count: selection().length })}
            </Button>
          </Show>
        </div>
        <div class="archive-feedback" role="status">
          <Show when={busy()}>{language.t("common.loading")}</Show>
          <Show when={state.restored}>{language.t("sidebar.archiveRestored", { count: state.restored })}</Show>
          <Show when={state.failedIds.length}>
            {language.t("session.archive.restoreFailed", { count: state.failedIds.length })}
            <Button
              variant="ghost"
              size="small"
              disabled={busy()}
              onClick={() => void restore(items().filter((s) => state.failedIds.includes(s.id)))}
            >
              {language.t("sidebar.library.retry")}
            </Button>
          </Show>
          <Show when={state.failed}>
            {language.t(items().length ? "sidebar.archiveLoadError" : "sidebar.archiveLoadEmptyError")}
            <Button variant="ghost" size="small" onClick={() => void load(state.retry)}>
              {language.t("sidebar.library.retry")}
            </Button>
          </Show>
        </div>
        <div class="archive-list" ref={list}>
          <Show when={!items().length && state.more && !busy()}>
            <p class="text-center text-foreground-subtle p-4">{language.t("sidebar.archiveMoreAvailable")}</p>
          </Show>
          <For each={rows()}>
            {(session) => (
              <article data-selected={chosen().has(session.id)}>
                <input
                  type="checkbox"
                  disabled={state.restoring}
                  aria-label={language.t("sidebar.archiveSelect", {
                    title: session.title || language.t("session.title.untitled"),
                  })}
                  checked={chosen().has(session.id)}
                  onChange={(e) =>
                    setState("selected", (current) =>
                      e.currentTarget.checked ? [...current, session.id] : current.filter((id) => id !== session.id),
                    )
                  }
                />
                <button class="archive-open" onClick={() => props.onOpen(session)}>
                  <span class="archive-symbol">
                    <Icon name="archive" size="small" />
                  </span>
                  <span class="min-w-0">
                    <strong class="block truncate">{session.title || language.t("session.title.untitled")}</strong>
                    <span class="block truncate text-ui-xs text-foreground-subtle" title={session.directory}>
                      {session.directory}
                    </span>
                  </span>
                </button>
                <time class="text-ui-xs text-foreground-subtle">
                  {session.time.archived ? date.format(session.time.archived) : language.t("sidebar.archiveUnknown")}
                </time>
                <div class="archive-actions">
                  <Button size="small" variant="ghost" disabled={state.restoring} onClick={() => files([session])}>
                    <Icon name="folder" size="small" />
                    {language.t("sidebar.archiveFiles")}
                  </Button>
                  <Button size="small" variant="secondary" disabled={busy()} onClick={() => void restore([session])}>
                    <Icon name="arrow-undo-down" size="small" />
                    {language.t("session.archive.restore")}
                  </Button>
                </div>
              </article>
            )}
          </For>
          <Show when={!rows().length && !state.loading && !state.failed && (!state.more || items().length)}>
            <div class="archive-empty">
              <Icon name="archive" size="large" />
              <strong>{language.t(items().length ? "sidebar.archiveNoResults" : "sidebar.archiveEmpty")}</strong>
              <Show when={items().length}>
                <Button size="small" variant="secondary" onClick={() => change(initial)}>
                  {language.t("sidebar.library.reset")}
                </Button>
              </Show>
            </div>
          </Show>
          <Show when={state.more && !state.failed}>
            <div class="py-4 flex justify-center">
              <Button variant="ghost" disabled={busy()} onClick={() => void load(state.more)}>
                {language.t("sidebar.archiveLoadMore")}
              </Button>
            </div>
          </Show>
        </div>
      </main>
      <Show when={scope()} keyed>
        {(sessions) => props.files(sessions, back)}
      </Show>
    </>
  )
}
