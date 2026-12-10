import { randomUUID } from "node:crypto"
import { EventEmitter } from "node:events"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import * as http from "node:http"
import { createServer } from "node:net"
import { homedir, tmpdir } from "node:os"
import { realpathSync, statSync } from "node:fs"
import { dirname, extname, isAbsolute, join, relative, sep } from "node:path"
import { getCACertificates, setDefaultCACertificates } from "node:tls"
import type { Event } from "electron"
import { app, BrowserWindow, dialog, Menu, Tray } from "electron"

import contextMenu from "electron-context-menu"

import type { InitStep, ServerReadyData, SqliteMigrationProgress, WslConfig } from "../preload/types"
import { checkAppExists, resolveAppPath, wslPath } from "./apps"
import { installStorage } from "./install-storage"
import {
  estimateStorageMigration,
  hasStorageOverrides,
  migrationRequest,
  runStorageMigration,
  storagePointer,
} from "./storage-migration"
import { APP_IDS, CHANNEL, UPDATER_ENABLED } from "./constants"
import { applyAppearance, appDisplayName, currentAppIcon, onAppearanceChange } from "./appearance"
import { checkQuarantine, DEFENDER_URIS, exclusionCommand } from "./defender-repair"
import {
  registerIpcHandlers,
  sendDeepLinks,
  sendOpenFiles,
  sendMenuCommand,
  sendSqliteMigrationProgress,
  sendUpdateAvailable,
  sendUpdateStatus,
  setMainWindow,
} from "./ipc"
import { initLogging } from "./logging"
import { parseMarkdown } from "./markdown"
import { createMenu } from "./menu"
import {
  getDefaultServerUrl,
  getWslConfig,
  preferAppEnv,
  setDefaultServerUrl,
  setWslConfig,
  spawnLocalServer,
  type SidecarListener,
} from "./server"
import {
  createLoadingWindow,
  createMainWindow,
  registerLocalFileProtocol,
  registerRendererProtocol,
  setBackgroundColor,
} from "./windows"
import {
  autoUpdateEnabled,
  checkUpdate,
  checkUpdateAuto,
  checkForUpdates,
  downloadUpdate,
  getUpdateStatus,
  installUpdate,
  setAutoUpdateEnabled,
  setUpdateStatusPublisher,
  setupAutoUpdater,
} from "./updater"
import { Deferred, Effect, Exit, Fiber } from "effect"

const TEST_ONBOARDING = process.env.NOVAWAY_TEST_ONBOARDING === "1"

let logger: ReturnType<typeof initLogging>
let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let server: SidecarListener | null = null
// sidecar 意外退出（Windows 上常见 0xC0000005 访问违例）时自动重启，
// 否则渲染进程会一直对着一个已经没人监听的端口轮询，控制台刷满
// net::ERR_CONNECTION_REFUSED，而且界面永远恢复不了。
let stoppingSidecar = false
let sidecarRestarts = 0
const MAX_SIDECAR_RESTARTS = 6
const SIDECAR_RESTART_DELAYS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000]
let isQuitting = false

const initEmitter = new EventEmitter()
let initStep: InitStep = { phase: "server_waiting", stage: "starting" }

const pendingDeepLinks: string[] = []
/**
 * 系统递进来的文档路径（Finder 双击 / 「打开方式」/ 拖到图标上）。
 *
 * 启动参数里那一条要在窗口就绪前就记下来，所以和深链一样先入队，
 * 渲染进程挂载后再用 `consume-initial-open-files` 取走。
 */
const pendingOpenFiles: string[] = []

const samePath = (input: string, root: string) => {
  const normalize = (value: string) => value.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "")
  const path = normalize(input)
  const base = normalize(root)
  return path === base || path.startsWith(`${base}/`)
}

/**
 * 参数里像文档的项：不是开关、存在、带扩展名。
 * 同时排除应用自己的文件 —— dev 下 argv 里有打包出来的 `out/main/index.js`，
 * 只靠「存在 + 有扩展名」会把启动脚本本身当成用户要打开的文档。
 */
function openFileArgs(argv: string[]): string[] {
  const appRoot = (() => {
    try {
      return app.getAppPath()
    } catch {
      return undefined
    }
  })()
  const execDir = dirname(process.execPath)
  return argv.filter((arg) => {
    if (!arg || arg.startsWith("-")) return false
    if (!isAbsolute(arg) || arg === process.execPath) return false
    if (appRoot && samePath(arg, appRoot)) return false
    if (samePath(arg, execDir)) return false
    if (!extname(arg)) return false
    try {
      return statSync(arg).isFile()
    } catch {
      return false
    }
  })
}

