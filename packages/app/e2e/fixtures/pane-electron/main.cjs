const { app, BrowserWindow, ipcMain, session } = require("electron")
const { createServer } = require("node:http")
const { readFile, stat } = require("node:fs/promises")
const { resolve, extname, sep } = require("node:path")

app.setPath("userData", process.env.PANE_ELECTRON_PROFILE)
if (process.env.PANE_ELECTRON_PERMISSION_HANDLER) app.commandLine.appendSwitch("use-fake-device-for-media-stream")
const root = process.env.PANE_ELECTRON_RENDERER
const startup = process.env.PANE_ELECTRON_STARTUP ? JSON.parse(process.env.PANE_ELECTRON_STARTUP) : undefined
const directory = "/pane-electron-workspace"
const time = { created: Date.now(), updated: Date.now() }
const project = { id: "pane-electron", worktree: directory, sandboxes: [], time }
const task = {
  id: "ses_pane_electron",
  title: "Pane Electron fixture",
  directory,
  projectID: project.id,
  scope: "project",
  slug: "ses_pane_electron",
  version: "test",
  time,
}
const api = new Map([
  ["/global/health", { healthy: true, version: "test" }],
  ["/project", [project]],
  ["/project/current", project],
  ["/session", [task]],
  [`/session/${task.id}`, task],
  ["/path", { home: "/", config: "/", state: "/", worktree: directory, directory }],
  ["/provider", { all: [], connected: [], default: {} }],
  ["/config", {}],
  ["/global/config", {}],
  ["/session/status", {}],
  ["/api/fs/find", { data: [] }],
  ["/vcs", {}],
  [`/session/${task.id}/team`, { members: [], tasks: [] }],
])
const mime = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
}

app.whenReady().then(async () => {
  const streams = new Set()
  let webviewLists = 0
  const receivedResults = []
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, "http://localhost").pathname
    if (path === "/__fixture/webview-result") {
      if (req.method === "POST") {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        receivedResults.push(Buffer.concat(chunks).toString())
        res.writeHead(receivedResults.length === 1 ? 503 : 204)
        res.end()
        return
      }
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify(receivedResults))
      return
    }
    if (path === "/__fixture/webview-lists") {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify(webviewLists))
      return
    }
    if (path === "/__fixture/disconnect" && req.method === "POST") {
      for (const stream of streams) stream.destroy()
      res.writeHead(204)
      res.end()
      return
    }
    if (path === "/platform/webview" && req.method === "GET") webviewLists++
    if (path === "/global/event") {
      streams.add(res)
      res.on("close", () => streams.delete(res))
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      res.write('data: {"payload":{"type":"server.connected","properties":{}}}\n\n')
      return
    }
    const file = resolve(root, `.${path === "/" ? "/index.html" : path}`)
    if (file.startsWith(root + sep) && (await stat(file).catch(() => undefined))?.isFile()) {
      res.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream" })
      res.end(await readFile(file))
      return
    }
    res.writeHead(path === "/git" ? 404 : 200, { "Content-Type": "application/json" })
    res.end(JSON.stringify(path === "/git" ? { message: "Not a git repository" } : (api.get(path) ?? [])))
  })
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready))
  const url = `http://127.0.0.1:${server.address().port}`
  // Only the isolated guest partition is intercepted; the test never contacts an external site.
  const guestSession = session.fromPartition("persist:novaway-browser")
  guestSession.protocol.handle("https", (request) => {
    if (new URL(request.url).hostname !== "pane-fixture.invalid") return new Response(null, { status: 404 })
    return new Response('<title>Native guest</title><input aria-label="Draft" />', {
      headers: { "Content-Type": "text/html" },
    })
  })
  const store = new Map([
    ["novaway.global.dat:server", JSON.stringify({ projects: { local: [{ worktree: directory, expanded: true }] } })],
  ])
  for (const [key, value] of Object.entries(startup?.storage ?? {})) store.set(key, JSON.stringify(value))
  const win = new BrowserWindow({
    width: 1600,
    height: 950,
    show: false,
    frame: false,
    titleBarStyle: "hidden",
    webPreferences: {
      preload: startup?.preload ?? process.env.PLAYWRIGHT_DESKTOP_PRELOAD ?? resolve(root, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      backgroundThrottling: false,
    },
  })
  if (process.env.PANE_ELECTRON_PERMISSION_HANDLER) {
    const permissions = require(process.env.PANE_ELECTRON_PERMISSION_HANDLER)
    permissions.trackRendererPermissions(win.webContents, (requestingUrl) => {
      return URL.canParse(requestingUrl) && new URL(requestingUrl).origin === url
    })
  }
  if (process.env.PANE_ELECTRON_AWAKE_HANDLER) {
    const awake = require(process.env.PANE_ELECTRON_AWAKE_HANDLER).createKeepAwake(require("electron").powerSaveBlocker)
    ipcMain.handle("get-keep-awake", (event) => awake.get(event.sender))
    ipcMain.handle("set-keep-awake", (event, value) => awake.set(event.sender, value))
  }
  const zoom = process.env.PANE_ZOOM_HANDLER
    ? require(process.env.PANE_ZOOM_HANDLER).createWindowZoom(
        () => 1,
        () => {},
        () => {},
      )
    : undefined
  zoom?.attach(win)
  const handlers = {
    "get-zoom-factor": () => zoom?.current() ?? win.webContents.getZoomFactor(),
    "set-zoom-factor": (value) => (zoom ? zoom.set(value) : win.webContents.setZoomFactor(value)),
    "await-initialization": () => ({ url: startup?.server ?? url }),
    "consume-initial-deep-links": () => startup?.links ?? [],
    "consume-initial-open-files": () => [],
    "get-default-server-url": () => null,
    "get-wsl-config": () => ({ enabled: false }),
    "get-display-backend": () => null,
    "get-window-config": () => ({}),
    "app-appearance:get": () => ({}),
    "app-appearance:set-mode": () => undefined,
    "set-titlebar": () => undefined,
    "set-background-color": () => undefined,
    "update:auto-enabled": () => undefined,
    "check-app-exists": () => false,
    "android-emulator:status": () => ({ enabled: false }),
    "store-batch": (name, operations) => ({
      results: operations.map((operation) => {
        const key = `${name}:${operation[0]}`
        if (operation.length === 1) return store.get(key) ?? null
        if (operation[1] === null) store.delete(key)
        else store.set(key, operation[1])
        return null
      }),
      failed: false,
    }),
    "window:is-maximized": () => win.isMaximized(),
    "window:toggle-maximize": () => (win.isMaximized() ? win.unmaximize() : win.maximize()),
    "window:minimize": () => win.minimize(),
    "window:close": () => win.close(),
  }
  if (process.env.PANE_ELECTRON_COOKIE_HANDLER) {
    ipcMain.handle(
      "platform:create-webview",
      require(process.env.PANE_ELECTRON_COOKIE_HANDLER).restorePlatformWebviewCookies,
    )
  }
  if (process.env.PANE_ELECTRON_CLAIM_HANDLER) {
    ipcMain.handle(
      "platform:claim-webview-request",
      require(process.env.PANE_ELECTRON_CLAIM_HANDLER).claimPlatformWebviewRequest,
    )
  }
  for (const [channel, handler] of Object.entries(handlers)) ipcMain.handle(channel, (_, ...args) => handler(...args))
  for (const event of ["maximize", "unmaximize"])
    win.on(event, () => win.webContents.send("window-maximized-change", win.isMaximized()))
  await win.loadURL(url)
  win.showInactive()
})
app.on("window-all-closed", () => app.quit())
