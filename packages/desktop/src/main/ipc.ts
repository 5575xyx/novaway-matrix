import { createSpeechCache, createStreamOwners } from "./speech/stream-owners"
import { createKeepAwake } from "./keep-awake"
import { claimPlatformWebviewRequest } from "./platform/webview-claims"
import { restorePlatformWebviewCookies } from "./platform/webview-cookies"
import { createResourceReportCache } from "./resource-report-cache"
import { writeLocalFileAtomically, writeLocalFileBase64Atomically } from "./conditional-file-write"
import { execFile } from "node:child_process"
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs"
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import os from "node:os"
import { pathToFileURL } from "node:url"
import {
  BrowserWindow,
  Notification,
  app,
  nativeImage,
  powerSaveBlocker,
  clipboard,
  dialog,
  ipcMain,
  screen,
  session,
  shell,
  webContents,
} from "electron"
import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from "electron"

import {
  downloadNativeSpeechModel,
  getNativeSpeechBackends,
  getNativeSpeechModel,
  getNativeSpeechModelStates,
  normalizeNativeSpeechLanguage,
  NativeSpeechSession,
  type NativeSpeechModelId,
} from "./speech/native-speech"
import { copyLocalFileToClipboard, downloadUrlToTempFile } from "./clipboard-file"
import { getFileIconDataUrl, getInstalledEditors, getOfficeApps, openInEditor } from "./editors"

import type {
  InitStep,
  StoreOperation,
  ServerReadyData,
  TitlebarTheme,
  WindowConfig,
  WslConfig,
  ResourceCleanupConfig,
  ResourceLocation,
  ResourceLocationId,
  ResourceReport,
  NotificationPresentation,
} from "../preload/types"
import { getStore } from "./store"
import {
  getAccounts,
  addOrUpdateAccount,
  removeAccount,
  getAccount,
  updateAccountStatus,
  updateAccountInfo,
  getAccountGroups,
  saveAccountGroup,
  deleteAccountGroup,
  editAccountGroup,
  PlatformLoginManager,
  getSupportedPlatforms,
  getPlatform,
  resolveProfile,
  runPublishBatch,
  precheckPublish,
  getPublishBatches,
  savePublishBatch,
  savePublishHistory,
  type PublishInput,
} from "./platform"
import { recoverInterruptedBatch } from "./platform/publish/runner"
import { verifyIdentity } from "./platform/publish/identity"

import { setPreviewInspectorOrigin, setTitlebar, windowZoom } from "./windows"
import {
  currentAppIconPath,
  deleteAppIcon,
  getAppearanceState,
  getAppIconData,
  importAppIcon,
  importAppIconPair,
  openAppIconDir,
  saveGeneratedImageIcon,
  setAppAppearanceMode,
  setAppIcon,
  setAppName,
} from "./appearance"
import { cleanManagedResources } from "./cleanup-old-files"
import { createPortReader } from "./listening-ports"
import { getLogger } from "./logging"
import { writeInstallerTheme } from "./installer-theme"
import { buildWindowsToastXml } from "./windows-toast"
import {
  androidEmulatorCancelSdkInstall,
  androidEmulatorCommand,
  androidEmulatorCreateAvd,
  androidEmulatorInstallSdkPackages,
  androidEmulatorSdkPackageStatus,
  androidEmulatorSetEnabled,
  androidEmulatorSetLastUsedDevice,
  androidEmulatorSetOpeningPreferences,
  androidEmulatorSetSdkPath,
  androidEmulatorStart,
  androidEmulatorStatus,
  startAndroidEmulatorStream,
  stopAndroidEmulatorStream,
} from "./android-emulator"

const pickerFilters = (ext?: string[]) => {
  if (!ext || ext.length === 0) return undefined
  return [{ name: "Files", extensions: ext }]
}

let mainWindowRef: BrowserWindow | null = null
/** 当前正在跑的发布批次（同一时刻只允许一个，见 platform:publish-batch）。 */
let activePublish: AbortController | undefined
const activeNotifications = new Set<Notification>()

function liveWebContents(win: BrowserWindow | null) {
  if (!win || win.isDestroyed()) return
  const contents = win.webContents
  if (contents.isDestroyed()) return
  return contents
}

function sendWindowEvent(win: BrowserWindow | null, channel: string, ...args: unknown[]) {
  const contents = liveWebContents(win)
  if (!contents) return
  try {
    contents.send(channel, ...args)
  } catch {
    // HMR/navigation can dispose the frame before WebContents is destroyed.
    // Window lifecycle events are best-effort and must not take down the main process.
  }
}

export function setMainWindow(win: BrowserWindow | null) {
  mainWindowRef = win
}

/** 最大化/还原状态变化时通知渲染层切换图标。 */
export function notifyWindowMaximized(win: BrowserWindow) {
  sendWindowEvent(win, "window-maximized-change", win.isMaximized())
}

type Deps = {
  migrationAvailable: boolean
  prepareStorageMigration: () => Promise<{ token: string; target: string; required: number; available: number } | null>
  migrateStorage: (token: string) => Promise<boolean>
  installerThemeDir: string
  managedTempDir?: string
  killSidecar: () => Promise<void> | void
  relaunch: () => Promise<void>
  awaitInitialization: (sendStep: (step: InitStep) => void) => Promise<ServerReadyData>
  getWindowConfig: () => Promise<WindowConfig> | WindowConfig
  consumeInitialDeepLinks: () => Promise<string[]> | string[]
  /** 启动时系统通过命令行 / Finder 递进来的文件；取走即清空。 */
  consumeInitialOpenFiles: () => Promise<string[]> | string[]
  getDefaultServerUrl: () => Promise<string | null> | string | null
  setDefaultServerUrl: (url: string | null) => Promise<void> | void
  getWslConfig: () => Promise<WslConfig>
  setWslConfig: (config: WslConfig) => Promise<void> | void
  getDisplayBackend: () => Promise<string | null>
  setDisplayBackend: (backend: string | null) => Promise<void> | void
  parseMarkdown: (markdown: string) => Promise<string> | string
  checkAppExists: (appName: string) => Promise<boolean> | boolean
  wslPath: (path: string, mode: "windows" | "linux" | null) => Promise<string>
  resolveAppPath: (appName: string) => Promise<string | null>
  runUpdater: (alertOnFail: boolean) => Promise<void> | void
  checkUpdate: (options?: { manual?: boolean }) => Promise<{
    updateAvailable: boolean
    version?: string
    downloaded?: boolean
    failed?: boolean
  }>
  downloadUpdate: () => Promise<{ updateAvailable: boolean; version?: string; downloaded?: boolean; failed?: boolean }>
  updateStatus: () => unknown
  setAutoUpdate: (enabled: boolean) => void
  installUpdate: () => Promise<void> | void
  setBackgroundColor: (color: string) => void
  minimizeWindow: () => void
  toggleMaximizeWindow: () => void
  closeWindow: () => void
  isWindowMaximized: () => boolean
}

