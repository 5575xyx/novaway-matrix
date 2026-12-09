import { createEffect, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { makeEventListener } from "@solid-primitives/event-listener"
import { createSimpleContext } from "../context/helper"
import novawayClassicThemeJson from "./themes/novaway-classic.json"
import novawayThemeJson from "./themes/novaway.json"
import { resolveThemeVariant, themeToCss } from "./resolve"
import type { DesktopTheme, ThemeVariant } from "./types"

export type ColorScheme = "light" | "dark" | "system"

const STORAGE_KEYS = {
  THEME_ID: "novaway-theme-id",
  COLOR_SCHEME: "novaway-color-scheme",
  CUSTOM_INTERACTIVE: "novaway-theme-custom-interactive",
  THEME_CSS_LIGHT: "novaway-theme-css-light",
  THEME_CSS_DARK: "novaway-theme-css-dark",
} as const

const THEME_STYLE_ID = "novaway-theme"
const CUSTOM_COLOR_PATTERN = /^#[0-9a-f]{6}$/i
const customInteractive = (value: string | null | undefined) =>
  value && CUSTOM_COLOR_PATTERN.test(value) ? value.toLowerCase() : null

/** Override only the interactive seed; brand, status, diff, and syntax roles stay independent. */
function withCustomInteractive(variant: ThemeVariant, colorValue: string): ThemeVariant {
  const color = colorValue as `#${string}`
  if (variant.palette) {
    return { ...variant, palette: { ...variant.palette, interactive: color } }
  }
  return { ...variant, seeds: { ...variant.seeds, interactive: color } }
}

function withCustomThemeInteractive(theme: DesktopTheme, color: string): DesktopTheme {
  return {
    ...theme,
    light: withCustomInteractive(theme.light, color),
    dark: withCustomInteractive(theme.dark, color),
  }
}

let files: Record<string, () => Promise<{ default: DesktopTheme }>> | undefined
let ids: string[] | undefined
let known: Set<string> | undefined

function getFiles() {
  if (files) return files
  files = {
    ...import.meta.glob<{ default: DesktopTheme }>([
      "./themes/*.json",
      "!./themes/novaway-classic.json",
      "!./themes/novaway.json",
    ]),
    "./themes/novaway-classic.json": () => Promise.resolve({ default: novawayClassicTheme }),
    "./themes/novaway.json": () => Promise.resolve({ default: novawayTheme }),
  }
  return files
}

function themeIDs() {
  if (ids) return ids
  ids = Object.keys(getFiles())
    .map((path) => path.slice("./themes/".length, -".json".length))
    .sort()
  return ids
}

function knownThemes() {
  if (known) return known
  known = new Set(themeIDs())
  return known
}

const names: Record<string, string> = {
  "novaway-classic": "NovaWay Classic",
  amoled: "AMOLED",
  aura: "Aura",
  ayu: "Ayu",
  carbonfox: "Carbonfox",
  catppuccin: "Catppuccin",
  "catppuccin-frappe": "Catppuccin Frappe",
  "catppuccin-macchiato": "Catppuccin Macchiato",
  cobalt2: "Cobalt2",
  cursor: "Cursor",
  dracula: "Dracula",
  flexoki: "Flexoki",
  github: "GitHub",
  gruvbox: "Gruvbox",
  kanagawa: "Kanagawa",
  "lucent-orng": "Lucent Orng",
  material: "Material",
  matrix: "Matrix",
  mercury: "Mercury",
  monokai: "Monokai",
  nightowl: "Night Owl",
  nord: "Nord",
  "one-dark": "One Dark",
  onedarkpro: "One Dark Pro",
  novaway: "NovaWay",
  orng: "Orng",
  "osaka-jade": "Osaka Jade",
  palenight: "Palenight",
  rosepine: "Rose Pine",
  shadesofpurple: "Shades of Purple",
  solarized: "Solarized",
  synthwave84: "Synthwave '84",
  tokyonight: "Tokyonight",
  vercel: "Vercel",
  vesper: "Vesper",
  zenburn: "Zenburn",
}
const novawayClassicTheme = novawayClassicThemeJson as DesktopTheme
const novawayTheme = novawayThemeJson as DesktopTheme

// 已移除的旧主题统一回退到默认 NovaWay，避免历史设置值导致主题无法加载。
function migrateThemeId(id: string) {
  return id === "everforest" || id === "parchment" ? "novaway" : id
}

function read(key: string) {
  if (typeof localStorage !== "object") return null
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string) {
  if (typeof localStorage !== "object") return
  try {
    localStorage.setItem(key, value)
  } catch {}
}

function drop(key: string) {
  if (typeof localStorage !== "object") return
  try {
    localStorage.removeItem(key)
  } catch {}
}

function clear() {
  drop(STORAGE_KEYS.THEME_CSS_LIGHT)
  drop(STORAGE_KEYS.THEME_CSS_DARK)
}

function ensureThemeStyleElement(): HTMLStyleElement {
  const existing = document.getElementById(THEME_STYLE_ID) as HTMLStyleElement | null
  if (existing) return existing
  const element = document.createElement("style")
  element.id = THEME_STYLE_ID
  document.head.appendChild(element)
  return element
}

function getSystemMode(): "light" | "dark" {
  if (typeof window !== "object") return "light"
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
}

function applyThemeCss(theme: DesktopTheme, themeId: string, mode: "light" | "dark", custom: string | null = null) {
  const isDark = mode === "dark"
  const activeTheme = custom ? withCustomThemeInteractive(theme, custom) : theme
  const variant = isDark ? activeTheme.dark : activeTheme.light
  const tokens = resolveThemeVariant(variant, isDark)
  const css = themeToCss(tokens)

  if (themeId !== "novaway-classic") {
    write(isDark ? STORAGE_KEYS.THEME_CSS_DARK : STORAGE_KEYS.THEME_CSS_LIGHT, css)
  }

  const fullCss = `:root {
  color-scheme: ${mode};
  --text-mix-blend-mode: ${isDark ? "plus-lighter" : "multiply"};
  ${css}
}`

  document.getElementById("novaway-theme-preload")?.remove()
  ensureThemeStyleElement().textContent = fullCss
  document.documentElement.dataset.theme = themeId
  document.documentElement.dataset.colorScheme = mode

  // Toggle .dark class for Tailwind dark mode variants
  if (isDark) {
    document.documentElement.classList.add("dark")
  } else {
    document.documentElement.classList.remove("dark")
  }

  // Match browser chrome to the active theme, including custom palette/background overrides.
  const meta = document.querySelector('meta[name="theme-color"]')
  const themeColor = getComputedStyle(document.documentElement).getPropertyValue("--background-base").trim()
  if (meta && themeColor) meta.setAttribute("content", themeColor)
}

function cacheThemeVariants(theme: DesktopTheme, themeId: string, custom: string | null = null) {
  if (themeId === "novaway-classic") return
  const activeTheme = custom ? withCustomThemeInteractive(theme, custom) : theme
  for (const mode of ["light", "dark"] as const) {
    const isDark = mode === "dark"
    const variant = isDark ? activeTheme.dark : activeTheme.light
    const tokens = resolveThemeVariant(variant, isDark)
    const css = themeToCss(tokens)
    write(isDark ? STORAGE_KEYS.THEME_CSS_DARK : STORAGE_KEYS.THEME_CSS_LIGHT, css)
  }
}

export const { use: useTheme, provider: ThemeProvider } = createSimpleContext({
  name: "Theme",
  init: (props: { defaultTheme?: string; onThemeApplied?: (theme: DesktopTheme, mode: "light" | "dark") => void }) => {
    const themeId = migrateThemeId(read(STORAGE_KEYS.THEME_ID) ?? props.defaultTheme ?? "novaway")
    // 默认主题是浅色（产品设定）：只有用户手动选过「跟随系统」才走系统偏好。
    const colorScheme = (read(STORAGE_KEYS.COLOR_SCHEME) as ColorScheme | null) ?? "light"
    const mode = colorScheme === "system" ? getSystemMode() : colorScheme
    const [store, setStore] = createStore({
      themes: {
        "novaway-classic": novawayClassicTheme,
        novaway: novawayTheme,
      } as Record<string, DesktopTheme>,
      themeId,
      colorScheme,
      mode,
      customInteractive: customInteractive(read(STORAGE_KEYS.CUSTOM_INTERACTIVE)),
    })

    const loads = new Map<string, Promise<DesktopTheme | undefined>>()

    const load = (id: string) => {
      const next = id
      if (!next) return Promise.resolve(undefined)
      const hit = store.themes[next]
      if (hit) return Promise.resolve(hit)
      const pending = loads.get(next)
      if (pending) return pending
      const file = getFiles()[`./themes/${next}.json`]
      if (!file) return Promise.resolve(undefined)
      const task = file()
        .then((mod) => {
          const theme = mod.default
          setStore("themes", next, theme)
          return theme
        })
        .finally(() => {
          loads.delete(next)
        })
      loads.set(next, task)
      return task
    }

    const applyTheme = (
      theme: DesktopTheme,
      themeId: string,
      mode: "light" | "dark",
      custom = store.customInteractive,
    ) => {
      applyThemeCss(theme, themeId, mode, custom)
      props.onThemeApplied?.(theme, mode)
    }

    const ids = () => {
      const extra = Object.keys(store.themes)
        .filter((id) => !knownThemes().has(id))
        .sort()
      const all = themeIDs()
      if (extra.length === 0) return all
      return [...all, ...extra]
    }

    const loadThemes = () => Promise.all(themeIDs().map(load)).then(() => store.themes)

    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEYS.THEME_ID && e.newValue) {
        const next = e.newValue
        if (!next) return
        if (next !== "novaway-classic" && !knownThemes().has(next) && !store.themes[next]) return
        setStore("themeId", next)
        if (next === "novaway-classic") {
          clear()
          return
        }
        void load(next).then((theme) => {
          if (!theme || store.themeId !== next) return
          cacheThemeVariants(theme, next, store.customInteractive)
        })
      }
      if (e.key === STORAGE_KEYS.CUSTOM_INTERACTIVE) {
        const next = customInteractive(e.newValue)
        setStore("customInteractive", next)
        const activeTheme = store.themes[store.themeId]
        if (activeTheme) cacheThemeVariants(activeTheme, store.themeId, next)
      }
      if (e.key === STORAGE_KEYS.COLOR_SCHEME && e.newValue) {
        setStore("colorScheme", e.newValue as ColorScheme)
        setStore("mode", e.newValue === "system" ? getSystemMode() : (e.newValue as "light" | "dark"))
      }
    }

    onMount(() => {
      makeEventListener(window, "storage", onStorage)

      const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)")
      const onMedia = () => {
        if (store.colorScheme !== "system") return
        setStore("mode", getSystemMode())
      }
      makeEventListener(mediaQuery, "change", onMedia)

      const rawTheme = read(STORAGE_KEYS.THEME_ID)
      const savedTheme = migrateThemeId(rawTheme ?? props.defaultTheme ?? "novaway")
      const savedScheme = (read(STORAGE_KEYS.COLOR_SCHEME) as ColorScheme | null) ?? "light"
      if (rawTheme && rawTheme !== savedTheme) {
        write(STORAGE_KEYS.THEME_ID, savedTheme)
        clear()
      }
      if (!rawTheme) {
        write(STORAGE_KEYS.THEME_ID, "novaway")
        clear()
      }
      if (savedTheme !== store.themeId) setStore("themeId", savedTheme)
      if (savedScheme !== store.colorScheme) setStore("colorScheme", savedScheme)
      setStore("mode", savedScheme === "system" ? getSystemMode() : savedScheme)
      void load(savedTheme).then((theme) => {
        if (!theme || store.themeId !== savedTheme) return
        cacheThemeVariants(theme, savedTheme, store.customInteractive)
      })
    })

    createEffect(() => {
      const theme = store.themes[store.themeId]
      if (!theme) return
      applyTheme(theme, store.themeId, store.mode)
    })

    const setTheme = (id: string) => {
      const next = id
      if (!next) {
        console.warn(`Theme "${id}" not found`)
        return
      }
      if (next !== "novaway-classic" && !knownThemes().has(next) && !store.themes[next]) {
        console.warn(`Theme "${id}" not found`)
        return
      }
      setStore("customInteractive", null)
      drop(STORAGE_KEYS.CUSTOM_INTERACTIVE)
      setStore("themeId", next)
      if (next === "novaway-classic") {
        write(STORAGE_KEYS.THEME_ID, next)
        clear()
        return
      }
      void load(next).then((theme) => {
        if (!theme || store.themeId !== next) return
        cacheThemeVariants(theme, next, store.customInteractive)
        write(STORAGE_KEYS.THEME_ID, next)
      })
    }

    const setCustomInteractive = (value: string | null) => {
      const next = customInteractive(value)
      if (value !== null && !next) return
      setStore("customInteractive", next)
      if (next) write(STORAGE_KEYS.CUSTOM_INTERACTIVE, next)
      else drop(STORAGE_KEYS.CUSTOM_INTERACTIVE)
      const activeTheme = store.themes[store.themeId]
      if (activeTheme) cacheThemeVariants(activeTheme, store.themeId, next)
    }

    const setColorScheme = (scheme: ColorScheme) => {
      setStore("colorScheme", scheme)
      write(STORAGE_KEYS.COLOR_SCHEME, scheme)
      setStore("mode", scheme === "system" ? getSystemMode() : scheme)
    }

    return {
      themeId: () => store.themeId,
      colorScheme: () => store.colorScheme,
      mode: () => store.mode,
      customInteractive: () => store.customInteractive,
      ids,
      name: (id: string) => store.themes[id]?.name ?? names[id] ?? id,
      loadTheme: load,
      loadThemes,
      themes: () => store.themes,
      setTheme,
      setCustomInteractive,
      setColorScheme,
      registerTheme: (theme: DesktopTheme) => setStore("themes", theme.id, theme),
    }
  },
})
