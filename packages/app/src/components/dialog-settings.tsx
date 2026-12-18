import {
  Component,
  For,
  Show,
  Suspense,
  onCleanup,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  untrack,
} from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@novaway/ui/button"
import { Tabs } from "@novaway/ui/tabs"
import { Icon } from "@novaway/ui/icon"
import { useParams } from "@solidjs/router"
import { useLanguage } from "@/context/language"
import { useGlobalSync } from "@/context/global-sync"
import { decode64 } from "@/utils/base64"
import { settingsFields } from "./settings-fields"
import { SettingsGeneral } from "./settings-general"
import { SettingsMemoryEvolution } from "./settings-memory-evolution"
import { SettingsProviders } from "./settings-providers"
import { SettingsAgents, SettingsMcp, SettingsRules, SettingsSkills } from "./settings-runtime"
import { SettingsNotifications } from "./settings-notifications"
import { SettingsKeybinds } from "./settings-keybinds"
import { SettingsBrowser } from "./settings-browser"
import { SettingsComputer } from "./settings-computer"
import { SettingsVoice } from "./settings-voice"
import { SettingsAutomation } from "./settings-automation"
import { SettingsArena } from "./settings-arena"
import { SettingsCommands } from "./settings-commands"
import { SettingsHooks } from "./settings-hooks"
import { SettingsUsage } from "./settings-usage"
import { SettingsData } from "./settings-data"
import { SettingsAndroidEmulator } from "./settings-emulator"
import { isSettingsTab, type SettingsTab } from "./settings-tab"

// 设置页挂在**应用级** Suspense 之下。某个标签页里只要有一个资源还在加载，
// 整个应用就会被换成启动 Splash（用户看到的"切个菜单整页闪一下"）。
// 每个标签外面包一层局部 Suspense，把等待限制在面板内部。
// Every settings panel owns its loading boundary so switching tabs does not
// replace the whole settings drawer with the application splash screen.
const SettingsPanelFallback = () => (
  <div class="flex h-full flex-col gap-3 p-6 sm:p-10">
    <div class="flex items-center gap-2 text-12-regular text-foreground-subtle">
      <Icon name="refresh" size="small" class="animate-spin text-icon-interactive-base" />
      <span>正在加载设置…</span>
    </div>
    <div class="h-6 w-40 animate-pulse rounded bg-surface" />
    <div class="h-4 w-72 animate-pulse rounded bg-surface" />
    <div class="mt-4 flex flex-col gap-2">
      <div class="h-14 animate-pulse rounded-lg bg-surface" />
      <div class="h-14 animate-pulse rounded-lg bg-surface" />
      <div class="h-14 animate-pulse rounded-lg bg-surface" />
    </div>
  </div>
)

const extensionManagementTabs = ["agents", "mcp", "skills"] as const
type ExtensionManagementTab = (typeof extensionManagementTabs)[number]

const isExtensionManagementTab = (value: SettingsTab | undefined): value is ExtensionManagementTab =>
  value !== undefined && extensionManagementTabs.includes(value as ExtensionManagementTab)

const SettingsExtensions: Component<{
  directory?: string
  tab: ExtensionManagementTab
  onChange: (tab: ExtensionManagementTab) => void
}> = (props) => {
  const language = useLanguage()
  const labels: Record<ExtensionManagementTab, string> = {
    agents: language.t("settings.agents.title"),
    mcp: language.t("settings.mcp.title"),
    skills: language.t("settings.skills.title"),
  }

  return (
    <div class="flex h-full min-h-0 flex-col">
      <div class="sticky top-0 z-10 flex shrink-0 gap-1 border-b border-border bg-background px-6 py-4 sm:px-10">
        <div role="tablist" data-wb="segments" class="max-w-full overflow-x-auto">
          {extensionManagementTabs.map((value) => (
            <button
              type="button"
              role="tab"
              aria-selected={props.tab === value}
              class="rounded-lg px-4 py-2 text-13-medium transition-colors"
              classList={{
                "bg-surface text-foreground": props.tab === value,
                "text-foreground-subtle hover:bg-hover hover:text-foreground": props.tab !== value,
              }}
              onClick={() => props.onChange(value)}
            >
              {labels[value]}
            </button>
          ))}
        </div>
      </div>
      <div class="min-h-0 flex-1">
        <Show when={props.tab === "agents"}>
          <SettingsAgents directory={props.directory} />
        </Show>
        <Show when={props.tab === "mcp"}>
          <SettingsMcp />
        </Show>
        <Show when={props.tab === "skills"}>
          <SettingsSkills />
        </Show>
      </div>
    </div>
  )
}

