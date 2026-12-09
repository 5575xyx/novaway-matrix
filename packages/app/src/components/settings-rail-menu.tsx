import { Show, Suspense, createSignal, lazy, onCleanup, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { Icon } from "@novaway/ui/icon"
import { Popover } from "@novaway/ui/popover"
import { useLanguage } from "@/context/language"

const SettingsRailAppearance = lazy(() =>
  import("./settings-rail-appearance").then((module) => ({ default: module.SettingsRailAppearance })),
)

/**
 * 图标条最底部的设置入口：点击先弹出小菜单（打开设置 / 外观）。
 * 「外观」悬停时在右侧另起一个独立浮层（外层菜单保持原尺寸，不被撑宽），
 * 调节明暗、主题、字体、字号、内容宽度。
 */
export const SettingsRailMenu: Component<{ onOpenSettings: () => void; settingsOpen?: boolean }> = (props) => {
  const language = useLanguage()
  const [appearanceRequested, setAppearanceRequested] = createSignal(false)
  const [state, setState] = createStore({ open: false, appearance: false })
  // 从「外观」移到右侧子面板要跨过一条间隙：离开时延迟关闭，
  // 进入子面板（或回到「外观」）时取消，避免浮层闪退。
  let closeTimer: number | undefined
  let appearanceEl: HTMLDivElement | undefined

  const openAppearance = () => {
    window.clearTimeout(closeTimer)
    setAppearanceRequested(true)
    setState("appearance", true)
  }
  const scheduleCloseAppearance = () => {
    window.clearTimeout(closeTimer)
    closeTimer = window.setTimeout(() => setState("appearance", false), 150)
  }
  onCleanup(() => window.clearTimeout(closeTimer))

  return (
    <Popover
      placement="right-end"
      gutter={8}
      style={{ width: "200px", padding: 0 }}
      open={state.open}
      onOpenChange={(open) => setState({ open, appearance: false })}
      onOpenAutoFocus={(event) => event.preventDefault()}
      // 子面板是独立浮层：在它里面点/聚焦不该把外层菜单关掉。
      outsideIgnore={() => [appearanceEl]}
      triggerAs="button"
      triggerProps={
        {
          type: "button",
          "aria-label": language.t("sidebar.settings"),
          "data-component": "sidebar-rail-item",
          "data-action": "rail-menu-trigger",
          "aria-current": props.settingsOpen ? "page" : undefined,
          class:
            "group relative flex size-10 shrink-0 items-center justify-center rounded-[10px] text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground",
          classList: { "text-foreground": !!props.settingsOpen },
        } as Record<string, unknown>
      }
      trigger={
        <>
          <Icon name="settings-gear" size="normal" class="transition-transform duration-150 group-hover:scale-105" />
          <Show when={props.settingsOpen}>
            <span class="pointer-events-none absolute left-0 top-1/2 h-5 w-0.5 -translate-y-1/2 rounded-full bg-[var(--mode-accent,var(--border-hover))]" />
          </Show>
        </>
      }
    >
      <div class="flex flex-col gap-0.5 p-1">
        <button
          type="button"
          data-action="rail-menu-open-settings"
          class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-12-regular text-foreground transition-colors hover:bg-hover"
          onMouseEnter={scheduleCloseAppearance}
          onClick={() => {
            setState({ open: false, appearance: false })
            props.onOpenSettings()
          }}
        >
          <Icon name="settings-gear" size="small" class="shrink-0 text-foreground-subtle" />
          {language.t("command.settings.open")}
        </button>
        <Popover
          placement="right-start"
          gutter={6}
          style={{ width: "264px", padding: 0 }}
          open={state.appearance}
          onOpenChange={(open) => setState("appearance", open)}
          onOpenAutoFocus={(event) => event.preventDefault()}
          triggerAs="button"
          triggerProps={
            {
              type: "button",
              "data-action": "rail-appearance-trigger",
              "aria-expanded": state.appearance,
              class:
                "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-12-regular text-foreground transition-colors hover:bg-hover",
              classList: { "bg-hover": state.appearance },
              onMouseEnter: openAppearance,
              onFocus: openAppearance,
              onMouseLeave: scheduleCloseAppearance,
              // 悬停已展开时再点一下不该把面板收起来，点击只负责打开。
              onClick: openAppearance,
            } as Record<string, unknown>
          }
          trigger={
            <>
              <span class="flex items-center gap-2">
                <Icon name="sliders" size="small" class="shrink-0 text-foreground-subtle" />
                {language.t("settings.general.section.appearance")}
              </span>
              <Icon name="chevron-right" size="small" class="shrink-0 text-foreground-subtle" />
            </>
          }
        >
          <Show when={appearanceRequested()}>
            <Suspense
              fallback={
                <div
                  ref={(element) => (appearanceEl = element)}
                  data-action="rail-appearance-panel"
                  class="flex h-64 items-center justify-center text-12-regular text-foreground-subtle"
                  onMouseEnter={openAppearance}
                  onMouseLeave={scheduleCloseAppearance}
                >
                  {language.t("common.loading")}
                </div>
              }
            >
              <SettingsRailAppearance
                bindRef={(element) => {
                  appearanceEl = element
                }}
                onMouseEnter={openAppearance}
                onMouseLeave={scheduleCloseAppearance}
              />
            </Suspense>
          </Show>
        </Popover>
      </div>
    </Popover>
  )
}
