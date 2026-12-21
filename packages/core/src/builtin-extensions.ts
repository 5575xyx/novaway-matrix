import semver from "semver"

/**
 * 随应用内置的扩展/技能市场条目。
 *
 * 这里同时服务两个地方：
 * - 渲染层（`NOVAWAY_MARKETPLACE_ENTRIES`）拿它渲染「插件 → 市场 → NovaWay 内置」；
 * - 内核启动时按它自动安装（`extension/provision.ts`）。
 *
 * 两边共用同一份定义，避免「市场里点装的是 A 版本、后台自动装的是 B 版本」。
 *
 * 自动安装只要求**能联网**：没有 git 走托管平台归档下载，没有 Python 走 uv 托管运行时。
 * 用户手动卸载过的条目会在本地记下 `dismissed`，不会在下次启动时偷偷装回来。
 */
export type BuiltinExtensionKind = "git" | "zip"

export type BuiltinExtension = {
  name: string
  version?: string
  /** 离线时的兜底描述；有 descriptionKey 时以 i18n 文案为准。 */
  description: string
  descriptionKey?: string
  kind: BuiltinExtensionKind
  url: string
  ref?: string
  subdir?: string
  /** 官方来源标识；自动更新只接受官方包 ID。 */
  sourceId?: string
  /** 归档的 SHA-256；自动更新时必须存在并校验。 */
  sha256?: string
  keywords?: string[]
  /**
   * 首次启动自动安装。
   * - `true`：联网就装（用户卸载后不再自动装回）；
   * - `false`：只在市场里展示，用户点了才装。
   */
  autoInstall: boolean
  /**
   * 后台自动更新。
   * 只对 NovaWay 官方、可验证摘要的条目开启；第三方扩展默认关闭。
   */
  autoUpdate?: boolean
}

export const BUILTIN_EXTENSIONS: readonly BuiltinExtension[] = [
  {
    name: "com.novaway.agency-agents",
    version: "1.0.0",
    description: "NovaWay Agency AI 员工：184 个专业 Agent。",
    kind: "zip",
    url: "https://gitee.com/NovaWay-AI/novaway-plugins/releases/download/com.novaway.agency-agents-v1.0.0/com.novaway.agency-agents-1.0.0.zip",
    sourceId: "com.novaway.agency-agents",
    sha256: "c456e8ba7e7da42238830ecf05d8691eb35bafcf0a1844f37454d127d573f912",
    keywords: ["agent", "ai-employee", "agency"],
    autoInstall: true,
    autoUpdate: true,
  },
  {
    name: "com.novaway.mcp-suite",
    version: "1.0.0",
    description: "NovaWay 官方 MCP 基础连接器。",
    kind: "zip",
    url: "https://gitee.com/NovaWay-AI/novaway-plugins/releases/download/com.novaway.mcp-suite-v1.0.0/com.novaway.mcp-suite-1.0.0.zip",
    sourceId: "com.novaway.mcp-suite",
    sha256: "230644cdfaed718965c3d43beb797b57d7fd2c17f95258404b6bf1714783be9a",
    keywords: ["mcp", "browser", "context7"],
    autoInstall: true,
    autoUpdate: true,
  },
  {
    name: "com.novaway.powersnexus",
    version: "1.1.4",
    description: "PowersNexus 工程技能库：统一 L0-L4 路由和验证流程。",
    kind: "zip",
    url: "https://gitee.com/NovaWay-AI/novaway-plugins/releases/download/com.novaway.powersnexus-v1.1.4/com.novaway.powersnexus-1.1.4.zip",
    sourceId: "com.novaway.powersnexus",
    sha256: "105939ed03f307257ccff66a1256b3b6ac7aca797257b05ea2944669baea3941",
    keywords: ["skill", "workflow", "tdd", "debugging"],
    autoInstall: true,
    autoUpdate: true,
  },
  {
    name: "com.novaway.office-suite",
    version: "4.4.0",
    description: "Office Copilot 办公工作台，支持文档、表格、演示、PDF 与跨文件业务协作。",
    kind: "zip",
    url: "https://gitee.com/NovaWay-AI/novaway-plugins/releases/download/com.novaway.office-suite-v4.4.0/com.novaway.office-suite-4.4.0.zip",
    sourceId: "com.novaway.office-suite",
    sha256: "1d7616fde95beee7122e2c2c1dc98e7331fd2d59b431ffe6d8871d1d76285c54",
    keywords: ["office", "workbench", "ppt", "docx", "pdf", "xlsx", "copilot"],
    autoInstall: true,
    autoUpdate: true,
  },
  {
    name: "com.novaway.operations-suite",
    version: "1.0.2",
    description: "NovaWay 运营工作台：选题、创作、预检、发布和数据复盘。",
    kind: "zip",
    url: "https://gitee.com/NovaWay-AI/novaway-plugins/releases/download/com.novaway.operations-suite-v1.0.2/com.novaway.operations-suite-1.0.2.zip",
    sourceId: "com.novaway.operations-suite",
    sha256: "d3eeabd6701797cb5d115506611ffa952ac3d970dcae3df15d18616cb078a9ec",
    keywords: ["operations", "marketing", "social-media", "content", "workbench"],
    autoInstall: true,
    autoUpdate: true,
  },
]

/** 需要在启动时自动装的条目。 */
export function autoInstallExtensions(): readonly BuiltinExtension[] {
  return BUILTIN_EXTENSIONS.filter((entry) => entry.autoInstall)
}

/** Only auto-install verified public releases from the official marketplace. */
export function officeMarketTarget<
  T extends { name: string; description?: string; version?: string; url: string; sha256?: string },
>(
  fallback: T,
  entries: readonly {
    packageId?: string
    sourceId?: string
    kind?: string
    url: string
    version?: string
    sha256?: string
    description?: string
  }[] = [],
): T {
  if (fallback.name !== "com.novaway.office-suite") return fallback
  const entry = entries
    .filter(
      (item) =>
        item.packageId === fallback.name &&
        item.sourceId === "novaway-official" &&
        item.version &&
        semver.valid(item.version) &&
        !semver.prerelease(item.version),
    )
    .sort((a, b) => semver.rcompare(a.version!, b.version!))[0]
  if (!entry?.version) return fallback
  if (fallback.version && semver.lt(entry.version, fallback.version)) return fallback
  if (entry.kind !== "zip" || !entry.sha256 || !/^[a-f0-9]{64}$/i.test(entry.sha256)) return fallback
  if (!/^https:\/\/(?:gitee|github)\.com\/novaway-ai\/novaway-plugins\/releases\/download\//i.test(entry.url))
    return fallback
  return {
    ...fallback,
    url: entry.url,
    version: entry.version,
    sha256: entry.sha256,
    description: entry.description ?? fallback.description,
  }
}
