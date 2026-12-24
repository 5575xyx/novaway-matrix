import { createStore, reconcile } from "solid-js/store"
import { batch, createEffect, createMemo } from "solid-js"
import { createSimpleContext } from "@novaway/ui/context"
import { useTheme } from "@novaway/ui/theme/context"
import { persisted } from "@/utils/persist"

export const COLOR_THEME_IDS = ["novaway", "osaka-jade", "gruvbox", "lucent-orng"] as const
type BackgroundMode = "shared" | "none" | "personal"

export interface NotificationSettings {
  agent: boolean
  permissions: boolean
  errors: boolean
  feishu: {
    enabled: boolean
    onlyWhenUnfocused: boolean
    agent: boolean
    permissions: boolean
    errors: boolean
    questions: boolean
  }
}

export interface SoundSettings {
  agentEnabled: boolean
  agent: string
  permissionsEnabled: boolean
  permissions: string
  errorsEnabled: boolean
  errors: string
}

export type OfficeOccupation = "general" | "finance"

export interface Settings {
  general: {
    autoSave: boolean
    releaseNotes: boolean
    followup: "queue" | "steer"
    showNavigation: boolean
    showSearch: boolean
    showTerminal: boolean
    showDatabase: boolean
    showReasoningSummaries: boolean
    shellToolPartsExpanded: boolean
    editToolPartsExpanded: boolean
    showSessionProgressBar: boolean
    /**
     * 实时跟随 AI 写盘：会话运行中文件被写入时自动在右侧「文件」区打开（或切换到）
     * 最新写的那个，预览用打字机节奏揭示内容；本轮结束后自动收起**因跟随而打开**的标签。
     */
    liveFileFollow: boolean
  }
  updates: {
    startup: boolean
  }
  appearance: {
    density?: "compact" | "standard" | "comfortable"
    showRecent?: boolean
    toolDetails?: "auto" | "compact" | "expanded"
    fontSize: number
    textContrast?: "standard" | "high"
    fontStyle: "sans" | "serif" | "kai" | "fangsong" | "yuan" | "xingkai" | "lishu"
    /** 内容宽度的连续取值（px）；未设置时回退到 contentWidth 档位。 */
    contentWidthPx?: number
    contentWidth: "small" | "standard" | "wide"
    mono: string
    sans: string
    terminal: string
  }
  /**
   * 办公模式的偏好。
   *
   * - `occupation`：决定推荐提示词的排序 ——
   *   只有财务会单独拎出一组提示词先展示，其余一律按「办公文档」优先。
   * - `showSuggestions`：草稿态那排推荐提示词是否展示。用户点「关闭」后要真的记住，
   *   否则每次新建任务又冒出来，等于没关。
   */
  office: {
    occupation: OfficeOccupation
    showSuggestions: boolean
  }
  keybinds: Record<string, string>
  notifications: NotificationSettings
  sounds: SoundSettings
  /**
   * 默认值迁移版本。
   *
   * 本地存档会和默认值做深合并：存档里已经写过的键不会跟着新默认值变
   * （所以之前 showNavigation: false 的用户永远看不到导航按钮）。
   * 这里用一个小版本号做一次性迁移，只覆盖确实调整过默认值的字段，
   * 不动快捷键等用户自己的数据。
   */
  defaultsVersion?: number
}

export const monoDefault = "System Mono"
export const sansDefault = "System Sans"
export const terminalDefault = "JetBrainsMono Nerd Font Mono"

const monoFallback =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace'
const sansFallback =
  'Inter Variable, "Noto Sans SC Variable", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif'
const terminalFallback =
  '"JetBrainsMono Nerd Font Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace'

const monoBase = monoFallback
const sansBase = sansFallback
const terminalBase = terminalFallback

function input(font: string | undefined) {
  return font ?? ""
}

function family(font: string) {
  if (/^[\w-]+$/.test(font)) return font
  return `"${font.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`
}

function stack(font: string | undefined, base: string) {
  const value = font?.trim() ?? ""
  if (!value) return base
  return `${family(value)}, ${base}`
}

export function monoInput(font: string | undefined) {
  return input(font)
}

export function sansInput(font: string | undefined) {
  return input(font)
}

export function monoFontFamily(font: string | undefined) {
  return stack(font, monoBase)
}

export function sansFontFamily(font: string | undefined) {
  return stack(font, sansBase)
}

export function terminalInput(font: string | undefined) {
  return input(font)
}

