import { Persist, persisted } from "@/utils/persist"
import { createStore } from "solid-js/store"
import {
  Component,
  createEffect,
  on,
  For,
  Show,
  createMemo,
  createResource,
  createSignal,
  onMount,
  type JSX,
} from "solid-js"
import { Button } from "@novaway/ui/button"
import { AiFixButton } from "./ai-fix-button"
import { Icon } from "@novaway/ui/icon"
import { Select } from "@novaway/ui/select"
import { Switch } from "@novaway/ui/switch"
import { useTheme, type ColorScheme } from "@novaway/ui/theme/context"
import { showToast } from "@novaway/ui/toast"
import { useLanguage } from "@/context/language"
import { usePlatform, type DisplayBackend } from "@/context/platform"
import { canCheckUpdate, checkForUpdate, updateState } from "@/context/update"
import { useGlobalSync } from "@/context/global-sync"
import { useGlobalSDK } from "@/context/global-sdk"
import {
  MAX_CONTENT_WIDTH,
  MIN_CONTENT_WIDTH,
  monoDefault,
  monoFontFamily,
  monoInput,
  sansDefault,
  sansFontFamily,
  sansInput,
  terminalDefault,
  terminalFontFamily,
  terminalInput,
  COLOR_THEME_IDS,
  useSettings,
} from "@/context/settings"
import { playSoundById, SOUND_OPTIONS } from "@/utils/sound"
import { SettingsGroup, SettingsPage } from "./settings-parts"
import { SettingsAppAppearance } from "./settings-app-appearance"
import { usePermission } from "@/context/permission"
import { PERMISSION_MODES } from "@/context/permission-risk"
import type { Config } from "@novaway/sdk/v2/client"

let demoSoundState = {
  cleanup: undefined as (() => void) | undefined,
  timeout: undefined as NodeJS.Timeout | undefined,
  run: 0,
}

type ThemeOption = {
  id: string
  name: string
}

type ShellOption = {
  path: string
  name: string
  acceptable: boolean
}

type ShellSelectOption = {
  id: string
  value: string
  label: string
}

const fontStyleLabelKey = (value: string) =>
  value === "serif"
    ? ("settings.general.appearance.fontStyle.serif" as const)
    : ("settings.general.appearance.fontStyle.sans" as const)

const fontStyleOptions = () => [
  { value: "sans" as const, label: "无衬线", sample: "The quick brown fox", preview: "" },
  {
    value: "serif" as const,
    label: "衬线",
    sample: "The quick brown fox",
    preview: "Georgia, 'Times New Roman', serif",
  },
  {
    value: "kai" as const,
    label: "楷体",
    sample: "楷体示例文本",
    preview: "'Kaiti SC', KaiTi, STKaiti, cursive, serif",
  },
  {
    value: "fangsong" as const,
    label: "仿宋",
    sample: "仿宋示例文本",
    preview: "'Fangsong SC', FangSong, STFangsong, serif",
  },
  {
    value: "yuan" as const,
    label: "圆体",
    sample: "圆体示例文本",
    preview: "'Yuanti SC', YouYuan, ui-rounded, sans-serif",
  },
  {
    value: "xingkai" as const,
    label: "行楷",
    sample: "行楷示例文本",
    preview: "'Xingkai SC', STXingkai, KaiTi, cursive",
  },
  { value: "lishu" as const, label: "隶书", sample: "隶书示例文本", preview: "LiSu, 'Lisu SC', STLibian, serif" },
]

const contentWidthLabelKey = (value: string) =>
  value === "small"
    ? ("settings.general.appearance.contentWidth.small" as const)
    : value === "wide"
      ? ("settings.general.appearance.contentWidth.wide" as const)
      : ("settings.general.appearance.contentWidth.standard" as const)

// To prevent audio from overlapping/playing very quickly when navigating the settings menus,
// delay the playback by 100ms during quick selection changes and pause existing sounds.
const stopDemoSound = () => {
  demoSoundState.run += 1
  if (demoSoundState.cleanup) {
    demoSoundState.cleanup()
  }
  clearTimeout(demoSoundState.timeout)
  demoSoundState.cleanup = undefined
}

const playDemoSound = (id: string | undefined) => {
  stopDemoSound()
  if (!id) return

  const run = ++demoSoundState.run
  demoSoundState.timeout = setTimeout(() => {
    void playSoundById(id).then((cleanup) => {
      if (demoSoundState.run !== run) {
        cleanup?.()
        return
      }
      demoSoundState.cleanup = cleanup
    })
  }, 100)
}

/** 是否显示「音效」设置。当前没有可用音效资源，默认关闭。 */
const SHOW_SOUND_SETTINGS = false

// Preserve the composition. Fit and blur at display time as the window changes.
async function wallpaperThumbnail(file: File) {
  if (file.size > 20 * 1024 * 1024 || !["image/png", "image/jpeg", "image/webp"].includes(file.type))
    throw new Error("Unsupported wallpaper")
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement("canvas")
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const ctx = canvas.getContext("2d")
    if (!ctx) throw new Error("Canvas unavailable")
    ctx.imageSmoothingQuality = "high"
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL("image/webp", 0.82)
  } finally {
    bitmap.close()
  }
}