export const DialogSettings: Component<{ initialTab?: SettingsTab; directory?: string; onBack?: () => void }> = (
  props,
) => {
  const language = useLanguage()
  const params = useParams()
  const directory = createMemo(() => props.directory ?? decode64(params.dir) ?? undefined)
  const initialExtensionTab = isExtensionManagementTab(props.initialTab) ? props.initialTab : "agents"
  const [extensionTab, setExtensionTab] = createSignal<ExtensionManagementTab>(initialExtensionTab)
  const [tab, setTab] = createSignal<SettingsTab>(
    isExtensionManagementTab(props.initialTab) ? "extensions" : (props.initialTab ?? "general"),
  )
  const globalSync = useGlobalSync()

  /*
   * 配置写入是异步的（写文件 + 失效实例 + 重新拉取），而开关状态直接来自服务端
   * 返回的 config。中间这几百毫秒里开关不会动，用户会以为「点了没用」。
   * 这里在导航栏给一个明确的进行中/已完成指示，配合控件本身的按压动效，
   * 让每次写入都有可见的回执。
   */
  const [saveState, setSaveState] = createSignal<"idle" | "saving" | "saved" | "failed">("idle")
  let wasSaving = false
  let savedTimer: number | undefined
  createEffect(() => {
    const pending = globalSync.data.reload === "pending"
    if (pending) {
      wasSaving = true
      setSaveState("saving")
      if (savedTimer !== undefined) window.clearTimeout(savedTimer)
      return
    }
    if (globalSync.configSaveFailed()) {
      wasSaving = false
      setSaveState("failed")
      return
    }
    if (!wasSaving) return
    wasSaving = false
    setSaveState("saved")
    savedTimer = window.setTimeout(() => setSaveState("idle"), 1600)
  })

  createEffect(() => {
    const requested = props.initialTab
    const next = isExtensionManagementTab(requested) ? "extensions" : (requested ?? "general")
    if (isExtensionManagementTab(requested)) setExtensionTab(requested)
    untrack(() => {
      if (next === tab()) return
      setTab(next)
    })
  })

  // 切换标签是**即时**的：每个面板自己有数据加载态，再叠一层全屏「加载中」
  // 只会让切换看起来卡顿。
  const listId = createUniqueId()
  const [search, setSearch] = createStore({ text: "", index: 0 })
  // Keep visited panels alive for drafts.
  const [visited, setVisited] = createStore<Record<string, boolean>>({ [tab()]: true })
  const [revision, setRevision] = createSignal(0)
  createEffect(() => setVisited(tab(), true))
  const mountPanel = (id: string) => visited[id]
  const setFilter = (text: string) => {
    setSearch({ text, index: 0 })
  }
  const filter = () => search.text
  let searchInput: HTMLInputElement | undefined
  const entries = {
    general: { id: "general", icon: "sliders", title: () => language.t("settings.tab.general") },
    emulator: { id: "emulator", icon: "smartphone", title: () => language.t("settings.emulator.title" as never) },
    notifications: {
      id: "notifications",
      icon: "speech-bubble",
      title: () => language.t("settings.tabs.notifications"),
    },
    providers: { id: "providers", icon: "providers", title: () => language.t("settings.providers.title") },
    browser: { id: "browser", icon: "globe", title: () => language.t("settings.browser.title") },
    computer: { id: "computer", icon: "window-cursor", title: () => language.t("settings.computer.title" as never) },
    voice: { id: "voice", icon: "microphone", title: () => language.t("settings.voice.title" as never) },
    keybinds: { id: "keybinds", icon: "keyboard", title: () => language.t("settings.shortcuts.title") },
    memory: { id: "memory", icon: "review", title: () => language.t("settings.memory.nav" as never) },
    extensions: { id: "extensions", icon: "server", title: () => language.t("settings.extensions.title") },
    commands: { id: "commands", icon: "console", title: () => language.t("settings.commands.title") },
    hooks: { id: "hooks", icon: "lu-zap", title: () => language.t("settings.hooks.tab") },
    rules: { id: "rules", icon: "shield", title: () => language.t("settings.rules.title") },
    automation: { id: "automation", icon: "lu-zap", title: () => language.t("settings.automation.title") },
    arena: { id: "arena", icon: "dot-grid", title: () => language.t("settings.arena.settingsTitle") },
    usage: { id: "usage", icon: "chart", title: () => language.t("settings.usage.title") },
    data: { id: "data", icon: "database", title: () => language.t("settings.tab.data" as never) },
    agents: { id: "agents", icon: "server", title: () => language.t("settings.agents.title") },
    mcp: { id: "mcp", icon: "mcp", title: () => language.t("settings.mcp.title") },
    skills: { id: "skills", icon: "archive", title: () => language.t("settings.skills.title") },
  } as const
  const groups = () => [
    {
      title: language.t("settings.group.basics"),
      items: [
        entries.general,
        entries.emulator,
        entries.notifications,
        entries.providers,
        entries.browser,
        entries.computer,
        entries.voice,
        entries.keybinds,
      ],
    },
    {
      title: language.t("settings.group.agent"),
      items: [entries.memory, entries.extensions, entries.commands, entries.hooks, entries.rules],
    },
    { title: language.t("settings.group.automation"), items: [entries.automation, entries.arena] },
    { title: language.t("settings.group.usage"), items: [entries.usage] },
    { title: language.t("settings.group.data" as never), items: [entries.data] },
  ]
  let root!: HTMLDivElement
  let highlighted: HTMLElement | undefined
  let timer: number | undefined
  onCleanup(() => window.clearTimeout(timer))
  const searching = createMemo(() => !!filter().trim())
  createEffect(() => {
    if (!searching()) return
    const observer = new MutationObserver((changes) => {
      if (
        changes.some(
          (change) =>
            change.type === "attributes" ||
            [...change.addedNodes, ...change.removedNodes].some(
              (node) =>
                node instanceof Element &&
                (node.matches("[data-setting-label]") || node.querySelector("[data-setting-label]")),
            ),
        )
      )
        setRevision((n) => n + 1)
    })
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributeFilter: ["data-setting-label", "data-setting-keywords"],
    })
    onCleanup(() => observer.disconnect())
  })
  const catalog = createMemo(() => {
    if (!searching()) return []
    revision()
    const fields: {
      category: (typeof entries)[keyof typeof entries]
      label: string
      keywords: string
      row?: HTMLElement
    }[] = Object.entries(settingsFields).flatMap(([id, labels]) => {
      const category = entries[id as keyof typeof settingsFields]
      if (visited[id]) return []
      return labels.map((key) => ({
        category,
        label: key.startsWith("settings.") ? language.t(key as never) : key,
        keywords: "",
        row: undefined,
      }))
    })
    for (const row of root.querySelectorAll<HTMLElement>("[data-setting-label]")) {
      const id = row.closest("[data-category]")?.getAttribute("data-category")
      const category = Object.values(entries).find((item) => item.id === id)
      const label = row.dataset.settingLabel
      if (!category || !label) continue
      const keywords =
        row.dataset.settingKeywords ??
        row.querySelector<HTMLElement>("[data-setting-keywords]")?.dataset.settingKeywords ??
        ""
      fields.push({ category, label, keywords, row })
    }
    return fields
  })
  const matches = createMemo(() => {
    const query = filter().trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
    if (!query.length) return []
    const categories = Object.values(entries).filter((item) =>
      query.every((term) => (item.title() + " " + item.id).toLocaleLowerCase().includes(term)),
    )
    const fields = catalog().flatMap(({ category, label, keywords, row }, index) => {
      const field = [label, keywords].join(" ").toLocaleLowerCase()
      const group = (category.title() + " " + category.id).toLocaleLowerCase()
      if (!query.some((term) => field.includes(term))) return []
      if (!query.every((term) => field.includes(term) || group.includes(term))) return []
      return [{ ...category, key: "row-" + index, title: () => label, category: category.title(), row }]
    })
    return [...categories.map((item) => ({ ...item, key: item.id, category: "", row: undefined })), ...fields]
  })
  const active = () => matches()[search.index] ?? matches()[0]
  createEffect(() => {
    const id = active()?.key
    if (id) document.getElementById(`${listId}-${id}`)?.scrollIntoView({ block: "nearest" })
  })
  onCleanup(() => window.clearTimeout(savedTimer))
  const changeTab = (value: string) => {
    if (!isSettingsTab(value)) return
    if (isExtensionManagementTab(value)) {
      setExtensionTab(value)
      setTab("extensions")
      return
    }
    if (value === tab()) return
    setTab(value)
  }

  const openMatch = (item: ReturnType<typeof matches>[number]) => {
    changeTab(item.id)
    window.clearTimeout(timer)
    highlighted?.removeAttribute("data-search-hit")
    highlighted = undefined
    const label = item.title()
    if (item.category)
      queueMicrotask(() => {
        if (tab() !== item.id) return
        const row =
          item.row ??
          Array.from(root.querySelectorAll<HTMLElement>('[data-category="' + item.id + '"] [data-setting-label]')).find(
            (node) => node.dataset.settingLabel === label,
          )
        if (!row) return
        highlighted = row
        row.setAttribute("data-search-hit", "")
        requestAnimationFrame(() => {
          if (row.isConnected && highlighted === row) row.scrollIntoView({ block: "center" })
        })
        timer = window.setTimeout(() => row.removeAttribute("data-search-hit"), 2400)
      })
    setFilter("")
    searchInput?.focus({ preventScroll: true })
    queueMicrotask(() =>
      searchInput
        ?.closest("aside")
        ?.querySelector('[role="tab"][aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest" }),
    )
  }
  return (
    <div ref={root} data-workbench="settings" class="relative size-full min-h-0 min-w-0 bg-background">
      <Tabs
        orientation="vertical"
        variant="settings"
        value={tab()}
        onChange={changeTab}
        class="h-full settings-drawer"
        style={{ "--settings-accent": "var(--icon-interactive-base)" }}
      >
        <aside data-slot="settings-sidebar">
          <div data-slot="settings-sidebar-header">
            <div class="flex items-center justify-between gap-2 pb-2">
              <Button
                variant="ghost"
                icon="arrow-left"
                class="shrink-0 justify-start rounded-md"
                onClick={props.onBack}
                aria-label={language.t("common.goBack")}
              >
                {language.t("common.goBack")}
              </Button>
              {/* 写入回执和返回按钮共用一行，空闲时不占额外高度。 */}
              <div
                class="flex min-w-0 items-center gap-1.5 text-11-regular transition-opacity duration-200"
                data-slot="config-save-status"
                data-state={saveState()}
                classList={{ "opacity-0": saveState() === "idle" }}
                aria-live="polite"
              >
                <span
                  class="size-1.5 rounded-full"
                  classList={{
                    "animate-pulse bg-surface-interactive-base": saveState() === "saving",
                    "bg-surface-critical-base": saveState() === "failed",
                    "bg-surface-success-base": saveState() === "saved",
                  }}
                />
                <span class="text-foreground-subtle">
                  {saveState() === "saving"
                    ? language.t("settings.save.saving")
                    : saveState() === "saved"
                      ? language.t("settings.save.saved")
                      : saveState() === "failed"
                        ? language.t("settings.save.failed")
                        : ""}
                </span>
                <Show when={saveState() === "failed"}>
                  <button
                    type="button"
                    class="shrink-0 rounded px-1 text-interactive-base hover:bg-hover"
                    onClick={() => void globalSync.retryConfig()}
                  >
                    {language.t("run.action.retry")}
                  </button>
                </Show>
              </div>
            </div>
            <div class="wb-search">
              <Icon name="magnifying-glass" size="small" />
              <input
                ref={searchInput}
                type="search"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={!!filter().trim()}
                aria-controls={filter().trim() ? listId : undefined}
                aria-activedescendant={active() ? `${listId}-${active()!.key}` : undefined}
                value={filter()}
                placeholder={language.t("settings.nav.search")}
                aria-label={language.t("settings.nav.search")}
                onInput={(event) => setFilter(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.isComposing) return
                  if (event.key === "Escape" && filter()) {
                    event.preventDefault()
                    event.stopPropagation()
                    return setFilter("")
                  }
                  const item = active()
                  if (!item || !["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) return
                  event.preventDefault()
                  event.stopPropagation()
                  if (event.key === "Enter") return openMatch(item)
                  const count = matches().length
                  setSearch("index", (matches().indexOf(item) + (event.key === "ArrowDown" ? 1 : -1) + count) % count)
                }}
              />
            </div>
            <select
              class="wb-category"
              aria-label={language.t("sidebar.settings")}
              value={tab()}
              onChange={(event) => {
                changeTab(event.currentTarget.value)
                setFilter("")
              }}
            >
              <For each={groups()}>
                {(group) => (
                  <optgroup label={group.title}>
                    <For each={group.items}>{(item) => <option value={item.id}>{item.title()}</option>}</For>
                  </optgroup>
                )}
              </For>
            </select>
          </div>
          <Show when={filter().trim()}>
            <div id={listId} role="listbox" aria-label={language.t("settings.nav.search")} class="wb-matches">
              <For each={matches()} fallback={<p role="status">{language.t("settings.nav.empty")}</p>}>
                {(item) => (
                  <button
                    type="button"
                    role="option"
                    title={item.title()}
                    tabIndex={-1}
                    id={`${listId}-${item.key}`}
                    aria-selected={item === active()}
                    onClick={() => openMatch(item)}
                  >
                    <span data-wb="nav-icon" data-setting-icon={item.icon} aria-hidden="true">
                      <Icon name={item.icon} size="small" />
                    </span>
                    <span class="flex min-w-0 flex-col">
                      <span class="truncate">{item.title()}</span>
                      <Show when={item.category}>
                        <span class="truncate text-12-regular text-foreground-subtle">{item.category}</span>
                      </Show>
                    </span>
                  </button>
                )}
              </For>
            </div>
          </Show>
          <Tabs.List classList={{ "wb-filtered": !!filter().trim() }}>
            <div class="flex flex-col gap-4 w-full">
              <For each={groups()}>
                {(group) => (
                  <div class="flex flex-col gap-1.5 w-full">
                    <Tabs.SectionTitle>{group.title}</Tabs.SectionTitle>
                    <For each={group.items}>
                      {(item) => (
                        <Tabs.Trigger value={item.id} title={item.title()}>
                          <span data-wb="nav-icon" data-setting-icon={item.icon} aria-hidden="true">
                            <Icon name={item.icon} size="small" />
                          </span>
                          <span class="min-w-0 truncate">{item.title()}</span>
                        </Tabs.Trigger>
                      )}
                    </For>
                  </div>
                )}
              </For>
            </div>
          </Tabs.List>
        </aside>
        <Tabs.Content forceMount data-category="general" value="general" class="no-scrollbar">
          <Show when={mountPanel("general")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsGeneral />
            </Suspense>
          </Show>
        </Tabs.Content>
        <Tabs.Content forceMount data-category="emulator" value="emulator" class="no-scrollbar">
          <Show when={mountPanel("emulator")}>
            <SettingsAndroidEmulator />
          </Show>
        </Tabs.Content>
        <Tabs.Content forceMount data-category="notifications" value="notifications" class="no-scrollbar">
          <Show when={mountPanel("notifications")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsNotifications />
            </Suspense>
          </Show>
        </Tabs.Content>
        <Tabs.Content forceMount data-category="providers" value="providers" class="no-scrollbar">
          <Show when={mountPanel("providers")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsProviders />
            </Suspense>
          </Show>
        </Tabs.Content>
        <Tabs.Content forceMount data-category="browser" value="browser" class="no-scrollbar">
          <Show when={mountPanel("browser")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsBrowser />
            </Suspense>
          </Show>
        </Tabs.Content>
        {/* 之前只有 Trigger 没有 Content：点「电脑控制」时整块面板是空白。 */}
        <Tabs.Content forceMount data-category="computer" value="computer" class="no-scrollbar">
          <Show when={mountPanel("computer")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsComputer />
            </Suspense>
          </Show>
        </Tabs.Content>
        <Tabs.Content forceMount data-category="voice" value="voice" class="no-scrollbar">
          <Show when={mountPanel("voice")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsVoice />
            </Suspense>
          </Show>
        </Tabs.Content>
        <Tabs.Content forceMount data-category="keybinds" value="keybinds" class="no-scrollbar">
          <Show when={mountPanel("keybinds")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsKeybinds />
            </Suspense>
          </Show>
        </Tabs.Content>
        <Tabs.Content forceMount data-category="extensions" value="extensions" class="no-scrollbar">
          <Show when={mountPanel("extensions")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsExtensions directory={directory()} tab={extensionTab()} onChange={setExtensionTab} />
            </Suspense>
          </Show>
        </Tabs.Content>
        <Tabs.Content forceMount data-category="memory" value="memory" class="no-scrollbar">
          <Show when={mountPanel("memory")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsMemoryEvolution directory={directory()} />
            </Suspense>
          </Show>
        </Tabs.Content>
        <Tabs.Content forceMount data-category="commands" value="commands" class="no-scrollbar">
          <Show when={mountPanel("commands")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsCommands directory={directory()} />
            </Suspense>
          </Show>
        </Tabs.Content>
        <Tabs.Content forceMount data-category="hooks" value="hooks" class="no-scrollbar">
          <Show when={mountPanel("hooks")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsHooks directory={directory()} />
            </Suspense>
          </Show>
        </Tabs.Content>
        <Tabs.Content forceMount data-category="rules" value="rules" class="no-scrollbar">
          <Show when={mountPanel("rules")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsRules directory={directory()} />
            </Suspense>
          </Show>
        </Tabs.Content>
        <Tabs.Content forceMount data-category="automation" value="automation" class="no-scrollbar">
          <Show when={mountPanel("automation")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsAutomation />
            </Suspense>
          </Show>
        </Tabs.Content>
        <Tabs.Content forceMount data-category="arena" value="arena" class="no-scrollbar">
          <Show when={mountPanel("arena")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsArena />
            </Suspense>
          </Show>
        </Tabs.Content>
        <Tabs.Content forceMount data-category="usage" value="usage" class="no-scrollbar">
          <Show when={mountPanel("usage")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsUsage directory={directory()} />
            </Suspense>
          </Show>
        </Tabs.Content>
        <Tabs.Content forceMount data-category="data" value="data" class="no-scrollbar">
          <Show when={mountPanel("data")}>
            <Suspense fallback={<SettingsPanelFallback />}>
              <SettingsData />
            </Suspense>
          </Show>
        </Tabs.Content>
      </Tabs>
    </div>
  )
}