export function terminalFontFamily(font: string | undefined) {
  return stack(font, terminalBase)
}

/** 内容宽度的连续取值范围（px），滑杆两端的边界。 */
export const MIN_CONTENT_WIDTH = 640
export const MAX_CONTENT_WIDTH = 1200

/** 字体风格 → UI 字体栈；sans 表示使用用户设置的界面字体，其余为固定衬线族。 */
const fontStyleStacks: Record<"serif" | "kai" | "fangsong" | "yuan" | "xingkai" | "lishu", string> = {
  serif: "Georgia, 'Times New Roman', 'Songti SC', SimSun, serif",
  kai: "'Kaiti SC', KaiTi, STKaiti, cursive, serif",
  fangsong: "'Fangsong SC', FangSong, STFangsong, serif",
  yuan: "'Yuanti SC', YouYuan, ui-rounded, sans-serif",
  xingkai: "'Xingkai SC', STXingkai, KaiTi, cursive",
  lishu: "LiSu, 'Lisu SC', STLibian, serif",
}

export function serifStack(style: string | undefined) {
  if (!style || style === "sans") return undefined
  return fontStyleStacks[style as keyof typeof fontStyleStacks]
}

/** 默认值调整的版本号：调了默认值就 +1，存档会在下次启动时一次性跟上。 */
const CURRENT_DEFAULTS_VERSION = 2

const defaultSettings: Settings = {
  general: {
    autoSave: true,
    releaseNotes: true,
    followup: "queue",
    showNavigation: true,
    showSearch: true,
    showTerminal: true,
    showDatabase: true,
    showReasoningSummaries: false,
    shellToolPartsExpanded: false,
    editToolPartsExpanded: false,
    showSessionProgressBar: false,
    liveFileFollow: true,
  },
  updates: {
    startup: true,
  },
  appearance: {
    density: "standard",
    toolDetails: "compact",
    showRecent: true,
    fontSize: 15,
    fontStyle: "sans",
    contentWidth: "standard",
    mono: "",
    sans: "",
    terminal: "",
  },
  office: {
    occupation: "general",
    showSuggestions: true,
  },
  keybinds: {},
  notifications: {
    agent: true,
    permissions: true,
    errors: false,
    feishu: {
      enabled: false,
      onlyWhenUnfocused: false,
      agent: true,
      permissions: true,
      errors: true,
      questions: true,
    },
  },
  sounds: {
    agentEnabled: true,
    agent: "staplebops-01",
    permissionsEnabled: true,
    permissions: "staplebops-02",
    errorsEnabled: true,
    errors: "nope-03",
  },
}

function withFallback<T>(read: () => T | undefined, fallback: T) {
  return createMemo(() => read() ?? fallback)
}

