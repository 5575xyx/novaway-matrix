import { For, Show, createMemo } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@novaway/ui/button"
import { DockTray } from "@novaway/ui/dock-surface"
import { Icon } from "@novaway/ui/icon"
import { IconButton } from "@novaway/ui/icon-button"
import { useLanguage } from "@/context/language"

export function SessionFollowupDock(props: {
  items: { id: string; text: string }[]
  sending?: string
  onSend: (id: string) => void
  onMove: (id: string, delta: number) => void
  onEdit: (id: string) => void
  onDelete: (id: string) => void
}) {
  const language = useLanguage()
  const [store, setStore] = createStore({
    collapsed: false,
  })

  const toggle = () => setStore("collapsed", (value) => !value)
  const total = createMemo(() => props.items.length)
  const label = createMemo(() =>
    language.t(total() === 1 ? "session.followupDock.summary.one" : "session.followupDock.summary.other", {
      count: total(),
    }),
  )
  const preview = createMemo(() => props.items[0]?.text ?? "")

  return (
    <DockTray data-component="session-followup-dock">
      <button
        type="button"
        data-slot="queue-toggle"
        aria-expanded={!store.collapsed}
        title={store.collapsed ? language.t("session.followupDock.expand") : language.t("session.followupDock.collapse")}
        onClick={toggle}
      >
        <Icon name="lu-list-checks" size="small" />
        <span class="shrink-0 text-13-medium">{label()}</span>
        <span class="min-w-0 truncate text-12-regular text-foreground-subtle">
          {store.collapsed ? preview() : language.t("session.followupDock.order")}
        </span>
        <Icon name="chevron-down" size="small" />
      </button>
      <Show when={!store.collapsed}>
        <div data-slot="queue-list" class="flex flex-col gap-1 max-h-42 overflow-y-auto">
          <For each={props.items}>
            {(item, index) => (
              <div
                data-slot="queued-message"
                class="flex flex-wrap items-center gap-1 rounded-md border px-2 py-1 transition-colors"
                classList={{
                  "border-border bg-surface hover:bg-hover": item.id !== props.sending,
                  "border-interactive-selected bg-surface": item.id === props.sending,
                }}
              >
                <span
                  class="flex size-5 shrink-0 items-center justify-center rounded-md text-11-medium tabular-nums"
                  classList={{
                    "bg-selected text-interactive-base": index() === 0,
                    "text-foreground-subtle": index() !== 0,
                  }}
                >
                  {index() + 1}
                </span>
                <span data-slot="queue-text" title={item.text} class="min-w-0 flex-1 truncate text-13-regular text-foreground">
                  {item.text}
                </span>
                <Show when={item.id === props.sending}>
                  <span class="shrink-0 text-11-regular text-interactive-base">
                    {language.t("session.followupDock.sending")}
                  </span>
                </Show>
                <div data-slot="queue-actions">
                  <Show when={total() > 1}>
                    <For each={[-1, 1]}>
                      {(delta) => (
                        <IconButton
                          icon="arrow-up"
                          size="small"
                          variant="ghost"
                          classList={{ "rotate-180": delta === 1 }}
                          aria-label={language.t(delta === -1 ? "session.followupDock.up" : "session.followupDock.down")}
                          title={language.t(delta === -1 ? "session.followupDock.up" : "session.followupDock.down")}
                          disabled={!!props.sending || index() + delta < 0 || index() + delta >= total()}
                          onClick={() => props.onMove(item.id, delta)}
                        />
                      )}
                    </For>
                  </Show>
                  <Button
                    size="small"
                    variant="secondary"
                    class="shrink-0"
                    disabled={!!props.sending}
                    onClick={() => props.onSend(item.id)}
                  >
                    {language.t("session.followupDock.sendNow")}
                  </Button>
                  <IconButton
                    icon="edit-small-2"
                    size="normal"
                    variant="ghost"
                    class="shrink-0"
                    disabled={!!props.sending}
                    aria-label={language.t("session.followupDock.edit")}
                    title={language.t("session.followupDock.edit")}
                    onClick={() => props.onEdit(item.id)}
                  />
                  <IconButton
                    icon="trash"
                    size="normal"
                    variant="ghost"
                    class="shrink-0 text-foreground-subtle hover:text-foreground"
                    disabled={!!props.sending}
                    aria-label={language.t("session.followupDock.remove")}
                    title={language.t("session.followupDock.remove")}
                    onClick={() => props.onDelete(item.id)}
                  />
                </div>
              </div>
            )}
          </For>
        </div>
      </Show>
    </DockTray>
  )
}
