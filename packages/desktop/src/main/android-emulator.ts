import { execFile } from "node:child_process"
import type { ChildProcess } from "node:child_process"
import { promisify } from "node:util"
import os from "node:os"
import path from "node:path"
import { access, mkdir, readdir, stat } from "node:fs/promises"
import { ensureScrcpyServerJar } from "./scrcpy-server-download"
import { ScrcpyStreamSession } from "./scrcpy-stream-session"
import { getSetting, getStore } from "./store"
import {
  isAllowedAndroidSdkPackage,
  parseAvailableAndroidSdkPackages,
  parseInstalledAndroidSdkPackages,
} from "./android-sdk-packages"
import { encodeScrcpyKey, encodeScrcpyTap, encodeScrcpyText, encodeScrcpyTouchEvent } from "./scrcpy-control-protocol"

const execFileAsync = promisify(execFile)
const streams = new Map<
  string,
  {
    id: string
    owner: {
      isDestroyed(): boolean
      send(channel: string, payload: unknown): void
      once(event: string, listener: () => void): unknown
    }
    session: ScrcpyStreamSession
    cleanup: () => void
  }
>()
const liveTouchStarts = new Map<string, { x: number; y: number; at: number }>()
const sdkInstallJobs = new Map<string, SdkInstallJob>()
const env = process.env
const binary = (root: string, name: string) =>
  path.join(root, "platform-tools", process.platform === "win32" ? `${name}.exe` : name)
const emulatorBinary = (root: string) =>
  path.join(root, "emulator", process.platform === "win32" ? "emulator.exe" : "emulator")

async function findSdk() {
  const configured = getSetting("android.sdkPath")
  const configuredRoot = typeof configured === "string" ? configured : null
  const candidates = [
    configuredRoot,
    env.ANDROID_SDK_ROOT,
    env.ANDROID_HOME,
    path.join(os.homedir(), "AppData", "Local", "Android", "Sdk"),
    path.join(os.homedir(), "Android", "Sdk"),
    path.join(os.homedir(), "Library", "Android", "sdk"),
  ].filter((x): x is string => !!x)
  for (const root of [...new Set(candidates)]) {
    try {
      await access(binary(root, "adb"))
      return root
    } catch {}
  }
  return null
}
async function findSdkManager(preferredRoot?: string) {
  const configured = getSetting("android.sdkPath")
  const configuredRoot = typeof configured === "string" ? configured : null
  const roots = [
    preferredRoot,
    configuredRoot,
    env.ANDROID_SDK_ROOT,
    env.ANDROID_HOME,
    path.join(os.homedir(), "AppData", "Local", "Android", "Sdk"),
    path.join(os.homedir(), "Android", "Sdk"),
    path.join(os.homedir(), "Library", "Android", "sdk"),
  ].filter((root): root is string => !!root)
  const executableName = process.platform === "win32" ? "sdkmanager.bat" : "sdkmanager"
  for (const root of [...new Set(roots.map((item) => path.resolve(item)))]) {
    const toolRoots: string[] = []
    const commandLineTools = path.join(root, "cmdline-tools")
    try {
      const versions = await readdir(commandLineTools)
      if (versions.includes("latest")) toolRoots.push(path.join(commandLineTools, "latest", "bin"))
      toolRoots.push(
        ...versions
          .filter((version) => version !== "latest")
          .sort()
          .reverse()
          .map((version) => path.join(commandLineTools, version, "bin")),
      )
    } catch {}
    toolRoots.push(path.join(root, "tools", "bin"))
    for (const binDir of toolRoots) {
      const executable = path.join(binDir, executableName)
      try {
        await access(executable)
        return { root, executable }
      } catch {}
    }
  }
  return null
}

