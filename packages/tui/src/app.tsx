import { render, TimeToFirstDraw, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { registerNovaWaySpinner } from "./component/register-spinner"
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { Deferred, Effect } from "effect"
import { Global } from "@novaway/core/global"
import { Flag } from "@novaway/core/flag/flag"
import { InstallationVersion } from "@novaway/core/installation/version"
import { rawClient } from "./util/raw-client"
import { ClipboardProvider, useClipboard } from "./context/clipboard"
import { ExitProvider, useExit } from "./context/exit"
import { EpilogueProvider } from "./context/epilogue"
import * as Selection from "./util/selection"
import { setIconStyle, ICON_STYLES, icon, type IconStyle } from "./util/panel-icons"
import { createCliRenderer, MouseButton } from "@opentui/core"
import { RouteProvider, useRoute } from "./context/route"
import {
  Switch,
  Match,
  createEffect,
  createMemo,
  ErrorBoundary,
  createSignal,
  onMount,
  onCleanup,
  batch,
  Show,
  on,
} from "solid-js"
import { TuiPathsProvider, TuiStartupProvider, TuiTerminalEnvironmentProvider, useTuiStartup } from "./context/runtime"
import { DialogProvider, useDialog } from "./ui/dialog"
import { DialogProvider as DialogProviderList } from "./component/dialog-provider"
import { ErrorComponent } from "./component/error-component"
import { PluginRouteMissing } from "./component/plugin-route-missing"
import { ProjectProvider, useProject } from "./context/project"
import { EditorContextProvider } from "./context/editor"
import { useEvent } from "./context/event"
import { SDKProvider, useSDK } from "./context/sdk"
import { StartupLoading } from "./component/startup-loading"
import { SyncProvider, useSync } from "./context/sync"
import { DataProvider } from "./context/data"
import { LocationProvider } from "./context/location"
import { LocalProvider, useLocal } from "./context/local"
import { PermissionProvider } from "./context/permission"
import { DialogModel } from "./component/dialog-model"
import { useConnected } from "./component/use-connected"
import { DialogMcp } from "./component/dialog-mcp"
import { DialogWorkbench, WorkbenchPanel } from "./component/dialog-workbench"
import { DialogStatus } from "./component/dialog-status"
import { DialogMarketplace } from "./component/dialog-marketplace"
import { DialogDebug } from "./component/dialog-debug"
import { DialogThemeList } from "./component/dialog-theme-list"
import { DialogHelp } from "./ui/dialog-help"
import { DialogAgent } from "./component/dialog-agent"
import { DialogSessionList } from "./component/dialog-session-list"
import { DialogWorkspaceList } from "./component/dialog-workspace-list"
import { ThemeProvider, useTheme } from "./context/theme"
import { Home } from "./routes/home"
import { Session } from "./routes/session"
import { PromptHistoryProvider } from "./component/prompt/history"
import { FrecencyProvider } from "./component/prompt/frecency"
import { PromptStashProvider } from "./component/prompt/stash"
import { DialogAlert } from "./ui/dialog-alert"
import { DialogConfirm } from "./ui/dialog-confirm"
import { requestAutoApprove } from "./ui/auto-approve"
import { ToastProvider, useToast } from "./ui/toast"
import { isDefaultTitle } from "./util/session"
import { KVProvider, useKV } from "./context/kv"
import * as Model from "./util/model"
import { ArgsProvider, useArgs, type Args } from "./context/args"
import open from "open"
import { PromptRefProvider, usePromptRef } from "./context/prompt"
import { TuiConfigProvider, useTuiConfig, type TuiConfig } from "./config"
import { createTuiApiAdapters } from "./plugin/adapters"
import { createTuiApi } from "./plugin/api"
import { createPluginRuntime, PluginRuntimeProvider, usePluginRuntime, type TuiPluginHost } from "./plugin/runtime"
import { CommandPaletteDialog } from "./component/command-palette"
import {
  COMMAND_PALETTE_COMMAND,
  NOVAWAY_BASE_MODE,
  NovaWayKeymapProvider,
  registerNovaWayKeymap,
  useBindings,
  useNovaWayKeymap,
} from "./keymap"

import type { EventSource } from "./context/sdk"
import { DialogVariant } from "./component/dialog-variant"
import { createTuiAttention } from "./attention"
import * as TuiAudio from "./audio"
import { win32DisableProcessedInput, win32FlushInputBuffer } from "./terminal-win32"
import { destroyRenderer } from "./util/renderer"
import { redraw } from "./util/redraw"
import { redirectConsoleToLog } from "./util/console"
import { cliErrorMessage, errorFormat } from "./util/error"

registerNovaWaySpinner()

const appGlobalBindingCommands = [
  // 重绘是**恢复手段**,所以必须挂在全局、不带 mode:画花或者某个 mode 被卡住的时候,
  // 挂在 NOVAWAY_BASE_MODE 上的键位恰好是那批失效的,重绘键不能跟它们一起哑掉。
  "app.redraw",
  "session.list",
  "session.new",
  "session.quick_switch.1",
  "session.quick_switch.2",
  "session.quick_switch.3",
  "session.quick_switch.4",
  "session.quick_switch.5",
  "session.quick_switch.6",
  "session.quick_switch.7",
  "session.quick_switch.8",
  "session.quick_switch.9",
  "memory.review",
  "evolution.review",
] as const

const appBindingCommands = [
  "command.palette.show",
  "model.list",
  "model.cycle_recent",
  "model.cycle_recent_reverse",
  "model.cycle_favorite",
  "model.cycle_favorite_reverse",
  "agent.list",
  "mcp.list",
  "agent.cycle",
  "agent.cycle.reverse",
  "variant.cycle",
  "variant.list",
  "provider.connect",
  "novaway.status",
  "novaway.marketplace",
  "novaway.debug",
  "workbench.open",
  "goal.open",
  "theme.switch",
  "theme.switch_mode",
  "theme.mode.lock",
  "help.show",
  "docs.open",
  "diff.open",
  "workspace.list",
  "app.debug",
  "app.console",
  "app.heap_snapshot",
  "terminal.suspend",
  "terminal.title.toggle",
  "app.toggle.animations",
  "app.toggle.file_context",
  "app.toggle.diffwrap",
  "app.toggle.paste_summary",
  "app.toggle.session_directory_filter",
] as const

export type TuiInput = {
  url: string
  args: Args
  config: TuiConfig.Resolved
  onSnapshot?: () => Promise<string[]>
  directory?: string
  fetch?: typeof fetch
  headers?: RequestInit["headers"]
  events?: EventSource
  pluginHost: TuiPluginHost
}

function errorMessage(error: unknown) {
  if (
    typeof error === "object" &&
    error !== null &&
    "data" in error &&
    typeof error.data === "object" &&
    error.data !== null &&
    "message" in error.data &&
    typeof error.data.message === "string"
  ) {
    return error.data.message
  }
  return error instanceof Error ? error.message : String(error)
}

function isVersionGreater(left: string, right: string) {
  const parse = (value: string) => {
    const [core, prerelease] = value.replace(/^v/, "").split("-", 2)
    return { core: core.split(".").map((part) => Number.parseInt(part, 10) || 0), prerelease }
  }
  const a = parse(left)
  const b = parse(right)
  for (let index = 0; index < Math.max(a.core.length, b.core.length); index++) {
    const difference = (a.core[index] ?? 0) - (b.core[index] ?? 0)
    if (difference) return difference > 0
  }
  if (a.prerelease === b.prerelease) return false
  if (!a.prerelease) return true
  if (!b.prerelease) return false
  return a.prerelease.localeCompare(b.prerelease, undefined, { numeric: true }) > 0
}

export const run = Effect.fn("Tui.run")(function* (input: TuiInput) {
  const global = yield* Global.Service
  // 必须在 createCliRenderer 之前接管 console:alternate-screen 模式下 opentui 对外部
  // 输出只有 passthrough,任何 console.log/warn/error 都会直写终端,一个 "\n" 就把
  // 物理屏幕上滚一行,画面从此和 renderer 记的状态错位(顶部标签栏消失、ctrl+l 才能救)。
  // 逃生口 NOVAWAY_TUI_STDOUT=1 恢复直写,用来排日志系统自身的问题。
  if (!Flag.NOVAWAY_TUI_STDOUT) redirectConsoleToLog(global.log)
  // 落定图标风格(nerdfont/emoji/ascii);渲染期 icon()/fileIcon() 据此取值。
  setIconStyle(input.config.icons)
  const exit = { epilogue: undefined as string | undefined, reason: undefined as unknown }
  const result = yield* Effect.scoped(
    Effect.gen(function* () {
      const renderer = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            createCliRenderer({
              externalOutputMode: "passthrough",
              targetFps: 60,
              gatherStats: false,
              exitOnCtrlC: false,
              useKittyKeyboard: {},
              autoFocus: false,
              openConsoleOnError: false,
              useMouse: !Flag.NOVAWAY_DISABLE_MOUSE && input.config.mouse,
              consoleOptions: {
                keyBindings: [{ name: "y", ctrl: true, action: "copy-selection" }],
              },
            }),
          catch: (error) => (error instanceof Error ? error : new Error(String(error))),
        }),
        (renderer) =>
          Effect.sync(() => {
            destroyRenderer(renderer)
          }),
      )
      win32DisableProcessedInput()
      const keymap = createDefaultOpenTuiKeymap(renderer)
      yield* Effect.acquireRelease(
        Effect.sync(() => registerNovaWayKeymap(keymap, renderer, input.config)),
        (unregister) => Effect.sync(unregister),
      )
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          try {
            await input.pluginHost.dispose()
          } catch (error) {
            console.error("Failed to dispose TUI plugins", error)
          }
        }),
      )
      yield* Effect.addFinalizer(() => Effect.sync(TuiAudio.dispose))
      const shutdown = yield* Deferred.make<unknown>()
      const onSighup = () => destroyRenderer(renderer)
      yield* Effect.acquireRelease(
        Effect.sync(() => process.on("SIGHUP", onSighup)),
        () => Effect.sync(() => process.off("SIGHUP", onSighup)),
      )
      renderer.once("destroy", () => Deferred.doneUnsafe(shutdown, Effect.void))
      const pluginRuntime = createPluginRuntime()

      yield* Effect.tryPromise(async () => {
        // Prewarm palette before ThemeProvider mounts so `system` theme avoids a first-paint fallback flash.
        void renderer.getPalette({ size: 16 }).catch(() => undefined)
        const mode = (await renderer.waitForThemeMode(1000)) ?? "dark"
        if (renderer.isDestroyed) return

        await render(() => {
          return (
            <ExitProvider
              exit={(reason) => {
                if (renderer.isDestroyed) return
                exit.reason = reason
                destroyRenderer(renderer)
              }}
            >
              <EpilogueProvider set={(value) => (exit.epilogue = value)}>
                <ErrorBoundary fallback={(error, reset) => <ErrorComponent error={error} reset={reset} mode={mode} />}>
                  <TuiPathsProvider
                    value={{
                      cwd: process.cwd(),
                      home: global.home,
                      state: global.state,
                      worktree: global.data + "/worktree",
                    }}
                  >
                    <TuiTerminalEnvironmentProvider
                      value={{
                        platform: process.platform,
                        multiplexer: process.env.TMUX ? "tmux" : process.env.STY ? "screen" : undefined,
                        displayServer: process.env.WAYLAND_DISPLAY
                          ? "wayland"
                          : process.env.DISPLAY
                            ? "x11"
                            : undefined,
                      }}
                    >
                      <TuiStartupProvider
                        value={{
                          initialRoute: process.env.NOVAWAY_ROUTE ? JSON.parse(process.env.NOVAWAY_ROUTE) : undefined,
                          skipInitialLoading: Boolean(process.env.NOVAWAY_FAST_BOOT),
                        }}
                      >
                        <ClipboardProvider>
                          <NovaWayKeymapProvider keymap={keymap}>
                            <ArgsProvider {...input.args}>
                              <KVProvider>
                                <ToastProvider>
                                  <RouteProvider
                                    initialRoute={
                                      input.args.continue
                                        ? {
                                            type: "session",
                                            sessionID: "dummy",
                                          }
                                        : undefined
                                    }
                                  >
                                    <TuiConfigProvider config={input.config}>
                                      <PluginRuntimeProvider value={pluginRuntime}>
                                        <SDKProvider
                                          url={input.url}
                                          directory={input.directory}
                                          fetch={input.fetch}
                                          headers={input.headers}
                                          events={input.events}
                                        >
                                          <PermissionProvider>
                                            <ProjectProvider>
                                              <SyncProvider>
                                                <DataProvider>
                                                  <ThemeProvider mode={mode}>
                                                    <LocalProvider>
                                                      <PromptStashProvider>
                                                        <DialogProvider>
                                                          <FrecencyProvider>
                                                            <PromptHistoryProvider>
                                                              <PromptRefProvider>
                                                                <EditorContextProvider>
                                                                  <LocationProvider>
                                                                    <App
                                                                      onSnapshot={input.onSnapshot}
                                                                      pluginHost={input.pluginHost}
                                                                    />
                                                                  </LocationProvider>
                                                                </EditorContextProvider>
                                                              </PromptRefProvider>
                                                            </PromptHistoryProvider>
                                                          </FrecencyProvider>
                                                        </DialogProvider>
                                                      </PromptStashProvider>
                                                    </LocalProvider>
                                                  </ThemeProvider>
                                                </DataProvider>
                                              </SyncProvider>
                                            </ProjectProvider>
                                          </PermissionProvider>
                                        </SDKProvider>
                                      </PluginRuntimeProvider>
                                    </TuiConfigProvider>
                                  </RouteProvider>
                                </ToastProvider>
                              </KVProvider>
                            </ArgsProvider>
                          </NovaWayKeymapProvider>
                        </ClipboardProvider>
                      </TuiStartupProvider>
                    </TuiTerminalEnvironmentProvider>
                  </TuiPathsProvider>
                </ErrorBoundary>
              </EpilogueProvider>
            </ExitProvider>
          )
        }, renderer)
      })
      yield* Deferred.await(shutdown)
      return { epilogue: exit.epilogue, reason: exit.reason }
    }),
  )
  yield* Effect.sync(() => {
    win32FlushInputBuffer()
    if (result.reason !== undefined)
      process.stderr.write((cliErrorMessage(result.reason) ?? errorFormat(result.reason)) + "\n")
    if (result.epilogue) process.stdout.write(result.epilogue + "\n")
  })
})

