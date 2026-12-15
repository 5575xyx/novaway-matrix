import { openPaneContextMenu } from "./pane-context-menu"
import { createSignal, For, Show, type JSX } from "solid-js"
import { DropdownMenu } from "@novaway/ui/dropdown-menu"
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
import { chatGroups, chatTabGroup } from "./chat-pane-layout"
import { ContextMenu } from "@novaway/ui/context-menu"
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

export function ChatGroupStrip(props: { group: string; split: (id: string, group: string, direction: SplitEdge) => (() => void) | undefined }) {
  const sdk = useSDK()
  const sync = useSync()
  const language = useLanguage()
  const layout = useLayout()
  const [insertion, setInsertion] = createSignal<string>()
  const pane = layout.chatCompanion.layout
  const tabs = () => pane()?.groups[props.group]?.tabs ?? []
  const title = (id: string, index: number) => {
    const name = sync.session.get(id)?.title
    const fallback = language.t("workspace.header.untitled")
    return displaySessionTitle(name === id ? undefined : name, tabs().length > 1 ? fallback + " " + (index + 1) : fallback)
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
      class="flex h-9 min-w-0 shrink-0 items-center gap-0.5 px-1"
      onDragOver={(event) => allow(event)}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))
          setInsertion(undefined)
      }}
      onDragEnd={() => setInsertion(undefined)}
      onDrop={(event) => drop(event)}
    >
      <div class="flex min-w-0 overflow-x-auto no-scrollbar">
        <For each={tabs()}>
          {(id, index) => (
            <ContextMenu>
              <ContextMenu.Trigger
                onKeyDown={openPaneContextMenu}
                as="div"
                data-slot="chat-tab"
                class="flex min-w-0 shrink-0 items-center gap-0.5 rounded-lg hover:bg-hover"
                classList={{
                  "shadow-[inset_2px_0_var(--border-interactive-base)]": insertion() === id,
                }}
                onDragOver={(event: DragEvent) => allow(event, id)}
                draggable={true}
                onDragStart={(event: DragEvent) => {
                  if (!event.dataTransfer) return
                  event.dataTransfer.setData(
                    CHAT_SESSION_DRAG,
                    new URLSearchParams({ id, directory: pathKey(sdk.directory) }).toString(),
                  )
                  event.dataTransfer.effectAllowed = "copyMove"
                }}
                onDrop={(event: DragEvent) => drop(event, id)}
              >
                <button
                  type="button"
                  class="max-w-40 truncate px-2 py-1 text-ui-xs"
                  aria-current={pane()?.groups[props.group]?.active === id ? "page" : undefined}
                  title={title(id, index())}
                  onClick={() => layout.chatCompanion.update({ type: "select", group: props.group, tab: id })}
                >
                  {title(id, index())}
                </button>
                <IconButton
                  icon="close-small"
                  variant="ghost"
                  size="small"
                  aria-label={language.t("common.closeTab")}
                  onClick={() => layout.chatCompanion.update({ type: "close", group: props.group, tab: id })}
                />
              </ContextMenu.Trigger>
              <ContextMenu.Portal>
                <ContextMenu.Content>
                  <ContextMenu.Item
                    disabled={tabs().indexOf(id) <= 0}
                    onSelect={() => layout.chatCompanion.update({ type: "move", tab: id, from: props.group,
                      to: props.group, index: tabs().indexOf(id) - 1 })}
                  >
                    {language.t("sidePane.tab.moveEarlier")}
                  </ContextMenu.Item>
                  <ContextMenu.Item
                    disabled={tabs().indexOf(id) >= tabs().length - 1}
                    onSelect={() => layout.chatCompanion.update({ type: "move", tab: id, from: props.group,
                      to: props.group, index: tabs().indexOf(id) + 1 })}
                  >
                    {language.t("sidePane.tab.moveLater")}
                  </ContextMenu.Item>
                  <ContextMenu.Item
                    disabled={!props.split(id, props.group, "left")}
                    onSelect={() => props.split(id, props.group, "left")?.()}
                  >
                    {language.t("sidePane.tab.openLeft")}
                  </ContextMenu.Item>
                  <ContextMenu.Item
                    disabled={!props.split(id, props.group, "above")}
                    onSelect={() => props.split(id, props.group, "above")?.()}
                  >
                    {language.t("sidePane.tab.openAbove")}
                  </ContextMenu.Item>
                  <ContextMenu.Item
                    disabled={!props.split(id, props.group, "right")}
                    onSelect={() => props.split(id, props.group, "right")?.()}
                  >
                    {language.t("sidePane.tab.openRight")}
                  </ContextMenu.Item>
                  <ContextMenu.Item
                    disabled={!props.split(id, props.group, "below")}
                    onSelect={() => props.split(id, props.group, "below")?.()}
                  >
                    {language.t("sidePane.tab.openBelow")}
                  </ContextMenu.Item>
                  <For each={others()}>
                    {(group, index) => (
                      <ContextMenu.Item
                        onSelect={() =>
                          layout.chatCompanion.update({
                            type: "move",
                            tab: id,
                            from: props.group,
                            to: group,
                            index: pane()?.groups[group]?.tabs.length ?? 0,
                          })
                        }
                      >
                        {language.t("sidePane.tab.moveGroup")}{others().length > 1 ? ` · ${pane()?.groups[group]?.active ? sync.session.get(pane()!.groups[group].active!)?.title ?? index() + 1 : index() + 1}` : ""}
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
        <span aria-hidden="true" class="h-5 w-0.5 shrink-0 bg-interactive-hover" />
      </Show>
      <ChatCompanionPicker group={props.group} />
      <Show when={others().length > 0}>
        <DropdownMenu>
          <DropdownMenu.Trigger
            as={IconButton}
            icon="split-panes"
            variant="ghost"
            size="small"
            aria-label={language.t("session.split.direction")}
          />
          <DropdownMenu.Portal>
            <DropdownMenu.Content>
              <DropdownMenu.Item onSelect={() => layout.chatCompanion.orient("right", props.group)}>
                {language.t("sidePane.tab.openRight")}
              </DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => layout.chatCompanion.orient("below", props.group)}>
                {language.t("sidePane.tab.openBelow")}
              </DropdownMenu.Item>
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