function useEnvProxy() {
  try {
    // Electron 41.2 runs Node 24.14.1; latest @types/node@24 is 24.12.2.
    ;(http as any).setGlobalProxyFromEnv()
  } catch (error) {
    logger.warn("failed to load proxy environment", error)
  }
}

function emitDeepLinks(urls: string[]) {
  if (urls.length === 0) return
  pendingDeepLinks.push(...urls)
  if (mainWindow) sendDeepLinks(mainWindow, urls)
}

/** 把系统递进来的文档转给渲染进程；窗口还没建好就先排队。 */
function emitOpenFiles(paths: string[]) {
  if (paths.length === 0) return
  pendingOpenFiles.push(...paths)
  if (mainWindow) sendOpenFiles(mainWindow, paths)
}

// macOS 的 Finder 在 app ready **之前**就会递 open-file 事件，监听必须在模块加载时就挂上。
app.on("open-file", (event: Event, file: string) => {
  event.preventDefault()
  logger?.log("open file received via open-file", { file })
  emitOpenFiles([file])
})

// 冷启动时（用户在 Finder 里双击、或命令行带文件路径）argv 里就有文件。
emitOpenFiles(openFileArgs(process.argv))

function setInitStep(step: InitStep) {
  initStep = step
  logger.log("init step", { step })
  initEmitter.emit("step", step)
}

// 由主流程在拿到 hostname/port/password 后注入：用同一个端口与密码重启 sidecar。
let relaunchSidecar: (() => Promise<void>) | undefined
let restartResetTimer: NodeJS.Timeout | undefined

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function restartSidecar(code: number) {
  if (!relaunchSidecar || stoppingSidecar || isQuitting) return
  if (sidecarRestarts >= MAX_SIDECAR_RESTARTS) {
    logger.error("sidecar crashed repeatedly, giving up", { code, attempts: sidecarRestarts })
    return
  }
  const delay = SIDECAR_RESTART_DELAYS[Math.min(sidecarRestarts, SIDECAR_RESTART_DELAYS.length - 1)]
  sidecarRestarts++
  logger.warn("restarting sidecar", { code, attempt: sidecarRestarts, delay })
  await sleep(delay)
  if (stoppingSidecar || isQuitting) return
  try {
    await relaunchSidecar()
    logger.info("sidecar restarted", { attempt: sidecarRestarts })
    // 稳定运行 60 秒后清零计数，避免偶发崩溃把配额耗光。
    if (restartResetTimer) clearTimeout(restartResetTimer)
    restartResetTimer = setTimeout(() => {
      if (server) sidecarRestarts = 0
    }, 60_000)
  } catch (error) {
    logger.error("sidecar restart failed", {
      error: error instanceof Error ? error.message : String(error),
    })
    void restartSidecar(code)
  }
}

async function killSidecar() {
  stoppingSidecar = true
  if (!server) return
  const current = server
  server = null
  await current.stop()
}

