import { createSignal, For, Show, type JSX } from "solid-js"
import { DropdownMenu } from "@novaway/ui/dropdown-menu"
import { ContextMenu } from "@novaway/ui/context-menu"
import { ContextMenu as Kobalte } from "@kobalte/core/context-menu"
import { openPaneContextMenu } from "./pane-context-menu"
import { IconButton } from "@novaway/ui/icon-button"
import { CommentsProvider } from "@/context/comments"
import { FileProvider } from "@/context/file"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { LocalProvider } from "@/context/local"
import { PromptProvider } from "@/context/prompt"
import { useSDK } from "@/context/sdk"
import { SessionIdentityContext } from "@/context/session-identity"
import { useSync } from "@/context/sync"
import { TerminalProvider } from "@/context/terminal"
import { PreviewInspectionProvider } from "@/context/preview-inspection"
import type { SplitEdge } from "./pane-layout"
import { CHAT_SESSION_DRAG } from "./chat-drop"
import { bindTabStrip } from "./tab-strip"
import { chatGroups, chatTabGroup } from "./chat-pane-layout"
import { displaySessionTitle } from "@/utils/session-title"
import { pathKey } from "@/utils/path-key"

function ChatCompanionPicker(props: { group: string }) {
  const language = useLanguage()
  const layout = useLayout()
  const sync = useSync()

  const candidates = () => sync.data.session.filter((item) => !item.parentID && !item.time.archived)
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        as={IconButton}
        icon="plus-small"
        variant="ghost"
        size="small"
        aria-label={language.t("session.split.open")}
        title={language.t("session.split.open")}
      />
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="max-h-72 overflow-y-auto">
          <For
            each={candidates()}
            fallback={<DropdownMenu.Item disabled>{language.t("session.split.empty")}</DropdownMenu.Item>}
          >
            {(item) => (
              <DropdownMenu.Item
                onSelect={() => {
                  const current = layout.chatCompanion.layout()
                  if (!current) return
                  const existing = chatTabGroup(current, item.id)
                  layout.chatCompanion.update({
                    type: existing ? "select" : "open",
                    group: existing ?? props.group,
                    tab: item.id,
                  })
                }}
              >
                <DropdownMenu.ItemLabel>{item.title}</DropdownMenu.ItemLabel>
              </DropdownMenu.Item>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  )
}

export function ChatGroupStrip(props: {
  group: string
  split: (id: string, group: string, direction: SplitEdge) => (() => void) | undefined
}) {
  const sdk = useSDK()
  const sync = useSync()
  const language = useLanguage()
  const layout = useLayout()
  const [insertion, setInsertion] = createSignal<string>()
  const pane = layout.chatCompanion.layout
  const tabs = () => pane()?.groups[props.group]?.tabs ?? []
  const active = () => pane()?.groups[props.group]?.active
  const title = (id: string, index: number) => {
    const name = sync.session.get(id)?.title
    const fallback = language.t("workspace.header.untitled")
    return displaySessionTitle(
      name === id ? undefined : name,
      tabs().length > 1 ? fallback + " " + (index + 1) : fallback,
    )
  }
  const splitAction = (direction: "right" | "below") => {
    const id = active()
    if (id && tabs().length > 1) return props.split(id, props.group, direction)
  }
  const others = () => {
    const current = pane()
    return current ? chatGroups(current).filter((id) => id !== props.group) : []
  }
  const drop = (event: DragEvent, before?: string) => {
    setInsertion(undefined)
    const raw = event.dataTransfer?.getData(CHAT_SESSION_DRAG)
    const current = pane()
    if (!raw || !current) return
    const source = new URLSearchParams(raw)
    const id = source.get("id")
    if (!id || source.get("directory") !== pathKey(sdk.directory)) return
    const from = chatTabGroup(current, id)
    if (!from && !sync.session.get(id)) return
    event.preventDefault()
    event.stopPropagation()
    const ordering = tabs().filter((tab) => tab !== id)
    const index = before ? ordering.indexOf(before) : ordering.length
    if (index < 0) return
    layout.chatCompanion.update(
      from
        ? { type: "move", from, to: props.group, tab: id, index }
        : { type: "open", group: props.group, tab: id, index },
    )
  }
  const allow = (event: DragEvent, before = "") => {
    if (!event.dataTransfer?.types.includes(CHAT_SESSION_DRAG)) return
    setInsertion(before)
    event.preventDefault()
    event.stopPropagation()
  }
  return (
    <div
      data-chat-group={props.group}
      on:pointerdown={{ capture: true, handleEvent: () => layout.chatCompanion.focusGroup(props.group) }}
      on:focusin={{ capture: true, handleEvent: () => layout.chatCompanion.focusGroup(props.group) }}
      class="flex h-8 min-w-0 max-w-full shrink-0 items-center gap-0.5 px-1"
      data-slot="chat-group-strip"
      onDragOver={(event) => allow(event)}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
          setInsertion(undefined)
      }}
      onDragEnd={() => setInsertion(undefined)}
      onDrop={(event) => drop(event)}
    >
      <div ref={bindTabStrip} class="flex min-w-0 items-center gap-0.5 overflow-x-auto no-scrollbar">
        <For each={tabs()}>
          {(tab, index) => (
            <ContextMenu>
              {/* Keep the chat-tab slot for active styling and the drag insertion marker. */}
              <Kobalte.Trigger
                as="div"
                onKeyDown={openPaneContextMenu}
                data-slot="chat-tab"
                data-insert-before={insertion() === tab ? "true" : undefined}
                draggable={true}
                onDragStart={(event: DragEvent) => {
                  if (!event.dataTransfer) return
                  event.dataTransfer.setData(
                    CHAT_SESSION_DRAG,
                    new URLSearchParams({ id: tab, directory: pathKey(sdk.directory) }).toString(),
                  )
                  event.dataTransfer.effectAllowed = "copyMove"
                }}
                data-active={active() === tab ? "true" : "false"}
                class="flex h-7 min-w-0 max-w-44 shrink-0 items-center rounded-full border border-border bg-background/60 transition-colors"
                onDragOver={(event: DragEvent) => allow(event, tab)}
                onDrop={(event: DragEvent) => drop(event, tab)}
              >
                <button
                  type="button"
                  aria-current={active() === tab ? "page" : undefined}
                  title={title(tab, index())}
                  class="min-w-0 truncate px-2.5 text-ui-xs"
                  onClick={() => layout.chatCompanion.update({ type: "select", group: props.group, tab })}
                >
                  {title(tab, index())}
                </button>
                <IconButton
                  icon="close-small"
                  variant="ghost"
                  size="small"
                  class="mr-0.5 size-5 shrink-0"
                  aria-label={`${language.t("common.closeTab")}: ${title(tab, index())}`}
                  title={language.t("common.closeTab")}
                  onClick={() => layout.chatCompanion.update({ type: "close", group: props.group, tab })}
                />
              </Kobalte.Trigger>
              <ContextMenu.Portal>
                <ContextMenu.Content class="novaway-remote-menu z-[200]">
                  <Show when={tabs().length > 1}>
                    <For each={[-1, 1]}>
                      {(step) => (
                        <ContextMenu.Item
                          disabled={!tabs()[index() + step]}
                          onSelect={() =>
                            layout.chatCompanion.update({
                              type: "move",
                              from: props.group,
                              to: props.group,
                              tab,
                              index: index() + step,
                            })
                          }
                        >
                          {language.t(step < 0 ? "sidePane.tab.moveEarlier" : "sidePane.tab.moveLater")}
                        </ContextMenu.Item>
                      )}
                    </For>
                  </Show>
                  <ContextMenu.Item
                    onSelect={() => layout.chatCompanion.update({ type: "close", group: props.group, tab })}
                  >
                    {language.t("common.closeTab")}
                  </ContextMenu.Item>
                  <Show when={tabs().length > 1}>
                    <ContextMenu.Separator />
                    <ContextMenu.Item
                      disabled={!props.split(tab, props.group, "right")}
                      onSelect={() => props.split(tab, props.group, "right")?.()}
                    >
                      {language.t("sidePane.tab.openRight")}
                    </ContextMenu.Item>
                    <ContextMenu.Item
                      disabled={!props.split(tab, props.group, "below")}
                      onSelect={() => props.split(tab, props.group, "below")?.()}
                    >
                      {language.t("sidePane.tab.openBelow")}
                    </ContextMenu.Item>
                  </Show>
                  <For each={others()}>
                    {(to) => (
                      <ContextMenu.Item
                        onSelect={() => {
                          const target = pane()?.groups[to]
                          if (target)
                            layout.chatCompanion.update({
                              type: "move",
                              from: props.group,
                              to,
                              tab,
                              index: target.tabs.length,
                            })
                        }}
                      >
                        {language.t("sidePane.tab.moveGroup")}
                        <Show when={others().length > 1}>{" · " + title(pane()?.groups[to]?.active ?? "", 0)}</Show>
                      </ContextMenu.Item>
                    )}
                  </For>
                </ContextMenu.Content>
              </ContextMenu.Portal>
            </ContextMenu>
          )}
        </For>
      </div>
      <Show when={insertion() === ""}>
        <span data-slot="chat-tab-drop-marker" aria-hidden="true" class="h-5 w-0.5 shrink-0 bg-interactive-hover" />
      </Show>
      <ChatCompanionPicker group={props.group} />
      <Show when={tabs().length > 1 || others().length > 0}>
        <DropdownMenu>
          <DropdownMenu.Trigger
            as={IconButton}
            icon="split-panes"
            variant="ghost"
            size="small"
            aria-label={language.t("session.split.direction")}
            title={language.t("session.split.direction")}
          />
          <DropdownMenu.Portal>
            <DropdownMenu.Content>
              <Show when={tabs().length > 1}>
                <DropdownMenu.Item disabled={!splitAction("right")} onSelect={() => splitAction("right")?.()}>
                  {language.t("sidePane.tab.openRight")}
                </DropdownMenu.Item>
                <DropdownMenu.Item disabled={!splitAction("below")} onSelect={() => splitAction("below")?.()}>
                  {language.t("sidePane.tab.openBelow")}
                </DropdownMenu.Item>
              </Show>
              <Show when={others().length}>
                <Show when={tabs().length > 1}>
                  <DropdownMenu.Separator />
                </Show>
                <DropdownMenu.Item onSelect={() => layout.chatCompanion.orient("right", props.group)}>
                  {language.t("session.split.columns")}
                </DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => layout.chatCompanion.orient("below", props.group)}>
                  {language.t("session.split.rows")}
                </DropdownMenu.Item>
              </Show>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu>
      </Show>
    </div>
  )
}

export function ChatCompanion(props: { id: string; dir: string | undefined; children: JSX.Element }) {
  const sdk = useSDK()
  return (
    <section class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-chat-companion={props.id}>
      <Show when={props.id} keyed>
        {(id) => (
          <SessionIdentityContext.Provider value={() => ({ dir: props.dir, id })}>
            <LocalProvider>
              <TerminalProvider>
                <FileProvider>
                  <PromptProvider>
                    <PreviewInspectionProvider directory={() => sdk.directory}>
                      <CommentsProvider>{props.children}</CommentsProvider>
                    </PreviewInspectionProvider>
                  </PromptProvider>
                </FileProvider>
              </TerminalProvider>
            </LocalProvider>
          </SessionIdentityContext.Provider>
        )}
      </Show>
    </section>
  )
}
