import { _electron, expect, test } from "@playwright/test"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer, type ServerResponse } from "node:http"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { resolve } from "node:path"

const require = createRequire(import.meta.url)
const active = "/startup-active"
const other = "/startup-other"
const primary = "ses_startup_primary"
const secondary = "ses_startup_secondary"
const time = { created: Date.now(), updated: Date.now() }
const workspace = (worktree: string) => ({ id: worktree.slice(1), worktree, sandboxes: [], time })
const session = (id: string, directory: string, title: string, parentID?: string) => ({
  id,
  directory,
  title,
  parentID,
  scope: "project",
  projectID: workspace(directory).id,
  version: "test",
  slug: id,
  time,
})
const primaryRow = session(primary, active, "Foreground conversation")
const secondaryRow = session(secondary, other, "Other workspace conversation")
const childRow = session("ses_startup_child", active, "Previously saved child task", primary)
const staleChild = session("ses_startup_stale_child", active, "Child archived during the request", primary)
const livePrimary = { ...primaryRow, title: "Live foreground conversation" }
const olderRoots = Array.from({ length: 300 }, (_, index) => ({
  ...session(`ses_startup_root_${index}`, active, `Older workspace task ${index}`),
  time: { created: time.created - 86_400_000 - index * 1_000, updated: time.updated - 86_400_000 - index * 1_000 },
}))
const offscreenRow = olderRoots[140]
const offscreenChild = session("ses_startup_old_child", active, "Child of an offscreen task", offscreenRow.id)

function barrier() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  return { release, wait }
}

function message(sessionID: string, n: number, text: string) {
  const id = `msg_startup_${String(n).padStart(4, "0")}`
  return {
    info: { id, sessionID, role: "user", agent: "build", time, model: { providerID: "test", modelID: "test" } },
    parts: [{ id: `prt_${id}`, sessionID, messageID: id, type: "text", text }],
  }
}