function showMainWindow() {
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function hideMainWindow() {
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  win.hide()
}

/**
 * 把"更新已下载"交给渲染进程,用应用内的现代 toast 提示(替代老式原生对话框)。
 * 返回 true 表示已成功投递:webContents 存在且还没有开始销毁。
 *
 * 注意这里刻意不检查监听器是否已注册 —— 渲染进程的 preload 在页面加载时就会注册
 * `onUpdateAvailable`,而 IPC 消息在 webContents 上会排队直到页面处理。启动时的后台
 * 检查(不 alertOnFail)会等到主窗口创建后才跑,所以正常都能投递成功;万一渲染进程
 * 已经销毁(退出中)才回退到原生对话框。
 */
function notifyRendererUpdateReady(info: { version?: string }) {
  const win = mainWindow
  if (!win || win.isDestroyed()) return false
  const wc = win.webContents
  if (wc.isDestroyed()) return false
  sendUpdateAvailable(win, info)
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  return true
}

function quitApp() {
  isQuitting = true
  app.quit()
}

/**
 * Windows Defender 误杀自检(仅 win32 且打包后生效):
 * 未签名 exe 被实时防护隔离后,本次进程还活着,但下次启动快捷方式就失效。
 * 命中关键文件缺失时弹原生对话框,引导用户「恢复文件 + 加排除目录」。
 * 只做引导,不静默改系统设置 —— 加排除需要用户在 UAC 里明确确认。
 */
function checkDefenderQuarantine() {
  if (process.platform !== "win32" || !app.isPackaged) return
  const report = checkQuarantine(process.execPath, existsSync)
  if (!report.quarantined) return
  const installDir = process.execPath.replace(/[\\/]([^\\/]+)$/, "")
  logger.warn("defender quarantine suspected", { missing: report.missing, installDir })
  void import("electron").then(({ clipboard, dialog, shell }) => {
    void dialog
      .showMessageBox({
        type: "warning",
        title: "检测到 NovaWay 程序文件缺失",
        message: "部分程序文件可能被 Windows Defender 隔离",
        detail:
          `缺失的文件:${report.missing.join("、")}\n\n` +
          "这通常是杀毒软件对未签名程序的误报,不是病毒。" +
          "建议先在「保护历史记录」里还原被隔离的文件,再把安装目录加入信任,避免再次被拦。",
        buttons: ["打开保护历史记录", "复制修复命令", "忽略"],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      })
      .then(({ response }) => {
        if (response === 0) {
          void shell.openExternal(DEFENDER_URIS.history)
        } else if (response === 1) {
          // 排除命令需要管理员权限,复制到剪贴板让用户在管理员 PowerShell 里执行,
          // 全程用户可见可控,不静默提权。
          clipboard.writeText(exclusionCommand(installDir))
          void dialog.showMessageBox({
            type: "info",
            title: "修复命令已复制",
            message: "已复制排除命令到剪贴板",
            detail:
              "1. 右键开始菜单 → 选「终端(管理员)」\n" +
              "2. 粘贴并回车执行,在 UAC 弹窗里确认\n\n" +
              `命令内容(排除目录:${installDir}):`,
          })
        }
      })
  })
}

function createTray() {
  if (tray) return tray
  tray = new Tray(currentAppIcon())
  tray.setToolTip(appDisplayName())
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: `显示 ${appDisplayName()}`,
        click: () => showMainWindow(),
      },
      {
        label: "隐藏主窗口",
        click: () => hideMainWindow(),
      },
      { type: "separator" },
      {
        label: `退出 ${appDisplayName()}`,
        click: () => quitApp(),
      },
    ]),
  )
  tray.on("click", () => showMainWindow())
  tray.on("double-click", () => showMainWindow())
  return tray
}

/** 图标/名称变更后刷新托盘图标、提示与菜单文案。 */
function refreshTray() {
  if (!tray || tray.isDestroyed()) return
  const icon = currentAppIcon()
  if (!icon.isEmpty()) tray.setImage(icon)
  tray.setToolTip(appDisplayName())
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: `显示 ${appDisplayName()}`, click: () => showMainWindow() },
      { label: "隐藏主窗口", click: () => hideMainWindow() },
      { type: "separator" },
      { label: `退出 ${appDisplayName()}`, click: () => quitApp() },
    ]),
  )
}

function ensureLoopbackNoProxy() {
  const loopback = ["127.0.0.1", "localhost", "::1"]
  const upsert = (key: string) => {
    const items = (process.env[key] ?? "")
      .split(",")
      .map((value: string) => value.trim())
      .filter((value: string) => Boolean(value))

    for (const host of loopback) {
      if (items.some((value: string) => value.toLowerCase() === host)) continue
      items.push(host)
    }

    process.env[key] = items.join(",")
  }

  upsert("NO_PROXY")
  upsert("no_proxy")
}

