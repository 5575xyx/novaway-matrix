import { Show, Suspense, lazy, type Component } from "solid-js"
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
  const [state, setState] = createStore({ open: false, appearance: false })
  let appearanceEl: HTMLDivElement | undefined

  const openAppearance = () => setState("appearance", true)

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
      <div class="flex flex-col gap-0.5 p-1" data-prevent-autofocus>
        <button
          type="button"
          data-action="rail-menu-open-settings"
          class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-12-regular text-foreground transition-colors hover:bg-hover"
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
          // 悬停后点击触发器也会触发 toggle。子面板只负责打开，由外层统一处理关闭。
          onOpenChange={(open) => {
            if (open) openAppearance()
          }}
          onOpenAutoFocus={(event) => event.preventDefault()}
          triggerAs="button"
          triggerProps={
            {
              type: "button",
              "data-action": "rail-appearance-trigger",
              class:
                "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-12-regular text-foreground transition-colors hover:bg-hover",
              classList: { "bg-hover": state.appearance },
              onMouseEnter: openAppearance,
              onFocus: openAppearance,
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
          <div ref={appearanceEl} data-action="rail-appearance-panel" data-prevent-autofocus>
            <Show when={state.appearance}>
              <Suspense
                fallback={
                  <div class="flex h-64 items-center justify-center text-12-regular text-foreground-subtle">
                    {language.t("common.loading")}
                  </div>
                }
              >
                <SettingsRailAppearance />
              </Suspense>
            </Show>
          </div>
        </Popover>
      </div>
    </Popover>
  )
}
