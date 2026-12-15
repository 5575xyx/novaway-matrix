import { type ParentProps, Show } from "solid-js"
import { IconButton } from "@novaway/ui/icon-button"
import { TooltipKeybind } from "@novaway/ui/tooltip"
import { WindowControls } from "@/components/window-controls"
import { useCommand } from "@/context/command"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { usePlatform } from "@/context/platform"
import { useSettings } from "@/context/settings"

export function WorkspaceTitlebar(props: ParentProps<{
  companionOffset?: number
  companionTabsRef: (element: HTMLDivElement) => void
  sidePaneAvailable: boolean
  sidePaneOpen: boolean
  sidePaneTabsRef: (element: HTMLDivElement) => void
}>) {
  const command = useCommand()
  const language = useLanguage()
  const layout = useLayout()
  const platform = usePlatform()
  const settings = useSettings()
  const sidebarHidden = () => layout.chatFocus() || !layout.sidebar.expanded()
  const focusLabel = () => language.t(layout.chatFocus() ? "session.focus.exit" : "session.focus.enter")
  const sidePaneLabel = () => language.t(props.sidePaneOpen ? "sidePane.collapse" : "workspace.header.sidePane")

  return (
    <div
      data-component="workspace-titlebar"
      data-window-drag
      class="flex h-9 shrink-0 items-center select-none"
    >
      <div
        class="flex min-w-0 items-center gap-1 pl-2"
        classList={{
          "pl-[30px]": platform.platform === "desktop" && platform.os === "macos" && sidebarHidden(),
          "shrink-0": props.companionOffset !== undefined,
        }}
        style={{ width: props.companionOffset === undefined ? undefined : `${props.companionOffset}px` }}
      >
        <Show when={sidebarHidden()}>
          <IconButton
            icon="chevron-right"
            variant="ghost"
            class="hidden xl:flex shrink-0"
            title={language.t("sidebar.workspaceSidebar.expand")}
            aria-label={language.t("sidebar.workspaceSidebar.expand")}
            data-action="show-session-sidebar"
            onClick={() => {
              layout.setChatFocus(false)
              layout.sidebar.setExpanded(true)
            }}
          />
        </Show>
        <IconButton
          icon="menu"
          variant="ghost"
          class="xl:hidden shrink-0"
          aria-label={language.t("sidebar.menu.toggle")}
          aria-controls="workspace-mobile-sidebar"
          aria-expanded={layout.mobileSidebar.opened()}
          onClick={layout.mobileSidebar.toggle}
        />
        <div class="min-w-0" data-window-interactive>
          {props.children}
        </div>
      </div>
      <div ref={props.companionTabsRef} class="min-w-0 empty:hidden" data-window-interactive />
      <div data-slot="titlebar-landscape" class="min-w-0 flex-1" aria-hidden="true" />
      <div
        data-component="workspace-titlebar-right"
        class="relative flex min-w-max shrink-0 items-center gap-1 self-stretch pr-2 transition-[flex-basis] motion-reduce:transition-none"
        data-side-pane-open={props.sidePaneOpen ? "true" : undefined}
        style={{
          "flex-basis": "var(--workspace-side-pane-width)",
          "transition-duration": "var(--transition-panel-ms, 320ms)",
          "transition-timing-function": "var(--transition-panel-ease, cubic-bezier(0.22, 1, 0.36, 1))",
        }}
      >
        <div ref={props.sidePaneTabsRef} class="w-0 min-w-0 flex-1 empty:hidden" data-window-interactive />
        <div class="ml-auto flex shrink-0 items-center gap-1">
          <Show when={props.sidePaneAvailable}>
            <TooltipKeybind title={focusLabel()} keybind={command.keybind("chat.focus")} placement="bottom">
              <IconButton
                icon={layout.chatFocus() ? "lu-minimize" : "lu-maximize"}
                variant="ghost"
                class="shrink-0 aria-pressed:bg-surface-base-hover"
                aria-label={focusLabel()}
                aria-pressed={layout.chatFocus()}
                data-action="toggle-chat-focus"
                onClick={layout.toggleChatFocus}
              />
            </TooltipKeybind>
          </Show>
          <Show when={settings.general.showSearch()}>
            <IconButton
              icon="magnifying-glass"
              class="shrink-0"
              variant="ghost"
              title={language.t("session.header.searchFiles")}
              aria-label={language.t("session.header.searchFiles")}
              onClick={() => command.trigger("file.open")}
            />
          </Show>
          <Show when={props.sidePaneAvailable}>
            <IconButton
              icon={props.sidePaneOpen ? "layout-right-partial" : "layout-right"}
              variant="ghost"
              title={sidePaneLabel()}
              aria-label={sidePaneLabel()}
              aria-controls="side-pane"
              aria-expanded={props.sidePaneOpen}
              data-action="toggle-right-panel"
              onClick={() => layout.sidePane.toggle()}
            />
          </Show>
          <WindowControls />
        </div>
      </div>
    </div>
  )
}