function App(props: { onSnapshot?: () => Promise<string[]>; pluginHost: TuiPluginHost }) {
  const startup = useTuiStartup()
  const tuiConfig = useTuiConfig()
  const route = useRoute()
  const dimensions = useTerminalDimensions()
  const renderer = useRenderer()
  const dialog = useDialog()
  const local = useLocal()
  const kv = useKV()
  // 图标风格优先用 kv 持久化的 /icon 选择,否则回落到 tui 配置;校验后再落定。
  onMount(() => {
    const saved = kv.get("icons", tuiConfig.icons)
    if (ICON_STYLES.includes(saved as IconStyle)) setIconStyle(saved as IconStyle)
  })
  // 首帧有可能是按兜底尺寸(80x24)画出来的:renderer 在终端报出真实尺寸之前就已经
  // 进了 alternate screen,而之后 SIGWINCH 是唯一的 resize 来源、且相同尺寸直接 return,
  // 于是没有任何自愈路径 —— 这就是"开终端时显示不全,拉一下窗口才好"。
  // 这里挂载后核对一次真实尺寸,不一致才补一次 resize;一致就什么都不做,不会白闪。
  onMount(() => {
    const width = process.stdout.columns
    const height = process.stdout.rows
    if (!width || !height) return
    if (width === renderer.terminalWidth && height === renderer.terminalHeight) return
    renderer.resize(width, height)
  })
  const keymap = useNovaWayKeymap()
  const event = useEvent()
  const sdk = useSDK()
  const toast = useToast()
  const themeState = useTheme()
  const { theme, mode, setMode, locked, lock, unlock } = themeState
  const sync = useSync()
  const project = useProject()
  const exit = useExit()
  const promptRef = usePromptRef()
  const pluginRuntime = usePluginRuntime()
  const attention = createTuiAttention({ renderer, config: tuiConfig, kv })
  const clipboard = useClipboard()

  const api = createTuiApi(
    createTuiApiAdapters({
      version: InstallationVersion,
      tuiConfig,
      dialog,
      keymap,
      kv,
      route,
      routes: pluginRuntime.routes,
      event,
      sdk,
      sync,
      theme: themeState,
      toast,
      renderer,
      attention,
      Slot: pluginRuntime.Slot,
    }),
  )
  const [ready, setReady] = createSignal(false)
  props.pluginHost
    .start({
      api,
      config: tuiConfig,
      runtime: pluginRuntime,
      dispose: () => attention.dispose(),
    })
    .catch((error) => {
      console.error("Failed to load TUI plugins", error)
    })
    .finally(() => {
      setReady(true)
    })

  // Let selection copy/dismiss win ahead of normal bindings when explicit copy is required.
  const offSelectionKeys = keymap.intercept(
    "key",
    ({ event }) => {
      if (!Flag.NOVAWAY_EXPERIMENTAL_DISABLE_COPY_ON_SELECT) return
      Selection.handleSelectionKey(renderer, toast, event, clipboard)
    },
    { priority: 1 },
  )
  onCleanup(() => {
    offSelectionKeys()
    attention.dispose()
  })

  // Wire up console copy-to-clipboard via opentui's onCopySelection callback
  renderer.console.onCopySelection = async (text: string) => {
    if (!text || text.length === 0) return

    await clipboard
      .write?.(text)
      .then(() => toast.show({ message: "已复制到剪贴板", variant: "info" }))
      .catch(toast.error)

    renderer.clearSelection()
  }
  const [terminalTitleEnabled, setTerminalTitleEnabled] = createSignal(kv.get("terminal_title_enabled", true))
  const [pasteSummaryEnabled, setPasteSummaryEnabled] = createSignal(
    kv.get("paste_summary_enabled", !sync.data.config.experimental?.disable_paste_summary),
  )

  // Update terminal window title based on current route and session
  createEffect(() => {
    if (!terminalTitleEnabled() || Flag.NOVAWAY_DISABLE_TERMINAL_TITLE) return

    if (route.data.type === "home") {
      renderer.setTerminalTitle("NovaWay")
      return
    }

    if (route.data.type === "session") {
      const session = sync.session.get(route.data.sessionID)
      if (!session || isDefaultTitle(session.title)) {
        renderer.setTerminalTitle("NovaWay")
        return
      }

      const title = session.title.length > 40 ? session.title.slice(0, 37) + "..." : session.title
      renderer.setTerminalTitle(`OC | ${title}`)
      return
    }

    if (route.data.type === "plugin") {
      renderer.setTerminalTitle(`OC | ${route.data.id}`)
    }
  })

  const args = useArgs()
  onMount(() => {
    batch(() => {
      if (args.agent) local.agent.set(args.agent)
      if (args.model) {
        const { providerID, modelID } = Model.parse(args.model)
        if (!providerID || !modelID)
          return toast.show({
            variant: "warning",
            message: `Invalid model format: ${args.model}`,
            duration: 3000,
          })
        local.model.set({ providerID, modelID }, { recent: true })
      }
      if (args.sessionID && !args.fork) {
        route.navigate({
          type: "session",
          sessionID: args.sessionID,
        })
      }
    })
  })

  let continued = false
  createEffect(() => {
    // When using -c, session list is loaded in blocking phase, so we can navigate at "partial"
    if (continued || sync.status === "loading" || !args.continue) return
    const match = sync.data.session
      .toSorted((a, b) => b.time.updated - a.time.updated)
      .find((x) => x.parentID === undefined)?.id
    if (match) {
      continued = true
      if (args.fork) {
        void sdk.client.session.fork({ sessionID: match }).then((result) => {
          if (result.data?.id) {
            route.navigate({ type: "session", sessionID: result.data.id })
          } else {
            toast.show({ message: "分叉会话失败", variant: "error" })
          }
        })
      } else {
        route.navigate({ type: "session", sessionID: match })
      }
    }
  })

  // Handle --session with --fork: wait for sync to be fully complete before forking
  // (session list loads in non-blocking phase for --session, so we must wait for "complete"
  // to avoid a race where reconcile overwrites the newly forked session)
  let forked = false
  createEffect(() => {
    if (forked || sync.status !== "complete" || !args.sessionID || !args.fork) return
    forked = true
    void sdk.client.session.fork({ sessionID: args.sessionID }).then((result) => {
      if (result.data?.id) {
        route.navigate({ type: "session", sessionID: result.data.id })
      } else {
        toast.show({ message: "Failed to fork session", variant: "error" })
      }
    })
  })

  createEffect(
    on(
      () => sync.status === "complete" && sync.data.provider.length === 0,
      (isEmpty, wasEmpty) => {
        // only trigger when we transition into an empty-provider state
        if (!isEmpty || wasEmpty) return
        dialog.replace(() => <DialogProviderList />)
      },
    ),
  )

  const connected = useConnected()
  // 后台并行子代理开关的当前状态:全局配置优先,回退服务端能力位。
  // 提取成 memo 是为了让斜杠面板/命令面板的说明能直接写"当前已开启/已关闭"。
  const backgroundSubagentsEnabled = createMemo(
    () =>
      ((sync.data.config.experimental as Record<string, unknown> | undefined)?.background_subagents as
        | boolean
        | undefined) ??
      sync.data.capabilities.experimentalBackgroundSubagents ??
      true,
  )
  const currentWorktreeWorkspace = createMemo(() => {
    const workspaceID = project.workspace.current()
    if (!workspaceID) return
    const workspace = project.workspace.get(workspaceID)
    if (workspace?.type !== "worktree" || !workspace.directory) return
    return workspace
  })
  /**
   * 更新到最新版:确认 → sdk.client.global.upgrade → 提示重启 → 退出。
   *
   * 这一段原先只长在 `installation.update-available` 事件处理器里(服务端主动报新版本时弹),
   * 于是「没有新版本事件、但用户就是想更新」在 TUI 里没有任何入口 —— 提示卡上那颗「升级」
   * 按钮派发的正是这条 `app.upgrade` 命令。它做的是**进程内**的更新(服务端换自己的二进制),
   * 和在 shell 里另起一个 `NovaWay upgrade` 是同一件事,但 TUI 不需要为此发明外部命令通道。
   *
   * `version` 省略 = 升到最新(SDK 的 `/global/upgrade` 里 target 可省);给了就是升到那一个
   * 版本 —— 事件路径必须给,否则用户看到的提示和实际装的版本对不上。
   */
  const runUpgrade = async (version?: string) => {
    const choice = await DialogConfirm.show(
      dialog,
      "发现新版本",
      version ? `新版本 v${version} 已发布，现在更新吗？` : "现在更新到最新版本吗？",
      "跳过",
    )

    if (choice === false) {
      // 「跳过」只在知道是哪个版本时才有意义(那是事件路径);命令路径没有版本号可跳。
      if (version) kv.set("skipped_version", version)
      return
    }

    if (choice !== true) return

    toast.show({
      variant: "info",
      message: version ? `正在更新到 v${version}...` : "正在更新到最新版本...",
      duration: 30000,
    })

    const result = await sdk.client.global.upgrade(version ? { target: version } : undefined)

    if (result.error || !result.data?.success) {
      toast.show({
        variant: "error",
        title: "更新失败",
        message: "更新失败",
        duration: 10000,
      })
      return
    }

    await DialogAlert.show(dialog, "更新完成", `已成功更新到 NovaWay v${result.data.version}。请重启应用程序。`)

    void exit()
  }

  const appCommands = createMemo(() =>
    [
      {
        name: COMMAND_PALETTE_COMMAND,
        title: "显示命令面板",
        category: "系统",
        hidden: true,
        run: () => {
          dialog.replace(() => <CommandPaletteDialog />)
        },
      },
      {
        name: "session.list",
        title: "会话记录:浏览并切换历史会话",
        category: "会话",
        suggested: sync.data.session.length > 0,
        slashName: "sessions",
        slashAliases: ["resume", "continue"],
        run: () => {
          dialog.replace(() => <DialogSessionList />)
        },
      },
      {
        name: "session.new",
        title: "新建会话",
        suggested: route.data.type === "session",
        category: "会话",
        slashName: "new",
        slashAliases: ["clear"],
        run: () => {
          route.navigate({
            type: "home",
          })
          dialog.clear()
        },
      },
      {
        name: "workspace.copy_path",
        title: "复制工作目录路径",
        category: "工作区",
        enabled: () => currentWorktreeWorkspace() !== undefined,
        run: async () => {
          const workspace = currentWorktreeWorkspace()
          if (!workspace?.directory) return
          await clipboard
            .write?.(workspace.directory)
            .then(() => toast.show({ message: "工作目录路径已复制", variant: "info" }))
            .catch(toast.error)
          dialog.clear()
        },
      },
      {
        name: "workspace.list",
        title: "管理工作区",
        category: "工作区",
        hidden: !Flag.NOVAWAY_EXPERIMENTAL_WORKSPACES,
        slashName: "workspaces",
        run: () => {
          dialog.replace(() => <DialogWorkspaceList />)
        },
      },
      ...Array.from({ length: 9 }, (_, i) => ({
        name: `session.quick_switch.${i + 1}`,
        title: `切换到快速槽位 ${i + 1} 的会话`,
        category: "会话",
        hidden: true,
        run: () => {
          local.session.quickSwitch(i + 1)
        },
      })),
      {
        name: "model.list",
        // Auto 开时,/模型 变成"关闭 Auto";关掉后才是普通的模型选择入口。
        title: local.model.autoMode() ? "关闭 Auto(当前使用内置 Auto 模型)" : "切换模型",
        suggested: true,
        category: "代理",
        slashName: "models",
        slashAliases: ["mo"],
        run: () => {
          if (local.model.autoMode()) {
            local.model.setAutoMode(false)
            toast.show({
              title: "Auto 已关闭",
              message: "已切回手动模式,请在下方选择具体模型。",
              variant: "info",
            })
          }
          dialog.replace(() => <DialogModel />)
        },
      },
      {
        name: "model.cycle_recent",
        title: "循环切换模型",
        category: "代理",
        hidden: true,
        run: () => {
          local.model.cycle(1)
        },
      },
      {
        name: "model.cycle_recent_reverse",
        title: "反向循环切换模型",
        category: "代理",
        hidden: true,
        run: () => {
          local.model.cycle(-1)
        },
      },
      {
        name: "model.cycle_favorite",
        title: "循环切换收藏模型",
        category: "代理",
        hidden: true,
        run: () => {
          local.model.cycleFavorite(1)
        },
      },
      {
        name: "model.cycle_favorite_reverse",
        title: "反向循环切换收藏模型",
        category: "代理",
        hidden: true,
        run: () => {
          local.model.cycleFavorite(-1)
        },
      },
      {
        name: "agent.list",
        title: "切换代理",
        category: "代理",
        slashName: "agents",
        run: () => {
          dialog.replace(() => <DialogAgent />)
        },
      },
      {
        name: "mcp.list",
        title: "切换 MCP 服务",
        category: "代理",
        slashName: "mcps",
        run: () => {
          dialog.replace(() => <DialogMcp />)
        },
      },
      {
        name: "agent.cycle",
        title: "循环切换代理",
        category: "代理",
        hidden: true,
        run: () => {
          local.agent.move(1)
        },
      },
      {
        name: "variant.cycle",
        title: "循环切换变体",
        category: "代理",
        run: () => {
          local.model.variant.cycle()
        },
      },
      {
        name: "variant.list",
        title: "切换模型变体",
        category: "代理",
        hidden: local.model.variant.list().length === 0,
        slashName: "variants",
        run: () => {
          if (local.model.variant.list().length === 0) {
            return toast.show({
              title: "没有可用的变体",
              message: "当前模型不支持任何变体。",
              variant: "info",
            })
          }
          dialog.replace(() => <DialogVariant />)
        },
      },
      {
        name: "agent.cycle.reverse",
        title: "反向循环切换代理",
        category: "代理",
        hidden: true,
        run: () => {
          local.agent.move(-1)
        },
      },
      {
        name: "provider.connect",
        title: "连接提供商",
        suggested: !connected(),
        slashName: "connect",
        run: () => {
          dialog.replace(() => <DialogProviderList />)
        },
        category: "提供商",
      },
      {
        name: "novaway.status",
        title: "查看状态",
        slashName: "status",
        run: () => {
          dialog.replace(() => <DialogStatus />)
        },
        category: "系统",
      },
      {
        name: "novaway.marketplace",
        title: "查看插件市场操作",
        slashName: "marketplace",
        run: () => {
          dialog.replace(() => <DialogMarketplace />)
        },
        category: "系统",
      },
      {
        name: "novaway.debug",
        title: "查看调试信息",
        slashName: "debug",
        run: () => {
          dialog.replace(() => <DialogDebug />)
        },
        category: "系统",
      },
      {
        name: "goal.open",
        title: "管理当前会话目标",
        category: "系统",
        slashName: "goal",
        run: () => {
          const session = route.data.type === "session" ? sync.session.get(route.data.sessionID) : undefined
          dialog.replace(() => (
            <WorkbenchPanel view="goal" directory={session?.directory ?? project.instance.directory()} sessionID={session?.id} />
          ))
        },
      },
      {
        name: "workbench.open",
        title: "打开工具工作台",
        category: "系统",
        slashName: "workbench",
        slashAliases: ["工具箱", "工作台"],
        run: () => {
          const session = route.data.type === "session" ? sync.session.get(route.data.sessionID) : undefined
          dialog.replace(() => (
            <DialogWorkbench directory={session?.directory ?? project.instance.directory()} sessionID={session?.id} />
          ))
        },
      },
      {
        name: "theme.switch",
        title: "切换主题",
        slashName: "themes",
        run: () => {
          dialog.replace(() => <DialogThemeList />)
        },
        category: "系统",
      },
      {
        name: "theme.switch_mode",
        title: mode() === "dark" ? "切换到浅色模式" : "切换到深色模式",
        slashName: "theme-mode",
        slashAliases: ["mode", "dark", "light"],
        run: () => {
          setMode(mode() === "dark" ? "light" : "dark")
          dialog.clear()
        },
        category: "系统",
      },
      {
        name: "theme.mode.lock",
        title: locked() ? "解锁主题模式" : "锁定主题模式",
        slashName: "theme-lock",
        slashAliases: ["lock", "theme_lock"],
        run: () => {
          if (locked()) unlock()
          else lock()
          dialog.clear()
        },
        category: "系统",
      },
      {
        name: "icon.style",
        title: `${icon("hub")} 切换图标风格`,
        category: "外观",
        slashName: "icon",
        run: async () => {
          // 弹出选择器:上下移动即时预览,回车确认并持久化到 kv。
          const { DialogIconList } = await import("./component/dialog-icon-list")
          dialog.replace(() => <DialogIconList />)
        },
      },
      {
        name: "background.subagents.toggle",
        title: `${icon("orchestrator")} 后台并行子代理`,
        // 开关状态放在说明里,斜杠面板/命令面板都会显示在命令名后面。
        desc: backgroundSubagentsEnabled() ? "当前已开启 · 回车关闭" : "当前已关闭 · 回车开启",
        category: "外观",
        slashName: "background-subagents",
        slashAliases: ["background", "parallel"],
        run: async () => {
          // 真开关:写入【全局】配置 experimental.background_subagents 并持久化(全局 novaway.json,加载器会读回、写后失效缓存)。
          // 注意:必须走 global.config.update(写全局 novaway.json),而非 config.update(写项目 config.json,加载器不读)。
          const next = !backgroundSubagentsEnabled()
          try {
            await sdk.client.global.config.update({ config: { experimental: { background_subagents: next } } } as any)
            toast.show({
              variant: next ? "success" : "info",
              message: next
                ? "后台并行子代理:已开启(子代理可异步并行执行,已持久化)"
                : "后台并行子代理:已关闭(子代理仅前台顺序执行,已持久化)",
            })
          } catch (e) {
            toast.error(e)
          }
        },
      },
      {
        name: "help.show",
        title: "帮助",
        slashName: "help",
        run: () => {
          dialog.replace(() => <DialogHelp />)
        },
        category: "系统",
      },
      {
        name: "docs.open",
        title: "打开文档",
        slashName: "docs",
        slashAliases: ["文档", "documentation"],
        run: () => {
          open("https://novaway.ai/docs").catch(() => {})
          dialog.clear()
        },
        category: "系统",
      },
      {
        name: "app.exit",
        title: "退出应用",
        slashName: "exit",
        slashAliases: ["quit", "q"],
        run: () => exit(),
        category: "系统",
      },
      {
        name: "app.upgrade",
        title: "更新到最新版本",
        category: "系统",
        slashName: "upgrade",
        run: async () => {
          await runUpgrade()
          dialog.clear()
        },
      },
      {
        name: "app.debug",
        title: "切换调试面板",
        slashName: "debug-panel",
        slashAliases: ["debugpanel", "debug_panel"],
        category: "系统",
        run: () => {
          renderer.toggleDebugOverlay()
          dialog.clear()
        },
      },
      {
        name: "app.console",
        title: "切换控制台",
        category: "系统",
        run: () => {
          renderer.console.toggle()
          dialog.clear()
        },
      },
      {
        name: "app.heap_snapshot",
        title: "生成堆快照",
        category: "系统",
        run: async () => {
          const files = await props.onSnapshot?.()
          toast.show({
            variant: "info",
            message: `堆快照已写入 ${files?.join(", ")}`,
            duration: 5000,
          })
          dialog.clear()
        },
      },
      {
        name: "app.redraw",
        title: "重绘界面",
        slashName: "redraw",
        category: "系统",
        run: () => {
          redraw(renderer)
          dialog.clear()
        },
      },
      {
        name: "terminal.suspend",
        title: "挂起终端",
        category: "系统",
        hidden: true,
        enabled: process.platform !== "win32",
        run: () => {
          renderer.suspend()
          process.once("SIGCONT", () => renderer.resume())
          process.kill(0, "SIGTSTP")
        },
      },
      {
        name: "terminal.title.toggle",
        title: terminalTitleEnabled() ? "禁用终端标题" : "启用终端标题",
        category: "系统",
        run: () => {
          setTerminalTitleEnabled((prev) => {
            const next = !prev
            kv.set("terminal_title_enabled", next)
            if (!next) renderer.setTerminalTitle("")
            return next
          })
          dialog.clear()
        },
      },
      {
        name: "app.toggle.animations",
        title: kv.get("animations_enabled", true) ? "禁用动画" : "启用动画",
        category: "系统",
        run: () => {
          kv.set("animations_enabled", !kv.get("animations_enabled", true))
          dialog.clear()
        },
      },
      {
        name: "app.toggle.file_context",
        title: kv.get("file_context_enabled", true) ? "禁用文件上下文" : "启用文件上下文",
        category: "系统",
        run: () => {
          kv.set("file_context_enabled", !kv.get("file_context_enabled", true))
          dialog.clear()
        },
      },
      {
        name: "app.toggle.diffwrap",
        title: kv.get("diff_wrap_mode", "word") === "word" ? "禁用差异换行" : "启用差异换行",
        category: "系统",
        run: () => {
          const current = kv.get("diff_wrap_mode", "word")
          kv.set("diff_wrap_mode", current === "word" ? "none" : "word")
          dialog.clear()
        },
      },
      {
        name: "app.toggle.paste_summary",
        title: pasteSummaryEnabled() ? "禁用粘贴摘要" : "启用粘贴摘要",
        category: "系统",
        run: () => {
          setPasteSummaryEnabled((prev) => {
            const next = !prev
            kv.set("paste_summary_enabled", next)
            return next
          })
          dialog.clear()
        },
      },
      {
        name: "app.toggle.session_directory_filter",
        title: kv.get("session_directory_filter_enabled", true) ? "禁用会话目录过滤" : "启用会话目录过滤",
        category: "系统",
        run: async () => {
          kv.set("session_directory_filter_enabled", !kv.get("session_directory_filter_enabled", true))
          await sync.session.refresh()
          dialog.clear()
        },
      },
      {
        name: "permission.mode",
        title: local.permission.mode === "auto" ? "禁用自动批准权限" : "启用自动批准权限",
        category: "系统",
        run: async () => {
          // 关掉是安全动作,直接生效。
          if (local.permission.mode === "auto") {
            local.permission.set("normal")
            dialog.clear()
            return
          }
          // 开启要过确认,且走的是**输入卡右上角那颗开关同一个闸门**(ui/auto-approve.ts):
          // 各写一份警告文案一定会漂,分开确认则让命令面板变成绕过口,开关那边白确认一次。
          // 这里不再 dialog.clear() —— requestAutoApprove 弹的确认框自己会关掉整层对话框。
          if (await requestAutoApprove(dialog)) local.permission.set("auto")
        },
      },
    ].map((command) => ({
      namespace: "palette",
      ...command,
    })),
  )

  useBindings(() => ({
    commands: appCommands(),
  }))

  useBindings(() => ({
    mode: NOVAWAY_BASE_MODE,
    bindings: tuiConfig.keybinds.gather("app", appBindingCommands),
  }))

  useBindings(() => ({
    bindings: tuiConfig.keybinds.gather("app.global", appGlobalBindingCommands),
  }))

  useBindings(() => ({
    mode: NOVAWAY_BASE_MODE,
    enabled: () => {
      const current = promptRef.current
      if (!current?.focused) return true
      return current.current.input === ""
    },
    bindings: tuiConfig.keybinds.gather("app_exit", ["app.exit"]),
  }))

  event.on("tui.command.execute", (evt, { workspace }) => {
    if (workspace !== project.workspace.current()) return
    keymap.dispatchCommand(evt.properties.command)
  })

  event.on("tui.toast.show", (evt, { workspace }) => {
    if (workspace !== project.workspace.current()) return
    toast.show({
      title: evt.properties.title,
      message: evt.properties.message,
      variant: evt.properties.variant,
      duration: evt.properties.duration,
    })
  })

  event.on("tui.session.select", (evt, { workspace }) => {
    if (workspace !== project.workspace.current()) return
    route.navigate({
      type: "session",
      sessionID: evt.properties.sessionID,
    })
  })

  event.on("session.deleted", (evt) => {
    if (route.data.type === "session" && route.data.sessionID === evt.properties.info.id) {
      route.navigate({ type: "home" })
      toast.show({
        variant: "info",
        message: "当前会话已被删除",
      })
    }
  })

  event.on("session.error", (evt, { workspace }) => {
    if (workspace !== project.workspace.current()) return
    const error = evt.properties.error
    if (error && typeof error === "object" && error.name === "MessageAbortedError") return
    const message = errorMessage(error)

    toast.show({
      variant: "error",
      message,
      duration: 5000,
    })
  })

  event.on("installation.update-available", async (evt) => {
    console.log("installation.update-available", evt)
    const version = evt.properties.version

    const skipped = kv.get("skipped_version")
    if (skipped && !isVersionGreater(version, skipped)) return

    await runUpgrade(version)
  })

  // 静默自动更新(patch 版本,worker 里跑)的结果反馈。此前成败都无声:失败被 .catch 吞掉,
  // npmmirror 二进制包滞后时 0.1.6→0.1.7 的静默失败实际发生过,用户停在旧版还毫不知情。
  // update-failed 是服务端新加的事件,SDK 类型联合还没重新生成,所以统一走 subscribe
  // 手动收窄,不走类型安全的 event.on。
  event.subscribe((evt) => {
    if (evt.type === "installation.updated") {
      toast.show({
        variant: "success",
        title: "自动更新完成",
        message: `已自动更新到 v${evt.properties.version}，重启后生效`,
        duration: 8000,
      })
      return
    }
    if ((evt.type as string) === "installation.update-failed") {
      const { version, reason } = evt.properties as { version: string; reason: string }
      toast.show({
        variant: "error",
        title: "自动更新失败",
        message: `更新到 v${version} 没成功：${reason}。可稍后运行 novaway upgrade 手动更新`,
        duration: 12000,
      })
    }
  })

  // 版本握手:客户端(二进制)连到的是另一套版本的服务端时(--port/--attach、桌面端
  // sidecar),服务端没有的路由会命中 catch-all 返回 HTML,SDK 直接抛错把会话炸掉。
  // 启动时先探一次 /global/health,不一致就明说,让用户重启服务端,而不是看崩溃屏。
  // health 本身拿不到(旧到连 health 都没有、网络错误)就保持沉默 —— 那种情况怎么
  // 提示都拦不住启动请求,只能靠升级服务端。
  onMount(() => {
    void (async () => {
      const res = await rawClient(sdk.client)
        .get({ url: "/global/health" })
        .catch(() => undefined)
      const serverVersion = (res?.data as { version?: string } | undefined)?.version
      if (!serverVersion || serverVersion === "local" || serverVersion === InstallationVersion) return
      DialogAlert.show(
        dialog,
        "版本不一致",
        `客户端是 v${InstallationVersion}，但连接的服务端是 v${serverVersion}。请重启或升级服务端后再用，否则会报"请求不被支持"。`,
      )
    })()
  })

  const plugin = createMemo(() => {
    if (route.data.type !== "plugin") return
    const render = pluginRuntime.routes.get(route.data.id)
    if (!render) return <PluginRouteMissing id={route.data.id} onHome={() => route.navigate({ type: "home" })} />
    return render({ params: route.data.data })
  })

  return (
    <box
      width={dimensions().width}
      height={dimensions().height}
      flexDirection="column"
      backgroundColor={theme.background}
      onMouseDown={(evt) => {
        if (!Flag.NOVAWAY_EXPERIMENTAL_DISABLE_COPY_ON_SELECT) return
        if (evt.button !== MouseButton.RIGHT) return

        if (!Selection.copy(renderer, toast, clipboard)) return
        evt.preventDefault()
        evt.stopPropagation()
      }}
      onMouseUp={
        !Flag.NOVAWAY_EXPERIMENTAL_DISABLE_COPY_ON_SELECT ? () => Selection.copy(renderer, toast, clipboard) : undefined
      }
    >
      <Show when={Flag.NOVAWAY_SHOW_TTFD}>
        <TimeToFirstDraw />
      </Show>
      <box flexGrow={1} minHeight={0} flexDirection="column">
        <Switch>
          <Match when={route.data.type === "home"}>
            <Home />
          </Match>
          <Match when={route.data.type === "session"}>
            <Show when={route.data.type === "session" ? route.data.sessionID : undefined} keyed>
              {(_) => <Session />}
            </Show>
          </Match>
        </Switch>
        {plugin()}
      </box>
      <box flexShrink={0}>
        <pluginRuntime.Slot name="app_bottom" />
      </box>
      <pluginRuntime.Slot name="app" />
      <Show when={!startup.skipInitialLoading}>
        <StartupLoading ready={ready} />
      </Show>
    </box>
  )
}
