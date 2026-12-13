import type { InitStep } from "../preload/types"
import { initializeSidecar } from "./startup-sidecar"

performance.mark("novaway:startup-shell")

const splash = document.getElementById("startup-splash")!
const root = document.getElementById("root")!
const detail = document.getElementById("startup-detail")!
const meter = document.getElementById("startup-meter")!
const track = document.getElementById("startup-track")!
const fill = document.getElementById("startup-fill")!
const percentLabel = document.getElementById("startup-percent")!
const zh = navigator.language.startsWith("zh")

if (navigator.userAgent.includes("Windows") && window.api) {
  const controls = document.getElementById("startup-window-controls")!
  const minimize = document.getElementById("startup-minimize")!
  const close = document.getElementById("startup-close")!
  minimize.setAttribute("aria-label", zh ? "最小化" : "Minimize")
  close.setAttribute("aria-label", zh ? "关闭窗口" : "Close window")
  minimize.onclick = () => void window.api.minimizeWindow()
  close.onclick = () => void window.api.closeWindow()
  controls.hidden = false
}

detail.textContent = zh ? "正在加载应用…" : "Loading the app…"
track.setAttribute("aria-label", zh ? "数据库初始化进度" : "Database initialization progress")

// Other startup phases are indeterminate. Only the migration reports a real percentage.
document.addEventListener("novaway-desktop-init", (event) => {
  const step = (event as CustomEvent<InitStep>).detail
  if (!step) return
  meter.hidden = step.phase !== "sqlite_waiting"
  if (step.phase === "server_waiting") {
    const stage = step.stage ?? "starting"
    const labels = zh
      ? {
          starting: "正在启动本地服务…",
          runtime: "正在加载服务组件…",
          database: "正在初始化数据库…",
          http: "正在启动服务接口…",
        }
      : {
          starting: "Starting the local service…",
          runtime: "Loading server components…",
          database: "Preparing the database…",
          http: "Starting the server endpoint…",
        }
    const text = labels[stage]
    detail.textContent = text
    return
  }
  if (step.phase === "sqlite_waiting") {
    const progress = Math.max(0, Math.min(100, step.progress ?? 0))
    const percent = Math.round(progress)
    fill.style.width = `${percent}%`
    percentLabel.textContent = `${percent}%`
    track.setAttribute("aria-valuenow", String(percent))
    const text = zh ? "正在初始化数据库…" : "Preparing the database…"
    detail.textContent = text
    return
  }
  performance.mark("novaway:initialization-settled")
  const text = zh ? "正在连接本地服务…" : "Connecting to the local service…"
  detail.textContent = text
})

const startupLabels = zh
  ? { workspace: "正在准备工作区…", "session-list": "正在读取当前会话列表…", session: "正在打开当前对话…" }
  : {
      workspace: "Preparing workspaces…",
      "session-list": "Reading current session lists…",
      session: "Opening the current conversation…",
    }
document.addEventListener("novaway-startup-progress", (event) => {
  const status = (event as CustomEvent<keyof typeof startupLabels>).detail
  if (status in startupLabels) detail.textContent = startupLabels[status]
})

// An empty provider, routing shell, or loading placeholder is not the first screen.
// Only the visible session, another real route, or an error dismisses the splash.
const observer = new MutationObserver(() => {
  if (!root.querySelector("[data-app-startup-screen]")) return
  observer.disconnect()
  performance.mark("novaway:startup-screen")
  splash.remove()
})
observer.observe(root, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["data-app-startup-screen"],
})

// Listen to native progress before the larger application graph starts loading.
// The app consumes the same promise (including its rejection) when it mounts.
void initializeSidecar().catch(() => undefined)

// Keep the application graph (including its stylesheet) out of the first paint.
void import("./index").catch((error) => {
  console.error("Failed to load the NovaWay renderer", error)
  observer.disconnect()
  const message = document.createElement("p")
  message.setAttribute("role", "alert")
  message.textContent = zh ? "NovaWay 启动失败。" : "NovaWay could not start."
  const retry = document.createElement("button")
  retry.textContent = zh ? "重新加载" : "Reload"
  retry.onclick = () => location.reload()
  splash.removeAttribute("role")
  splash.removeAttribute("aria-label")
  splash.replaceChildren(document.getElementById("startup-window-controls")!, message, retry)
})
