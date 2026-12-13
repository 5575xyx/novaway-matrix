import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import type { Configuration } from "electron-builder"

const execFileAsync = promisify(execFile)
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const signScript = path.join(rootDir, "script", "sign-windows.ps1")

async function signWindows(configuration: { path: string }) {
  if (process.platform !== "win32") return
  if (process.env.GITHUB_ACTIONS !== "true") return

  // 只有非正式包允许签名失败后继续打包。
  try {
    await execFileAsync(
      "pwsh",
      ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", signScript, configuration.path],
      { cwd: rootDir, stdio: "inherit" },
    )
  } catch (error) {
    if (channel === "prod") throw error
    const message = error instanceof Error ? error.message : String(error)
    console.warn(`[signWindows] signing failed for ${configuration.path} — continuing without signature`)
    console.warn(`[signWindows] error: ${message}`)
  }
}

const channel = (() => {
  const raw = process.env.NOVAWAY_CHANNEL
  if (raw === "dev" || raw === "beta" || raw === "prod") return raw
  return "dev"
})()

const signMac = Boolean(process.env.APPLE_CERTIFICATE || process.env.CSC_LINK)
const publisher = process.env.NOVAWAY_WINDOWS_PUBLISHER?.trim()
if (channel === "prod" && process.platform === "win32" && (!publisher || process.env.GITHUB_ACTIONS !== "true")) {
  throw new Error("Production Windows packaging requires CI signing and NOVAWAY_WINDOWS_PUBLISHER")
}
if (channel === "prod" && process.platform === "darwin") {
  if (!signMac || !process.env.APPLE_API_KEY || !process.env.APPLE_API_KEY_ID || !process.env.APPLE_API_ISSUER) {
    throw new Error("Production macOS packaging requires a signing identity and notarization credentials")
  }
}

// 在 GitHub Actions 里构建时,自动更新源指向当前仓库(fork),而不是写死的上游仓库;
// 工作流会把 electron-builder 生成的 latest*.yml 和安装包一起上传到同一份 Release,
// 这样桌面端的"检查更新"才能真的找到新版本。
const selfPublish = (() => {
  const repo = process.env.GITHUB_REPOSITORY
  if (!repo) return undefined
  const [owner, name] = repo.split("/")
  return { provider: "github" as const, owner, repo: name, channel: "latest" }
})()