test("desktop prioritizes the foreground task and keeps the large sidebar root-only", async () => {
  test.skip(test.info().config.metadata.paneElectron !== true, "Run with playwright.pane-electron.config.ts")
  const otherList = barrier()
  const messages = barrier()
  const children = barrier()
  const legacyExpansion = barrier()
  let events: ServerResponse | undefined
  const calls: { path: string; directory: string; before: string | null; limit: number; roots: boolean }[] = []
  const backend = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost")
    const directory = url.searchParams.get("directory") ?? String(req.headers["x-novaway-directory"] ?? "")
    const path = url.pathname
    const before = url.searchParams.get("before")
    res.setHeader("Access-Control-Allow-Origin", "*")
    res.setHeader("Access-Control-Allow-Headers", "*")
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    res.setHeader("Access-Control-Expose-Headers", "X-Next-Cursor")
    if (req.method === "OPTIONS") {
      res.writeHead(204).end()
      return
    }
    const limit = Number(url.searchParams.get("limit"))
    const roots = url.searchParams.get("roots") === "true"
    calls.push({ path, directory, before, limit, roots })
    if (path === "/global/event") {
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      res.write('data: {"payload":{"type":"server.connected","properties":{}}}\n\n')
      events = res
      return
    }
    const json = (value: unknown, status = 200): void => {
      res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value))
    }
    if (path === "/global/health")
      return json({ healthy: true, version: "0.0.0-test", sessionLibrary: "startup-electron" })
    if (path === "/project") return json([workspace(active), workspace(other)])
    if (path === "/project/current") return json(workspace(directory || active))
    if (path === "/path") return json({ home: "/", config: "/", state: "/", worktree: directory || active, directory })
    if (path === "/session") {
      if (directory === other) {
        await otherList.wait
        return json([secondaryRow])
      }
      if (directory === active) {
        if (!roots && limit > 250) await legacyExpansion.wait
        const rows = roots ? [primaryRow, ...olderRoots] : [primaryRow, childRow, offscreenChild, ...olderRoots]
        return json(rows.slice(0, limit || undefined))
      }
      return json([])
    }
    if (path === `/session/${primary}/children`) {
      await children.wait
      return json([childRow, staleChild])
    }
    if (path === `/session/${offscreenRow.id}/children`) return json([offscreenChild])
    if (path === `/session/${primary}`) return json(primaryRow)
    if (path === `/session/${secondary}`) return json(secondaryRow)
    if (path === `/session/${primary}/message`) {
      if (before === "older") return json([message(primary, 1, "Older page still available")])
      await messages.wait
      res.setHeader("X-Next-Cursor", "older")
      return json(Array.from({ length: 32 }, (_, index) => message(primary, 20 + index, `Recent turn ${index + 1}`)))
    }
    if (path === `/session/${secondary}/message`) return json([message(secondary, 2, "Second workspace message")])
    if (path === "/git") return json({ message: "Not a git repository" }, 404)
    if (path === "/provider") return json({ all: [], connected: [], default: {} })
    if (["/config", "/global/config", "/mcp", "/session/status"].includes(path)) return json({})
    if (path === "/api/fs/find") return json({ data: [] })
    if (path.endsWith("/team")) return json({ members: [], tasks: [] })
    return json([])
  })
  const profilePrefix = resolve(tmpdir(), "novaway-startup-electron-")
  const profile = resolve(await mkdtemp(profilePrefix))
  if (!profile.startsWith(profilePrefix)) throw new Error("Unexpected temporary profile path")
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  try {
    await new Promise<void>((ready) => backend.listen(0, "127.0.0.1", ready))
    const address = backend.address()
    if (!address || typeof address === "string") throw new Error("Fixture did not listen on a TCP port")
    const renderer = resolve(process.env.PLAYWRIGHT_DESKTOP_RENDERER ?? "../desktop/.artifacts/pane-electron-renderer")
    app = await _electron.launch({
      executablePath: require("../../desktop/node_modules/electron"),
      args: [resolve("e2e/fixtures/pane-electron/main.cjs")],
      env: {
        ...process.env,
        PANE_ELECTRON_PROFILE: profile,
        PANE_ELECTRON_RENDERER: renderer,
        PANE_ELECTRON_STARTUP: JSON.stringify({
          server: `http://127.0.0.1:${address.port}`,
          preload: process.env.PLAYWRIGHT_DESKTOP_PRELOAD,
          links: [`NovaWay://open-project?directory=${encodeURIComponent(active)}`],
          storage: {
            "novaway.global.dat:server": {
              projects: { local: [active, other].map((worktree) => ({ worktree, expanded: true })) },
            },
            "novaway.global.dat:layout.page": {
              lastProjectSession: { [active]: { directory: active, id: primary, at: Date.now() } },
            },
          },
        }),
      },
    })
    const page = await app.firstWindow()
    const firstMessageCalls = () => calls.filter((call) => call.path === `/session/${primary}/message`)
    const otherListCalls = () => calls.filter((call) => call.path === "/session" && call.directory === other)
    const splash = page.locator("#startup-splash")
    await expect
      .poll(() => ({ foreground: firstMessageCalls(), unrelated: otherListCalls() }), { timeout: 12_000 })
      .toMatchObject({ foreground: [{ directory: active, before: null, limit: 80 }], unrelated: [] })
    await expect(splash).toBeVisible()
    await expect(page.locator('main[data-app-startup-screen="ready"]')).toHaveCount(0)
    const activeLists = () => calls.filter((call) => call.path === "/session" && call.directory === active)
    const childCalls = () => calls.filter((call) => call.path.endsWith("/children"))
    expect(activeLists()).toMatchObject([{ roots: true, limit: 250 }])
    expect(childCalls()).toHaveLength(0)
    expect(calls.filter((call) => call.path.endsWith("/message"))).toHaveLength(1)

    messages.release()
    const screen = page.locator('main[data-app-startup-screen="ready"]')
    await expect(screen.locator('[data-component="prompt-input"]')).toBeVisible()
    await expect(splash).toHaveCount(0)
    await expect(page.getByText("Recent turn 32", { exact: true })).toBeVisible()
    expect(firstMessageCalls()).toHaveLength(1)
    await expect.poll(otherListCalls).toHaveLength(1)
    expect(childCalls()).toHaveLength(0)
    const sidebar = page.locator('[data-component="sidebar-nav-desktop"]')
    await expect(sidebar.getByText(childRow.title, { exact: true })).toHaveCount(0)
    expect(childCalls().some((call) => call.path === `/session/${offscreenRow.id}/children`)).toBe(false)
    expect(activeLists()).toMatchObject([{ roots: true, limit: 250 }])
    await expect.poll(() => !!events).toBe(true)
    for (const info of [childRow, { ...staleChild, time: { ...time, archived: Date.now() } }, livePrimary]) {
      const event = { directory: active, payload: { type: "session.updated", properties: { info } } }
      events?.write(`data: ${JSON.stringify(event)}\n\n`)
    }
    // Receiving a live child update must not turn the root-only sidebar into a tree.
    await expect(sidebar.getByText(livePrimary.title, { exact: true })).toBeVisible()
    children.release()
    await expect(sidebar.getByText(childRow.title, { exact: true })).toHaveCount(0)
    await expect(sidebar.getByText(staleChild.title, { exact: true })).toHaveCount(0)

    // The cursor should still load older data through the real timeline, not a startup cache.
    await page.locator(".session-timeline-scroll").hover()
    await page.mouse.wheel(0, -100_000)
    await expect.poll(() => firstMessageCalls().filter((call) => call.before === "older")).toHaveLength(1)
    await expect(page.getByText("Older page still available", { exact: true })).toBeAttached()

    otherList.release()
    const scroll = sidebar.locator('[data-slot="sidebar-task-scroll"]').first()
    await scroll.locator('[data-slot="task-block"]').nth(11).scrollIntoViewIfNeeded()
    await expect(sidebar.getByText(offscreenRow.title, { exact: true })).toBeAttached()
    await expect(sidebar.getByText(offscreenChild.title, { exact: true })).toHaveCount(0)
    expect(childCalls()).toHaveLength(0)
    await sidebar.getByText(secondaryRow.title, { exact: true }).click()
    await expect(page.getByText("Second workspace message", { exact: true })).toBeVisible()
    // Selecting the second project scrolls past the virtualized first project.
    await scroll.evaluate((el) => el.scrollTo({ top: 0, behavior: "instant" }))
    await sidebar.getByText(livePrimary.title, { exact: true }).click()
    await expect(page.getByText("Recent turn 32", { exact: true })).toBeVisible()
    await expect(page.getByText("Second workspace message", { exact: true })).toHaveCount(0)
    expect(calls.filter((call) => call.path === `/session/${secondary}/message`)).toMatchObject([{ directory: other }])
    expect(firstMessageCalls().filter((call) => call.before === null)).toHaveLength(1)

    // Append a real assistant row after history pagination and a workspace round trip.
    const emit = (type: string, properties: unknown) => {
      events?.write(`data: ${JSON.stringify({ directory: active, payload: { type, properties } })}\n\n`)
    }
    const info = {
      id: "msg_startup_0052",
      sessionID: primary,
      parentID: "msg_startup_0051",
      role: "assistant",
      time: { created: Date.now() },
      agent: "build",
      mode: "build",
      modelID: "test",
      providerID: "test",
      path: { cwd: active, root: active },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }
    const part = { id: "prt_stream", sessionID: primary, messageID: info.id, type: "text", text: "Streaming reply" }
    emit("session.status", { sessionID: primary, status: { type: "busy" } })
    emit("message.updated", { info })
    emit("message.part.updated", { part })
    const timeline = page.locator(".session-timeline-scroll")
    await expect(timeline.getByText(part.text, { exact: true }).first()).toBeVisible()
    for (const delta of [" after", " workspace", " change"]) {
      emit("message.part.delta", { sessionID: primary, messageID: info.id, partID: part.id, field: "text", delta })
    }
    const reply = timeline.getByText("Streaming reply after workspace change", { exact: true }).first()
    await expect(reply).toBeVisible()
    emit("message.updated", { info: { ...info, finish: "stop", time: { ...info.time, completed: Date.now() } } })
    emit("session.status", { sessionID: primary, status: { type: "idle" } })
    await expect(reply).toBeVisible()
  } finally {
    messages.release()
    otherList.release()
    children.release()
    legacyExpansion.release()
    await app?.close()
    backend.closeAllConnections()
    await new Promise<void>((done) => backend.close(() => done()))
    await rm(profile, { recursive: true, force: true, maxRetries: 4 })
  }
})
