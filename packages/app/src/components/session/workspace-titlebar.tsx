import { type ParentProps, Show } from "solid-js"
import { IconButton } from "@novaway/ui/icon-button"
import { TooltipKeybind } from "@novaway/ui/tooltip"
import { WindowControls } from "@/components/window-controls"
import { useCommand } from "@/context/command"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { usePlatform } from "@/context/platform"
import { useSettings } from "@/context/settings"

export function WorkspaceTitlebar(
  props: ParentProps<{
    sidePaneAvailable: boolean
    sidePaneOpen: boolean
    ref?: (element: HTMLDivElement) => void
  }>,
) {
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
      class="relative flex h-8 shrink-0 items-center select-none"
    >
      <div
        data-slot="titlebar-controls-left"
        class="flex min-w-0 items-center gap-1 pl-2"
        classList={{
          "pl-[30px]": platform.platform === "desktop" && platform.os === "macos" && sidebarHidden(),
        }}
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
      </div>
      <div data-slot="titlebar-landscape" class="pointer-events-none absolute inset-0" aria-hidden="true" />
      <div
        ref={props.ref}
        data-slot="titlebar-chat-tabs"
        class="relative z-[1] flex h-full min-w-0 flex-1 items-center overflow-hidden"
      >
        {props.children}
      </div>
      {/* Keep a native grab area even when tabs fill the available width. */}
      <Show when={platform.platform === "desktop"}>
        <div data-slot="titlebar-grip" class="h-full w-16 shrink-0" aria-hidden="true" />
      </Show>
      <div
        data-component="workspace-titlebar-right"
        class="relative z-[3] flex shrink-0 items-center gap-1 self-stretch pr-2"
      >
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
