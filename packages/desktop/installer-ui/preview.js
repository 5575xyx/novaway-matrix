const flows = {
  install: {
    window: "安装程序",
    setup: "安装 NovaWay",
    description: "选择安装位置，然后开始使用你的 AI 工作空间。",
    start: "开始安装",
    steps: ["安装选项", "安装进度"],
    working: "正在安装 NovaWay",
    stages: ["准备安装…", "正在解压应用文件…", "正在创建快捷方式…"],
    done: "NovaWay 已安装",
    result: "你的 AI 工作空间已准备就绪。",
    failure: "未能完成安装。你可以检查设置后重新尝试。",
  },
  update: {
    window: "升级程序",
    setup: "升级 NovaWay",
    description: "新版本将安装到现有位置，并沿用当前的安装范围。",
    start: "开始升级",
    steps: ["确认升级", "升级进度"],
    working: "正在升级 NovaWay",
    stages: ["准备更新文件…", "正在替换应用文件…", "正在完成升级…"],
    done: "NovaWay 已升级",
    result: "可以打开新版 NovaWay，继续你的工作。",
    failure: "未能完成本次升级。重试前请先关闭 NovaWay。",
  },
  remove: {
    window: "卸载程序",
    setup: "卸载 NovaWay",
    description: "确认是否要从此电脑移除 NovaWay。",
    start: "卸载 NovaWay",
    steps: ["确认卸载", "卸载进度"],
    working: "正在卸载 NovaWay",
    stages: ["准备卸载…", "正在移除应用文件…", "正在清理快捷方式…"],
    done: "NovaWay 已卸载",
    result: "卸载流程已完成，可以关闭此窗口。",
    failure: "未能完成卸载。请关闭仍在运行的 NovaWay 后重试。",
  },
}

const get = (id) => document.getElementById(id)
const text = (id, value) => {
  get(id).textContent = value
}
const states = ["setup", "working", "done", "failed"]
const system = matchMedia("(prefers-color-scheme: dark)")
const paths = { user: String.raw`%LOCALAPPDATA%\Programs\NovaWay`, machine: String.raw`C:\Program Files\NovaWay` }
const path = get("path")
const action = get("action")
const scope = () => document.querySelector('input[name="scope"]:checked').value
const mode = () => get("mode").value
const flow = () => flows[mode()]
let view = "setup"

path.value = paths.user

function setTheme() {
  const theme = get("theme").value
  document.documentElement.dataset.theme = theme === "system" ? (system.matches ? "dark" : "light") : theme
}

function setProgress() {
  const progress = get("sample-progress").valueAsNumber
  get("progress").value = progress
  text("progress-value", `${progress}%`)
  text("stage-detail", flow().stages[progress < 15 ? 0 : progress < 85 ? 1 : 2])
}

function show(next, focus = true) {
  view = next
  const current = flow()
  const isInstall = mode() === "install"
  const isRemove = mode() === "remove"
  const step = next === "failed" ? "working" : next
  for (const id of states) get(id).hidden = id !== next
  for (const item of document.querySelectorAll("[data-step]")) {
    if (item.dataset.step === step) item.setAttribute("aria-current", "step")
    else item.removeAttribute("aria-current")
    item.dataset.complete = String(states.indexOf(item.dataset.step) < states.indexOf(step))
  }
  text("window-title", current.window)
  text("step-setup", current.steps[0])
  text("step-working", current.steps[1])
  text("setup-title", current.setup)
  text("setup-description", current.description)
  text("working-title", current.working)
  text("done-title", current.done)
  text("done-description", current.result)
  text("failed-description", current.failure)
  text("preview-message", "")
  get("install-options").hidden = !isInstall
  get("remove-notice").hidden = !isRemove
  get("launch-option").hidden = isRemove
  get("simulation").hidden = next !== "working"
  get("close").disabled = next === "working"
  get("back").hidden = next === "working" || next === "done"
  action.hidden = next === "working"
  action.disabled = next === "setup" && isInstall && !path.value.trim()
  action.classList.toggle("destructive", isRemove && (next === "setup" || next === "failed"))
  action.textContent = next === "setup" ? current.start : next === "failed" ? "重试" : "完成"
  text("footer-note", next === "working" ? "操作进行中，请保持窗口打开。" : "")
  if (next === "working") {
    get("sample-progress").value = 0
    setProgress()
  }
  if (focus) get(`${next}-title`).focus({ preventScroll: true })
}

get("mode").addEventListener("change", () => show("setup"))
get("theme").addEventListener("change", setTheme)
system.addEventListener("change", setTheme)
get("sample-progress").addEventListener("input", setProgress)
get("simulate-failure").addEventListener("click", () => show("failed"))
get("simulate-done").addEventListener("click", () => show("done"))
get("close").addEventListener("click", () => {
  get("close-dialog").returnValue = ""
  get("close-dialog").showModal()
})
get("back").addEventListener("click", () => get("close").click())
get("close-dialog").addEventListener("close", (event) => {
  if (event.currentTarget.returnValue === "reset") show("setup")
})

function updatePath() {
  if (mode() === "install" && view === "setup") action.disabled = !path.value.trim()
}
path.addEventListener("input", updatePath)
for (const radio of document.querySelectorAll('input[name="scope"]')) {
  radio.addEventListener("change", () => {
    if (!path.value || Object.values(paths).includes(path.value)) path.value = paths[scope()]
    get("scope-hint").hidden = scope() !== "machine"
    updatePath()
  })
}
get("browse").addEventListener("click", () => {
  get("sample-path").value = path.value
  get("browse-dialog").returnValue = ""
  get("browse-dialog").showModal()
})
get("browse-dialog").addEventListener("close", (event) => {
  if (event.currentTarget.returnValue !== "apply") return
  path.value = get("sample-path").value.trim()
  updatePath()
})
action.addEventListener("click", () => {
  if (view === "setup" || view === "failed") {
    show("working")
    return
  }
  if (view !== "done") return
  const launch = mode() !== "remove" && get("launch").checked
  show("setup")
  text("preview-message", launch ? "已预览启动操作。样稿未启动 NovaWay。" : "已完成本次流程预览。")
})

setTheme()
show("setup", false)
