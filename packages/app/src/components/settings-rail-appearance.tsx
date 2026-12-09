import { For, Show, createResource, type JSX } from "solid-js"
import { useTheme, type ColorScheme } from "@novaway/ui/theme/context"
import { useLanguage } from "@/context/language"
import { MAX_CONTENT_WIDTH, MIN_CONTENT_WIDTH, serifStack, useSettings } from "@/context/settings"
import { revealThemeChange } from "@/utils/theme-reveal"

type FontStyleValue = "sans" | "serif" | "kai" | "fangsong" | "yuan" | "xingkai" | "lishu"

const quickThemeIds = ["novaway", "osaka-jade", "gruvbox", "lucent-orng", "dracula"]
const fontStyleOptions: { value: FontStyleValue; label: string }[] = [
  { value: "sans", label: "无衬线" },
  { value: "serif", label: "衬线" },
  { value: "kai", label: "楷体" },
  { value: "fangsong", label: "仿宋" },
  { value: "yuan", label: "圆体" },
  { value: "xingkai", label: "行楷" },
  { value: "lishu", label: "隶书" },
]

export function SettingsRailAppearance(props: {
  bindRef: (element: HTMLDivElement | undefined) => void
  onMouseEnter: JSX.EventHandlerUnion<HTMLDivElement, MouseEvent>
  onMouseLeave: JSX.EventHandlerUnion<HTMLDivElement, MouseEvent>
}) {
  const theme = useTheme()
  const language = useLanguage()
  const settings = useSettings()
  const [themePresets] = createResource(() => Promise.all(quickThemeIds.map((id) => theme.loadTheme(id))), {
    initialValue: [],
  })

  const schemeOptions: { value: ColorScheme; label: string }[] = [
    { value: "light", label: language.t("theme.scheme.light") },
    { value: "dark", label: language.t("theme.scheme.dark") },
    { value: "system", label: language.t("theme.scheme.system") },
  ]

  const setScheme = (scheme: ColorScheme) => (event: MouseEvent) => {
    if (theme.colorScheme() === scheme) return
    revealThemeChange(event, () => theme.setColorScheme(scheme))
  }

  const themeSwatch = (id: string) => {
    const variant = themePresets()?.find((preset) => preset?.id === id)?.light
    return variant?.palette?.primary ?? variant?.seeds?.primary ?? "var(--interactive-base)"
  }

  const contentWidthValue = () =>
    settings.appearance.contentWidthPx() ??
    ({ small: 680, standard: 820, wide: 1080 } as const)[settings.appearance.contentWidth()]

  const sectionLabel = (text: string) => <div class="px-2 pt-2 pb-1 text-11-regular text-foreground-subtle">{text}</div>

  return (
    <div
      ref={props.bindRef}
      data-action="rail-appearance-panel"
      class="pb-2"
      onMouseEnter={props.onMouseEnter}
      onMouseLeave={props.onMouseLeave}
    >
      {sectionLabel("明暗模式")}
      <div class="flex gap-1 px-2">
        <For each={schemeOptions}>
          {(option) => (
            <button
              type="button"
              data-quick-scheme={option.value}
              aria-pressed={theme.colorScheme() === option.value}
              class="flex-1 rounded-md border border-border bg-background px-2 py-1 text-12-regular text-foreground transition-colors hover:border-border-hover hover:bg-hover"
              classList={{
                "border-interactive-base/60 bg-surface-interactive-weak": theme.colorScheme() === option.value,
              }}
              onClick={setScheme(option.value)}
            >
              {option.label}
            </button>
          )}
        </For>
      </div>

      {sectionLabel(language.t("settings.general.appearance.theme.title"))}
      <div class="flex flex-wrap gap-1.5 px-2">
        <For each={quickThemeIds}>
          {(id) => (
            <button
              type="button"
              data-quick-theme={id}
              aria-label={theme.name(id)}
              title={theme.name(id)}
              aria-pressed={theme.themeId() === id}
              class="size-6 rounded-full border-2 border-transparent transition-transform hover:scale-110"
              classList={{ "border-foreground": theme.themeId() === id }}
              style={{ background: themeSwatch(id) }}
              onClick={() => theme.setTheme(id)}
            />
          )}
        </For>
      </div>

      {sectionLabel(language.t("settings.general.appearance.fontStyle.title"))}
      <div class="flex flex-wrap gap-1 px-2">
        <For each={fontStyleOptions}>
          {(option) => (
            <button
              type="button"
              data-quick-font-style={option.value}
              class="rounded-md border border-border bg-background px-2 py-1 text-12-regular text-foreground transition-colors hover:border-border-hover hover:bg-hover"
              classList={{
                "border-interactive-base/60 bg-surface-interactive-weak":
                  settings.appearance.fontStyle() === option.value,
              }}
              style={{ "font-family": serifStack(option.value) ?? "" }}
              onClick={() => settings.appearance.setFontStyle(option.value)}
            >
              {option.label}
            </button>
          )}
        </For>
      </div>

      {sectionLabel(
        `${language.t("settings.general.appearance.fontSize.title")} · ${settings.appearance.fontSize()}px`,
      )}
      <input
        type="range"
        min="12"
        max="16"
        step="1"
        class="mx-2 w-[calc(100%-1rem)] accent-[var(--button-primary-base)]"
        value={settings.appearance.fontSize()}
        onInput={(event) => settings.appearance.setFontSize(Number(event.currentTarget.value))}
        aria-label="文字大小"
      />

      {sectionLabel(`${language.t("settings.general.appearance.contentWidth.title")} · ${contentWidthValue()}px`)}
      <input
        type="range"
        min={MIN_CONTENT_WIDTH}
        max={MAX_CONTENT_WIDTH}
        step="20"
        class="mx-2 w-[calc(100%-1rem)] accent-[var(--button-primary-base)]"
        value={contentWidthValue()}
        onInput={(event) => settings.appearance.setContentWidthPx(Number(event.currentTarget.value))}
        aria-label="内容宽度"
      />

      <Show when={settings.appearance.contentWidthPx()}>
        <button
          type="button"
          class="mx-2 mt-1 rounded-md px-2 py-1 text-left text-11-regular text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
          onClick={() => settings.appearance.setContentWidthPx(undefined)}
        >
          恢复默认宽度档位
        </button>
      </Show>
    </div>
  )
}