async function findJavaHome() {
  const candidates = [env.JAVA_HOME, env.ANDROID_STUDIO_JDK]
  if (process.platform === "win32") {
    const programFiles = env.ProgramFiles ?? "C:\\Program Files"
    const localAppData = env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local")
    candidates.push(path.join(programFiles, "Android", "Android Studio", "jbr"))
    candidates.push(path.join(localAppData, "Programs", "Android Studio", "jbr"))
    candidates.push(path.join(programFiles, "Android", "Android Studio", "jre"))
  } else if (process.platform === "darwin") {
    candidates.push("/Applications/Android Studio.app/Contents/jbr/Contents/Home")
    candidates.push(
      path.join(os.homedir(), "Applications", "Android Studio.app", "Contents", "jbr", "Contents", "Home"),
    )
  } else {
    candidates.push(
      "/opt/android-studio/jbr",
      "/usr/local/android-studio/jbr",
      path.join(os.homedir(), "android-studio", "jbr"),
    )
  }
  const javaName = process.platform === "win32" ? "java.exe" : "java"
  for (const candidate of candidates.filter((item): item is string => !!item)) {
    const java = path.join(candidate, "bin", javaName)
    try {
      await access(java)
      return path.resolve(candidate)
    } catch {}
  }
  return undefined
}

async function findAvdManager() {
  const sdkManager = await findSdkManager()
  if (!sdkManager) return null
  const executableName = process.platform === "win32" ? "avdmanager.bat" : "avdmanager"
  const executable = path.join(path.dirname(sdkManager.executable), executableName)
  try {
    await access(executable)
    return { root: sdkManager.root, executable }
  } catch {
    return null
  }
}

