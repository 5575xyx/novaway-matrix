import { conversationPattern } from "./conversation-match"
import type { UserMessage } from "@novaway/sdk/v2"
import { Dialog } from "@novaway/ui/dialog"
import { Icon } from "@novaway/ui/icon"
import { useDialog } from "@novaway/ui/context/dialog"
import { createMemo, createSignal, createUniqueId, For, onCleanup, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/context/language"
import { useSync } from "@/context/sync"
import { Persist, persisted } from "@/utils/persist"

export function createSavedTurns(directory: string, sessionID: string) {
  const [saved, setSaved, , ready] = persisted(
    Persist.session(directory, sessionID, "saved-turns"),
    createStore({ ids: [] as string[] }),
  )
  return {
    ready,
    has: (id: string) => saved.ids.includes(id),
    toggle(id: string) {
      if (!ready()) return
      setSaved("ids", (ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]))
    },
  }
}

export function ConversationSearch(props: {
  id: string
  savedTurns: ReturnType<typeof createSavedTurns>
  messages: UserMessage[]
  more: boolean
  loading: boolean
  jump: (message: UserMessage, query: string, occurrence: number) => void
}) {
  const language = useLanguage()
  const dialog = useDialog()
  const sync = useSync()
  const [filter, setFilter] = createStore({ text: "", saved: false, limit: 40, index: 0 })
  let search!: HTMLInputElement
  let list!: HTMLDivElement
  const uid = createUniqueId()
  const turns = createMemo(() => {
    const replies = new Map<string, string[]>()
    for (const message of sync.data.message[props.id] ?? []) {
      if (message.role !== "assistant") continue
      const list = replies.get(message.parentID) ?? []
      list.push(message.id)
      replies.set(message.parentID, list)
    }
    const text = (id: string) =>
      (sync.data.part[id] ?? []).flatMap((part) =>
        part.type === "text" && !part.synthetic && !part.ignored
          ? [part.text]
          : part.type === "file" && part.filename
            ? [part.filename]
            : [],
      )
    return props.messages.toReversed().flatMap((message) => {
      const title = text(message.id).join(" ").trim()
      const body = (replies.get(message.id) ?? []).flatMap(text).join(" ")
      return title || body ? [{ message, title, body }] : []
    })
  })
  // Keep only the latest query. Paging and streaming should only scan new or changed turns.
  let previousQuery = ""
  let cache = new Map<string, { title: string; body: string; offsets: number[] }>()
  const matches = createMemo(() => {
    const query = filter.text.trim()
    const pattern = query && conversationPattern(query)
    const groups = []
    const next = new Map<string, { title: string; body: string; offsets: number[] }>()
    let total = 0
    for (const turn of turns()) {
      const old = cache.get(turn.message.id)
      const same = old && old.title === turn.title && old.body === turn.body
      const offsets: number[] = same && previousQuery === query ? old.offsets : []
      if (!same || previousQuery !== query) {
        // A longer literal prefix cannot match a turn excluded by the previous prefix.
        if (!pattern) offsets.push(0)
        else if (!(same && !old.offsets.length && query.startsWith(previousQuery))) {
          for (const match of turn.title.matchAll(pattern)) offsets.push(match.index)
          for (const match of turn.body.matchAll(pattern)) offsets.push(-1 - match.index)
        }
      }
      next.set(turn.message.id, { title: turn.title, body: turn.body, offsets })
      if (!offsets.length || (filter.saved && !props.savedTurns.has(turn.message.id))) continue
      groups.push({ turn, offsets })
      total += offsets.length
    }
    cache = next
    previousQuery = query
    return { groups, total, query }
  })
  const results = createMemo(() => {
    const { groups, query } = matches()
    const items = []
    for (const { turn, offsets } of groups) {
      const snippet = (value: string, index: number) => {
        const start = Math.max(0, index - 24)
        const end = start + 180
        const prefix = start ? "…" : ""
        const suffix = value.length > end ? "…" : ""
        if (!query || index < 0) return { before: value.slice(0, end) + suffix, match: "", after: "" }
        const stop = Math.min(end, index + query.length)
        return {
          before: prefix + value.slice(start, index),
          match: value.slice(index, stop),
          after: value.slice(stop, end) + suffix,
        }
      }
      for (const [occurrence, offset] of offsets.entries()) {
        if (items.length >= filter.limit) return items
        items.push({
          message: turn.message,
          occurrence,
          title: snippet(turn.title, offset),
          body: snippet(turn.body, -1 - offset),
        })
      }
    }
    return items
  })
  const active = () => Math.min(filter.index, matches().total - 1)
  const move = (delta: number) => {
    const index = Math.max(0, Math.min(matches().total - 1, active() + delta))
    setFilter({ index, limit: Math.max(filter.limit, index + 1) })
    document.getElementById(uid + "-" + index)?.scrollIntoView({ block: "nearest" })
    search.focus({ preventScroll: true })
  }
  const reset = (change: { text?: string; saved?: boolean }) => {
    setFilter({ ...change, index: 0, limit: 40 })
    list.scrollTop = 0
    search.focus({ preventScroll: true })
  }
  const highlight = (part: { before: string; match: string; after: string }) => (
    <>
      {part.before}
      <Show when={part.match}>
        <mark>{part.match}</mark>
      </Show>
      {part.after}
    </>
  )
  const [scanning, setScanning] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  let stopped = false
  onCleanup(() => {
    stopped = true
  })
  const loadHistory = async (all: boolean) => {
    if (scanning() || props.loading) return
    stopped = false
    setFailed(false)
    setScanning(true)
    const seen = new Set<string>()
    try {
      while (!stopped && props.more) {
        const cursor = sync.session.history.cursor(props.id)
        if (!cursor || seen.has(cursor)) {
          setFailed(true)
          break
        }
        seen.add(cursor)
        await sync.session.history.loadMore(props.id)
        if (!all) break
      }
    } catch {
      if (!stopped) setFailed(true)
    } finally {
      setScanning(false)
    }
  }
  const jump = (item: ReturnType<typeof results>[number]) => {
    dialog.close()
    props.jump(item.message, filter.text.trim(), item.occurrence)
  }
  return (
    <Dialog title={language.t("session.find.title")}>
      <div
        data-component="conversation-search"
        data-prevent-autofocus
        class="flex max-h-[68vh] min-w-0 flex-col gap-3 px-4 pb-4"
      >
        <div class="flex shrink-0 items-center gap-2">
          <label class="wb-search flex-1">
            <Icon name="magnifying-glass" size="small" />
            <input
              ref={search}
              type="search"
              autofocus
              placeholder={language.t("session.find.hint")}
              aria-label={language.t("session.find.title")}
              aria-controls={uid}
              aria-activedescendant={active() >= 0 ? uid + "-" + active() : undefined}
              onInput={(event) => reset({ text: event.currentTarget.value })}
              onKeyDown={(event) => {
                if (event.isComposing || event.keyCode === 229 || event.altKey || event.metaKey || event.ctrlKey) return
                if (event.key === "Enter") {
                  event.preventDefault()
                  const item = results()[active()]
                  if (item) jump(item)
                  return
                }
                if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
                event.preventDefault()
                move(event.key === "ArrowDown" ? 1 : -1)
              }}
            />
          </label>
          <button type="button" aria-pressed={filter.saved} onClick={() => reset({ saved: !filter.saved })}>
            <Icon name="pin" size="small" />
            {language.t("session.find.saved")}
          </button>
        </div>
        <Show when={matches().total > 0}>
          <div class="flex items-center justify-between gap-2 px-2 text-12-regular text-foreground-subtle">
            <button
              type="button"
              disabled={active() <= 0}
              aria-label={language.t("session.find.previous")}
              onClick={() => move(-1)}
            >
              ↑
            </button>
            <span aria-live="polite" class="tabular-nums">
              {active() + 1} / {matches().total}
            </span>
            <button
              type="button"
              disabled={active() >= matches().total - 1}
              aria-label={language.t("session.find.next")}
              onClick={() => move(1)}
            >
              ↓
            </button>
            <span>{language.t("session.find.keys")}</span>
          </div>
        </Show>
        <div id={uid} ref={list} class="flex min-h-0 flex-col overflow-y-auto">
          <For
            each={results()}
            fallback={
              <p role="status" class="p-5 text-center text-13-regular text-foreground-subtle">
                {language.t("session.find.empty")}
              </p>
            }
          >
            {(item, index) => {
              const pinned = () => props.savedTurns.has(item.message.id)
              return (
                <div data-slot="conversation-hit" data-active={index() === active()}>
                  <button
                    id={uid + "-" + index()}
                    type="button"
                    class="min-w-0 flex-1 text-start"
                    onClick={() => jump(item)}
                  >
                    <span class="block truncate text-13-medium text-foreground">{highlight(item.title)}</span>
                    <span class="line-clamp-2 break-all text-12-regular text-foreground-subtle">
                      {highlight(item.body)}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={!props.savedTurns.ready()}
                    aria-pressed={pinned()}
                    aria-label={language.t("session.find.pin")}
                    title={language.t("session.find.pin")}
                    onClick={() => {
                      if (filter.saved && pinned()) search.focus({ preventScroll: true })
                      props.savedTurns.toggle(item.message.id)
                    }}
                  >
                    <Icon name="pin" size="small" />
                  </button>
                </div>
              )
            }}
          </For>
          <Show when={matches().total > filter.limit}>
            <button type="button" onClick={() => setFilter("limit", (limit) => limit + 40)}>
              {language.t("common.loadMore")}
            </button>
          </Show>
        </div>
        <Show when={props.more}>
          <div class="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t border-border pt-1">
            <Show when={failed()}>
              <span role="alert" class="w-full text-12-regular">
                {language.t("session.find.failed")}
              </span>
            </Show>
            <button type="button" disabled={props.loading || scanning()} onClick={() => loadHistory(false)}>
              {language.t(props.loading ? "common.loading" : "session.find.earlier")}
            </button>
            <Show
              when={scanning()}
              fallback={
                <button type="button" disabled={props.loading} onClick={() => loadHistory(true)}>
                  {language.t("session.find.all")}
                </button>
              }
            >
              <button
                type="button"
                onClick={() => {
                  stopped = true
                }}
              >
                {language.t("common.cancel")}
              </button>
            </Show>
          </div>
        </Show>
      </div>
    </Dialog>
  )
}