export const SettingsGeneral: Component = () => {
  const language = useLanguage()
  const theme = useTheme()
  const [themePresets] = createResource(() => Promise.all(COLOR_THEME_IDS.map((id) => theme.loadTheme(id))))
  const platform = usePlatform()
  const settings = useSettings()
  const [picture, setPicture] = createStore({ busy: false, error: false })
  let picker!: HTMLInputElement
  const [history, setHistory] = persisted(Persist.global("general-recent-keys"), createStore({ ids: [] as string[] }))
  const [modifiedOnly, setModifiedOnly] = createSignal(true)
  const preferences = [
    {
      id: "autoSave",
      label: () => language.t("settings.general.row.autoSave.title"),
      read: () => settings.general.autoSave(),
      initial: settings.defaults.general.autoSave,
      reset: () => settings.general.setAutoSave(settings.defaults.general.autoSave),
    },
    {
      id: "releaseNotes",
      label: () => language.t("settings.general.row.releaseNotes.title"),
      read: () => settings.general.releaseNotes(),
      initial: settings.defaults.general.releaseNotes,
      reset: () => settings.general.setReleaseNotes(settings.defaults.general.releaseNotes),
    },
    {
      id: "followup",
      label: () => language.t("settings.general.row.followup.title"),
      read: () => settings.general.followup(),
      initial: settings.defaults.general.followup,
      reset: () => settings.general.setFollowup(settings.defaults.general.followup),
    },
    {
      id: "showNavigation",
      label: () => language.t("settings.general.row.showNavigation.title"),
      read: () => settings.general.showNavigation(),
      initial: settings.defaults.general.showNavigation,
      reset: () => settings.general.setShowNavigation(settings.defaults.general.showNavigation),
    },
    {
      id: "showSearch",
      label: () => language.t("settings.general.row.showSearch.title"),
      read: () => settings.general.showSearch(),
      initial: settings.defaults.general.showSearch,
      reset: () => settings.general.setShowSearch(settings.defaults.general.showSearch),
    },
    {
      id: "showTerminal",
      label: () => language.t("settings.general.row.showTerminal.title"),
      read: () => settings.general.showTerminal(),
      initial: settings.defaults.general.showTerminal,
      reset: () => settings.general.setShowTerminal(settings.defaults.general.showTerminal),
    },
    {
      id: "showDatabase",
      label: () => language.t("settings.general.row.showDatabase.title"),
      read: () => settings.general.showDatabase(),
      initial: settings.defaults.general.showDatabase,
      reset: () => settings.general.setShowDatabase(settings.defaults.general.showDatabase),
    },
    {
      id: "showReasoningSummaries",
      label: () => language.t("settings.general.row.reasoningSummaries.title"),
      read: () => settings.general.showReasoningSummaries(),
      initial: settings.defaults.general.showReasoningSummaries,
      reset: () => settings.general.setShowReasoningSummaries(settings.defaults.general.showReasoningSummaries),
    },
    {
      id: "liveFileFollow",
      label: () => language.t("settings.general.row.liveFileFollow.title"),
      read: () => settings.general.liveFileFollow(),
      initial: settings.defaults.general.liveFileFollow,
      reset: () => settings.general.setLiveFileFollow(settings.defaults.general.liveFileFollow),
    },
    {
      id: "startup",
      label: () => language.t("settings.updates.row.startup.title"),
      read: () => settings.updates.startup(),
      initial: settings.defaults.updates.startup,
      reset: () => settings.updates.setStartup(settings.defaults.updates.startup),
    },
    {
      id: "density",
      label: () => language.t("settings.density.title"),
      read: () => settings.appearance.density(),
      initial: settings.defaults.appearance.density,
      reset: () => settings.appearance.setDensity(settings.defaults.appearance.density!),
    },
    {
      id: "showRecent",
      label: () => language.t("settings.recent.title"),
      read: () => settings.appearance.showRecent(),
      initial: settings.defaults.appearance.showRecent,
      reset: () => settings.appearance.setShowRecent(settings.defaults.appearance.showRecent!),
    },
    {
      id: "toolDetails",
      label: () => language.t("settings.toolDetails.title"),
      read: () => settings.appearance.toolDetails(),
      initial: settings.defaults.appearance.toolDetails,
      reset: () => settings.appearance.setToolDetails(settings.defaults.appearance.toolDetails!),
    },
    {
      id: "fontSize",
      label: () => language.t("settings.general.appearance.fontSize.title"),
      read: () => settings.appearance.fontSize(),
      initial: settings.defaults.appearance.fontSize,
      reset: () => settings.appearance.setFontSize(settings.defaults.appearance.fontSize),
    },
    {
      id: "fontStyle",
      label: () => language.t("settings.general.appearance.fontStyle.title"),
      read: () => settings.appearance.fontStyle(),
      initial: settings.defaults.appearance.fontStyle,
      reset: () => settings.appearance.setFontStyle(settings.defaults.appearance.fontStyle),
    },
    {
      id: "contentWidth",
      label: () => language.t("settings.general.appearance.contentWidth.title"),
      read: () => settings.appearance.contentWidthPx() ?? settings.appearance.contentWidth(),
      initial: settings.defaults.appearance.contentWidth,
      reset: () => {
        settings.appearance.setContentWidthPx(undefined)
        settings.appearance.setContentWidth(settings.defaults.appearance.contentWidth)
      },
    },
  ]
  for (const field of preferences) {
    createEffect(
      on(
        () => field.read(),
        () => {
          if (!settings.ready()) return
          setHistory("ids", (ids) => [field.id, ...ids.filter((id) => id !== field.id)].slice(0, 10))
        },
        { defer: true },
      ),
    )
  }
  const modified = createMemo(() => preferences.filter((field) => field.read() !== field.initial))
  const shownPreferences = createMemo(() =>
    modifiedOnly() ? modified() : history.ids.flatMap((id) => preferences.filter((field) => field.id === id)),
  )
  const revealPreference = (button: HTMLElement, label: string) => {
    const panel = button.closest('[role="tabpanel"]')
    const row = Array.from(panel?.querySelectorAll<HTMLElement>("[data-setting-label]") ?? []).find(
      (node) => node.dataset.settingLabel === label,
    )
    if (!row) return
    row.scrollIntoView({ block: "center" })
    row.querySelector<HTMLElement>("button, input, select")?.focus({ preventScroll: true })
    row.setAttribute("data-search-hit", "")
    window.setTimeout(() => row.removeAttribute("data-search-hit"), 2400)
  }

  const linux = createMemo(() => platform.platform === "desktop" && platform.os === "linux")
  const desktop = createMemo(() => platform.platform === "desktop")

  // 检查中/下载中的状态放在应用级 store 里（context/update.ts）：
  // 在这里点「立即检查」，切到会话页时侧栏的更新按钮仍然显示「检查中」，
  // 查到新版本也由那颗按钮接着提示下载，不会因为离开设置页就变回原样。
  const check = async () => {
    if (!canCheckUpdate()) return
    await checkForUpdate({ manual: true })
    if (updateState.stage === "up-to-date") {
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("settings.updates.toast.latest.title"),
        description: language.t("settings.updates.toast.latest.description", { version: platform.version ?? "" }),
      })
      return
    }
    if (updateState.stage === "error") {
      showToast({
        title: language.t("common.requestFailed"),
        description: updateState.error ?? "",
      })
    }
  }

  const themeOptions = createMemo<ThemeOption[]>(() => theme.ids().map((id) => ({ id, name: theme.name(id) })))

  const globalSync = useGlobalSync()
  const globalSdk = useGlobalSDK()
  const experimentalConfig = () =>
    (globalSync.data.config as { experimental?: Record<string, unknown> }).experimental ?? {}
  const fastModeOn = () => experimentalConfig().fast_mode === true
  const permission = usePermission()
  // 设置页挂在应用级，没有 Session 的 SDKProvider；默认档位直接读全局配置。
  const defaultPermissionMode = createMemo(() => permission.defaultMode())
  const permissionModeOptions = createMemo(() =>
    PERMISSION_MODES.map((item) => ({ value: item.value, label: language.t(item.titleKey as never) })),
  )

  const [shells] = createResource(
    () =>
      globalSdk.client.pty
        .shells()
        .then((res) => res.data ?? [])
        .catch(() => [] as ShellOption[]),
    { initialValue: [] as ShellOption[] },
  )

  const [displayBackend, { refetch: refetchDisplayBackend }] = createResource(
    () => (linux() && platform.getDisplayBackend ? true : false),
    () => Promise.resolve(platform.getDisplayBackend?.() ?? null).catch(() => null as DisplayBackend | null),
    { initialValue: null as DisplayBackend | null },
  )

  const autoOption = { id: "auto", value: "", label: language.t("settings.general.row.shell.autoDefault") }

  const followupOptions = () => [
    { value: "steer" as const, label: language.t("settings.general.row.followup.option.steer") },
    { value: "queue" as const, label: language.t("settings.general.row.followup.option.queue") },
  ]
  const currentShell = createMemo(() => globalSync.data.config.shell ?? "")

  const shellOptions = createMemo<ShellSelectOption[]>(() => {
    const list = shells.latest
    const current = globalSync.data.config.shell

    const nameCounts = new Map<string, number>()
    for (const s of list) {
      nameCounts.set(s.name, (nameCounts.get(s.name) || 0) + 1)
    }

    const options = [
      autoOption,
      ...list.map((s) => {
        const ambiguousName = (nameCounts.get(s.name) || 0) > 1
        const text = ambiguousName ? s.path : s.name
        const label = s.acceptable ? text : `${text} (${language.t("settings.general.row.shell.terminalOnly")})`
        return {
          id: s.path,
          // Prefer name over path - "bash" is much cleaner than the explicit full route even when it may change due to PATH.
          value: ambiguousName ? s.path : s.name,
          label,
        }
      }),
    ]

    if (current && !options.some((o) => o.value === current)) {
      options.push({ id: current, value: current, label: current })
    }

    return options
  })

  const onDisplayBackendChange = (checked: boolean) => {
    const update = platform.setDisplayBackend?.(checked ? "wayland" : "auto")
    if (!update) return
    void update.finally(() => {
      void refetchDisplayBackend()
    })
  }

  const colorSchemeOptions = createMemo((): { value: ColorScheme; label: string }[] => [
    { value: "system", label: language.t("theme.scheme.system") },
    { value: "light", label: language.t("theme.scheme.light") },
    { value: "dark", label: language.t("theme.scheme.dark") },
  ])

  const colorThemeOptions = createMemo(() =>
    COLOR_THEME_IDS.map((value) => {
      const variant = themePresets()?.find((preset) => preset?.id === value)?.light
      const swatch = variant?.palette?.primary ?? variant?.seeds?.primary ?? "var(--interactive-base)"
      return {
        value,
        swatch,
        label: language.t(`settings.general.appearance.theme.${value}` as never),
        mood: language.t(`settings.general.appearance.theme.mood.${value}` as never),
      }
    }),
  )
  let customColorInput: HTMLInputElement | undefined
  const customThemeSwatch = createMemo(
    () =>
      theme.customInteractive() ??
      colorThemeOptions().find((option) => option.value === theme.themeId())?.swatch ??
      colorThemeOptions()[0]?.swatch ??
      "var(--interactive-base)",
  )
  const openCustomColorPicker = () => {
    const input = customColorInput
    if (!input) return
    // 部分浏览器只允许在用户手势的同步调用链里打开 color picker；
    // 事件里经过 Solid 的批量更新后再 .click() 会丢掉手势上下文，
    // 所以在 pointerup 同步阶段先聚焦，随即在同一 tick 内打开。
    input.focus()
    input.click()
  }

  const languageOptions = createMemo(() =>
    language.locales.map((locale) => ({
      value: locale,
      label: language.label(locale),
    })),
  )

  // 滑杆显示的实际宽度：优先连续取值，否则回退到旧三档对应的像素宽度。
  const contentWidthValue = () =>
    settings.appearance.contentWidthPx() ??
    ({ small: 680, standard: 820, wide: 1080 } as const)[settings.appearance.contentWidth()]

  const noneSound = { id: "none", label: "sound.option.none" } as const
  const soundOptions = [noneSound, ...SOUND_OPTIONS]
  const mono = () => monoInput(settings.appearance.font())
  const sans = () => sansInput(settings.appearance.uiFont())
  const terminal = () => terminalInput(settings.appearance.terminalFont())

  const soundSelectProps = (
    enabled: () => boolean,
    current: () => string,
    setEnabled: (value: boolean) => void,
    set: (id: string) => void,
  ) => ({
    options: soundOptions,
    current: enabled() ? (soundOptions.find((o) => o.id === current()) ?? noneSound) : noneSound,
    value: (o: (typeof soundOptions)[number]) => o.id,
    label: (o: (typeof soundOptions)[number]) => language.t(o.label),
    onHighlight: (option: (typeof soundOptions)[number] | undefined) => {
      if (!option) return
      playDemoSound(option.id === "none" ? undefined : option.id)
    },
    onSelect: (option: (typeof soundOptions)[number] | undefined) => {
      if (!option) return
      if (option.id === "none") {
        setEnabled(false)
        stopDemoSound()
        return
      }
      setEnabled(true)
      set(option.id)
      playDemoSound(option.id)
    },
    variant: "secondary" as const,
    size: "small" as const,
    triggerVariant: "settings" as const,
  })

  const GeneralSection = () => (
    <div data-settings-anchor="basic" class="flex flex-col gap-1">
      <SettingsGroup>
        <SettingsRow
          title={language.t("settings.general.row.shell.title")}
          description={language.t("settings.general.row.shell.description")}
        >
          <Select
            data-action="settings-shell"
            options={shellOptions()}
            current={shellOptions().find((o) => o.value === currentShell()) ?? autoOption}
            value={(o) => o.id}
            label={(o) => o.label}
            onSelect={(option) => {
              if (!option) return
              if (option.value === currentShell()) return
              void globalSync.updateConfig({ shell: option.value }).catch(() => undefined)
            }}
            variant="secondary"
            size="small"
            triggerVariant="settings"
            triggerStyle={{ "min-width": "180px" }}
          />
        </SettingsRow>
      </SettingsGroup>
    </div>
  )
  const AdvancedSection = () => (
    <div data-settings-anchor="advanced" class="flex flex-col gap-1">
      <h3 class="text-14-medium text-foreground pb-2">{language.t("settings.general.section.advanced")}</h3>

      <SettingsGroup>
        <SettingsRow
          title={language.t("settings.general.row.showNavigation.title")}
          description={language.t("settings.general.row.showNavigation.description")}
        >
          <div data-action="settings-show-navigation">
            <Switch
              checked={settings.general.showNavigation()}
              onChange={(checked) => settings.general.setShowNavigation(checked)}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.general.row.showSearch.title")}
          description={language.t("settings.general.row.showSearch.description")}
        >
          <div data-action="settings-show-search">
            <Switch
              checked={settings.general.showSearch()}
              onChange={(checked) => settings.general.setShowSearch(checked)}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.general.row.showTerminal.title")}
          description={language.t("settings.general.row.showTerminal.description")}
        >
          <div data-action="settings-show-terminal">
            <Switch
              checked={settings.general.showTerminal()}
              onChange={(checked) => settings.general.setShowTerminal(checked)}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.general.row.showDatabase.title")}
          description={language.t("settings.general.row.showDatabase.description")}
        >
          <div data-action="settings-show-database">
            <Switch
              checked={settings.general.showDatabase()}
              onChange={(checked) => settings.general.setShowDatabase(checked)}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.general.row.reasoningSummaries.title")}
          description={language.t("settings.general.row.reasoningSummaries.description")}
        >
          <div data-action="settings-reasoning-summaries">
            <Switch
              checked={settings.general.showReasoningSummaries()}
              onChange={(checked) => settings.general.setShowReasoningSummaries(checked)}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.general.row.fastMode.title")}
          description={language.t("settings.general.row.fastMode.description")}
        >
          <div data-action="settings-fast-mode" data-setting-keywords="fast mode 快速模式">
            <Switch
              checked={fastModeOn()}
              onChange={(checked) =>
                void globalSync
                  .updateConfig({ experimental: { ...experimentalConfig(), fast_mode: checked } } as never)
                  .catch(() => undefined)
              }
            />
          </div>
        </SettingsRow>

        {/* 运行中的提交行为。两种模式的实际差别很大：
            引导会立刻影响当前这轮（在下一个安全边界生效），排队要等这轮跑完。
            即 "Send while running" 设置。 */}
        {/* 编辑器自动保存：关掉之后草稿留在标签里（状态条显示「未保存」），⌘/Ctrl+S 才落盘。
            autosave 开关（这里直接写原文件，不写恢复目录）。 */}
        <SettingsRow
          title={language.t("settings.general.row.autoSave.title")}
          description={language.t("settings.general.row.autoSave.description")}
        >
          <div data-action="settings-auto-save">
            <Switch
              checked={settings.general.autoSave()}
              onChange={(checked) => settings.general.setAutoSave(checked)}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.general.row.liveFileFollow.title")}
          description={language.t("settings.general.row.liveFileFollow.description")}
        >
          <div data-action="settings-live-file-follow">
            <Switch
              checked={settings.general.liveFileFollow()}
              onChange={(checked) => settings.general.setLiveFileFollow(checked)}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.general.row.followup.title")}
          description={language.t("settings.general.row.followup.description")}
        >
          <div data-action="settings-followup">
            <Select
              options={followupOptions()}
              current={followupOptions().find((option) => option.value === settings.general.followup())}
              value={(option) => option.value}
              label={(option) => option.label}
              onSelect={(option) => {
                if (!option) return
                settings.general.setFollowup(option.value)
              }}
              variant="secondary"
              size="small"
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.permissions.row.defaultMode.title")}
          description={language.t("settings.permissions.row.defaultMode.description")}
        >
          <div data-action="settings-default-permission-mode">
            <Select
              options={permissionModeOptions()}
              current={permissionModeOptions().find((option) => option.value === defaultPermissionMode())}
              value={(option) => option.value}
              label={(option) => option.label}
              onSelect={(option) => {
                if (!option) return
                permission.setDefaultMode(undefined, option.value as never)
                showToast({ title: language.t("settings.permissions.defaultMode.saved") })
              }}
              variant="secondary"
              size="small"
            />
          </div>
        </SettingsRow>
      </SettingsGroup>
    </div>
  )

  const compactionConfig = createMemo(() => globalSync.data.config.compaction)
  const autoCompact = () => compactionConfig()?.auto !== false
  const thresholdOptions = createMemo(() => [
    { value: "default", label: language.t("settings.general.row.compactThreshold.default") },
    ...[50, 60, 70, 80, 90].map((percent) => ({
      value: String(percent),
      label: language.t("settings.general.row.compactThreshold.option", { percent }),
    })),
  ])
  const currentThreshold = createMemo(() => {
    const options = thresholdOptions()
    const percent = compactionConfig()?.threshold_percent
    return options.find((option) => option.value === String(percent ?? "")) ?? options[0]!
  })
  // 写入时合并现有 compaction 配置：其它字段（prune / tail_turns 等）保持不动。
  // 选百分比会清掉绝对阈值（threshold 优先于 threshold_percent）。
  const setCompaction = (patch: { auto?: boolean; threshold?: number; threshold_percent?: number }) =>
    globalSync.updateConfig({ compaction: { ...compactionConfig(), ...patch } } as Config).catch(() => undefined)

  const ContextSection = () => (
    <div data-settings-anchor="context" class="flex flex-col gap-1">
      <h3 class="text-14-medium text-foreground pb-2">{language.t("settings.general.section.context")}</h3>

      <SettingsGroup>
        <SettingsRow
          title={language.t("settings.general.row.autoCompact.title")}
          description={language.t("settings.general.row.autoCompact.description")}
        >
          <div data-action="settings-auto-compact">
            <Switch checked={autoCompact()} onChange={(checked) => void setCompaction({ auto: checked })} />
          </div>
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.general.row.compactThreshold.title")}
          description={language.t("settings.general.row.compactThreshold.description")}
        >
          <Select
            data-action="settings-compact-threshold"
            options={thresholdOptions()}
            current={currentThreshold()}
            value={(option) => option.value}
            label={(option) => option.label}
            onSelect={(option) => {
              if (!option) return
              void setCompaction({
                threshold: undefined,
                threshold_percent: option.value === "default" ? undefined : Number(option.value),
              })
            }}
            variant="secondary"
            size="small"
            triggerVariant="settings"
            triggerStyle={{ "min-width": "180px" }}
          />
        </SettingsRow>
      </SettingsGroup>
    </div>
  )

  const AppearanceSection = () => (
    <div data-settings-anchor="appearance" class="flex flex-col gap-1">
      <h3 class="text-14-medium text-foreground pb-2">{language.t("settings.general.section.appearance")}</h3>

      <SettingsGroup>
        <div
          data-setting-label={language.t("settings.general.row.colorScheme.title")}
          data-setting-keywords="theme dark light 主题 深色 浅色"
          class="border-t border-border/80 px-4 py-4 first:border-t-0"
        >
          <div class="grid grid-cols-1 items-center gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div class="flex min-w-0 flex-col gap-0.5">
              <span class="text-13-medium text-foreground">{language.t("settings.general.row.colorScheme.title")}</span>
              <span class="text-12-regular text-foreground-subtle">
                {language.t("settings.general.row.colorScheme.description")}
              </span>
            </div>
            <Select
              data-action="settings-color-scheme"
              options={colorSchemeOptions()}
              current={colorSchemeOptions().find((o) => o.value === theme.colorScheme())}
              value={(o) => o.value}
              label={(o) => o.label}
              onSelect={(option) => option && theme.setColorScheme(option.value)}
              variant="secondary"
              size="small"
              triggerVariant="settings"
              triggerStyle={{ "min-width": "180px" }}
            />
          </div>
          <div data-action="settings-color-theme" class="relative mt-4 grid w-full gap-3">
            <For each={colorThemeOptions()}>
              {(option) => (
                <button
                  type="button"
                  data-theme-preset={option.value}
                  aria-pressed={theme.customInteractive() === null && theme.themeId() === option.value}
                  title={option.mood}
                  class="rounded-lg border border-border bg-background p-1.5 text-left transition-colors hover:border-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-interactive-focus/40"
                  classList={{
                    "border-interactive-base/60 bg-surface-interactive-weak":
                      theme.customInteractive() === null && theme.themeId() === option.value,
                  }}
                  style={{ "--theme-swatch": option.swatch }}
                  onClick={() => theme.setTheme(option.value)}
                >
                  <span class="wb-theme-preview" aria-hidden="true">
                    <span class="wb-theme-nav">
                      <i />
                      <i />
                      <i />
                      <i />
                    </span>
                    <span class="wb-theme-canvas">
                      <i />
                      <i />
                      <i />
                      <i />
                    </span>
                  </span>
                  <span class="wb-theme-caption">
                    <span class="truncate">{option.label}</span>
                    <Show when={theme.customInteractive() === null && theme.themeId() === option.value}>
                      <Icon name="circle-check" size="small" />
                    </Show>
                  </span>
                </button>
              )}
            </For>
            <button
              type="button"
              data-theme-custom
              aria-pressed={theme.customInteractive() !== null}
              aria-label={language.t("settings.general.appearance.theme.custom")}
              title={language.t("settings.general.appearance.theme.custom.description")}
              class="relative rounded-lg border border-dashed border-border bg-background p-1.5 text-left transition-colors hover:border-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-interactive-focus/40"
              classList={{
                "border-interactive-base/60 bg-surface-interactive-weak": theme.customInteractive() !== null,
              }}
              style={{ "--theme-swatch": customThemeSwatch() }}
              onClick={openCustomColorPicker}
            >
              <span class="wb-color-preview" aria-hidden="true">
                <span />
              </span>
              <span class="wb-theme-caption">
                <span class="truncate">
                  {theme.customInteractive() ?? language.t("settings.general.appearance.theme.custom")}
                </span>
                <Show when={theme.customInteractive() !== null}>
                  <Icon name="circle-check" size="small" />
                </Show>
              </span>
              {/* 隐藏的 color input 放在卡片内部、盖住色块：原生取色器会锚定到
                  input 所在位置，放在这里弹窗才会贴着「自定义颜色」卡片出现。 */}
              <input
                ref={customColorInput}
                type="color"
                tabindex={-1}
                aria-hidden="true"
                value={customThemeSwatch()}
                class="absolute left-1/2 top-16 size-px -translate-x-1/2 opacity-0 pointer-events-none"
                // input.click() 会冒泡回按钮的 onClick，再开一次取色器 → 无限递归，这里掐掉。
                onClick={(event) => event.stopPropagation()}
                onInput={(event) => theme.setCustomInteractive(event.currentTarget.value)}
                onChange={(event) => theme.setCustomInteractive(event.currentTarget.value)}
              />
            </button>
          </div>
        </div>

        <SettingsRow
          title={language.t("settings.wallpaper.title")}
          description={language.t(
            settings.wallpaperMode() === "none"
              ? "settings.wallpaper.noneHint"
              : settings.wallpaperMode() === "personal"
                ? "settings.wallpaper.personalHint"
                : "settings.wallpaper.description",
          )}
        >
          <div data-action="wallpaper" class="flex flex-col items-end gap-2">
            <Show when={settings.hasWallpaperOptions()}>
              <div
                data-wb="segments"
                data-action="theme-background"
                role="group"
                aria-label={language.t("settings.wallpaper.title")}
              >
                <For each={["none", "shared", "personal"] as const}>
                  {(mode) => (
                    <button
                      type="button"
                      data-background-mode={mode}
                      aria-pressed={settings.wallpaperMode() === mode}
                      disabled={!settings.wallpaperReady() || picture.busy}
                      onClick={() => {
                        setPicture("error", false)
                        settings.setWallpaperMode(mode)
                      }}
                    >
                      {language.t(`settings.wallpaper.${mode}` as const)}
                    </button>
                  )}
                </For>
              </div>
            </Show>
            <Show when={settings.wallpaperMode() !== "none"}>
              <input
                hidden
                type="file"
                ref={picker}
                accept="image/png,image/jpeg,image/webp"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0]
                  event.currentTarget.value = ""
                  if (!file) return
                  setPicture({ busy: true, error: false })
                  void wallpaperThumbnail(file)
                    .then(settings.wallpaperTarget())
                    .catch(() => setPicture("error", true))
                    .finally(() => setPicture("busy", false))
                }}
              />
              <div class="flex flex-wrap items-center justify-end gap-1">
                <Show when={settings.wallpaper().image}>
                  <span aria-hidden="true" data-slot="wallpaper-preview" />
                  <Button
                    size="small"
                    variant="ghost"
                    disabled={picture.busy}
                    onClick={() => {
                      settings.wallpaperTarget()("")
                      setPicture("error", false)
                    }}
                  >
                    {language.t("settings.wallpaper.remove")}
                  </Button>
                </Show>
                <Button
                  size="small"
                  variant="secondary"
                  disabled={picture.busy || !settings.wallpaperReady()}
                  onClick={() => picker.click()}
                >
                  {language.t(settings.wallpaper().image ? "settings.wallpaper.replace" : "settings.wallpaper.choose")}
                </Button>
              </div>
              <Show when={settings.wallpaper().image}>
                <label class="flex items-center gap-2 text-12-regular text-foreground-subtle">
                  {language.t("settings.wallpaper.strength")}
                  <input
                    type="range"
                    min="4"
                    max="32"
                    class="w-20"
                    style={{ "accent-color": "var(--nw-ink)" }}
                    value={settings.wallpaper().strength}
                    onInput={(e) => settings.updateWallpaper("strength", e.currentTarget.valueAsNumber)}
                  />
                  <span class="w-9 tabular-nums">{settings.wallpaper().strength}%</span>
                </label>
                <Show
                  when={!settings.wallpaper().image.startsWith("data:image/png;")}
                  fallback={
                    <span class="max-w-52 text-12-regular text-foreground-subtle">
                      {language.t("settings.wallpaper.legacy")}
                    </span>
                  }
                >
                  <label class="flex items-center gap-2 text-12-regular text-foreground-subtle">
                    {language.t("settings.wallpaper.blur")}
                    <input
                      type="range"
                      min="0"
                      max="16"
                      class="w-20"
                      style={{ "accent-color": "var(--nw-ink)" }}
                      value={settings.wallpaper().blur ?? 2}
                      onInput={(e) => settings.updateWallpaper("blur", e.currentTarget.valueAsNumber)}
                    />
                    <span class="w-9 tabular-nums">{settings.wallpaper().blur ?? 2}px</span>
                  </label>
                </Show>
              </Show>
              <Show when={picture.error}>
                <span role="alert" class="max-w-48 text-12-regular">
                  {language.t("settings.wallpaper.error")}
                </span>
              </Show>
            </Show>
          </div>
        </SettingsRow>
        <SettingsRow
          title={language.t("settings.density.title")}
          description={language.t("settings.density.description")}
        >
          <div data-wb="segments" data-action="settings-density">
            <For each={["compact", "standard", "comfortable"] as const}>
              {(value) => (
                <button
                  type="button"
                  aria-pressed={settings.appearance.density() === value}
                  onClick={() => settings.appearance.setDensity(value)}
                >
                  {language.t(("settings.density." + value) as `settings.density.${typeof value}`)}
                </button>
              )}
            </For>
          </div>
        </SettingsRow>
        <SettingsRow
          title={language.t("settings.toolDetails.title")}
          description={language.t("settings.toolDetails.description")}
        >
          <div data-wb="segments" class="flex-wrap" data-action="settings-tool-details">
            <For each={["compact", "auto", "expanded"] as const}>
              {(value) => (
                <button
                  type="button"
                  aria-pressed={settings.appearance.toolDetails() === value}
                  onClick={() => settings.appearance.setToolDetails(value)}
                >
                  {language.t(("settings.toolDetails." + value) as `settings.toolDetails.${typeof value}`)}
                </button>
              )}
            </For>
          </div>
        </SettingsRow>
        <SettingsRow
          title={language.t("settings.recent.title")}
          description={language.t("settings.recent.description")}
        >
          <Switch
            checked={settings.appearance.showRecent()}
            onChange={settings.appearance.setShowRecent}
            aria-label={language.t("settings.recent.title")}
          />
        </SettingsRow>
        <SettingsRow
          title={language.t("settings.general.appearance.fontStyle.title")}
          description={language.t("settings.general.appearance.fontStyle.description")}
        >
          <div class="grid w-full gap-2" data-action="settings-font-style">
            <For each={fontStyleOptions()}>
              {(option) => (
                <button
                  type="button"
                  data-font-style={option.value}
                  aria-pressed={settings.appearance.fontStyle() === option.value}
                  class="rounded-lg border border-border bg-background p-2 transition-colors hover:border-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-interactive-focus/40"
                  classList={{
                    "border-interactive-base/60 bg-surface-interactive-weak":
                      settings.appearance.fontStyle() === option.value,
                  }}
                  style={{ "font-family": option.preview }}
                  onClick={() => settings.appearance.setFontStyle(option.value)}
                >
                  <span class="block truncate text-14-medium text-foreground">{option.sample}</span>
                  <span class="mt-1 block truncate text-center text-10-medium text-foreground-subtle">
                    {option.label}
                  </span>
                </button>
              )}
            </For>
          </div>
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.general.appearance.contentWidth.title")}
          description={language.t("settings.general.appearance.contentWidth.description")}
        >
          <div class="flex items-center gap-3" data-action="settings-content-width">
            <input
              type="range"
              min={MIN_CONTENT_WIDTH}
              max={MAX_CONTENT_WIDTH}
              step="20"
              class="w-64 accent-[var(--button-primary-base)]"
              value={contentWidthValue()}
              onInput={(e) => settings.appearance.setContentWidthPx(Number(e.currentTarget.value))}
              aria-label={language.t("settings.general.appearance.contentWidth.title")}
            />
            <span class="w-14 text-right text-12-regular tabular-nums text-foreground-subtle">
              {contentWidthValue()}px
            </span>
          </div>
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.general.appearance.fontSize.title")}
          description={language.t("settings.general.appearance.fontSize.description")}
        >
          <div
            class="flex items-center gap-3"
            data-setting-keywords="字体大小 字号 font size"
            data-action="settings-font-size"
          >
            <input
              type="range"
              aria-label={language.t("settings.general.appearance.fontSize.title")}
              min="12"
              max="16"
              step="1"
              class="w-44 accent-[var(--button-primary-base)]"
              value={settings.appearance.fontSize()}
              onInput={(e) => settings.appearance.setFontSize(Number(e.currentTarget.value))}
            />
            <span class="text-13-medium text-foreground-subtle tabular-nums w-9 text-right">
              {settings.appearance.fontSize()}
            </span>
          </div>
        </SettingsRow>
        <SettingsRow
          title={language.t("settings.general.appearance.textContrast.title")}
          description={language.t("settings.general.appearance.textContrast.description")}
        >
          <div
            class="flex items-center gap-1 rounded-lg border border-border p-1"
            role="group"
            aria-label={language.t("settings.general.appearance.textContrast.title")}
          >
            <For each={["standard", "high"] as const}>
              {(value) => (
                <button
                  type="button"
                  data-text-contrast-option={value}
                  aria-pressed={settings.appearance.textContrast() === value}
                  class="rounded-md px-3 py-1.5 text-12-medium transition-colors"
                  classList={{
                    "bg-surface-interactive-weak text-foreground": settings.appearance.textContrast() === value,
                    "text-foreground-subtle hover:bg-surface-base-hover": settings.appearance.textContrast() !== value,
                  }}
                  onClick={() => settings.appearance.setTextContrast(value)}
                >
                  {language.t(`settings.general.appearance.textContrast.${value}` as never)}
                </button>
              )}
            </For>
          </div>
        </SettingsRow>
      </SettingsGroup>
    </div>
  )

  const SoundsSection = () => (
    <div class="flex flex-col gap-1">
      <h3 class="text-14-medium text-foreground pb-2">{language.t("settings.general.section.sounds")}</h3>

      <SettingsGroup>
        <SettingsRow
          title={language.t("settings.general.sounds.agent.title")}
          description={language.t("settings.general.sounds.agent.description")}
        >
          <Select
            data-action="settings-sounds-agent"
            {...soundSelectProps(
              () => settings.sounds.agentEnabled(),
              () => settings.sounds.agent(),
              (value) => settings.sounds.setAgentEnabled(value),
              (id) => settings.sounds.setAgent(id),
            )}
          />
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.general.sounds.permissions.title")}
          description={language.t("settings.general.sounds.permissions.description")}
        >
          <Select
            data-action="settings-sounds-permissions"
            {...soundSelectProps(
              () => settings.sounds.permissionsEnabled(),
              () => settings.sounds.permissions(),
              (value) => settings.sounds.setPermissionsEnabled(value),
              (id) => settings.sounds.setPermissions(id),
            )}
          />
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.general.sounds.errors.title")}
          description={language.t("settings.general.sounds.errors.description")}
        >
          <Select
            data-action="settings-sounds-errors"
            {...soundSelectProps(
              () => settings.sounds.errorsEnabled(),
              () => settings.sounds.errors(),
              (value) => settings.sounds.setErrorsEnabled(value),
              (id) => settings.sounds.setErrors(id),
            )}
          />
        </SettingsRow>
      </SettingsGroup>
    </div>
  )

  const UpdatesSection = () => (
    <div data-settings-anchor="updates" class="flex flex-col gap-1">
      <h3 class="text-14-medium text-foreground pb-2">{language.t("settings.general.section.updates")}</h3>

      <SettingsGroup>
        <SettingsRow
          title={language.t("settings.updates.row.startup.title")}
          description={language.t("settings.updates.row.startup.description")}
        >
          <div data-action="settings-updates-startup">
            <Switch
              checked={settings.updates.startup()}
              disabled={!platform.checkUpdate}
              onChange={(checked) => settings.updates.setStartup(checked)}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.general.row.releaseNotes.title")}
          description={language.t("settings.general.row.releaseNotes.description")}
        >
          <div data-action="settings-release-notes">
            <Switch
              checked={settings.general.releaseNotes()}
              onChange={(checked) => settings.general.setReleaseNotes(checked)}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.updates.row.check.title")}
          description={language.t("settings.updates.row.check.description")}
        >
          <Button size="small" variant="secondary" disabled={updateState.checking || !canCheckUpdate()} onClick={check}>
            {updateState.checking
              ? language.t("settings.updates.action.checking")
              : language.t("settings.updates.action.checkNow")}
          </Button>
        </SettingsRow>

        {/* 安装/升级出问题时，与其让用户照着 README 排查，不如让 AI 上机诊断。 */}
        <SettingsRow
          title={language.t("settings.updates.row.doctor.title")}
          description={language.t("settings.updates.row.doctor.description")}
        >
          <AiFixButton
            promptKey="settings.updates.aiFixPrompt"
            variant="secondary"
            class="h-7"
            params={{
              symptom: language.t("settings.updates.row.doctor.description"),
              version: platform.version ?? "unknown",
              platform: (platform.os ?? "unknown") + " / " + (platform.platform ?? "unknown"),
            }}
            context={() => ({})}
          />
        </SettingsRow>
      </SettingsGroup>
    </div>
  )

  return (
    <SettingsPage
      icon="sliders"
      sections={{
        basic: language.t("settings.tab.general"),
        context: language.t("settings.general.section.context"),
        advanced: language.t("settings.general.section.advanced"),
        appearance: language.t("settings.general.section.appearance"),
        updates: language.t("settings.general.section.updates"),
      }}
      title={language.t("settings.tab.general")}
    >
      <details data-component="preference-history" class="rounded-xl border border-border px-3 py-2 text-13-regular">
        <summary class="cursor-pointer text-foreground-subtle">
          {language.t("settings.changes.title")} · {modified().length}
        </summary>
        <div class="mt-2 flex flex-wrap gap-2">
          <For each={[true, false]}>
            {(mode) => (
              <button
                type="button"
                aria-pressed={modifiedOnly() === mode}
                onClick={() => setModifiedOnly(mode)}
                class="rounded-md px-2 py-1 hover:bg-hover"
                classList={{ "bg-selected": modifiedOnly() === mode }}
              >
                {language.t(mode ? "settings.changes.modified" : "settings.changes.recent")}
              </button>
            )}
          </For>
        </div>
        <For
          each={shownPreferences()}
          fallback={<p class="py-2 text-foreground-subtle">{language.t("settings.changes.empty")}</p>}
        >
          {(field) => (
            <div class="flex items-center gap-2 border-t border-border py-1">
              <button
                type="button"
                class="flex-1 rounded px-2 py-1 text-left hover:bg-hover"
                onClick={(event) => revealPreference(event.currentTarget, field.label())}
              >
                {field.label()}
              </button>
              <button
                type="button"
                disabled={field.read() === field.initial}
                onClick={field.reset}
                class="rounded-md px-2 py-1 text-interactive-base hover:bg-hover disabled:opacity-40"
              >
                {language.t("common.reset")}
              </button>
            </div>
          )}
        </For>
      </details>
      <GeneralSection />

      <ContextSection />

      <AdvancedSection />

      <AppearanceSection />

      {/* 应用图标与名称：仅桌面端有意义（窗口/任务栏/托盘/Dock 由主进程承载）。 */}
      <Show when={desktop()}>
        <SettingsAppAppearance />
      </Show>

      {/* 音效：当前产品没有接入任何提示音资源，这一节只会在设置里制造
            「选了但没反应」的困惑，先整节隐藏；需要时把 SoundsSection 放回来即可。 */}
      <Show when={SHOW_SOUND_SETTINGS}>
        <SoundsSection />
      </Show>

      <UpdatesSection />
    </SettingsPage>
  )
}

interface SettingsRowProps {
  title: string | JSX.Element
  description: string | JSX.Element
  children: JSX.Element
}

// 设置行：左侧标题 + 说明，右侧控件；多行之间由 SettingsGroup 的分隔线切分。
const SettingsRow: Component<SettingsRowProps> = (props) => {
  return (
    <div
      data-row-hover
      data-setting-label={typeof props.title === "string" ? props.title : undefined}
      class="group border-t border-border/80 px-4 py-4 transition-colors first:border-t-0 hover:bg-hover/40"
    >
      <div class="grid grid-cols-1 items-center gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div class="flex min-w-0 flex-col gap-0.5">
          <span class="text-13-medium text-foreground">{props.title}</span>
          <span class="text-12-regular text-foreground-subtle">{props.description}</span>
        </div>
        <div class="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:justify-end">{props.children}</div>
      </div>
    </div>
  )
}