async function run(file: string, args: string[], timeout = 15000) {
  const result = await execFileAsync(file, args, { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
  return result.stdout.trim()
}
function safeSerial(value: string) {
  if (!/^[\w.:-]+$/.test(value)) throw new Error("Invalid Android device id")
  return value
}

export async function androidEmulatorSetSdkPath(root: string | null) {
  if (root === null || !root.trim()) {
    getStore().delete("android.sdkPath")
    return androidEmulatorStatus()
  }
  const resolved = path.resolve(root.trim())
  try {
    const info = await stat(resolved)
    if (!info.isDirectory()) throw new Error("not a directory")
  } catch {
    throw new Error("所选目录不存在或不是文件夹，请选择或先创建 Android SDK 根目录。")
  }
  getStore().set("android.sdkPath", resolved)
  return androidEmulatorStatus()
}

export async function androidEmulatorSetEnabled(enabled: boolean) {
  if (typeof enabled !== "boolean") throw new Error("Invalid emulator enabled state")
  getStore().set("android.mobileEmulatorEnabled", enabled)
  if (!enabled) for (const stream of [...streams.values()]) stopAndroidEmulatorStream(stream.id, stream.owner)
  return androidEmulatorStatus()
}

export async function androidEmulatorStatus() {
  const enabled = getSetting("android.mobileEmulatorEnabled") !== false
  const savedMode = getSetting("android.mobileEmulatorOpeningMode")
  const openingMode = savedMode === "ask" || savedMode === "specific" ? savedMode : "last-used"
  const defaultDevice = getSetting("android.mobileEmulatorDefaultDevice")
  const lastUsedDevice = getSetting("android.mobileEmulatorLastUsedDevice")
  const preferences = {
    openingMode,
    defaultDevice: typeof defaultDevice === "string" ? defaultDevice : "",
    lastUsedDevice: typeof lastUsedDevice === "string" ? lastUsedDevice : "",
  }
  const sdk = await findSdk()
  const sdkManager = await findSdkManager()
  const configuredRoot = getSetting("android.sdkPath")
  const savedSdkRoot = typeof configuredRoot === "string" ? configuredRoot : null
  const sdkRoot = savedSdkRoot ?? sdk ?? sdkManager?.root ?? null
  if (!sdk)
    return {
      enabled,
      ...preferences,
      available: false,
      sdk: null,
      sdkRoot,
      sdkManagerAvailable: Boolean(sdkManager),
      devices: [],
      avds: [],
      error: "找不到 Android SDK Platform-Tools。请通过 Android Studio SDK Manager 安装，或安装后选择 SDK 根目录。",
    }
  const adb = binary(sdk, "adb")
  const emulatorAvailable = await access(emulatorBinary(sdk))
    .then(() => true)
    .catch(() => false)
  let devices: Array<{ id: string; state: string; details: string }> = []
  let avds: string[] = []
  let error: string | null = null
  try {
    const output = await run(adb, ["devices", "-l"])
    devices = output
      .split(/\r?\n/)
      .slice(1)
      .filter(Boolean)
      .map((line) => {
        const [id, state, ...rest] = line.trim().split(/\s+/)
        return { id, state, details: rest.join(" ") }
      })
    avds = (await run(emulatorBinary(sdk), ["-list-avds"])).split(/\r?\n/).filter(Boolean)
  } catch (e) {
    error = String(e)
  }
  return {
    enabled,
    ...preferences,
    available: true,
    emulatorAvailable,
    sdk,
    sdkRoot,
    sdkManagerAvailable: Boolean(sdkManager),
    devices,
    avds,
    error,
  }
}

type SdkManagerOwner = { isDestroyed(): boolean; send(channel: string, payload: unknown): void }
type SdkManagerProgress = (line: string) => void
type SdkInstallJob = { child?: ChildProcess; owner: SdkManagerOwner; cancelled: boolean }

async function terminateSdkManager(child: ChildProcess) {
  if (process.platform === "win32" && child.pid) {
    const { spawn } = await import("node:child_process")
    const killer = spawn("taskkill.exe", ["/pid", String(child.pid), "/t", "/f"], {
      windowsHide: true,
      stdio: "ignore",
    })
    killer.on("error", () => child.kill())
    killer.unref()
  } else {
    child.kill()
  }
}

async function runSdkManager(
  manager: { root: string; executable: string },
  args: string[],
  options: {
    input?: string
    timeoutMs?: number
    onLine?: SdkManagerProgress
    jobId?: string
    owner?: SdkManagerOwner
    sdkRoot?: string
  } = {},
) {
  const { spawn } = await import("node:child_process")
  const isWindowsBatch = process.platform === "win32" && manager.executable.toLowerCase().endsWith(".bat")
  const targetRoot = path.resolve(options.sdkRoot ?? manager.root)
  const rootArg = `--sdk_root=${targetRoot}`
  let command: string
  let commandArgs: string[]
  if (isWindowsBatch) {
    if (/[\"%!&|<>^\r\n]/.test(targetRoot) || /[\"%!&|<>^\r\n]/.test(manager.executable)) {
      throw new Error("SDK 路径包含 Windows 命令解释器不支持的特殊字符。请将 SDK 移动到普通本地路径后重试。")
    }
    const quote = (value: string) => `"${value}"`
    const commandLine = `${quote(manager.executable)} ${[rootArg, ...args].map(quote).join(" ")}`
    command = env.ComSpec ?? "cmd.exe"
    commandArgs = ["/d", "/s", "/c", `"${commandLine}"`]
  } else {
    command = manager.executable
    commandArgs = [rootArg, ...args]
  }
  if (options.jobId) {
    const job = sdkInstallJobs.get(options.jobId)
    if (job?.cancelled) throw new Error("Android SDK installation was cancelled")
    if (job && options.owner && job.owner !== options.owner)
      throw new Error("SDK install job belongs to another window")
  }
  const javaHome = await findJavaHome()
  const childEnv = javaHome
    ? { ...env, JAVA_HOME: javaHome, PATH: `${path.join(javaHome, "bin")}${path.delimiter}${env.PATH ?? ""}` }
    : env
  const child = spawn(command, commandArgs, {
    env: childEnv,
    windowsHide: true,
    windowsVerbatimArguments: isWindowsBatch,
    stdio: ["pipe", "pipe", "pipe"],
  })
  if (options.jobId && options.owner) {
    const job = sdkInstallJobs.get(options.jobId) ?? { owner: options.owner, cancelled: false }
    job.child = child
    sdkInstallJobs.set(options.jobId, job)
    if (job.cancelled) void terminateSdkManager(child)
  }
  let output = ""
  let pending = ""
  const reportLine = (line: string) => {
    const clean = line.trim()
    if (!clean) return
    options.onLine?.(clean)
    if (options.jobId && options.owner && !options.owner.isDestroyed()) {
      options.owner.send("android-emulator:sdk-install-progress", { jobId: options.jobId, line: clean })
    }
  }
  const sendLines = (chunk: Buffer) => {
    output += chunk.toString("utf8")
    if (output.length > 16 * 1024 * 1024) output = output.slice(-16 * 1024 * 1024)
    pending += chunk.toString("utf8")
    const lines = pending.split(/[\r\n]+/)
    pending = lines.pop() ?? ""
    for (const line of lines) reportLine(line)
  }
  child.stdout?.on("data", sendLines)
  child.stderr?.on("data", sendLines)
  child.stdin?.end(options.input)
  let timer: NodeJS.Timeout | undefined
  if (options.timeoutMs)
    timer = setTimeout(() => {
      void terminateSdkManager(child)
    }, options.timeoutMs)
  try {
    return await new Promise<string>((resolve, reject) => {
      child.once("error", reject)
      child.once("close", (code, signal) => {
        reportLine(pending)
        if (code === 0) resolve(output.trim())
        else
          reject(
            new Error(
              `sdkmanager failed${signal ? ` (${signal})` : ` (exit ${code})`}${output.trim() ? `: ${output.trim().slice(-4000)}` : ""}`,
            ),
          )
      })
    })
  } finally {
    if (timer) clearTimeout(timer)
    if (options.jobId) {
      const job = sdkInstallJobs.get(options.jobId)
      if (job?.child === child) job.child = undefined
    }
  }
}

export async function androidEmulatorSdkPackageStatus(root?: string | null, queryAvailable = true) {
  const requestedRoot = typeof root === "string" && root.trim() ? path.resolve(root.trim()) : undefined
  const manager = await findSdkManager(requestedRoot)
  const recommendedAbi = process.arch === "arm64" ? "arm64-v8a" : "x86_64"
  if (!manager)
    return {
      sdkRoot: requestedRoot ?? null,
      sdkManagerAvailable: false,
      installedPackages: [] as string[],
      availablePackages: [] as string[],
      recommendedAbi,
    }
  const targetRoot = requestedRoot ?? manager.root
  const errors: string[] = []
  let installedPackages: string[] = []
  let availablePackages: string[] = []
  try {
    const output = await runSdkManager(manager, ["--list_installed"], { timeoutMs: 120_000, sdkRoot: targetRoot })
    installedPackages = parseInstalledAndroidSdkPackages(output)
  } catch (error) {
    errors.push(String(error))
  }
  if (queryAvailable) {
    try {
      const output = await runSdkManager(manager, ["--list"], { timeoutMs: 120_000, sdkRoot: targetRoot })
      availablePackages = parseAvailableAndroidSdkPackages(output)
    } catch (error) {
      errors.push(String(error))
    }
  }
  return {
    sdkRoot: targetRoot,
    sdkManagerAvailable: true,
    installedPackages: [...new Set(installedPackages)],
    availablePackages: [...new Set(availablePackages)],
    ...(errors.length ? { error: errors.join("\n") } : {}),
    recommendedAbi,
  }
}

export async function androidEmulatorInstallSdkPackages(
  jobId: string,
  packages: string[],
  acceptedLicenses: boolean,
  owner: SdkManagerOwner,
) {
  if (!/^[\w-]{1,100}$/.test(jobId)) throw new Error("Invalid SDK install job id")
  if (sdkInstallJobs.size > 0) throw new Error("Another Android SDK installation is already running")
  if (!acceptedLicenses) throw new Error("请先确认并接受 Android SDK 许可协议。")
  if (
    !Array.isArray(packages) ||
    packages.length === 0 ||
    packages.length > 8 ||
    packages.some((item) => !isAllowedAndroidSdkPackage(item))
  ) {
    throw new Error("包含不支持的 Android SDK package。")
  }
  if (owner.isDestroyed()) throw new Error("Settings window has closed")
  const job: SdkInstallJob = { owner, cancelled: false }
  sdkInstallJobs.set(jobId, job)
  try {
    const manager = await findSdkManager()
    if (job.cancelled) throw new Error("Android SDK installation was cancelled")
    if (!manager)
      throw new Error(
        "没有找到 Android SDK Command-line Tools/sdkmanager。请先安装 Android Studio 并在 SDK Manager 中安装 Command-line Tools。",
      )
    const configuredRoot = getSetting("android.sdkPath")
    const targetRoot =
      typeof configuredRoot === "string" && configuredRoot.trim() ? path.resolve(configuredRoot) : manager.root
    await mkdir(targetRoot, { recursive: true })
    getStore().set("android.sdkPath", targetRoot)
    if (!owner.isDestroyed())
      owner.send("android-emulator:sdk-install-progress", {
        jobId,
        line: "正在验证 Android SDK 许可…",
        stage: "licenses",
      })
    await runSdkManager(manager, ["--licenses"], {
      input: "y\n".repeat(64),
      timeoutMs: 120_000,
      jobId,
      owner,
      sdkRoot: targetRoot,
    })
    if (job.cancelled) throw new Error("Android SDK installation was cancelled")
    if (!owner.isDestroyed())
      owner.send("android-emulator:sdk-install-progress", {
        jobId,
        line: "许可已确认，开始下载所选组件…",
        stage: "install",
      })
    await runSdkManager(manager, ["--install", ...packages], {
      timeoutMs: 60 * 60 * 1000,
      jobId,
      owner,
      sdkRoot: targetRoot,
    })
    if (job.cancelled) throw new Error("Android SDK installation was cancelled")
    const status = await androidEmulatorStatus()
    if (job.cancelled) throw new Error("Android SDK installation was cancelled")
    if (!owner.isDestroyed())
      owner.send("android-emulator:sdk-install-progress", { jobId, line: "SDK 组件安装完成。", stage: "done" })
    return status
  } finally {
    if (sdkInstallJobs.get(jobId) === job) sdkInstallJobs.delete(jobId)
  }
}

export function androidEmulatorCancelSdkInstall(jobId: string, owner: SdkManagerOwner) {
  const job = sdkInstallJobs.get(jobId)
  if (!job || job.owner !== owner) return false
  job.cancelled = true
  if (job.child) void terminateSdkManager(job.child)
  return true
}

export async function androidEmulatorCreateAvd(name: string, image: string, device = "pixel_2") {
  if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(name))
    throw new Error("AVD 名称仅允许字母、数字、点、下划线和连字符，长度不超过 40。")
  if (typeof device !== "string" || !/^pixel_[0-9]+$/.test(device)) throw new Error("不支持的 Android 虚拟设备型号。")
  if (
    typeof image !== "string" ||
    !/^system-images;android-\d{2,3};(google_apis|google_apis_playstore);(x86_64|arm64-v8a)$/.test(image)
  )
    throw new Error("不支持的 Android 系统镜像。")
  const rootSetting = getSetting("android.sdkPath")
  const sdkRoot = typeof rootSetting === "string" && rootSetting.trim() ? path.resolve(rootSetting) : undefined
  const packageStatus = await androidEmulatorSdkPackageStatus(sdkRoot, false)
  if (!packageStatus.sdkManagerAvailable) throw new Error("找不到 Android SDK Command-line Tools。")
  if (
    !packageStatus.installedPackages.includes("platform-tools") ||
    !packageStatus.installedPackages.includes("emulator")
  ) {
    throw new Error("创建并启动 AVD 前，请先在目标 SDK 中安装 Platform-Tools 和 Android Emulator。")
  }
  if (!packageStatus.installedPackages.includes(image)) throw new Error("请先安装所选系统镜像，再创建虚拟设备。")
  const avdManager = await findAvdManager()
  if (!avdManager)
    throw new Error("找不到 avdmanager。请在 Android Studio SDK Manager 中安装 Android SDK Command-line Tools。")
  const existingAvds = (
    await runSdkManager(avdManager, ["list", "avd", "--compact"], {
      timeoutMs: 30_000,
      sdkRoot: sdkRoot ?? avdManager.root,
    })
  )
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean)
  if (existingAvds.includes(name)) throw new Error(`名为 ${name} 的 AVD 已存在。`)
  await runSdkManager(avdManager, ["create", "avd", "--name", name, "--package", image, "--device", device], {
    input: "no\n",
    timeoutMs: 120_000,
    sdkRoot: sdkRoot ?? avdManager.root,
  })
  return androidEmulatorStatus()
}

export async function androidEmulatorSetOpeningPreferences(mode: string, defaultDevice: string) {
  if (mode !== "last-used" && mode !== "ask" && mode !== "specific") throw new Error("Invalid emulator opening mode")
  if (defaultDevice && !/^[\w.:-]+$/.test(defaultDevice)) throw new Error("Invalid Android device id")
  getStore().set("android.mobileEmulatorOpeningMode", mode)
  getStore().set("android.mobileEmulatorDefaultDevice", defaultDevice)
  return androidEmulatorStatus()
}

export async function androidEmulatorSetLastUsedDevice(serial: string) {
  getStore().set("android.mobileEmulatorLastUsedDevice", safeSerial(serial))
}

export async function androidEmulatorStart(avd: string) {
  if (getSetting("android.mobileEmulatorEnabled") === false) throw new Error("手机模拟器已在设置中关闭。")
  if (!/^[\w.-]+$/.test(avd)) throw new Error("Invalid AVD name")
  const sdk = await findSdk()
  if (!sdk) throw new Error("Android SDK not found")
  const adb = binary(sdk, "adb")
  const before = (await run(adb, ["devices"]))
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim().split(/\s+/)[0])
    .filter((id) => /^emulator-\d+$/.test(id))
  let existingTarget: string | undefined
  for (const serial of before) {
    try {
      const name = (await run(adb, ["-s", serial, "emu", "avd", "name"], 5000)).split(/\r?\n/)[0].trim()
      if (name === avd) {
        existingTarget = serial
        if ((await run(adb, ["-s", serial, "shell", "getprop", "sys.boot_completed"], 5000)).trim() === "1")
          return { started: true, serial }
      }
    } catch {}
  }
  const { spawn } = await import("node:child_process")
  let child: import("node:child_process").ChildProcess | undefined
  if (!existingTarget)
    child = spawn(emulatorBinary(sdk), ["-avd", avd], { detached: true, stdio: "ignore", windowsHide: true })
  let launchError: Error | undefined
  child?.once("error", (error) => {
    launchError = error
  })
  child?.unref()
  const deadline = Date.now() + 180_000
  while (Date.now() < deadline) {
    if (launchError) throw launchError
    const lines = (await run(adb, ["devices"])).split(/\r?\n/).slice(1)
    const serial = lines
      .map((line) => line.trim().split(/\s+/))
      .find(
        ([id, state]) =>
          /^emulator-\d+$/.test(id) && state === "device" && (id === existingTarget || !before.includes(id)),
      )?.[0]
    if (serial) {
      try {
        if ((await run(adb, ["-s", serial, "shell", "getprop", "sys.boot_completed"], 5000)).trim() === "1")
          return { started: true, serial }
      } catch {}
    }
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  throw new Error(`AVD ${avd} did not finish booting within 180 seconds`)
}
export async function startAndroidEmulatorStream(
  serial: string,
  owner: {
    isDestroyed(): boolean
    send(channel: string, payload: unknown): void
    once(event: string, listener: () => void): unknown
  },
) {
  if (getSetting("android.mobileEmulatorEnabled") === false) throw new Error("手机模拟器已在设置中关闭。")
  const device = safeSerial(serial)
  const sdk = await findSdk()
  if (!sdk) throw new Error("Android SDK not found")
  const previous = streams.get(device)
  if (previous) stopAndroidEmulatorStream(previous.id, previous.owner)
  const jar = await ensureScrcpyServerJar()
  const runCommand = async (program: string, args: string[]) => {
    const result = await execFileAsync(program, args, { timeout: 30000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 })
    return { stdout: result.stdout.trim() }
  }
  const id = `${device}:${Date.now()}:${Math.random().toString(36).slice(2)}`
  let session: ScrcpyStreamSession | undefined
  session = await ScrcpyStreamSession.start(
    { runner: runCommand, sdk: { adb: binary(sdk, "adb") }, serial: device, localJarPath: jar, maxSize: 1280 },
    {
      onMeta: (meta) => {
        if (!owner.isDestroyed()) owner.send("android-emulator:video-meta", { streamId: id, meta })
      },
      onFrame: (frame) => {
        if (owner.isDestroyed()) return
        const bytes = new Uint8Array(frame.data.length)
        bytes.set(frame.data)
        owner.send("android-emulator:video-frame", {
          streamId: id,
          config: frame.config,
          keyFrame: frame.keyFrame,
          pts: frame.pts.toString(),
          bytes: bytes.buffer,
        })
      },
      onError: (message) => {
        if (!owner.isDestroyed()) owner.send("android-emulator:video-error", { streamId: id, message })
      },
      onClose: () => {
        liveTouchStarts.delete(device)
        if (streams.get(device)?.id === id) streams.delete(device)
        if (!owner.isDestroyed()) owner.send("android-emulator:video-stopped", { streamId: id })
      },
    },
  )
  const cleanup = () => {
    const current = streams.get(device)
    if (current?.id !== id) return
    streams.delete(device)
    session?.close()
  }
  streams.set(device, { id, owner, session, cleanup })
  owner.once("destroyed", cleanup)
  return { streamId: id }
}

export function stopAndroidEmulatorStream(streamId: string, owner: { isDestroyed(): boolean }) {
  for (const [device, stream] of streams) {
    if (stream.id !== streamId || stream.owner !== owner) continue
    streams.delete(device)
    stream.session.close()
    return true
  }
  return false
}

export async function androidEmulatorCommand(action: string, serial: string, args: string[] = []) {
  if (getSetting("android.mobileEmulatorEnabled") === false) throw new Error("手机模拟器已在设置中关闭。")
  const sdk = await findSdk()
  if (!sdk) throw new Error("Android SDK not found")
  const device = safeSerial(serial)
  const adb = binary(sdk, "adb")
  if (action === "screenshot") {
    const result = await execFileAsync(adb, ["-s", device, "exec-out", "screencap", "-p"], {
      timeout: 15000,
      encoding: "buffer",
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    })
    return `data:image/png;base64,${Buffer.from(result.stdout).toString("base64")}`
  }
  if (action === "touch") {
    const [phase, rawX, rawY] = args
    if (!(phase === "down" || phase === "move" || phase === "up")) throw new Error("Invalid touch phase")
    const x = Number(rawX)
    const y = Number(rawY)
    if (![x, y].every((point) => Number.isInteger(point) && point >= 0 && point <= 10000))
      throw new Error("Invalid touch coordinates")
    const start = liveTouchStarts.get(device)
    const activeStream = streams.get(device)?.session
    const size = activeStream?.videoSize()
    if (
      activeStream &&
      size &&
      activeStream.sendControl(encodeScrcpyTouchEvent(phase, x, y, size.width, size.height))
    ) {
      if (phase === "down") liveTouchStarts.set(device, { x, y, at: Date.now() })
      if (phase === "up") liveTouchStarts.delete(device)
      return true
    }
    if (phase === "down") {
      liveTouchStarts.set(device, { x, y, at: Date.now() })
      return true
    }
    if (phase === "move") return true
    liveTouchStarts.delete(device)
    if (!start) return false
    const duration = Math.min(1500, Math.max(80, Date.now() - start.at || 300))
    if (Math.hypot(x - start.x, y - start.y) < 8)
      await run(adb, ["-s", device, "shell", "input", "tap", String(x), String(y)])
    else
      await run(adb, [
        "-s",
        device,
        "shell",
        "input",
        "swipe",
        String(start.x),
        String(start.y),
        String(x),
        String(y),
        String(duration),
      ])
    return true
  }
  if (action === "gesture") {
    const [x1, y1, x2, y2, rawDuration] = args.map(Number)
    if (![x1, y1, x2, y2].every((point) => Number.isInteger(point) && point >= 0 && point <= 10000))
      throw new Error("Invalid gesture coordinates")
    const duration = Number.isFinite(rawDuration) ? Math.min(1500, Math.max(80, Math.round(rawDuration))) : 300
    const activeStream = streams.get(device)?.session
    const size = activeStream?.videoSize()
    if (activeStream && size) {
      activeStream.sendControl(encodeScrcpyTouchEvent("down", x1, y1, size.width, size.height))
      const steps = Math.min(24, Math.max(4, Math.round(duration / 24)))
      for (let step = 1; step <= steps; step++) {
        await new Promise((resolve) => setTimeout(resolve, duration / steps))
        const x = Math.round(x1 + ((x2 - x1) * step) / steps)
        const y = Math.round(y1 + ((y2 - y1) * step) / steps)
        activeStream.sendControl(encodeScrcpyTouchEvent(step === steps ? "up" : "move", x, y, size.width, size.height))
      }
      return true
    }
    await run(adb, [
      "-s",
      device,
      "shell",
      "input",
      "swipe",
      String(x1),
      String(y1),
      String(x2),
      String(y2),
      String(duration),
    ])
    return true
  }
  if (action === "tap") {
    const [x, y] = args.map(Number)
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > 10000 || y > 10000)
      throw new Error("Invalid coordinates")
    const activeStream = streams.get(device)?.session
    const size = activeStream?.videoSize()
    if (activeStream && size && activeStream.sendControl(encodeScrcpyTap(x, y, size.width, size.height))) return true
    await run(adb, ["-s", device, "shell", "input", "tap", String(x), String(y)])
    return true
  }
  if (action === "text") {
    const text = args[0] ?? ""
    if (text.length > 500 || /[\r\n]/.test(text)) throw new Error("Invalid text")
    const activeStream = streams.get(device)?.session
    const textPackets = encodeScrcpyText(text)
    if (activeStream && textPackets.length > 0 && activeStream.sendControl(textPackets[0])) {
      for (const packet of textPackets.slice(1)) activeStream.sendControl(packet)
      return true
    }
    await run(adb, ["-s", device, "shell", "input", "text", text.replace(/ /g, "%s").replace(/[^\w.@+%-]/g, "")])
    return true
  }
  if (action === "rotate") {
    const orientation = args[0]
    if (orientation === "auto") {
      await run(adb, ["-s", device, "shell", "settings", "put", "system", "accelerometer_rotation", "1"])
      return true
    }
    const rotations: Record<string, string> = { "0": "0", "90": "1", "180": "2", "270": "3" }
    if (!(orientation in rotations)) throw new Error("Rotation must be 0, 90, 180, 270, or auto")
    await run(adb, ["-s", device, "shell", "settings", "put", "system", "accelerometer_rotation", "0"])
    await run(adb, ["-s", device, "shell", "settings", "put", "system", "user_rotation", rotations[orientation]])
    return true
  }
  if (action === "permission") {
    const [operation, packageId, permission] = args
    if (operation !== "grant" && operation !== "revoke") throw new Error("Permission operation must be grant or revoke")
    if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(packageId ?? ""))
      throw new Error("Invalid Android application id")
    if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(permission ?? ""))
      throw new Error("Invalid Android permission name")
    await run(adb, ["-s", device, "shell", "pm", operation, packageId, permission], 30000)
    return true
  }
  if (action === "permissions-reset") {
    await run(adb, ["-s", device, "shell", "pm", "reset-permissions"], 30000)
    return true
  }
  if (action === "shutdown") {
    if (!device.startsWith("emulator-")) throw new Error("Shutdown is supported only for Android emulators")
    await run(adb, ["-s", device, "emu", "kill"], 15000)
    return true
  }
  if (action === "launch") {
    const packageId = args[0] ?? ""
    if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(packageId))
      throw new Error("Enter a valid Android application id")
    await run(adb, ["-s", device, "shell", "monkey", "-p", packageId, "1"], 30000)
    return true
  }
  if (action === "ax") {
    await run(adb, ["-s", device, "shell", "uiautomator", "dump", "/sdcard/novaway-window.xml"], 30000)
    return run(adb, ["-s", device, "shell", "cat", "/sdcard/novaway-window.xml"], 15000)
  }
  if (action === "logcat") return run(adb, ["-s", device, "logcat", "-d", "-t", "300"], 15000)
  if (action === "keycode") {
    const keycode = Number(args[0])
    if (!Number.isInteger(keycode) || keycode < 0 || keycode > 300) throw new Error("Invalid Android keycode")
    const activeStream = streams.get(device)?.session
    if (activeStream?.sendControl(encodeScrcpyKey(keycode))) return true
    await run(adb, ["-s", device, "shell", "input", "keyevent", String(keycode)])
    return true
  }
  if (action === "key") {
    const key = args[0]
    const keycodes: Record<string, number> = { HOME: 3, BACK: 4, ENTER: 66, APP_SWITCH: 187 }
    if (!(key in keycodes)) throw new Error("Unsupported key")
    const activeStream = streams.get(device)?.session
    if (activeStream?.sendControl(encodeScrcpyKey(keycodes[key]))) return true
    await run(adb, ["-s", device, "shell", "input", "keyevent", key])
    return true
  }
  if (action === "install") {
    const apk = args[0]
    if (!apk || !path.isAbsolute(apk) || !apk.toLowerCase().endsWith(".apk")) throw new Error("Choose an APK file")
    await run(adb, ["-s", device, "install", "-r", apk], 120000)
    return true
  }
  throw new Error("Unsupported Android emulator action")
}