const main = Effect.gen(function* () {
  contextMenu({ showSaveImageAs: true, showLookUpSelection: false, showSearchWithGoogle: false })

  // on macOS apps run in `/` which can cause issues with ripgrep
  try {
    process.chdir(homedir())
  } catch {}

  process.env.NOVAWAY_DISABLE_EMBEDDED_WEB_UI = "true"

  const appId = app.isPackaged ? APP_IDS[CHANNEL] : "ai.novaway.desktop.dev"
  const onboardingTestRoot = ((): string | undefined => {
    if (!TEST_ONBOARDING) return

    const root = join(tmpdir(), `NovaWay-onboarding-${randomUUID()}`)
    rmSync(root, { recursive: true, force: true })
    ;["data", "config", "cache", "state", "desktop", "session"].forEach((dir) =>
      mkdirSync(join(root, dir), { recursive: true }),
    )
    process.env.NOVAWAY_DB = ":memory:"
    process.env.XDG_DATA_HOME = join(root, "data")
    process.env.XDG_CONFIG_HOME = join(root, "config")
    process.env.XDG_CACHE_HOME = join(root, "cache")
    process.env.XDG_STATE_HOME = join(root, "state")
    return root
  })()
  app.setName(appDisplayName())
  app.setAppUserModelId(appId)
  const legacyDesktop = join(app.getPath("appData"), appId)
  const windowsInstall = process.platform === "win32" && app.isPackaged && !onboardingTestRoot
  const storageOverrides = hasStorageOverrides(process.env, legacyDesktop)
  if (windowsInstall) {
    // Keep the same lock before, during, and after migration, irrespective of the active profile.
    mkdirSync(legacyDesktop, { recursive: true })
    app.setPath("userData", legacyDesktop)
    if (!app.requestSingleInstanceLock()) {
      app.quit()
      return
    }
  }
  const migrationFailed = (() => {
    if (!windowsInstall || !existsSync(migrationRequest(legacyDesktop))) return false
    try {
      runStorageMigration({ home: homedir(), desktop: legacyDesktop, env: process.env })
      return false
    } catch (error) {
      const reason =
        (error as NodeJS.ErrnoException).code === "ENOSPC"
          ? `目标磁盘空间不足。请释放空间或选择其他磁盘后重试。\n${error}`
          : String(error)
      dialog.showErrorBox("NovaWay 数据迁移失败", `迁移未完成，原数据仍在原目录。\n${reason}`)
      return true
    }
  })()

  const storage = (() => {
    if (!windowsInstall || migrationFailed) return
    try {
      return installStorage({
        exe: app.getPath("exe"),
        home: homedir(),
        appId,
        legacyDesktop,
        env: process.env,
        onUnavailable: (root) =>
          dialog.showErrorBox("NovaWay 数据存储", `无法在安装盘写入数据目录：${root}。将继续使用用户目录。`),
      })
    } catch (error) {
      dialog.showErrorBox("NovaWay 数据存储", `无法打开 NovaWay 数据目录。请检查磁盘和访问权限。\n${error}`)
      return false
    }
  })()
  if (storage === false) {
    app.quit()
    return
  }
  app.setPath(
    "userData",
    storage?.desktop ?? (onboardingTestRoot ? join(onboardingTestRoot, "desktop") : legacyDesktop),
  )
  if (storage) {
    app.setPath("sessionData", storage.session)
    app.setPath("temp", storage.env.TEMP)
    app.setAppLogsPath(join(storage.env.XDG_DATA_HOME, "novaway", "log", "desktop"))
    Object.assign(process.env, storage.env)
  }
  if (onboardingTestRoot) app.setPath("sessionData", join(onboardingTestRoot, "session"))
  logger = initLogging()

  try {
    setDefaultCACertificates([...new Set([...getCACertificates("default"), ...getCACertificates("system")])])
  } catch (error) {
    logger.warn("failed to load system certificates", error)
  }

  logger.log("app starting", {
    version: app.getVersion(),
    packaged: app.isPackaged,
    onboardingTest: Boolean(onboardingTestRoot),
  })

  ensureLoopbackNoProxy()
  useEnvProxy()
  // Keep Chromium's implicit loopback bypass: "<-loopback>" removes it and can
  // send authenticated sidecar requests through the system proxy.

  // Do not reserve a fixed DevTools port during development. A second NovaWay
  // instance, another Chromium app, or a stale Electron process can already
  // own the port and Chromium then reports `Cannot start http server for
  // devtools` during startup. DevTools is optional, so leave it disabled by
  // default and only opt in when a caller explicitly supplies a port. `0`
  // lets Chromium choose an available ephemeral port.
  const remoteDebuggingPort = process.env.NOVAWAY_REMOTE_DEBUGGING_PORT?.trim()
  if (!app.isPackaged && remoteDebuggingPort && /^\d+$/.test(remoteDebuggingPort)) {
    const port = Number(remoteDebuggingPort)
    if (port >= 0 && port <= 65_535) app.commandLine.appendSwitch("remote-debugging-port", remoteDebuggingPort)
  }

  if (!windowsInstall && !app.requestSingleInstanceLock()) {
    app.quit()
    return
  }

  preferAppEnv(app.getPath("userData"))

  app.on("second-instance", (_event: Event, argv: string[]) => {
    const urls = argv.filter((arg: string) => arg.startsWith("NovaWay://"))
    if (urls.length) {
      logger.log("deep link received via second-instance", { urls })
      emitDeepLinks(urls)
    }
    // Windows / Linux 的「打开方式」走第二次启动：文件路径就在 argv 里。
    const files = openFileArgs(argv)
    if (files.length) {
      logger.log("open files received via second-instance", { files })
      emitOpenFiles(files)
    }
    showMainWindow()
  })

  app.on("open-url", (event: Event, url: string) => {
    event.preventDefault()
    logger.log("deep link received via open-url", { url })
    emitDeepLinks([url])
  })

  app.on("before-quit", () => {
    isQuitting = true
    void killSidecar()
  })

  app.on("will-quit", () => {
    void killSidecar()
  })

  app.on("window-all-closed", () => {})

  app.on("activate", () => {
    showMainWindow()
  })

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      void killSidecar().finally(() => app.exit(0))
    })
  }

  const serverReady = Deferred.makeUnsafe<ServerReadyData>()
  const loadingComplete = Deferred.makeUnsafe<void>()

  const migrationAvailable = Boolean(windowsInstall && !storage && !storageOverrides)
  let preparedMigration: { token: string; target: string } | undefined
  const prepareStorageMigration = async () => {
    preparedMigration = undefined
    if (!migrationAvailable || isQuitting || existsSync(storagePointer(legacyDesktop))) return null
    const selection = await dialog.showOpenDialog({
      title: "选择 NovaWay 数据目标位置，例如 D 盘上的个人文件夹",
      defaultPath: dirname(dirname(app.getPath("exe"))),
      properties: ["openDirectory", "createDirectory"],
    })
    if (selection.canceled || !selection.filePaths[0]) return null
    const parent = realpathSync(selection.filePaths[0])
    const install = realpathSync(dirname(app.getPath("exe")))
    const offset = relative(install, parent)
    if (!offset || (!isAbsolute(offset) && offset !== ".." && !offset.startsWith(`..${sep}`))) {
      throw new Error("请选择程序安装目录之外的位置，以免升级或卸载时影响迁移后的数据。")
    }
    const target = join(parent, `NovaWay Data (${appId})`)
    if (existsSync(target)) throw new Error(`目标目录已存在，请选择其他位置：${target}`)
    const space = await estimateStorageMigration({ home: homedir(), desktop: legacyDesktop, parent })
    const token = randomUUID()
    const canProceed = space.required <= space.available
    if (canProceed) preparedMigration = { token, target }
    return { token, target, required: Number(space.required), available: Number(space.available) }
  }
  const migrateStorage = async (token: string) => {
    if (
      !preparedMigration ||
      preparedMigration.token !== token ||
      isQuitting ||
      existsSync(storagePointer(legacyDesktop))
    )
      return false
    const target = preparedMigration.target
    preparedMigration = undefined
    if (existsSync(target)) throw new Error(`目标目录已存在，请选择其他位置：${target}`)
    mkdirSync(legacyDesktop, { recursive: true })
    writeFileSync(migrationRequest(legacyDesktop), target, { flag: "wx" })
    isQuitting = true
    await killSidecar()
    app.relaunch()
    app.quit()
    return true
  }

  registerIpcHandlers({
    migrationAvailable,
    prepareStorageMigration,
    migrateStorage,
    installerThemeDir: storage ? legacyDesktop : app.getPath("userData"),
    managedTempDir: storage?.env.TEMP,
    killSidecar: () => killSidecar(),
    awaitInitialization: Effect.fnUntraced(
      function* (sendStep) {
        sendStep(initStep)
        const listener = (step: InitStep) => sendStep(step)
        initEmitter.on("step", listener)
        try {
          logger.log("awaiting server ready")
          const res = yield* Deferred.await(serverReady)
          logger.log("server ready", { url: res.url })
          return res
        } finally {
          initEmitter.off("step", listener)
        }
      },
      (e) => Effect.runPromise(e),
    ),
    getWindowConfig: () => ({ updaterEnabled: UPDATER_ENABLED }),
    consumeInitialDeepLinks: () => pendingDeepLinks.splice(0),
    consumeInitialOpenFiles: () => pendingOpenFiles.splice(0),
    getDefaultServerUrl: () => getDefaultServerUrl(),
    setDefaultServerUrl: (url) => setDefaultServerUrl(url),
    getWslConfig: () => Promise.resolve(getWslConfig()),
    setWslConfig: (config: WslConfig) => setWslConfig(config),
    getDisplayBackend: async () => null,
    setDisplayBackend: async () => undefined,
    parseMarkdown: async (markdown) => parseMarkdown(markdown),
    checkAppExists: (appName) => checkAppExists(appName),
    wslPath: async (path, mode) => wslPath(path, mode),
    resolveAppPath: async (appName) => resolveAppPath(appName),
    loadingWindowComplete: () => Deferred.doneUnsafe(loadingComplete, Effect.void),
    runUpdater: async (alertOnFail) =>
      // 手动检查：只查到「有新版本」，下载由用户在更新按钮上点，进度实时可见。
      checkForUpdates(alertOnFail, killSidecar, notifyRendererUpdateReady, { download: false }),
    // 渲染层发起的检查：手动只查到「有新版本」等用户点下载；
    // 自动（启动/定时）查到就自己下，和启动检查保持一致。
    checkUpdate: async (options?: { manual?: boolean }) => (options?.manual ? checkUpdate(options) : checkUpdateAuto()),
    downloadUpdate: async () => downloadUpdate(),
    updateStatus: () => getUpdateStatus(),
    setAutoUpdate: (enabled) => setAutoUpdateEnabled(enabled),
    installUpdate: async () => installUpdate(killSidecar),
    setBackgroundColor: (color) => setBackgroundColor(color),
    // 窗口控制交给渲染层（Header 内联自绘）；win32 不再使用原生 titleBarOverlay。
    minimizeWindow: () => mainWindow?.minimize(),
    toggleMaximizeWindow: () => {
      if (!mainWindow) return
      if (mainWindow.isMaximized()) mainWindow.unmaximize()
      else mainWindow.maximize()
    },
    closeWindow: () => mainWindow?.close(),
    isWindowMaximized: () => mainWindow?.isMaximized() ?? false,
  })

  yield* Effect.promise(() => app.whenReady())

  app.setAsDefaultProtocolClient("NovaWay")
  registerRendererProtocol()
  registerLocalFileProtocol()
  // Preview HTTP interception is registered lazily when a preview inspector
  // origin is actually selected. Registering a custom handler for every HTTP
  // request at startup breaks the normal sidecar transport on Electron/Windows.
  // 应用自定义外观（图标/名称）：启动时套用一次，之后每次变更刷新托盘与窗口。
  applyAppearance()
  onAppearanceChange(() => refreshTray())
  createTray()
  setupAutoUpdater()
  // Defender 误杀自检:exe/关键 DLL 被隔离后进程仍能活着,但下次启动就找不到了。
  // 早于主窗口创建检测,命中就弹原生对话框引导用户恢复 + 加排除。
  checkDefenderQuarantine()
  // 更新状态实时推给渲染进程（检查中 / 有新版本 / 下载进度 / 已下载）。
  // 窗口还没建好时推不出去，渲染进程挂载后会主动拉一次当前状态。
  setUpdateStatusPublisher((status) => {
    const win = mainWindow
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return
    sendUpdateStatus(win, status)
  })

  const needsMigration = ((): boolean => {
    if (process.env.NOVAWAY_DB === ":memory:") return false

    const xdg = process.env.XDG_DATA_HOME
    const base = xdg && xdg.length > 0 ? xdg : join(homedir(), ".local", "share")
    return !existsSync(join(base, "novaway", "novaway.db"))
  })()
  let overlay: BrowserWindow | null = null

  const openMainWindow = () => {
    const win = createMainWindow()
    mainWindow = win
    setMainWindow(win)
    createMenu({
      trigger: (id) => mainWindow && sendMenuCommand(mainWindow, id),
      checkForUpdates: () => {
        void checkForUpdates(true, killSidecar, notifyRendererUpdateReady, { download: false })
      },
      reload: () => mainWindow?.reload(),
      relaunch: () => {
        void killSidecar().finally(() => {
          app.relaunch()
          app.exit(0)
        })
      },
    })

    win.on("closed", () => {
      mainWindow = null
      setMainWindow(null)
    })

    win.on("close", (event) => {
      if (isQuitting) return
      event.preventDefault()
      hideMainWindow()
    })

    // Keep the migration window up until the main window can show its first paint.
    const migrationWindow = overlay
    if (migrationWindow) {
      win.once("show", () => {
        if (!migrationWindow.isDestroyed()) migrationWindow.close()
      })
    }
  }

  // Ordinary starts show the real window while the sidecar initializes.
  if (!needsMigration) openMainWindow()

  const port = yield* Effect.gen(function* () {
    const fromEnv = process.env.NOVAWAY_PORT
    if (fromEnv) {
      const parsed = Number.parseInt(fromEnv, 10)
      if (!Number.isNaN(parsed)) return parsed
    }

    const res = yield* Deferred.make<number, unknown>()
    const server = createServer()
    server.on("error", (e) => Deferred.failSync(res, () => e))
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (typeof address !== "object" || !address) {
        server.close()
        Deferred.failSync(res, () => new Error("Failed to get port"))
        return
      }
      const port = address.port
      server.close(() => Effect.runSync(Deferred.succeed(res, port)))
    })

    return yield* Deferred.await(res)
  })
  const hostname = "127.0.0.1"
  // Keep the renderer URL identical to the IPv4 loopback interface used by the
  // sidecar. The explicit endpoint is the reliable authenticated transport on
  // Windows; localhost may resolve to a different loopback family in Chromium.
  const url = `http://${hostname}:${port}`
  const password = randomUUID()

  const loadingTask = yield* Effect.gen(function* () {
    logger.log("sidecar connection started", { url })

    initEmitter.on("sqlite", (progress: SqliteMigrationProgress) => {
      setInitStep({ phase: "sqlite_waiting", progress: progress.type === "Done" ? 100 : progress.value })
      if (overlay && !overlay.isDestroyed()) sendSqliteMigrationProgress(overlay, progress)
    })

    ensureLoopbackNoProxy()
    useEnvProxy()

    // 数据库由 sidecar 内置的驱动直接访问（见 src/database），不再需要随包的 dbx MCP server。
    // 旧的 dbx 连接库路径仍传给 sidecar：首次启动时会导入到数据库页面，避免用户重配。
    process.env.NOVAWAY_DBX_LEGACY_DB = join(app.getPath("userData"), "dbx", "dbx.db")
    // 开发环境使用系统 Node.js；打包环境使用应用内置的独立 Node.js。
    // 目前只有随包的 Playwright MCP 与插件 CLI 会用它当解释器。
    const bundledNode =
      process.platform === "win32"
        ? join(process.resourcesPath, "node", "node.exe")
        : join(process.resourcesPath, "node", "bin", "node")
    process.env.NOVAWAY_NODE_PATH = app.isPackaged ? bundledNode : "node"
    // 随包的 ripgrep：优先于联网下载，离线环境下搜索工具也能用。
    const bundledRg = app.isPackaged
      ? join(process.resourcesPath, "ripgrep", process.platform === "win32" ? "rg.exe" : "rg")
      : join(app.getAppPath(), "resources", "ripgrep", process.platform === "win32" ? "rg.exe" : "rg")
    if (existsSync(bundledRg)) process.env.NOVAWAY_RG_PATH = bundledRg
    // 浏览器 MCP 随安装包分发，打包环境使用内置 Node 和系统 Chrome/Edge，
    // 避免依赖用户机器上的 npx、Node.js 或联网拉取。
    const playwrightMcpDir = app.isPackaged
      ? join(process.resourcesPath, "playwright-mcp")
      : join(app.getAppPath(), "resources", "playwright-mcp")
    const playwrightMcpCli = join(playwrightMcpDir, "node_modules", "@playwright", "mcp", "cli.js")
    if (existsSync(playwrightMcpCli)) {
      process.env.PLAYWRIGHT_MCP_SERVER_PATH = playwrightMcpCli
      process.env.PLAYWRIGHT_MCP_NODE_PATH = app.isPackaged ? bundledNode : "node"
      process.env.PLAYWRIGHT_MCP_BROWSER =
        process.env.PLAYWRIGHT_MCP_BROWSER ?? (process.platform === "win32" ? "msedge" : "chrome")
    }
    // 内置浏览器工具（browser_*）自己拉起的是无窗口 Chrome/Edge，不会盖住用户桌面。
    // 之前启动器里没有这条开关，工具会直接报「未允许启动隔离浏览器」，模型于是退回
    // shell 去起一个**可见**的外部 Chrome（还常配着同名外部技能）—— 那个窗口覆盖整个
    // NovaWay 且应用里关不掉。这里显式放行；想连用户自己开着的浏览器时用 BROWSER_CDP_URL，
    // 想完全禁止则设 BROWSER_ALLOW_LAUNCH=0。
    process.env.BROWSER_ALLOW_LAUNCH = process.env.BROWSER_ALLOW_LAUNCH ?? "1"
    // 默认全局插件 PowersNexus 从 Gitee 安装；其 CLI 需要 Node（复用内置 Node）
    process.env.POWERSNEXUS_NODE_PATH = process.env.POWERSNEXUS_NODE_PATH ?? process.env.NOVAWAY_NODE_PATH

    logger.log("spawning sidecar", { url })

    const launch = () =>
      spawnLocalServer(hostname, port, password, {
        needsMigration,
        userDataPath: app.getPath("userData"),
        onSqliteProgress: (progress) => initEmitter.emit("sqlite", progress),
        onInitStage: (stage) => setInitStep({ phase: "server_waiting", stage }),
        onStdout: (message) => logger.log("sidecar stdout", { message }),
        onStderr: (message) => {
          // Windows ConPTY 的 console-list agent 在 AttachConsole 失败时会把整个栈打到
          // stderr;node-pty 对它有 5 秒超时兜底(回退成 shell pid),不影响终端功能,
          // 每次关终端刷一条纯属噪音,这里过滤掉。
          if (/conpty_console_list_agent|AttachConsole failed/u.test(message)) return
          logger.warn("sidecar stderr", { message })
        },
        onExit: (code) => {
          // 0xC0000005 = ACCESS_VIOLATION：通常是原生模块 ABI 不匹配
          // （better-sqlite3 / node-pty / keytar 用 Node 而不是 Electron 的 ABI 编译）。
          logger.warn("sidecar exited", {
            code,
            reason:
              code === 3221225477
                ? "ACCESS_VIOLATION (likely native module ABI mismatch)"
                : code === 3221225725
                  ? "STACK_BUFFER_OVERRUN"
                  : "unknown",
          })
          // 主动停止（退出 / 更新 / 重启）不处理；意外退出则按退避时间重启，
          // 端口与密码保持不变，渲染进程里已经拿到的 URL 仍然有效。
          if (stoppingSidecar || isQuitting) return
          void restartSidecar(code)
        },
      })

    const { listener, health } = yield* Effect.promise(launch)
    server = listener
    // 崩溃后由 restartSidecar 复用同一端口 + 密码重启，渲染进程里已拿到的 URL 继续有效。
    relaunchSidecar = async () => {
      const next = await launch()
      server = next.listener
      void next.health.wait.catch(() => undefined)
    }
    yield* Effect.tryPromise(() => health.wait).pipe(
      Effect.timeout("30 seconds"),
      Effect.catch((e) =>
        Effect.sync(() => {
          logger.error("sidecar health check failed", e.toString())
        }),
      ),
    )

    logger.log("loading task finished")
  }).pipe(Effect.forkChild)

  if (needsMigration) {
    const show = yield* loadingTask.pipe(
      Fiber.await,
      Effect.timeout("1 second"),
      Effect.as(false),
      Effect.catch(() => Effect.succeed(true)),
    )
    if (show) {
      overlay = createLoadingWindow()
      overlay.once("closed", () => Deferred.doneUnsafe(loadingComplete, Effect.void))
    }
  }

  yield* Fiber.await(loadingTask).pipe(
    Effect.tap((exit) =>
      Effect.sync(() => {
        if (Exit.isFailure(exit)) logger.error("Sidecar initialization failed", exit.cause)
      }),
    ),
    Effect.timeout("120 seconds"),
    Effect.catch(() => {
      logger.error("Initialization timeout after 120 seconds")
      return Effect.void
    }),
  )
  setInitStep({ phase: "done" })

  // Settle even on failure so the renderer can show its connection error and retry.
  // Waiting for native startup also avoids starting the renderer's shorter health timeout prematurely.
  yield* Deferred.succeed(serverReady, { url, username: "NovaWay", password })

  if (overlay) {
    yield* Deferred.await(loadingComplete).pipe(
      Effect.timeoutOrElse({ duration: "3 seconds", orElse: () => Effect.void }),
    )
  }

  if (needsMigration && !isQuitting) openMainWindow()

  // 不阻塞首屏加载;启动检查会立刻把「有新版本」推给渲染进程（侧栏按钮随即可见），
  // 安装包在后台下完再推「已下载」，用户点「安装并重启」才真正安装
  // (装完由安装器 --force-run 直接拉起新版本)。
  // 设置里关掉「启动时检查更新」后这里不再检查（开关持久化在主进程 store）。
  if (autoUpdateEnabled()) void checkForUpdates(false, killSidecar, notifyRendererUpdateReady, { download: true })
})

Effect.runFork(main)