export const { use: useSettings, provider: SettingsProvider } = createSimpleContext({
  name: "Settings",
  init: () => {
    // 保持同一个 key（v3，带迁移版本号字段）：换 key 会连用户自定义的快捷键一起丢掉。
    const [store, setStore, _, ready] = persisted(
      "settings.v3",
      createStore<Settings>(structuredClone(defaultSettings)),
    )

    /**
     * 一次性默认值迁移（见 `Settings.defaultsVersion` 的注释）。
     *
     * 只在存档版本号落后时跑：把「默认值调整过」的几个字段推到新默认，
     * 之后用户自己再改就按用户的来。
     */
    createEffect(() => {
      if (!ready()) return
      const version = store.defaultsVersion ?? 0
      if (version >= CURRENT_DEFAULTS_VERSION) return
      batch(() => {
        setStore("general", "showNavigation", true)
        setStore("general", "showSearch", true)
        setStore("general", "showTerminal", true)
        setStore("general", "showDatabase", true)
        setStore("general", "followup", "queue")
        setStore("appearance", "fontSize", 15)
        setStore("updates", "startup", true)
        setStore("defaultsVersion", CURRENT_DEFAULTS_VERSION)
      })
    })

    createEffect(() => {
      if (typeof document === "undefined") return
      const root = document.documentElement
      root.style.setProperty("--font-family-mono", monoFontFamily(store.appearance?.mono))
      root.style.setProperty(
        "--font-family-sans",
        serifStack(store.appearance?.fontStyle) ?? sansFontFamily(store.appearance?.sans),
      )
      const px = store.appearance?.contentWidthPx
      if (px && px >= MIN_CONTENT_WIDTH && px <= MAX_CONTENT_WIDTH) {
        root.style.setProperty("--session-content-max-width", `${Math.round(px)}px`)
      } else {
        const widths = { small: "680px", standard: "820px", wide: "1080px" } as const
        const width = store.appearance?.contentWidth
        root.style.setProperty("--session-content-max-width", widths[width as keyof typeof widths] ?? widths.standard)
      }
    })

    const theme = useTheme()
    const shared = persisted("desktop-wallpaper.v1", createStore({ image: "", strength: 16, blur: 2 }))
    // Keep image payloads separate so adjusting one theme never rewrites the others.
    const backgrounds = new Map(
      [...COLOR_THEME_IDS, "custom"].map(
        (id) =>
          [
            id,
            persisted(
              "desktop-wallpaper.theme." + id,
              createStore({
                mode: "shared" as BackgroundMode,
                image: "",
                strength: 16,
                blur: 2,
              }),
            ),
          ] as const,
      ),
    )
    const current = () => backgrounds.get(theme.customInteractive() ? "custom" : theme.themeId())
    const wallpaperMode = () => current()?.[0].mode ?? "shared"
    const wallpaper = () => (wallpaperMode() === "shared" ? shared[0] : current()![0])
    const wallpaperReady = () => shared[3]() && (current()?.[3]() ?? true)
    const wallpaperTarget = () => {
      const local = current()
      if (local && wallpaperMode() === "personal") return (image: string) => local[1]("image", image)
      return (image: string) => shared[1]("image", image)
    }
    function updateWallpaper(key: "strength" | "blur", value: number) {
      const local = current()
      if (local && wallpaperMode() === "personal") return local[1](key, value)
      shared[1](key, value)
    }
    createEffect(() => {
      if (typeof document === "undefined") return
      const root = document.documentElement
      if (
        !wallpaperReady() ||
        wallpaperMode() === "none" ||
        !/^data:image\/(png|webp);base64,/.test(wallpaper().image)
      ) {
        root.removeAttribute("data-wallpaper")
        root.style.removeProperty("--desktop-wallpaper")
        return
      }
      root.style.setProperty("--desktop-wallpaper", `url("${wallpaper().image}")`)
      root.setAttribute("data-wallpaper", "")
    })
    createEffect(() => {
      if (typeof document === "undefined") return
      const style = document.documentElement.style
      style.setProperty("--wallpaper-alpha", String(Math.min(32, Math.max(4, wallpaper().strength)) / 100))
      style.setProperty("--wallpaper-blur", Math.min(16, Math.max(0, wallpaper().blur ?? 2)) + "px")
    })

    const density = () => store.appearance?.density ?? "standard"
    createEffect(() => {
      if (typeof document !== "undefined") document.documentElement.dataset.density = density()
    })
    const fontSize = withFallback(() => store.appearance?.fontSize, defaultSettings.appearance.fontSize)
    createEffect(() => {
      if (typeof document === "undefined") return
      document.documentElement.style.setProperty("--ui-font-size", `${fontSize()}px`)
    })
    const textContrast = withFallback(() => store.appearance?.textContrast, "standard" as const)
    createEffect(() => {
      if (typeof document === "undefined") return
      document.documentElement.dataset.textContrast = textContrast()
    })

    return {
      ready,
      wallpaper,
      wallpaperReady,
      wallpaperMode,
      wallpaperTarget,
      hasWallpaperOptions: () => !!current(),
      setWallpaperMode: (mode: BackgroundMode) => current()?.[1]("mode", mode),
      updateWallpaper,
      defaults: defaultSettings,
      get current() {
        return store
      },
      general: {
        autoSave: withFallback(() => store.general?.autoSave, defaultSettings.general.autoSave),
        setAutoSave(value: boolean) {
          setStore("general", "autoSave", value)
        },
        releaseNotes: withFallback(() => store.general?.releaseNotes, defaultSettings.general.releaseNotes),
        setReleaseNotes(value: boolean) {
          setStore("general", "releaseNotes", value)
        },
        /**
         * 运行中提交消息的行为。
         *
         * - `steer`：立即投递，**在下一个安全边界生效、不中断当前运行**（默认）
         * - `queue`：排进队列，等这一轮跑完按顺序发
         *
         * 这里以前把 `queue` 强行归一成 `steer` 并且**没有任何地方读它** ——
         * 也就是设置里写着"引导"、实际行为却是排队。现在两边接上了
         * （读的地方见 pages/session.tsx 的 `queueEnabled`）。
         */
        followup: withFallback(() => store.general?.followup, defaultSettings.general.followup),
        setFollowup(value: "queue" | "steer") {
          setStore("general", "followup", value)
        },
        showNavigation: withFallback(() => store.general?.showNavigation, defaultSettings.general.showNavigation),
        setShowNavigation(value: boolean) {
          setStore("general", "showNavigation", value)
        },
        showSearch: withFallback(() => store.general?.showSearch, defaultSettings.general.showSearch),
        setShowSearch(value: boolean) {
          setStore("general", "showSearch", value)
        },
        showTerminal: withFallback(() => store.general?.showTerminal, defaultSettings.general.showTerminal),
        setShowTerminal(value: boolean) {
          setStore("general", "showTerminal", value)
        },
        showDatabase: withFallback(() => store.general?.showDatabase, defaultSettings.general.showDatabase),
        setShowDatabase(value: boolean) {
          setStore("general", "showDatabase", value)
        },
        showReasoningSummaries: withFallback(
          () => store.general?.showReasoningSummaries,
          defaultSettings.general.showReasoningSummaries,
        ),
        setShowReasoningSummaries(value: boolean) {
          setStore("general", "showReasoningSummaries", value)
        },
        shellToolPartsExpanded: withFallback(
          () => store.general?.shellToolPartsExpanded,
          defaultSettings.general.shellToolPartsExpanded,
        ),
        setShellToolPartsExpanded(value: boolean) {
          setStore("general", "shellToolPartsExpanded", value)
        },
        editToolPartsExpanded: withFallback(
          () => store.general?.editToolPartsExpanded,
          defaultSettings.general.editToolPartsExpanded,
        ),
        setEditToolPartsExpanded(value: boolean) {
          setStore("general", "editToolPartsExpanded", value)
        },
        showSessionProgressBar: withFallback(
          () => store.general?.showSessionProgressBar,
          defaultSettings.general.showSessionProgressBar,
        ),
        setShowSessionProgressBar(value: boolean) {
          setStore("general", "showSessionProgressBar", value)
        },
        liveFileFollow: withFallback(() => store.general?.liveFileFollow, defaultSettings.general.liveFileFollow),
        setLiveFileFollow(value: boolean) {
          setStore("general", "liveFileFollow", value)
        },
      },
      office: {
        occupation: withFallback(() => store.office?.occupation, defaultSettings.office.occupation),
        setOccupation(value: OfficeOccupation) {
          setStore("office", "occupation", value)
        },
        showSuggestions: withFallback(() => store.office?.showSuggestions, defaultSettings.office.showSuggestions),
        setShowSuggestions(value: boolean) {
          setStore("office", "showSuggestions", value)
        },
      },
      updates: {
        startup: withFallback(() => store.updates?.startup, defaultSettings.updates.startup),
        setStartup(value: boolean) {
          setStore("updates", "startup", value)
        },
      },
      appearance: {
        density,
        setDensity(value: NonNullable<Settings["appearance"]["density"]>) {
          setStore("appearance", "density", value)
        },
        toolDetails: () => store.appearance?.toolDetails ?? "compact",
        setToolDetails(value: NonNullable<Settings["appearance"]["toolDetails"]>) {
          setStore("appearance", "toolDetails", value)
        },
        showRecent: () => store.appearance?.showRecent ?? true,
        setShowRecent(value: boolean) {
          setStore("appearance", "showRecent", value)
        },
        fontSize: withFallback(() => store.appearance?.fontSize, defaultSettings.appearance.fontSize),
        textContrast,
        setTextContrast(value: "standard" | "high") {
          setStore("appearance", "textContrast", value)
        },
        fontStyle: withFallback(() => store.appearance?.fontStyle, defaultSettings.appearance.fontStyle),
        setFontStyle(value: "sans" | "serif" | "kai" | "fangsong" | "yuan" | "xingkai" | "lishu") {
          setStore("appearance", "fontStyle", value)
        },
        contentWidthPx: withFallback(() => store.appearance?.contentWidthPx, undefined as number | undefined),
        setContentWidthPx(value: number | undefined) {
          setStore("appearance", "contentWidthPx", value)
        },
        contentWidth: withFallback(() => store.appearance?.contentWidth, defaultSettings.appearance.contentWidth),
        setContentWidth(value: "small" | "standard" | "wide") {
          setStore("appearance", "contentWidth", value)
        },
        setFontSize(value: number) {
          setStore("appearance", "fontSize", value)
        },
        font: withFallback(() => store.appearance?.mono, defaultSettings.appearance.mono),
        setFont(value: string) {
          setStore("appearance", "mono", value.trim() ? value : "")
        },
        uiFont: withFallback(() => store.appearance?.sans, defaultSettings.appearance.sans),
        setUIFont(value: string) {
          setStore("appearance", "sans", value.trim() ? value : "")
        },
        terminalFont: withFallback(() => store.appearance?.terminal, defaultSettings.appearance.terminal),
        setTerminalFont(value: string) {
          setStore("appearance", "terminal", value.trim() ? value : "")
        },
      },
      keybinds: {
        get: (action: string) => store.keybinds?.[action],
        set(action: string, keybind: string) {
          setStore("keybinds", action, keybind)
        },
        reset(action: string) {
          setStore("keybinds", (current) => {
            if (!Object.prototype.hasOwnProperty.call(current, action)) return current
            const next = { ...current }
            delete next[action]
            return next
          })
        },
        resetAll() {
          setStore("keybinds", reconcile({}))
        },
      },
      notifications: {
        agent: withFallback(() => store.notifications?.agent, defaultSettings.notifications.agent),
        setAgent(value: boolean) {
          setStore("notifications", "agent", value)
        },
        permissions: withFallback(() => store.notifications?.permissions, defaultSettings.notifications.permissions),
        setPermissions(value: boolean) {
          setStore("notifications", "permissions", value)
        },
        errors: withFallback(() => store.notifications?.errors, defaultSettings.notifications.errors),
        setErrors(value: boolean) {
          setStore("notifications", "errors", value)
        },
        feishu: {
          enabled: withFallback(
            () => store.notifications?.feishu?.enabled,
            defaultSettings.notifications.feishu.enabled,
          ),
          setEnabled(value: boolean) {
            setStore("notifications", "feishu", "enabled", value)
          },
          onlyWhenUnfocused: withFallback(
            () => store.notifications?.feishu?.onlyWhenUnfocused,
            defaultSettings.notifications.feishu.onlyWhenUnfocused,
          ),
          setOnlyWhenUnfocused(value: boolean) {
            setStore("notifications", "feishu", "onlyWhenUnfocused", value)
          },
          agent: withFallback(() => store.notifications?.feishu?.agent, defaultSettings.notifications.feishu.agent),
          setAgent(value: boolean) {
            setStore("notifications", "feishu", "agent", value)
          },
          permissions: withFallback(
            () => store.notifications?.feishu?.permissions,
            defaultSettings.notifications.feishu.permissions,
          ),
          setPermissions(value: boolean) {
            setStore("notifications", "feishu", "permissions", value)
          },
          errors: withFallback(() => store.notifications?.feishu?.errors, defaultSettings.notifications.feishu.errors),
          setErrors(value: boolean) {
            setStore("notifications", "feishu", "errors", value)
          },
          questions: withFallback(
            () => store.notifications?.feishu?.questions,
            defaultSettings.notifications.feishu.questions,
          ),
          setQuestions(value: boolean) {
            setStore("notifications", "feishu", "questions", value)
          },
        },
      },
      sounds: {
        agentEnabled: withFallback(() => store.sounds?.agentEnabled, defaultSettings.sounds.agentEnabled),
        setAgentEnabled(value: boolean) {
          setStore("sounds", "agentEnabled", value)
        },
        agent: withFallback(() => store.sounds?.agent, defaultSettings.sounds.agent),
        setAgent(value: string) {
          setStore("sounds", "agent", value)
        },
        permissionsEnabled: withFallback(
          () => store.sounds?.permissionsEnabled,
          defaultSettings.sounds.permissionsEnabled,
        ),
        setPermissionsEnabled(value: boolean) {
          setStore("sounds", "permissionsEnabled", value)
        },
        permissions: withFallback(() => store.sounds?.permissions, defaultSettings.sounds.permissions),
        setPermissions(value: string) {
          setStore("sounds", "permissions", value)
        },
        errorsEnabled: withFallback(() => store.sounds?.errorsEnabled, defaultSettings.sounds.errorsEnabled),
        setErrorsEnabled(value: boolean) {
          setStore("sounds", "errorsEnabled", value)
        },
        errors: withFallback(() => store.sounds?.errors, defaultSettings.sounds.errors),
        setErrors(value: string) {
          setStore("sounds", "errors", value)
        },
      },
    }
  },
})
