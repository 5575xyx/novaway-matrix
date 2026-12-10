const splash = document.getElementById("startup-splash")!
const root = document.getElementById("root")!
const detail = document.getElementById("startup-detail")!
const track = document.getElementById("startup-track")!
const fill = document.getElementById("startup-fill")!
const percentLabel = document.getElementById("startup-percent")!
const zh = navigator.language.startsWith("zh")

detail.textContent = zh ? "正在加载应用…" : "Loading the app…"
track.setAttribute("aria-label", zh ? "启动进度" : "Startup progress")

let overallProgress = 0
function setProgress(value: number) {
  overallProgress = Math.max(overallProgress, Math.max(0, Math.min(100, Math.round(value))))
  fill.style.width = `${overallProgress}%`
  percentLabel.textContent = `${overallProgress}%`
  track.setAttribute("aria-valuenow", String(overallProgress))
}

type StartupProgress =
  | { phase: "status"; status: "app" | "workspace" | "session-list" | "history" }
  | { phase: "workspaces"; completed: number; total: number }
  | { phase: "sessions"; completed: number; total: number }
type DesktopInit =
  | { phase: "server_waiting"; stage?: "starting" | "runtime" | "database" | "http" }
  | { phase: "sqlite_waiting"; progress?: number }
  | { phase: "done" }

// One monotonic overall measure: desktop service initialization is 0–5%,
// workspace-list discovery 5–15%, and loaded session histories 15–100%.
document.addEventListener("novaway-desktop-init", (event) => {
  const step = (event as CustomEvent<DesktopInit>).detail
  if (!step) return
  if (step.phase === "server_waiting") {
    const stage = step.stage ?? "starting"
    const milestones = { starting: 1, runtime: 2, database: 3, http: 4.8 }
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
    setProgress(milestones[stage])
    const text = labels[stage]
    detail.textContent = text
    track.setAttribute("aria-valuetext", text)
    return
  }
  if (step.phase === "sqlite_waiting") {
    const progress = Math.max(0, Math.min(100, step.progress ?? 0))
    setProgress(3 + progress * 0.015)
    const text = zh ? `正在初始化数据库 ${Math.round(progress)}%…` : `Preparing the database ${Math.round(progress)}%…`
    detail.textContent = text
    track.setAttribute("aria-valuetext", text)
    return
  }
  setProgress(5)
  const text = zh ? "本地服务已就绪，正在准备工作区…" : "Local service ready; preparing workspaces…"
  detail.textContent = text
  track.setAttribute("aria-valuetext", text)
})

document.addEventListener("novaway-startup-progress", (event) => {
  const progress = (event as CustomEvent<StartupProgress>).detail
  if (!progress) return
  if (progress.phase === "status") {
    const labels = zh
      ? {
          app: "正在加载应用…",
          workspace: "正在准备工作区…",
          "session-list": "正在读取工作区会话列表…",
          history: "正在加载会话历史…",
        }
      : {
          app: "Loading the app…",
          workspace: "Preparing workspaces…",
          "session-list": "Reading workspace session lists…",
          history: "Loading session histories…",
        }
    const text = labels[progress.status]
    detail.textContent = text
    track.setAttribute("aria-valuetext", text)
    return
  }
  if (progress.phase === "workspaces") {
    const phaseProgress = progress.total === 0 ? 1 : progress.completed / progress.total
    setProgress(5 + phaseProgress * 10)
    const text = zh
      ? `正在读取已打开的工作区 ${progress.completed} / ${progress.total}`
      : `Reading open workspaces ${progress.completed} / ${progress.total}`
    detail.textContent = text
    track.setAttribute("aria-valuetext", text)
    return
  }

  const historyProgress = progress.total === 0 ? 1 : progress.completed / progress.total
  setProgress(15 + historyProgress * 85)
  const text = zh
    ? `已加载会话历史 ${progress.completed} / ${progress.total}`
    : `Loaded session histories ${progress.completed} / ${progress.total}`
  detail.textContent = text
  track.setAttribute("aria-valuetext", text)
})

// An empty provider, routing shell, or loading placeholder is not the first screen.
// Only the visible session, another real route, or an error dismisses the splash.
const observer = new MutationObserver(() => {
  if (!root.querySelector("[data-app-startup-screen]")) return
  observer.disconnect()
  splash.remove()
})
observer.observe(root, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["data-app-startup-screen"],
})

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
  splash.replaceChildren(message, retry)
})
