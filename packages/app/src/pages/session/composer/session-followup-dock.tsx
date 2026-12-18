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
    <DockTray
      data-component="session-followup-dock"
      style={{
        "margin-bottom": "-0.875rem",
        "border-bottom-left-radius": 0,
        "border-bottom-right-radius": 0,
      }}
    >
      <div
        class="pl-3 pr-2 py-2 flex items-center gap-2"
        role="button"
        aria-expanded={!store.collapsed}
        tabIndex={0}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return
          if (event.key !== "Enter" && event.key !== " ") return
          event.preventDefault()
          toggle()
        }}
      >
        <span class="flex size-5 shrink-0 items-center justify-center rounded-md bg-surface text-interactive-base">
          <Icon name="autopilot" size="small" />
        </span>
        <span class="shrink-0 text-13-medium text-foreground cursor-default">{label()}</span>
        <Show when={store.collapsed && preview()}>
          <span class="min-w-0 flex-1 truncate text-13-regular text-foreground cursor-default">{preview()}</span>
        </Show>
        <Show when={!store.collapsed}>
          <span class="shrink-0 text-11-regular text-foreground-subtle cursor-default">
            {language.t("session.followupDock.order")}
          </span>
        </Show>
        <div class="ml-auto shrink-0">
          <IconButton
            data-collapsed={store.collapsed ? "true" : "false"}
            icon="chevron-down"
            size="normal"
            variant="ghost"
            style={{ transform: `rotate(${store.collapsed ? 180 : 0}deg)` }}
            onMouseDown={(event) => {
              event.preventDefault()
              event.stopPropagation()
            }}
            onClick={(event) => {
              event.stopPropagation()
              toggle()
            }}
            aria-label={
              store.collapsed ? language.t("session.followupDock.expand") : language.t("session.followupDock.collapse")
            }
          />
        </div>
      </div>

      <Show when={store.collapsed}>
        <div class="h-5" aria-hidden="true" />
      </Show>

      <Show when={!store.collapsed}>
        <div class="px-3 pb-7 flex flex-col gap-1.5 max-h-42 overflow-y-auto no-scrollbar">
          <For each={props.items}>
            {(item, index) => (
              <div
                data-slot="queued-message"
                class="group flex flex-wrap items-center gap-1 rounded-md border px-2 py-1.5 transition-colors"
                classList={{
                  "border-border bg-surface hover:bg-hover": item.id !== props.sending,
                  "border-interactive-selected bg-surface": item.id === props.sending,
                }}
              >
                <span
                  class="flex size-5 shrink-0 items-center justify-center rounded-full text-11-medium tabular-nums"
                  classList={{
                    "bg-surface text-interactive-base": index() === 0,
                    "bg-selected text-foreground-subtle": index() !== 0,
                  }}
                >
                  {index() + 1}
                </span>
                <span title={item.text} class="min-w-16 flex-1 truncate text-13-regular text-foreground">
                  {item.text}
                </span>
                <Show when={item.id === props.sending}>
                  <span class="shrink-0 text-11-regular text-interactive-base">
                    {language.t("session.followupDock.sending")}
                  </span>
                </Show>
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
            )}
          </For>
        </div>
      </Show>
    </DockTray>
  )
}