const getBase = (): Configuration => ({
  forceCodeSigning: channel === "prod" && process.platform !== "linux",
  artifactName: "novaway-desktop-${os}-${arch}.${ext}",
  // 更新说明完全自己写：release-notes.md 的内容会被写进 latest.yml 的 releaseNotes，
  // 客户端「检查更新」时拿到并显示在更新详情弹窗里（见 src/main/updater.ts）。
  // 不发版时也必须有这个文件，否则 electron-builder 会报找不到资源。
  releaseInfo: {
    releaseNotesFile: "release-notes.md",
  },
  directories: {
    output: "dist",
    buildResources: "resources",
  },
  files: [
    // 只打构建产物。`resources/**` 一律通过 extraResources 分发，运行时也只从
    // process.resourcesPath 读取（见 src/main/index.ts、windows.ts）；
    // 再把 resources 塞进 asar 等于把 node.exe（87 MB）和 MCP 依赖原样复制一份。
    "out/**/*",
    "!out/**/*.map",
    "!node_modules/**/*.map",
    // effect 的 TS 源码只在开发时用得到，运行走 dist。
    "!node_modules/effect/src{,/**/*}",
    // 只保留本架构的 node-pty 预编译包；asar 里带着四个平台的 `.node` + conpty。
    "!node_modules/@lydell/node-pty-darwin-arm64{,/**/*}",
    "!node_modules/@lydell/node-pty-darwin-x64{,/**/*}",
    "!node_modules/@lydell/node-pty-linux-arm64{,/**/*}",
    "!node_modules/@lydell/node-pty-linux-x64{,/**/*}",
    ...((process.env.NOVAWAY_DESKTOP_NODE_ARCH ?? process.arch) === "arm64"
      ? ["!node_modules/@lydell/node-pty-win32-x64{,/**/*}"]
      : ["!node_modules/@lydell/node-pty-win32-arm64{,/**/*}"]),
  ],
  // NSIS 用 LZMA，maximum 能再省几个百分点；构建慢一点但只在发布时跑。
  compression: "maximum",
  extraResources: [
    {
      from: "native/",
      to: "native/",
      filter: ["index.js", "index.d.ts", "build/Release/mac_window.node", "swift-build/**"],
    },
    {
      from: "resources/icons/",
      to: "icons/",
    },
    {
      from: "resources/playwright-mcp/",
      to: "playwright-mcp/",
      filter: ["**/*", "!**/*.map", "!**/*.pdb", "!**/*.iobj", "!**/*.ipdb", "!**/*.obj", "!**/*.lib"],
    },
    // 离线可用的 ripgrep：sidecar 通过 NOVAWAY_RG_PATH 直接用它，不再联网下载。
    // 仓库里只有 Windows 的 rg.exe，其它平台走系统 rg 或首次使用时的下载。
    ...(process.platform === "win32" ? [{ from: "resources/ripgrep/", to: "ripgrep/" }] : []),
    {
      from: "resources/node/",
      to: "node/",
      filter: ["**/*"],
    },
  ],
  asarUnpack: [],
  afterPack: async (context) => {
    const playwrightMcpSrc = path.join(context.packager.projectDir, "resources", "playwright-mcp")
    const playwrightMcpDest = path.join(context.appOutDir, "resources", "playwright-mcp")
    // bun 装出来的 playwright-mcp 是一堆符号链接，必须 dereference 拷实体文件；
    // 同时跳过 sourcemap 与原生构建中间产物，否则 extraResources 的 filter 等于白写。
    const skip = /\.(map|pdb|iobj|ipdb|obj|lib)$/i
    fs.cpSync(playwrightMcpSrc, playwrightMcpDest, {
      recursive: true,
      dereference: true,
      force: true,
      filter: (source) => !skip.test(source),
    })
  },
  mac: {
    category: "public.app-category.developer-tools",
    icon: `resources/icons/icon.icns`,
    target: ["dmg", "zip"],
    ...(signMac
      ? {
          hardenedRuntime: true,
          gatekeeperAssess: false,
          entitlements: "resources/entitlements.plist",
          entitlementsInherit: "resources/entitlements.plist",
          notarize: true,
        }
      : {}),
  },
  dmg: {
    sign: signMac,
  },
  protocols: {
    name: "NovaWay",
    schemes: ["novaway"],
  },
  win: {
    icon: `resources/icons/icon.ico`,
    // 显式 executableName,避免不同 channel(beta/prod)下 productName 漂移导致
    // 安装目录里既没有 NovaWay.exe 也没有 NovaWay Beta.exe 的"装完找不到入口"问题
    executableName: "NovaWay",
    signtoolOptions: {
      sign: signWindows,
      ...(publisher ? { publisherName: publisher } : {}),
    },
    target: ["nsis"],
    verifyUpdateCodeSignature: channel === "prod" || Boolean(publisher),
  },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    // perMachine=true 时安装到 Program Files,UAC 提权让 Defender 走更宽松策略;
    // perMachine=false 装到 %LocalAppData%\Programs 是 Defender 重点盯防区
    perMachine: false,
    // electron-builder 26 已移除 nsis.requestedExecutionLevel;UAC 现在由
    // perMachine + allowElevation 自动控制:perMachine=false + allowElevation=true
    // 会让 NSIS 在用户机器上请求提权,用户同意后装到 Program Files(x86)/NovaWay
    allowElevation: true,
    installerIcon: `resources/icons/icon.ico`,
    // Interactive setup uses the NovaWay window. NSIS remains the silent engine
    // so existing update payloads, registration and uninstall commands still work.
    include: `resources/installer/installer.nsh`,
    // Preserve user profiles on normal uninstall, including silent reinstalls.
    deleteAppDataOnUninstall: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
  },
  linux: {
    // 包名是 @novaway/desktop，electron-builder 默认从包名推 executableName 会得到
    // "@novawaydesktop"，AppImage 直接拒收(路径非法字符 @)，必须显式指定干净的名字。
    executableName: "novaway",
    icon: `resources/icons`,
    category: "Development",
    target: ["AppImage", "deb", "rpm"],
  },
})

function getConfig() {
  const base = getBase()

  switch (channel) {
    case "dev": {
      return {
        ...base,
        appId: "ai.novaway.desktop.dev",
        productName: "NovaWay",
        rpm: { packageName: "novaway-dev" },
      }
    }
    case "beta": {
      return {
        ...base,
        appId: "ai.novaway.desktop.beta",
        productName: "NovaWay Beta",
        protocols: { name: "NovaWay Beta", schemes: ["novaway"] },
        publish: selfPublish ?? { provider: "github", owner: "5575xyx", repo: "novaway-matrix", channel: "beta" },
        rpm: { packageName: "novaway-beta" },
      }
    }
    case "prod": {
      return {
        ...base,
        appId: "ai.novaway.desktop",
        productName: "NovaWay",
        protocols: { name: "NovaWay", schemes: ["novaway"] },
        publish: selfPublish ?? { provider: "github", owner: "5575xyx", repo: "novaway-matrix", channel: "latest" },
        rpm: { packageName: "novaway" },
      }
    }
  }
}

export default getConfig()