export function registerIpcHandlers(deps: Deps) {
  ipcMain.handle("android-emulator:status", () => androidEmulatorStatus())
  ipcMain.handle("android-emulator:sdk-packages", (_event: IpcMainInvokeEvent, root?: string | null) =>
    androidEmulatorSdkPackageStatus(root),
  )
  ipcMain.handle(
    "android-emulator:sdk-install",
    (event: IpcMainInvokeEvent, jobId: string, packages: string[], acceptedLicenses: boolean) =>
      androidEmulatorInstallSdkPackages(jobId, packages, acceptedLicenses, event.sender),
  )
  ipcMain.handle("android-emulator:sdk-install-cancel", (event: IpcMainInvokeEvent, jobId: string) =>
    androidEmulatorCancelSdkInstall(jobId, event.sender),
  )
  ipcMain.handle("android-emulator:set-enabled", (_event: IpcMainInvokeEvent, enabled: boolean) =>
    androidEmulatorSetEnabled(enabled),
  )
  ipcMain.handle(
    "android-emulator:set-opening-preferences",
    (_event: IpcMainInvokeEvent, mode: string, defaultDevice: string) =>
      androidEmulatorSetOpeningPreferences(mode, defaultDevice),
  )
  ipcMain.handle("android-emulator:set-last-used-device", (_event: IpcMainInvokeEvent, serial: string) =>
    androidEmulatorSetLastUsedDevice(serial),
  )
  ipcMain.handle("android-emulator:set-sdk-path", (_event: IpcMainInvokeEvent, root: string | null) =>
    androidEmulatorSetSdkPath(root),
  )
  ipcMain.handle("android-emulator:start", (_event: IpcMainInvokeEvent, avd: string) => androidEmulatorStart(avd))
  ipcMain.handle(
    "android-emulator:create-avd",
    (_event: IpcMainInvokeEvent, name: string, image: string, device?: string) =>
      androidEmulatorCreateAvd(name, image, device),
  )
  ipcMain.handle("android-emulator:stream-start", (event: IpcMainInvokeEvent, serial: string) =>
    startAndroidEmulatorStream(serial, event.sender),
  )
  ipcMain.handle("android-emulator:stream-stop", (event: IpcMainInvokeEvent, streamId: string) =>
    stopAndroidEmulatorStream(streamId, event.sender),
  )
  ipcMain.handle(
    "android-emulator:command",
    (_event: IpcMainInvokeEvent, action: string, serial: string, args: string[]) =>
      androidEmulatorCommand(action, serial, args),
  )
  const nativeSpeechRoot = () => path.join(app.getPath("userData"), "speech-models")
  const streams = createStreamOwners<NativeSpeechModelId, NativeSpeechSession>()
  const nativeSpeechQueues = new Map<NativeSpeechModelId, Promise<unknown>>()
  const nativeSpeechSessions = createSpeechCache<NativeSpeechModelId, NativeSpeechSession>(
    (id) => nativeSpeechQueues.has(id) || streams.has(id),
  )
  const speechSweep = setInterval(() => {
    try {
      nativeSpeechSessions.sweep()
    } catch (error) {
      getLogger()?.warn("Could not release idle speech model", error)
    }
  }, 60_000)
  speechSweep.unref()
  app.once("will-quit", () => {
    clearInterval(speechSweep)
    streams.dispose()
    nativeSpeechSessions.dispose()
    nativeSpeechQueues.clear()
  })
  ipcMain.handle("native-speech:backends", () => getNativeSpeechBackends())
  ipcMain.handle("native-speech:models", () => getNativeSpeechModelStates(nativeSpeechRoot()))
  ipcMain.handle("native-speech:download", (event: IpcMainInvokeEvent, id: NativeSpeechModelId) =>
    downloadNativeSpeechModel(nativeSpeechRoot(), id, (progress) => {
      if (!event.sender.isDestroyed() && !event.sender.isCrashed())
        event.sender.send("native-speech:download-progress", { id, progress })
    }),
  )
  const loadNativeSpeechSession = async (id: NativeSpeechModelId) => {
    const model = getNativeSpeechModel(id)
    const states = await getNativeSpeechModelStates(nativeSpeechRoot())
    const state = states.find((item) => item.id === id)
    if (!state?.downloaded) throw new Error(`请先下载语音模型: ${model.label}`)

    const session = nativeSpeechSessions.get(id, () => new NativeSpeechSession())
    const loaded = await session.load(state.path)
    return { model, session, loaded }
  }
  const enqueueNativeSpeech = <T>(id: NativeSpeechModelId, task: () => Promise<T>) => {
    const previous = nativeSpeechQueues.get(id) ?? Promise.resolve()
    const run = previous.then(task)
    const queueMarker = run.then(
      () => undefined,
      () => undefined,
    )
    nativeSpeechQueues.set(id, queueMarker)
    return run.finally(() => {
      if (nativeSpeechQueues.get(id) !== queueMarker) return
      nativeSpeechQueues.delete(id)
      nativeSpeechSessions.touch(id)
    })
  }
  ipcMain.handle(
    "native-speech:transcribe",
    (_event: IpcMainInvokeEvent, id: NativeSpeechModelId, pcm: Float32Array, language: string) =>
      enqueueNativeSpeech(id, async () => {
        streams.available(id)
        const { model, session, loaded } = await loadNativeSpeechSession(id)
        const text = await session.transcribe(pcm, normalizeNativeSpeechLanguage(model, language))
        return {
          text,
          device: {
            name: loaded.device.name,
            kind: loaded.device.kind,
            deviceType: loaded.device.deviceType,
          },
        }
      }),
  )
  ipcMain.handle(
    "native-speech:stream-start",
    (event: IpcMainInvokeEvent, id: NativeSpeechModelId, language: string) =>
      enqueueNativeSpeech(id, async () => {
        streams.available(id)
        const { model, session, loaded } = await loadNativeSpeechSession(id)
        if (loaded.capabilities.supportsStreaming) {
          if (!event.senderFrame || event.senderFrame.detached) throw new Error("听写窗口已关闭")
          await streams.start(id, event.sender, session, () =>
            session.startStream(normalizeNativeSpeechLanguage(model, language)),
          )
        }
        return {
          streaming: loaded.capabilities.supportsStreaming,
          device: {
            name: loaded.device.name,
            kind: loaded.device.kind,
            deviceType: loaded.device.deviceType,
          },
        }
      }),
  )
  ipcMain.handle(
    "native-speech:stream-feed",
    (event: IpcMainInvokeEvent, id: NativeSpeechModelId, pcm: Float32Array) =>
      enqueueNativeSpeech(id, () => streams.use(id, event.sender, false, (session) => session.feedStream(pcm))),
  )
  ipcMain.handle("native-speech:stream-stop", (event: IpcMainInvokeEvent, id: NativeSpeechModelId) =>
    enqueueNativeSpeech(id, () => streams.use(id, event.sender, true, (session) => session.finalizeStream())),
  )
  ipcMain.handle("kill-sidecar", () => deps.killSidecar())
  ipcMain.handle("await-initialization", (event: IpcMainInvokeEvent) => {
    const frame = event.senderFrame
    const send = (step: InitStep) => {
      // Initialization can outlive the page that requested it (e.g. a startup reload).
      if (frame && !frame.detached && !event.sender.isDestroyed()) frame.send("init-step", step)
    }
    return deps.awaitInitialization(send)
  })
  ipcMain.handle("get-window-config", () => deps.getWindowConfig())
  ipcMain.handle("consume-initial-deep-links", () => deps.consumeInitialDeepLinks())
  ipcMain.handle("consume-initial-open-files", () => deps.consumeInitialOpenFiles())
  ipcMain.handle("get-default-server-url", () => deps.getDefaultServerUrl())
  ipcMain.handle("set-default-server-url", (_event: IpcMainInvokeEvent, url: string | null) =>
    deps.setDefaultServerUrl(url),
  )
  ipcMain.handle("get-wsl-config", () => deps.getWslConfig())
  ipcMain.handle("set-wsl-config", (_event: IpcMainInvokeEvent, config: WslConfig) => deps.setWslConfig(config))
  ipcMain.handle("get-display-backend", () => deps.getDisplayBackend())
  ipcMain.handle("set-display-backend", (_event: IpcMainInvokeEvent, backend: string | null) =>
    deps.setDisplayBackend(backend),
  )
  ipcMain.handle("parse-markdown", (_event: IpcMainInvokeEvent, markdown: string) => deps.parseMarkdown(markdown))
  ipcMain.handle("check-app-exists", (_event: IpcMainInvokeEvent, appName: string) => deps.checkAppExists(appName))
  ipcMain.handle("wsl-path", (_event: IpcMainInvokeEvent, path: string, mode: "windows" | "linux" | null) =>
    deps.wslPath(path, mode),
  )
  ipcMain.handle("resolve-app-path", (_event: IpcMainInvokeEvent, appName: string) => deps.resolveAppPath(appName))
  ipcMain.handle("run-updater", (_event: IpcMainInvokeEvent, alertOnFail: boolean) => deps.runUpdater(alertOnFail))
  ipcMain.handle("check-update", (_event: IpcMainInvokeEvent, options?: { manual?: boolean }) =>
    deps.checkUpdate(options),
  )
  ipcMain.handle("update:download", () => deps.downloadUpdate())
  ipcMain.handle("update:status", () => deps.updateStatus())
  ipcMain.handle("update:auto-enabled", (_event: IpcMainInvokeEvent, enabled: boolean) => deps.setAutoUpdate(enabled))
  ipcMain.handle("install-update", () => deps.installUpdate())
  ipcMain.handle("set-background-color", (_event: IpcMainInvokeEvent, color: string) => deps.setBackgroundColor(color))
  // 窗口控制：在 Header 里内联自绘最小化/最大化/关闭，不用 Windows 原生 titleBarOverlay。
  // 最大化状态要让渲染层知道，才能切换图标（最大化↔还原）。
  ipcMain.handle("window:minimize", () => deps.minimizeWindow())
  ipcMain.handle("window:toggle-maximize", () => deps.toggleMaximizeWindow())
  ipcMain.handle("window:close", () => deps.closeWindow())
  ipcMain.handle("window:is-maximized", () => deps.isWindowMaximized())
  ipcMain.handle("store-batch", (_event: IpcMainInvokeEvent, name: string, operations: StoreOperation[]) => {
    const results = new Array<string | null>(operations.length).fill(null)
    try {
      const store = getStore(name)
      // electron-store 的每次 get/set 都会同步读取整个文件。仅在本次调用内复用快照。
      const data = store.store
      let changed = false
      for (const [index, operation] of operations.entries()) {
        const key = operation[0]
        if (operation.length === 1) {
          const value = data[key]
          if (value != null) results[index] = typeof value === "string" ? value : JSON.stringify(value)
          continue
        }
        const value = operation[1]
        if (value === null) {
          if (!Object.hasOwn(data, key)) continue
          delete data[key]
        } else {
          if (data[key] === value) continue
          data[key] = value
        }
        changed = true
      }
      if (changed) store.store = data
    } catch (error) {
      console.warn(`设置存取失败: ${name}`, error)
      // 保持删除失败可被调用方感知，读取和普通保存沿用原来的容错行为。
      return { results, failed: true }
    }
    return { results, failed: false }
  })
  ipcMain.handle("store-clear", (_event: IpcMainInvokeEvent, name: string) => {
    getStore(name).clear()
  })
  ipcMain.handle("store-keys", (_event: IpcMainInvokeEvent, name: string) => {
    const store = getStore(name)
    return Object.keys(store.store)
  })
  ipcMain.handle("store-length", (_event: IpcMainInvokeEvent, name: string) => {
    const store = getStore(name)
    return Object.keys(store.store).length
  })

  // 插件市场。
  //
  // 下载仍在主进程（渲染层受 CORS 限制）。解压/克隆/校验/记录都交给内核
  // （`packages/novaway/src/extension/marketplace.ts`），这样 Web 与 TUI 构建
  // 用同一套实现，桌面端只是转发一层。目录固定在配置目录下的 marketplace/，
  // 与内核 ExtensionLoader 的扫描根一致。
  const marketplaceRoot = () =>
    path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "novaway", "marketplace")

  /**
   * 调用内核 HTTP API。
   *
   * 主进程与 sidecar 在同一台机器上，直接用 `awaitInitialization` 拿到的
   * 地址和 basic auth 即可。这里不做重试：安装类请求已经在内核里做过校验，
   * 失败直接把原因抛给渲染层。
   */
  const serverFetch = async (input: {
    method: "GET" | "POST" | "DELETE"
    pathname: string
    body?: unknown
  }): Promise<unknown> => {
    const server = await deps.awaitInitialization(() => {})
    const url = new URL(input.pathname, server.url)
    const headers: Record<string, string> = {}
    if (input.body !== undefined) headers["content-type"] = "application/json"
    if (server.username && server.password) {
      headers.authorization = `Basic ${Buffer.from(`${server.username}:${server.password}`).toString("base64")}`
    }
    const response = await fetch(url, {
      method: input.method,
      headers,
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
    })
    const text = await response.text()
    if (!response.ok) {
      // 内核用 JSON 报错时，把 message 提出来，别把整段 JSON 丢给用户。
      let message = text
      try {
        const parsed = JSON.parse(text) as { message?: unknown; data?: { message?: unknown } }
        const candidate = parsed.message ?? parsed.data?.message
        if (typeof candidate === "string" && candidate.trim()) message = candidate
      } catch {
        // 非 JSON：保留原文
      }
      throw new Error(message || `${response.status} ${response.statusText}`)
    }
    return text ? (JSON.parse(text) as unknown) : undefined
  }
  // 与内核 `extension/marketplace.ts` 保持同一上限，避免渲染层绕过限制。
  const MAX_MARKETPLACE_BYTES = 64 * 1024 * 1024
  ipcMain.handle("marketplace-download", async (_event: IpcMainInvokeEvent, url: string) => {
    if (!/^https?:\/\//i.test(url)) throw new Error("unsupported marketplace url")
    const response = await fetch(url, { redirect: "follow" })
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`)
    const length = Number(response.headers.get("content-length") ?? 0)
    if (length > MAX_MARKETPLACE_BYTES) throw new Error(`download too large: ${length} bytes`)
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.byteLength > MAX_MARKETPLACE_BYTES) throw new Error(`download too large: ${buffer.byteLength} bytes`)
    return buffer.toString("base64")
  })
  // zip 包由渲染层解压（那里有 JSZip），这里只负责落盘。
  // 落盘时同时写一份 `.novaway-install.json`，内核的 list()/uninstall() 才认得出
  // 这些包，扩展页也能把它们列为「已安装」。
  ipcMain.handle(
    "marketplace-install",
    async (_event: IpcMainInvokeEvent, input: { dir: string; files: Array<{ path: string; data: string }> }) => {
      const name = input.dir.replace(/[^A-Za-z0-9._@-]/g, "_")
      const root = path.join(marketplaceRoot(), name)
      await rm(root, { recursive: true, force: true })
      await mkdir(root, { recursive: true })
      for (const file of input.files) {
        const target = path.resolve(root, file.path)
        if (target !== root && !target.startsWith(root + path.sep)) continue
        await mkdir(path.dirname(target), { recursive: true })
        await writeFile(target, Buffer.from(file.data, "base64"))
      }
      await writeFile(
        path.join(root, ".novaway-install.json"),
        JSON.stringify(
          {
            name: input.dir.split("@")[0] ?? name,
            kind: "zip",
            ...(input.dir.includes("@") ? { version: input.dir.split("@")[1] } : {}),
            source: "desktop",
            installedAt: Date.now(),
          },
          null,
          2,
        ),
      )
      return root
    },
  )
  // === 应用外观（图标 / 名称）自定义 ===
  //
  // 图标文件落在 userData/appearance/icons/，名称与当前选择存在设置库里。
  // 变更后主进程即时刷新窗口标题、任务栏/托盘/Dock 图标，并把新状态广播给
  // 所有渲染窗口（设置面板据此更新选中态与图标墙）。
  ipcMain.handle("app-appearance:get", () => getAppearanceState())
  ipcMain.handle("app-appearance:set-name", (_event: IpcMainInvokeEvent, name: string | null) => setAppName(name))
  ipcMain.handle("app-appearance:set-icon", (_event: IpcMainInvokeEvent, id: string) => setAppIcon(id))
  ipcMain.handle("app-appearance:import-icon", (event: IpcMainInvokeEvent) => importAppIcon(event))
  ipcMain.handle("app-appearance:import-icon-pair", (event: IpcMainInvokeEvent) => importAppIconPair(event))
  let installerTheme: "light" | "dark" | undefined
  ipcMain.handle("app-appearance:set-mode", (_event: IpcMainInvokeEvent, mode: unknown) => {
    if (mode !== "light" && mode !== "dark") return getAppearanceState()
    if (process.platform === "win32" && installerTheme !== mode) {
      try {
        // Save the renderer's effective scheme, not the Windows theme or an icon preview.
        writeInstallerTheme(deps.installerThemeDir, mode)
        installerTheme = mode
      } catch (error) {
        getLogger()?.warn("Could not save theme for Windows setup", error)
      }
    }
    return setAppAppearanceMode(mode)
  })
  ipcMain.handle("app-appearance:delete-icon", (_event: IpcMainInvokeEvent, id: string) => deleteAppIcon(id))
  ipcMain.handle("app-appearance:icon-data", (_event: IpcMainInvokeEvent, id: string, mode?: "light" | "dark") =>
    getAppIconData(id, mode),
  )
  ipcMain.handle("app-appearance:open-icon-dir", () => openAppIconDir())
  ipcMain.handle(
    "app-appearance:generate-image-icon",
    (
      _event: IpcMainInvokeEvent,
      source: { url?: string; base64?: string },
      label?: string,
      frame?: "square" | "circle",
      mode?: "light" | "dark",
      targetId?: string,
      themed?: boolean,
    ) => {
      if (!source || typeof source !== "object" || (!source.url && !source.base64)) {
        throw new Error("图片内容无效")
      }
      return saveGeneratedImageIcon(source, label, frame, mode, targetId, themed)
    },
  )

  // 保持唤醒：自动化任务可能在后台跑很久，系统休眠会直接掐断。
  const awake = createKeepAwake(powerSaveBlocker)
  ipcMain.handle("get-keep-awake", (event) => awake.get(event.sender))
  ipcMain.handle("set-keep-awake", (event, enabled: boolean) => awake.set(event.sender, enabled))
  // Claude 插件市场用的是 git 仓库（整仓或子目录），没有 zip 包。
  // 克隆、校验、记录都由内核完成；这里把结果翻译成渲染层需要的形状：
  //   - skills/    → skillsPath，调用方写进 config.skills.paths
  //   - .mcp.json  → mcpServers，调用方合并进 config.mcp
  // commands/agents 不再复制到全局配置目录：内核 ExtensionLoader 会直接从
  // marketplace 目录加载它们，复制反而会产生两份互相覆盖的副本。
  ipcMain.handle(
    "marketplace-git-install",
    async (_event: IpcMainInvokeEvent, input: { name: string; url: string; ref?: string; subdir?: string }) => {
      const installed = (await serverFetch({
        method: "POST",
        pathname: "/extension/marketplace/install",
        body: {
          kind: "git",
          name: input.name,
          url: input.url,
          ref: input.ref,
          subdir: input.subdir,
        },
      })) as { root: string }

      const dir = installed.root
      const skills = path.join(dir, "skills")
      const hasSkills = await stat(skills)
        .then((info) => info.isDirectory())
        .catch(() => false)

      let mcpServers: Record<string, unknown> | undefined
      const raw = await readFile(path.join(dir, ".mcp.json"), "utf8").catch(() => undefined)
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as { mcpServers?: Record<string, unknown> }
          if (parsed && typeof parsed === "object" && parsed.mcpServers) mcpServers = parsed.mcpServers
        } catch {
          // 坏掉的 .mcp.json 不应该让整个安装失败
        }
      }

      return {
        dir,
        skillsPath: hasSkills ? skills : undefined,
        mcpServers,
        // 内核直接加载这两个目录，因此不再复制；保留字段是为了兼容旧渲染层。
        commands: 0,
        agents: 0,
      }
    },
  )
  // 卸载走内核：它负责路径校验、Windows 句柄重试，以及刷新扩展注册表。
  ipcMain.handle("marketplace-remove", async (_event: IpcMainInvokeEvent, dir: string) => {
    const base = path.resolve(marketplaceRoot())
    const target = path.resolve(dir)
    if (target === base || !target.startsWith(base + path.sep)) throw new Error("invalid marketplace dir")
    const name = path.basename(target)
    await serverFetch({
      method: "DELETE",
      pathname: `/extension/marketplace/${encodeURIComponent(name)}`,
    })
    // 旧版安装会把 commands/agents 复制到全局配置目录，卸载时一并清掉，
    // 否则列表里会残留指向已删插件的条目。
    const shortName = name.split("@")[0] ?? name
    const configRoot = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "novaway")
    await rm(path.join(configRoot, "command", shortName), { recursive: true, force: true }).catch(() => {})
    await rm(path.join(configRoot, "agents", shortName), { recursive: true, force: true }).catch(() => {})
  })

  /**
   * Resource management deliberately lives in the main process. The renderer cannot
   * safely enumerate arbitrary local folders, and keeping the allow-list here means
   * cleanup can never be pointed at a random path by a web page.
   */
  const resourceIds: ResourceLocationId[] = ["data", "config", "cache", "temp", "logs"]
  const resourceStore = () => getStore()
  // Never inherit schedules that were configured for legacy renderer-selected paths.
  const cleanupKey = "resource-management.managed-cleanup-v2"
  const resourceDefaults = (): Record<ResourceLocationId, string> => {
    const home = os.homedir()
    const xdgData = process.env.XDG_DATA_HOME || path.join(home, ".local", "share")
    const xdgCache = process.env.XDG_CACHE_HOME || path.join(home, ".cache")
    const configRoot =
      process.env.NOVAWAY_CONFIG_DIR || path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "novaway")
    const dataRoot = path.join(xdgData, "novaway")
    return {
      data: dataRoot,
      config: configRoot,
      cache: path.join(xdgCache, "novaway"),
      temp: deps.managedTempDir ?? os.tmpdir(),
      logs: path.join(dataRoot, "log"),
    }
  }
  const resourceLabel: Record<ResourceLocationId, string> = {
    data: "NovaWay data",
    config: "Configuration",
    cache: "Cache",
    temp: "Temporary files",
    logs: "Logs",
  }

  const scanResourceDirectory = async (root: string, excluded: Set<string>) => {
    let size = 0
    let fileCount = 0
    let lastModified: number | null = null
    const visit = async (directory: string): Promise<void> => {
      const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        if (excluded.has(path.join(directory, entry.name))) continue
        if (entry.isSymbolicLink()) continue
        const entryPath = path.join(directory, entry.name)
        if (entry.isDirectory()) {
          await visit(entryPath)
          continue
        }
        const info = await stat(entryPath).catch(() => undefined)
        if (!info?.isFile()) continue
        size += info.size
        fileCount += 1
        lastModified = Math.max(lastModified ?? 0, info.mtimeMs)
      }
    }
    await visit(root)
    return { size, fileCount, lastModified }
  }

  const resourceReports = createResourceReportCache(async (): Promise<ResourceReport> => {
    const paths = resourceDefaults()
    const ids = resourceIds.filter((id) => id !== "temp" || deps.managedTempDir)
    const roots = new Set(ids.map((id) => path.resolve(paths[id])))
    const locations = await Promise.all(
      ids.map(async (id): Promise<ResourceLocation> => {
        const summary = await scanResourceDirectory(path.resolve(paths[id]), roots)
        const exists = await stat(paths[id])
          .then((info) => info.isDirectory())
          .catch(() => false)
        return {
          id,
          label: resourceLabel[id],
          path: paths[id],
          defaultPath: paths[id],
          exists,
          ...summary,
        }
      }),
    )
    return {
      generatedAt: Date.now(),
      totalSize: locations.reduce((total, location) => total + location.size, 0),
      locations,
    }
  })

  const cleanResources = (days: number) =>
    cleanManagedResources(resourceDefaults(), deps.managedTempDir, Date.now() - days * 86400000)

  const defaultCleanupConfig = (): ResourceCleanupConfig => ({
    enabled: false,
    interval: "daily",
    olderThanDays: 3,
    lastRunAt: null,
  })
  const readCleanupConfig = (): ResourceCleanupConfig => {
    const fallback = defaultCleanupConfig()
    const raw = resourceStore().get(cleanupKey)
    if (typeof raw !== "string") return fallback
    try {
      const parsed = JSON.parse(raw) as Partial<ResourceCleanupConfig>
      return {
        enabled: parsed.enabled === true,
        interval: parsed.interval === "weekly" ? "weekly" : "daily",
        olderThanDays: Math.min(365, Math.max(1, Math.floor(Number(parsed.olderThanDays) || 3))),
        lastRunAt: typeof parsed.lastRunAt === "number" ? parsed.lastRunAt : null,
      }
    } catch {
      return fallback
    }
  }
  let cleanupTimer: ReturnType<typeof setInterval> | undefined
  const runScheduledCleanup = async () => {
    const config = readCleanupConfig()
    const interval = config.interval === "weekly" ? 7 : 1
    if (
      resourceReports.busy() ||
      !config.enabled ||
      (config.lastRunAt !== null && Date.now() - config.lastRunAt < interval * 86400000)
    )
      return
    return resourceReports.mutate(async () => {
      const result = await cleanResources(config.olderThanDays)
      resourceStore().set(
        cleanupKey,
        JSON.stringify({ ...readCleanupConfig(), lastRunAt: Date.now() }),
      )
      return result
    })
  }
  const armScheduledCleanup = () => {
    if (cleanupTimer) clearInterval(cleanupTimer)
    if (!readCleanupConfig().enabled) return
    cleanupTimer = setInterval(() => {
      void runScheduledCleanup().catch((error) => getLogger()?.warn("Scheduled resource cleanup failed", error))
    }, 60_000)
  }
  armScheduledCleanup()

  ipcMain.handle("ports:listening", createPortReader())
  ipcMain.handle("resource:can-migrate", () => deps.migrationAvailable)
  ipcMain.handle("resource:prepare-migration", () => deps.prepareStorageMigration())
  ipcMain.handle("resource:migrate", (_event, token: string) => deps.migrateStorage(token))
  ipcMain.handle("resource:get-report", (_event, force?: boolean) => resourceReports.get(force === true))
  ipcMain.handle("resource:get-cleanup-config", () => readCleanupConfig())
  ipcMain.handle(
    "resource:set-cleanup-config",
    (_event: IpcMainInvokeEvent, input: Omit<ResourceCleanupConfig, "lastRunAt">) => {
      const config: ResourceCleanupConfig = {
        ...readCleanupConfig(),
        enabled: input.enabled === true,
        interval: input.interval === "weekly" ? "weekly" : "daily",
        olderThanDays: Math.min(365, Math.max(1, Math.floor(Number(input.olderThanDays) || 3))),
      }
      resourceStore().set(cleanupKey, JSON.stringify(config))
      armScheduledCleanup()
      return config
    },
  )
  ipcMain.handle("resource:clean", (_event: IpcMainInvokeEvent, olderThanDays: number) =>
    resourceReports.mutate(async () => {
      const days = Math.min(365, Math.max(1, Math.floor(Number(olderThanDays) || 3)))
      const result = await cleanResources(days)
      const total = result.reduce(
        (summary, item) => ({
          scannedFiles: summary.scannedFiles + item.scannedFiles,
          eligibleFiles: summary.eligibleFiles + item.eligibleFiles,
          deletedFiles: summary.deletedFiles + item.deletedFiles,
          deletedBytes: summary.deletedBytes + item.deletedBytes,
          failedFiles: summary.failedFiles + item.failedFiles,
          failedDirectories: summary.failedDirectories + item.failedDirectories,
        }),
        { scannedFiles: 0, eligibleFiles: 0, deletedFiles: 0, deletedBytes: 0, failedFiles: 0, failedDirectories: 0 },
      )
      resourceStore().set(
        cleanupKey,
        JSON.stringify({ ...readCleanupConfig(), lastRunAt: Date.now() }),
      )
      return total
    }),
  )

  ipcMain.handle(
    "open-directory-picker",
    async (_event: IpcMainInvokeEvent, opts?: { multiple?: boolean; title?: string; defaultPath?: string }) => {
      const result = await dialog.showOpenDialog({
        properties: ["openDirectory", ...(opts?.multiple ? ["multiSelections" as const] : []), "createDirectory"],
        title: opts?.title ?? "Choose a folder",
        defaultPath: opts?.defaultPath,
      })
      if (result.canceled) return null
      return opts?.multiple ? result.filePaths : result.filePaths[0]
    },
  )

  ipcMain.handle(
    "open-file-picker",
    async (
      _event: IpcMainInvokeEvent,
      opts?: { multiple?: boolean; title?: string; defaultPath?: string; accept?: string[]; extensions?: string[] },
    ) => {
      const result = await dialog.showOpenDialog({
        properties: ["openFile", ...(opts?.multiple ? ["multiSelections" as const] : [])],
        title: opts?.title ?? "Choose a file",
        defaultPath: opts?.defaultPath,
        filters: pickerFilters(opts?.extensions),
      })
      if (result.canceled) return null
      return opts?.multiple ? result.filePaths : result.filePaths[0]
    },
  )

  // 右侧面板「文件阅读器」用:预览/编辑当前项目目录之外的本地文件。
  // 服务端文件接口有工作区边界,跨项目文件走主进程直读;只做单文件 UTF-8 文本读写。
  ipcMain.handle("read-local-file-text", async (_event: IpcMainInvokeEvent, filePath: string) => {
    try {
      const info = await stat(filePath)
      // 超大文件不当文本读,渲染层会直接放弃(20MB 与服务端文本读的上限对齐)。
      if (!info.isFile() || info.size > 20 * 1024 * 1024) return null
      return await readFile(filePath, "utf8")
    } catch {
      return null
    }
  })

  // 项目外 Office/PDF/图片的二进制预览:base64 直读,上限 50MB(渲染端的
  // docx/pptx/xlsx 解析器对超大文件本来就力不从心)。
  ipcMain.handle("read-local-file-base64", async (_event: IpcMainInvokeEvent, filePath: string) => {
    try {
      const info = await stat(filePath)
      if (!info.isFile() || info.size > 50 * 1024 * 1024) return null
      return await readFile(filePath, "base64")
    } catch {
      return null
    }
  })

  ipcMain.handle(
    "write-local-file-text",
    (_event: IpcMainInvokeEvent, filePath: string, content: string, expectedBaselineSha256?: string) =>
      writeLocalFileAtomically(filePath, content, expectedBaselineSha256),
  )

  // 二进制写回（PDF 拆分后的多个文件等）：先写临时文件再 rename，
  // 和目标文件正被别的程序打开时也能落盘，不会留下写了一半的文件。
  ipcMain.handle(
    "write-local-file-base64",
    async (_event: IpcMainInvokeEvent, filePath: string, data: string, expectedBaselineSha256?: string) =>
      writeLocalFileBase64Atomically(filePath, data, expectedBaselineSha256),
  )

  /**
   * HTML → PDF（预览面板的「导出 PDF」）。
   *
   * 用离屏窗口让 Chromium 自己排版：和屏幕上看到的分页、字体一致，
   * 不需要再引一份 PDF 生成库。HTML 先落到临时文件再 loadFile ——
   * data: URL 在 Chromium 里有长度上限，长文档会被截断。
   */
  ipcMain.handle(
    "print-to-pdf",
    async (_event: IpcMainInvokeEvent, payload: { html: string; filePath: string; landscape?: boolean }) => {
      const dir = await mkdtemp(path.join(os.tmpdir(), "novaway-print-"))
      const source = path.join(dir, "document.html")
      try {
        await writeFile(source, payload.html, "utf8")
        const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } })
        try {
          await window.loadFile(source)
          const pdf = await window.webContents.printToPDF({
            printBackground: true,
            landscape: payload.landscape ?? false,
            margins: { marginType: "default" },
          })
          return await writeLocalFileAtomically(payload.filePath, pdf)
        } finally {
          window.destroy()
        }
      } catch (error) {
        console.warn("导出 PDF 失败", error)
        return false
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => {})
      }
    },
  )

  ipcMain.handle(
    "save-file-picker",
    async (_event: IpcMainInvokeEvent, opts?: { title?: string; defaultPath?: string; data?: Uint8Array }) => {
      const result = await dialog.showSaveDialog({
        title: opts?.title ?? "Save file",
        defaultPath: opts?.defaultPath,
      })
      if (result.canceled || !result.filePath) return null
      if (opts?.data && !(await writeLocalFileAtomically(result.filePath, Buffer.from(opts.data)))) {
        throw new Error("文件导出失败，请检查目标文件是否已变更或只读。")
      }
      return result.filePath
    },
  )

  ipcMain.handle(
    "copy-file-to-clipboard",
    async (_event: IpcMainInvokeEvent, opts?: { url?: string; filename?: string }) => {
      if (!opts?.url) return false
      const tempPath = await downloadUrlToTempFile(opts.url, opts.filename ?? "video.mp4")
      if (!tempPath) return false
      return copyLocalFileToClipboard(tempPath)
    },
  )

  ipcMain.handle("write-text-to-clipboard", (_event: IpcMainInvokeEvent, opts?: { text?: string }) => {
    if (!opts?.text) return false
    clipboard.writeText(opts.text)
    return clipboard.readText() === opts.text
  })

  ipcMain.on("open-link", (_event: IpcMainEvent, url: string) => {
    void shell.openExternal(url)
  })

  ipcMain.handle("get-installed-editors", () => getInstalledEditors())
  ipcMain.handle("get-office-apps", () => getOfficeApps())
  ipcMain.handle("get-file-icon", (_event: IpcMainInvokeEvent, path: string) => getFileIconDataUrl(path))
  ipcMain.handle(
    "open-in-editor",
    (_event: IpcMainInvokeEvent, editorId: string, targetPath: string, kind: "file" | "directory") =>
      openInEditor(editorId, targetPath, kind),
  )

  ipcMain.handle("open-path", async (_event: IpcMainInvokeEvent, path: string, app?: string) => {
    if (!app) {
      const error = await shell.openPath(path)
      if (error) throw new Error(error)
      return
    }
    await new Promise<void>((resolve, reject) => {
      const [cmd, args] =
        process.platform === "darwin" ? (["open", ["-a", app, path]] as const) : ([app, [path]] as const)
      execFile(cmd, args, (err) => (err ? reject(err) : resolve()))
    })
  })

  ipcMain.handle("show-item-in-folder", (_event: IpcMainInvokeEvent, path: string) => {
    shell.showItemInFolder(path)
    return true
  })

  ipcMain.handle("create-directory", async (_event: IpcMainInvokeEvent, parentPath: string, dirName: string) => {
    const targetPath = path.join(parentPath, dirName)
    await mkdir(targetPath, { recursive: true })
    return targetPath
  })

  ipcMain.handle("read-clipboard-image", () => {
    const image = clipboard.readImage()
    if (image.isEmpty()) return null
    const buffer = image.toPNG().buffer
    const size = image.getSize()
    return { buffer, width: size.width, height: size.height }
  })

  const notificationIconUrl = () => {
    const source = currentAppIconPath()
    if (path.extname(source).toLowerCase() === ".png") return pathToFileURL(source).href
    try {
      const directory = path.join(app.getPath("userData"), "notifications")
      const target = path.join(directory, "toast-icon.png")
      if (!existsSync(target) || statSync(target).mtimeMs < statSync(source).mtimeMs) {
        const image = nativeImage.createFromPath(source)
        if (image.isEmpty()) return pathToFileURL(source).href
        mkdirSync(directory, { recursive: true })
        writeFileSync(target, image.resize({ width: 128, height: 128, quality: "best" }).toPNG())
      }
      return pathToFileURL(target).href
    } catch (error) {
      console.warn("[notification] could not prepare the toast icon", error)
      return pathToFileURL(source).href
    }
  }

  ipcMain.on(
    "show-notification",
    (
      _event: IpcMainEvent,
      title: string,
      body?: string,
      href?: string,
      showSystem = true,
      presentation?: NotificationPresentation,
    ) => {
      if (showSystem && Notification.isSupported()) {
        // 空白 toast 排查日志:记录每一次系统通知的入参,便于对照 Windows 通知库里的 payload
        getLogger().info("[notification] show", {
          title,
          bodyLength: body?.length ?? 0,
          rich: Boolean(presentation?.detail),
          showSystem,
        })
        const systemNotification = new Notification(
          process.platform === "win32"
            ? {
                toastXml: buildWindowsToastXml({
                  title,
                  body,
                  presentation,
                  iconUrl: notificationIconUrl(),
                }),
              }
            : { title, body, icon: currentAppIconPath() },
        )
        const release = () => activeNotifications.delete(systemNotification)
        activeNotifications.add(systemNotification)
        systemNotification.once("close", release)
        systemNotification.once("failed", release)
        let opened = false
        const openSession = () => {
          if (opened) return
          opened = true
          const main = mainWindowRef
          if (main && !main.isDestroyed()) {
            if (main.isMinimized()) main.restore()
            main.show()
            main.focus()
          }
          sendWindowEvent(main, "notification-click", href)
          release()
        }
        systemNotification.on("click", openSession)
        systemNotification.on("action", openSession)
        try {
          systemNotification.show()
        } catch (error) {
          release()
          console.error("系统通知显示失败", error)
        }
      }
    },
  )

  ipcMain.handle("get-window-count", () => BrowserWindow.getAllWindows().length)

  ipcMain.handle("get-window-focused", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    return win?.isFocused() ?? false
  })

  ipcMain.handle("set-window-focus", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.focus()
  })

  ipcMain.handle("show-window", (event: IpcMainInvokeEvent) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    win?.show()
  })

  ipcMain.on("relaunch", () => {
    void deps.relaunch().catch((error: unknown) => console.error("Failed to restart NovaWay", error))
  })

  ipcMain.handle("get-zoom-factor", () => windowZoom.current())
  ipcMain.handle("set-zoom-factor", (_event, factor: number) => windowZoom.set(factor))
  // 渲染进程把当前预览地址的源报上来，主进程只对这个源的 http 文档做注入改写
  ipcMain.handle("set-preview-inspector-origin", (_event, origin: string) => {
    setPreviewInspectorOrigin(typeof origin === "string" ? origin : "")
  })

  ipcMain.handle("set-titlebar", (event: IpcMainInvokeEvent, theme: TitlebarTheme) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    setTitlebar(win, theme)
  })

  // === Platform Management ===
  ipcMain.handle("platform:claim-webview-request", claimPlatformWebviewRequest)
  ipcMain.handle("platform:create-webview", restorePlatformWebviewCookies)

  ipcMain.handle("platform:get-accounts", async () => {
    return getAccounts()
  })

  ipcMain.handle("platform:get-supported-platforms", async () => {
    return getSupportedPlatforms()
  })

  ipcMain.handle("platform:add-account", async (_event, platformType: string) => {
    console.log("[platform:add-account] starting login for:", platformType)
    const platform = getPlatform(platformType)
    const loginManager = new PlatformLoginManager()
    const result = await loginManager.startLogin(platform)

    console.log("[platform:add-account] login result:", result.success, "uid:", result.uid, "error:", result.error)
    if (!result.success) {
      return { success: false, error: result.error || "登录失败" }
    }

    // 登录窗口里没抓到昵称/头像时（页面还没渲染完、或平台改版），
    // 这里用 cookie 再补一次：接口 → 隐藏窗口读页面。
    let nickname = result.nickname || ""
    let avatar = result.avatar || ""
    let uid = result.uid || ""
    if (!nickname || !avatar || !uid) {
      const patch = await resolveProfile(platform, {
        uid,
        nickname,
        avatar,
        cookies: result.loginCookie || "",
        fansCount: result.fansCount || 0,
      }).catch(() => ({}) as any)
      nickname = patch.nickname || nickname
      avatar = patch.avatar || avatar
      uid = uid || patch.uid || ""
    }

    // 连 uid 都拿不到：说明这次登录并没有真正建立可用身份。
    // 不写空账号——否则账号列表里会出现一条"登录成功却什么都没"的僵尸行。
    if (!uid) {
      return { success: false, error: "登录成功但未能读取账号信息，请重新登录" }
    }

    const saved = addOrUpdateAccount(
      { platform: platformType, uid },
      {
        account: uid,
        nickname: nickname || uid,
        avatar,
        cookies: result.loginCookie || "",
        status: "valid",
        fansCount: result.fansCount || 0,
        token: "",
        abnormalStatus: null,
        groupId: 1,
        lastStatsTime: null,
      },
    )
    console.log("[platform:add-account] account saved:", saved?.id)
    return { success: true, account: saved }
  })

  ipcMain.handle("platform:remove-account", async (_event, id: string) => {
    removeAccount(id)
    return { success: true }
  })

  const unchanged = (account: NonNullable<ReturnType<typeof getAccount>>) => {
    const current = getAccount(account.id)
    return current?.platform === account.platform && current.uid === account.uid && current.loginTime === account.loginTime && current.cookies === account.cookies
  }
  const checkLogin = async (id: string) => {
    const account = getAccount(id)
    if (!account) return { id, valid: false }
    try {
      const platform = getPlatform(account.platform)
      const valid = await platform.detectLogin(JSON.parse(account.cookies))
      const patch = valid ? await resolveProfile(platform, account) : undefined
      if (!unchanged(account)) return { id, valid: getAccount(id)?.status === "valid" }
      if (patch && Object.keys(patch).length) updateAccountInfo(id, patch)
      updateAccountStatus(id, valid ? "valid" : "expired")
      return { id, valid, nickname: patch?.nickname, avatar: patch?.avatar }
    } catch {
      if (unchanged(account)) updateAccountStatus(id, "login_failed")
      return { id, valid: false }
    }
  }
  ipcMain.handle("platform:check-login", (_event, id: string) => checkLogin(id))
  ipcMain.handle("platform:batch-check-login", async (_event, ids: string[]) => {
    const targets = [...new Set(ids)]
    const results = []
    for (let i = 0; i < targets.length; i += 3) {
      results.push(...await Promise.all(targets.slice(i, i + 3).map(checkLogin)))
    }
    return results
  })

  /**
   * 只补资料，不改登录状态。给账号列表做"空昵称/空头像"的自愈用：
   * 迁移过来的老记录一打开工作台就自动补全，不需要用户手动点巡检。
   */
  ipcMain.handle("platform:refresh-profiles", async (_event, ids?: string[]) => {
    const targets = (ids && ids.length > 0 ? ids : getAccounts().map((account) => account.id))
      .map((id) => getAccount(id))
      .filter((account): account is NonNullable<typeof account> => !!account && !!account.cookies)
    if (targets.length === 0) return { accounts: getAccounts() }

    // 串行执行：每个平台可能要开一次隐藏窗口，并发开一堆窗口反而更容易被风控。
    for (const account of targets) {
      try {
        const platform = getPlatform(account.platform)
        const patch = await resolveProfile(platform, account)
        if (unchanged(account) && Object.keys(patch).length > 0) updateAccountInfo(account.id, patch)
      } catch (error) {
        console.warn("[platform:refresh-profiles] failed for", account.id, String(error))
      }
    }
    return { accounts: getAccounts() }
  })

  ipcMain.handle("platform:get-groups", async () => {
    return getAccountGroups()
  })

  ipcMain.handle("platform:add-group", async (_event, data: { name: string }) => {
    const groups = getAccountGroups()
    const maxId = groups.reduce((max, g) => Math.max(max, g.id), 0)
    const newGroup = {
      id: maxId + 1,
      name: data.name,
      rank: groups.length,
      proxyIp: "",
      proxyOpen: false,
    }
    saveAccountGroup(newGroup)
    return newGroup
  })

  ipcMain.handle("platform:edit-group", async (_event, data: { id: number; name: string }) => {
    editAccountGroup(data)
    return { success: true }
  })

  ipcMain.handle("platform:delete-group", async (_event, id: number) => {
    deleteAccountGroup(id)
    return { success: true }
  })

  ipcMain.handle("platform:move-account-group", async (_event, data: { accountId: string; groupId: number }) => {
    updateAccountInfo(data.accountId, { groupId: data.groupId })
    return { success: true }
  })

  ipcMain.handle("platform:publish", async (event, input: { accountId: string; publishInput: any }) => {
    const account = getAccount(input.accountId)
    if (!account) throw new Error("账号不存在")
    if (activePublish) throw new Error("已有发布任务在进行中")
    const controller = new AbortController()
    activePublish = controller
    try {
      const platform = getPlatform(account.platform)
      if (!(await verifyIdentity(account, platform, getAccount, controller.signal)) || controller.signal.aborted) {
        throw new Error("无法核实账号身份或操作已取消")
      }
      return await platform.publish(input.publishInput, JSON.parse(account.cookies))
    } finally {
      activePublish = undefined
    }
  })

  /**
   * 一站式发布：一次输入 → 多个账号（可跨平台）。
   *
   * 立刻返回通知器 id，进度通过 `platform:publish-progress` 逐条推给渲染层；
   * 每个账号执行前后写入历史，前端可随时用 `platform:get-publish-batches` 取回。
   * 同一时刻只允许一个批次在跑：多个批次会用同一个 store 抢写，还会互相抢窗口焦点。
   */
  ipcMain.handle("platform:publish-batch", async (event, payload: { accountIds: string[]; input: PublishInput }) => {
    if (activePublish) return { ok: false, error: "已有发布任务在进行中" }
    const accounts = [...new Set(payload.accountIds)].map(getAccount).filter((item) => item !== undefined)
    if (!accounts.length || accounts.length !== payload.accountIds.length) {
      return { ok: false, error: "发布账号为空、重复或已被删除，请重新选择" }
    }
    const snapshots = new Map(accounts.map((item) => [item.id, item]))

    const controller = new AbortController()
    activePublish = controller
    const sender = event.sender

    void runPublishBatch(
      accounts,
      payload.input,
      ({ batchId, result }) => {
        if (sender.isDestroyed()) return
        try {
          sender.send("platform:publish-progress", { batchId, result })
        } catch {
          /* 窗口已关闭：批次继续跑完并落盘即可 */
        }
      },
      controller.signal,
      {
        checkpoint: savePublishBatch,
        verify: (item, signal) => verifyIdentity(snapshots.get(item.id)!, getPlatform(item.platform), getAccount, signal),
      },
    )
      .then((batch) => {
        if (!sender.isDestroyed()) sender.send("platform:publish-finished", batch)
      })
      .catch(() => {
        if (!sender.isDestroyed()) {
          sender.send("platform:publish-finished", { error: "发布中断，请检查历史记录并到平台核实结果，避免重复发布。" })
        }
      })
      .finally(() => {
        if (activePublish === controller) activePublish = undefined
      })

    return { ok: true }
  })

  /**
   * 发布前预检：渲染层在点「发布」时先问一次，把问题展示给用户再决定。
   * 主进程在 runner 里还会再跑一遍 —— 这条路是给人看的，那条是兜底。
   */
  ipcMain.handle("platform:publish-precheck", async (_event, payload: { platforms: string[]; input: PublishInput }) => {
    return precheckPublish(payload.input, payload.platforms ?? [])
  })

  ipcMain.handle("platform:cancel-publish", async () => {
    activePublish?.abort()
    return { ok: true }
  })

  ipcMain.handle("platform:get-publish-batches", async () => {
    const batches = getPublishBatches()
    if (activePublish) return batches
    const recovered = batches.map((batch) => recoverInterruptedBatch(batch))
    if (recovered.some((batch, index) => batch !== batches[index])) savePublishHistory(recovered)
    return recovered
  })
}

export function sendMenuCommand(win: BrowserWindow, id: string) {
  win.webContents.send("menu-command", id)
}

// 更新已下载:推给渲染进程,由应用内 toast(而非主进程原生对话框)提示用户。
export function sendUpdateAvailable(win: BrowserWindow, info: { version?: string }) {
  win.webContents.send("update-available", info)
}

/**
 * 每次更新状态变化（检查中 / 有新版本 / 下载中 percent / 已下载 / 出错）都推一次。
 * 渲染进程据此画那颗更新按钮和进度条 —— 进度由主进程驱动，切页面不会丢。
 */
export function sendUpdateStatus(win: BrowserWindow, status: unknown) {
  win.webContents.send("update-status", status)
}

export function sendDeepLinks(win: BrowserWindow, urls: string[]) {
  win.webContents.send("deep-link", urls)
}

/**
 * 从系统里打开的文档（Finder 双击 / 资源管理器「打开方式」/ 拖到图标上）。
 *
 * 和深链一样是「外部事件推到渲染进程」，区别是载荷是本地文件路径；
 * 渲染进程拿到后按普通文件打开成右侧标签。
 */
export function sendOpenFiles(win: BrowserWindow, paths: string[]) {
  win.webContents.send("open-files", paths)
}
