// 会话里新出现的 HTML 文件 → 预览地址的判定。纯函数，便于单测。

const HTML_EXTENSIONS = new Set([".html", ".htm", ".xhtml"])

// 构建产物和第三方依赖里的 HTML 不是用户想看的页面，自动打开会反复抢预览
const EXCLUDED_SEGMENTS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "coverage",
  "vendor",
  ".next",
  ".nuxt",
  ".output",
])

// Windows 上 .git 这类隐藏目录会被写成 .\git\...，按分隔符切分后 "." 和 "git" 变成两段
const DOTTED_DIR_BASENAMES = new Set(["git", "next", "nuxt", "output"])

// Windows 盘符、POSIX 根路径、UNC 共享
const ABSOLUTE_PATH = /^[a-zA-Z]:[\\/]|^\/|^\\\\/

export function isHtmlPath(path: string): boolean {
  const name = path.replace(/[\\/]+$/, "")
  const dot = name.lastIndexOf(".")
  if (dot <= 0) return false
  return HTML_EXTENSIONS.has(name.slice(dot).toLowerCase())
}

// `.novaway/` 下既有用户可见产物（Office 文档、计划、浏览器截图），也有应用自己的
// 状态/缓存/中间产物。后者写盘很频繁且内容不可展示，自动跟随或产物卡片不应把它们
// 当成用户文件；按子目录白名单而不是整目录排除，避免误伤交付物。
const NOVAWAY_OFFICE_DELIVERABLE_DIRS = new Set([
  "documents",
  "ppt",
  "data",
  "design",
  "web",
  "meetings",
  "knowledge",
  "tasks",
  "communication",
])

function isNovawayInternalPath(path: string): boolean {
  const segments = path
    .replaceAll("\\", "/")
    .split("/")
    .filter((segment) => !!segment && segment !== ".")
  const index = segments.findIndex((segment) => segment.toLowerCase() === ".novaway")
  if (index < 0) return false
  const rest = segments.slice(index + 1).map((segment) => segment.toLowerCase())
  if (!rest.length) return true
  const first = rest[0] ?? ""
  const second = rest[1] ?? ""
  if (first === "plans") return rest.length < 2 || !second.endsWith(".md")
  if (first === "office") {
    if (rest.length < 3) return true
    return !NOVAWAY_OFFICE_DELIVERABLE_DIRS.has(second)
  }
  if (first === "browser") return second !== "evidence" || rest.length < 3
  return true
}

export function isExcludedPath(path: string): boolean {
  if (isNovawayInternalPath(path)) return true
  const segments = path.split(/[\\/]+/)
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index].toLowerCase()
    if (EXCLUDED_SEGMENTS.has(segment)) return true
    // Windows 下 .git 目录常写成 .\git\...，切分后 "." 和 "git" 变成相邻两段
    if (segment === "." && DOTTED_DIR_BASENAMES.has(segments[index + 1]?.toLowerCase() ?? "")) return true
  }
  return false
}

/** diff 与文件树给的路径可能是相对工作区的，也可能是绝对路径；统一成绝对路径 */
export function resolveWorkspacePath(candidate: string, directory: string): string {
  const value = candidate.trim()
  if (!value || ABSOLUTE_PATH.test(value)) return value
  return `${directory.replace(/[\\/]+$/, "")}/${value}`
}

/** 绝对路径转工作区相对路径：composer 的文件上下文沿用 SDK 的相对路径约定 */
export function relativeToWorkspace(absolute: string, directory: string): string {
  const value = absolute.replace(/\\/g, "/")
  const base = directory.replace(/\\/g, "/").replace(/\/+$/, "")
  if (!base) return absolute

  // 前缀后面必须是分隔符，否则 E:/work 会误匹配 E:/work2
  const rest = value.toLowerCase().startsWith(base.toLowerCase()) ? value.slice(base.length) : ""
  if (!rest.startsWith("/")) return absolute

  return rest.slice(1) || absolute
}

/** 新出现的 HTML 文件是否应自动载入预览 */
export function shouldAutoOpenHtml(path: string): boolean {
  return isHtmlPath(path) && !isExcludedPath(path)
}
