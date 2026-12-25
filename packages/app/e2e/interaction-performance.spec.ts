import { _electron, expect, test, type Page, type Route } from "@playwright/test"
import { writeFile } from "node:fs/promises"
import { createDocument } from "../../core/src/office/create"

test.describe.configure({ timeout: 120_000 })

const mock = "http://127.0.0.1:4474"
const directory = "/interaction-performance"
const slug = Buffer.from(directory).toString("base64url")
const sessionID = "ses_perf_main"
const childID = "ses_perf_child"
const turnCount = 32
// Only the offscreen test windows override Chromium's frame rate. A visible
// desktop window follows the display's refresh rate.
const electronFps = Number(process.env.NOVAWAY_ELECTRON_FPS ?? 60)
const lastAssistant = "msg_perf_31_b"
const textPart = "part_perf_31_b"

const now = Date.now()
const task = (id: string, title: string, parentID?: string) => ({
  id,
  title,
  parentID,
  directory,
  projectID: "performance",
  scope: "project",
  slug: id,
  version: "test",
  time: { created: now, updated: now },
})
const rootTask = task(sessionID, "Performance task")
const childTask = task(childID, "Child performance task", sessionID)
const companionTask = task("ses_perf_companion", "Parallel task")
const nestedTask = task("ses_perf_nested", "Nested task")
const splitModel = {
  id: "test",
  providerID: "test",
  name: "Split fixture model",
  api: { id: "test", url: "", npm: "" },
  capabilities: {
    temperature: true,
    reasoning: false,
    attachment: true,
    toolcall: true,
    input: { text: true, image: true },
    output: { text: true },
    interleaved: false,
  },
}
const project = {
  id: "performance",
  worktree: directory,
  sandboxes: [],
  time: { created: now },
  icon: { color: "blue" },
}
function fixtureTurn(index: number, prefix = "perf", offset = 0) {
  const key = `${prefix}_${String(index).padStart(2, "0")}`
  const user = `msg_${key}_a`
  const assistant = `msg_${key}_b`
  const created = now - (turnCount - index + offset) * 1000
  const running = index === turnCount - 1
  return [
    {
      info: {
        id: user,
        sessionID,
        role: "user",
        agent: "build",
        time: { created },
        model: { providerID: "test", modelID: "test" },
      },
      parts: [{ id: `part_${key}_a`, messageID: user, sessionID, type: "text", text: `Historical question ${index}` }],
    },
    {
      info: {
        id: assistant,
        sessionID,
        role: "assistant",
        parentID: user,
        agent: "build",
        mode: "build",
        modelID: "test",
        providerID: "test",
        time: { created, completed: running ? undefined : created + 100 },
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
      parts: [
        {
          id: `part_${key}_b`,
          messageID: assistant,
          sessionID,
          type: "text",
          text: running
            ? "An answer in progress"
            : Array.from({ length: 7 }, (_, line) => `Historical answer ${index}, paragraph ${line}.`).join("\n\n"),
        },
        {
          id: `part_${key}_c`,
          callID: `call_${key}`,
          messageID: assistant,
          sessionID,
          type: "tool",
          tool: "bash",
          state: running
            ? {
                status: "running",
                title: "Wait for fixture",
                input: { description: "Wait for fixture" },
                time: { start: created },
              }
            : {
                status: "completed",
                title: "Historical tool",
                input: {},
                output: `history-preview-probe-${index}`,
                time: { start: created, end: created + 100 },
              },
        },
      ],
    },
  ]
}

const messages = Array.from({ length: turnCount }, (_, index) => fixtureTurn(index)).flat()

declare global {
  interface Window {
    interactionFixture?: { push: (payload: object, scope?: string) => void; close: () => void; attempt: number }
  }
}

async function openFixture(
  page: Page,
  longChat = false,
  listFiles?: (path: string) => Promise<unknown>,
  history = messages,
  previews?: Record<string, () => Promise<string>>,
  withCompanion = false,
  intercept?: (route: Route) => Promise<boolean>,
  options?: {
    waitUntil?: "commit" | "domcontentloaded"
    otherDirectory?: string
    extraTasks?: number
    origin?: string
    idle?: boolean
  },
) {
  let archiveCalls = 0
  await page.addInitScript(
    ({ mock, directory, otherDirectory }) => {
      localStorage.setItem("novaway.settings.dat:defaultServerUrl", mock)
      localStorage.setItem(
        "novaway.global.dat:server",
        JSON.stringify({
          list: [{ type: "http", http: { url: mock } }],
          projects: {
            local: [directory, ...(otherDirectory ? [otherDirectory] : [])].map((worktree) => ({
              worktree,
              expanded: true,
            })),
          },
        }),
      )
      // Drive the generated SDK and real event reducer without a live backend.
      let attempt = 0
      const originalFetch = window.fetch.bind(window)
      window.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : String(input)
        if (url !== `${mock}/global/event`) return originalFetch(input, init)
        return Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                const encode = new TextEncoder()
                window.interactionFixture = {
                  attempt: ++attempt,
                  close: () => controller.close(),
                  push: (payload, scope = directory) =>
                    controller.enqueue(encode.encode(`data: ${JSON.stringify({ directory: scope, payload })}\n\n`)),
                }
              },
            }),
            { headers: { "Content-Type": "text/event-stream" } },
          ),
        )
      }
    },
    { mock, directory, otherDirectory: options?.otherDirectory },
  )
  await page.route(`${mock}/**`, async (route) => {
    if (await intercept?.(route)) return
    const url = new URL(route.request().url())
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": route.request().headers()["access-control-request-headers"] ?? "*",
    }
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers })
    const json = (data: unknown) => route.fulfill({ headers, json: data })
    const requestedDirectory = url.searchParams.get("directory") ?? route.request().headers()["x-novaway-directory"]
    const otherProject = options?.otherDirectory
      ? { ...project, id: "other-workspace", worktree: options.otherDirectory }
      : undefined
    const other = otherProject?.worktree === requestedDirectory ? otherProject : undefined
    const scopedProject = other ?? project
    const scopedSession = other ? { ...rootTask, directory: other.worktree, projectID: other.id } : rootTask
    switch (url.pathname) {
      case "/global/health":
        return json({ healthy: true, version: "0.0.0-test", sessionLibrary: "perf" })
      case "/project":
        return json(otherProject ? [project, otherProject] : [project])
      case "/project/current":
        return json(scopedProject)
      case "/session":
        if (other) return json([scopedSession])
        if (requestedDirectory !== directory) return json([])
        return json([
          rootTask,
          childTask,
          ...Array.from({ length: options?.extraTasks ?? 0 }, (_, i) =>
            task("ses_scale_" + i, "Research task " + i, i % 10 ? sessionID : undefined),
          ),
          ...(withCompanion ? [companionTask, nestedTask] : []),
        ])
      case "/experimental/session":
        if (url.searchParams.get("archived") === "true") archiveCalls++
        return json([])
      case `/session/${sessionID}`:
        return json(scopedSession)
      case `/session/${nestedTask.id}`:
        return json(nestedTask)
      case `/session/${nestedTask.id}/message`:
        return json([])
      case `/session/${companionTask.id}`:
        return json(companionTask)
      case `/session/${childID}`:
        return json(childTask)
      case `/session/${sessionID}/message`:
        return json(longChat ? history : [])
      case `/session/${companionTask.id}/message`:
        return json(
          withCompanion
            ? history.slice(0, 16).map((entry) => ({
                info: { ...entry.info, sessionID: companionTask.id },
                parts: entry.parts.map((part) => ({ ...part, sessionID: companionTask.id })),
              }))
            : [],
        )
      case `/session/${sessionID}/team`:
      case `/session/${childID}/team`:
      case `/session/${companionTask.id}/team`:
      case `/session/${nestedTask.id}/team`:
        return json({ members: [], tasks: [] })
      case "/path":
        return json({
          home: "/",
          config: "/",
          state: "/",
          worktree: scopedProject.worktree,
          directory: scopedProject.worktree,
        })
      case "/provider":
        return json(
          withCompanion
            ? {
                all: [
                  {
                    id: "test",
                    name: "Split fixture provider",
                    source: "config",
                    env: [],
                    options: {},
                    models: { test: splitModel },
                  },
                ],
                connected: ["test"],
                default: { test: "test" },
              }
            : { all: [], connected: [], default: {} },
        )
      case "/agent":
      case "/app/agents":
        return json(
          withCompanion
            ? [
                {
                  name: "build",
                  mode: "primary",
                  model: { providerID: "test", modelID: "test" },
                  permission: [],
                  options: {},
                },
              ]
            : [],
        )
      case "/session/status":
        return json(longChat && !options?.idle ? { [sessionID]: { type: "busy" } } : {})
      case "/config":
        return json(withCompanion ? { enabled_providers: ["test"] } : {})
      case "/global/config":
      case "/mcp":
      case "/vcs":
        return json({})
      case "/git":
        return route.fulfill({ status: 404, headers, json: { message: "Not a git repository" } })
      case "/file":
        return json(listFiles ? await listFiles(url.searchParams.get("path") ?? "") : [])
      case "/api/fs/find":
        return json({ data: Object.keys(previews ?? {}).map((path) => ({ path, type: "file" })) })
      case "/file/content": {
        const read = previews?.[url.searchParams.get("path") ?? ""]
        return read ? json({ type: "text", content: await read() }) : json([])
      }
      default:
        return json([])
    }
  })
  await page.goto(`${options?.origin ?? ""}/${slug}/session/${sessionID}`, {
    waitUntil: options?.waitUntil ?? "domcontentloaded",
  })
  return { archiveCalls: () => archiveCalls }
}

test("a large model catalog can arrive while editing without walking every model in the store", async ({ page }) => {
  const project = Promise.withResolvers<void>()
  const global = Promise.withResolvers<void>()
  const archive = Array.from({ length: 40 }, (_, i) => ({
    id: "archive-" + i,
    name: "Archive " + i,
    source: "env",
    env: [],
    options: {},
    models: Object.fromEntries(
      Array.from({ length: 100 }, (_, j) => [
        "m" + j,
        {
          ...splitModel,
          id: "m" + j,
          providerID: "archive-" + i,
          options: { catalogProbe: true },
          cost: { input: 1, output: 2, cache: { read: 0, write: 0 } },
          limit: { context: 128000, output: 16000 },
        },
      ]),
    ),
  }))
  await page.addInitScript(() => {
    const descriptors = Object.getOwnPropertyDescriptors
    let walks = 0
    Object.getOwnPropertyDescriptors = (object) => {
      if (object && typeof object === "object" && "catalogProbe" in object) walks++
      return descriptors(object)
    }
    Object.defineProperty(window, "catalogWalks", { get: () => walks })
  })
  await openFixture(page, true, undefined, messages, undefined, true, async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname !== "/provider" || request.method() !== "GET") return false
    const scoped = url.searchParams.get("directory") || request.headers()["x-novaway-directory"]
    await (scoped ? project : global).promise
    const name = scoped ? "Workspace model" : "Global model"
    const selected = {
      id: "test",
      name: "Test",
      source: "config",
      env: [],
      options: {},
      models: { test: { ...splitModel, name } },
    }
    await route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json: { all: [...archive, selected], connected: ["test"], default: { test: "test" } },
    })
    return true
  })
  try {
    const editor = page.locator('[data-component="prompt-input"]').first()
    await editor.click()
    await page.keyboard.insertText("draft")
    const model = page.locator('[data-action="prompt-model"]').first()
    const probe = await page.evaluateHandle(() => {
      const tasks: number[] = []
      const observer = new PerformanceObserver((list) => tasks.push(...list.getEntries().map((e) => e.duration)))
      observer.observe({ type: "longtask" })
      return () => {
        tasks.push(...observer.takeRecords().map((e) => e.duration))
        observer.disconnect()
        return { walks: Reflect.get(window, "catalogWalks"), tasks }
      }
    })
    global.resolve()
    await expect(model).toContainText("Global model", { timeout: 20_000 })
    project.resolve()
    await expect(model).toContainText("Workspace model", { timeout: 20_000 })
    await page.keyboard.insertText(" preserved")
    await expect(editor).toContainText("draft preserved")
    const sample = await probe.evaluate((stop) => stop())
    console.info("model-catalog", sample)
    expect(sample.walks).toBe(0)
  } finally {
    global.resolve()
    project.resolve()
  }
})

test("session changes exclude unrelated workspace files in the turn and composer", async ({ page }) => {
  const history = [...fixtureTurn(0), ...fixtureTurn(turnCount - 1)]
  const diffs = ["index.html", "other.docx"].map((file) => ({ file, patch: "", additions: 9, deletions: 9 }))
  Object.assign(history[0].info, { summary: { diffs } })
  Object.assign(history[1].parts[1], {
    tool: "edit",
    state: {
      status: "completed",
      input: { filePath: directory + "/index.html" },
      output: "Edited",
      title: "Edit",
      metadata: {},
      time: { start: now, end: now },
    },
  })
  await openFixture(page, true, undefined, history)
  const card = page.locator('[data-component="session-turn-diffs-group"]')
  await expect(card).toContainText("index.html")
  await expect(card).not.toContainText("other.docx")
  await expect(page.getByText("1 个文件已修改", { exact: true })).toBeVisible()
})

test("a file reopened from the sidebar survives completion of automatic file follow", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await openFixture(page, true, undefined, messages, {
    "manual.txt": async () => "user selection",
    "generated.txt": async () => "automatic preview",
  })
  const pane = page.locator("#side-pane")
  await pane.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  await pane.getByRole("treeitem", { name: "manual.txt", exact: true }).click()
  await expect(pane.locator(".cm-content")).toHaveText("user selection")
  await pane.locator('[data-tool-tab="preview"] [data-tool-tab-close]').click()
  await expect(pane).toHaveAttribute("data-open", "false")
  await page.evaluate(({ sessionID, lastAssistant, directory }) => {
    const end = Date.now()
    window.interactionFixture!.push({
      type: "message.part.updated",
      properties: {
        part: {
          id: "part_perf_31_write", callID: "call_write", messageID: lastAssistant, sessionID,
          type: "tool", tool: "write",
          state: {
            status: "completed", input: { filePath: directory + "/generated.txt" },
            title: "Write", output: "Written", metadata: {}, time: { start: end - 10, end },
          },
        },
      },
    })
  }, { sessionID, lastAssistant, directory })
  await expect(pane.locator('[data-component="file-preview-header"]')).toContainText("generated.txt")
  await page.locator('[data-action="show-session-sidebar"]').click()
  const sidebar = page.locator('[data-component="sidebar-nav-desktop"]')
  await sidebar.getByRole("button", { name: /^(Files|文件)$/ }).click()
  await sidebar.locator('[data-action="sidebar-recent-open"][data-path="manual.txt"]').click({ timeout: 8000 })
  await expect(pane.locator(".cm-content")).toHaveText("user selection")
  await page.route(mock + "/session/status**", (route) =>
    route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: {} }),
  )
  await page.evaluate((sessionID) => {
    window.interactionFixture!.push({ type: "session.status", properties: { sessionID, status: { type: "idle" } } })
  }, sessionID)
  await expect(page.locator('[data-component="turn-fold-trigger"][data-working="true"]')).toHaveCount(0)
  await expect(pane).toHaveAttribute("data-open", "true")
  await expect(pane.locator(".cm-content")).toHaveText("user selection")
})

test("closing the last workspace tab collapses the right panel", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await openFixture(page, true)
  const pane = page.locator('[data-component="side-pane-frame"]')
  await pane.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  await expect(pane.locator('[data-component="side-pane-file-tree"]')).toBeVisible()
  await pane.locator('[data-tool-tab="preview"] [data-tool-tab-close]').click()
  await expect(pane).toHaveAttribute("data-open", "false")
})

test("Word artifact cards switch files and reopen after the last document collapses the panel", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  const files = ["docs/第一套.docx", "docs/第二套.docx"]
  const history = fixtureTurn(0)
  history[1].parts[0].text = files.join(" ")
  await openFixture(
    page,
    true,
    async () => files.map((path) => ({ path, absolute: directory + "/" + path, type: "file", name: path.slice(5) })),
    history,
    Object.fromEntries(files.map((path) => [path, async () => "fixture"])),
    true,
    async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname === "/file/content" && url.searchParams.get("encoding") === "base64") {
        const path = url.searchParams.get("path")!
        const content = Buffer.from(createDocument(path, { body: path }).bytes).toString("base64")
        await route.fulfill({
          headers: { "access-control-allow-origin": "*" },
          json: { type: "binary", encoding: "base64", content },
        })
        return true
      }
      if (url.pathname !== "/session/status") return false
      await route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: {} })
      return true
    },
  )
  const tabs = page.locator('[data-component="side-pane-file-tab"]')
  const open = async (path: string) => {
    await page.locator('[data-preview-kind="file"]:visible')
      .filter({ hasText: path.slice(5) })
      .last()
      .locator('[data-slot="preview-card-open"] button')
      .first()
      .click({ timeout: 20000 })
    await expect(tabs.filter({ hasText: path.slice(5) })).toHaveAttribute("data-active", "true")
    await expect(page.locator("[data-office-editor-host]")).toContainText(path)
  }
  await open(files[0])
  await page.getByRole("button", { name: /Open Chat Split|打开会话分屏/ }).click()
  await page.getByRole("menuitem", { name: companionTask.title }).click()
  await expect(page.locator(`[data-chat-companion="${companionTask.id}"]`)).toBeVisible()
  const pane = page.locator('[data-component="side-pane-frame"]')
  await expect(pane).toHaveAttribute("data-open", "false")
  await expect(page.locator("[data-office-editor-host]")).toHaveCount(0)
  await open(files[1])
  await expect(tabs).toHaveCount(1)
  await open(files[0])
  await expect(tabs).toHaveCount(2)
  await tabs.first().locator("button[aria-label]").click()
  await expect(tabs).toHaveCount(1)
  await tabs.first().locator("button[aria-label]").click()
  await expect(tabs).toHaveCount(0)
  await expect(pane).toHaveAttribute("data-open", "false")
  await open(files[1])
})

test("tool failures update the badge without opening the active fold in auto mode", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("settings.v3", JSON.stringify({ appearance: { toolDetails: "auto" } }))
  })
  await openFixture(page, true)
  const fold = page.locator('[data-component="turn-fold-trigger"][data-working="true"]').last()
  await expect(fold).toHaveAttribute("aria-expanded", "false", { timeout: 40_000 })
  const fail = (suffix: string) => page.evaluate(({ suffix, sessionID, lastAssistant }) => {
    const end = Date.now()
    window.interactionFixture!.push({
      type: "message.part.updated",
      properties: {
        part: {
          id: "part_perf_31_" + suffix,
          callID: "call_perf_31_" + suffix,
          messageID: lastAssistant,
          sessionID,
          type: "tool",
          tool: "bash",
          state: { status: "error", input: { command: "false" }, error: "Failed", time: { start: end - 10, end } },
        },
      },
    })
  }, { suffix, sessionID, lastAssistant })
  const badge = fold.locator('[data-slot="fold-failure"]')
  const detail = page.locator('[data-component="turn-fold-detail"][id="' + (await fold.getAttribute("aria-controls")) + '"]')
  const rows = detail.locator('[data-component="turn-fold-rows"]').first()
  await fail("c")
  await expect(badge).toContainText("1")
  await expect(fold).toHaveAttribute("aria-expanded", "false")
  await expect(rows).toHaveCount(0)
  await fold.click()
  await expect(rows).toBeVisible()
  const mounted = await rows.elementHandle()
  await fail("d")
  await expect(badge).toContainText("2")
  await expect(fold).toHaveAttribute("aria-expanded", "true")
  await fold.click()
  await expect(fold).toHaveAttribute("aria-expanded", "false")
  await expect(detail).toHaveAttribute("aria-hidden", "true")
  await expect(detail).toHaveJSProperty("inert", true)
  await fold.press("Space")
  await expect(rows).toBeVisible()
  expect(await rows.evaluate((current, previous) => current === previous, mounted)).toBe(true)
})

test("scrolling both ways keeps streamed text attached without measuring each wheel", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 960 })
  await openFixture(page, true)
  const viewport = page.locator(".session-timeline-scroll > .scroll-view__viewport")
  await expect(viewport).toHaveCSS("contain", "layout paint")
  await expect(viewport).toHaveCSS("will-change", "scroll-position")
  await measureStreamingScroll(page)
})

async function measureStreamingScroll(page: Page) {
  await expect(page.getByText("An answer in progress", { exact: true })).toBeVisible()
  const viewport = page.locator('[data-component="message-timeline"] .scroll-view__viewport')
  await expect.poll(() => viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(8)
  const sample = await viewport.evaluate(async (el, ids) => {
    const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve))
    // Virtualization replaces estimated heights above the viewport. Measure travel
    // relative to the end so those corrections don't count as user movement.
    await document.fonts.ready
    for (let i = 0; i < 20; i++) await frame()
    const gap = () => el.scrollHeight - el.clientHeight - el.scrollTop
    const height = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight")!.get!
    const offset = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!
    let scrollReads = 0
    let scrollEvents = 0
    const countScroll = () => scrollEvents++
    el.addEventListener("scroll", countScroll)
    Object.defineProperty(el, "scrollTop", {
      configurable: true,
      get() {
        scrollReads++
        return offset.get!.call(el)
      },
      set: offset.set,
    })
    let wheelReads = 0
    let wheel = false
    Object.defineProperty(el, "clientHeight", { configurable: true, get() {
      if (wheel) wheelReads++
      return height.call(el)
    } })
    const run = async (cached: boolean) => {
      const gaps: number[] = []
      const wall: number[] = []
      const start = gap()
      let peak = start
      let previous = await frame()
      let callback = performance.now()
      // The first pass ends 1440px above the bottom. Reverse immediately within
      // that same 4320px so the second pass can reuse the just-mounted rows.
      for (let i = 0; i < 120; i++) {
        const deltaY = i < 60 ? (cached ? -48 : -72) : 48
        wheel = true
        el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY }))
        wheel = false
        el.scrollTop = offset.get!.call(el) + deltaY
        if (i === 59) peak = gap()
        window.interactionFixture!.push({
          type: "message.part.delta",
          properties: { ...ids, field: "text", delta: " streaming-" + (cached ? 120 + i : i) },
        })
        const now = await frame()
        const called = performance.now()
        wall.push(called - callback)
        callback = called
        gaps.push(now - previous)
        previous = now
      }
      gaps.sort((a, b) => a - b)
      wall.sort((a, b) => a - b)
      return {
        up: peak - start,
        down: peak - gap(),
        fps: (1000 * gaps.length) / gaps.reduce((sum, ms) => sum + ms, 0),
        median: gaps[59],
        p95: gaps[113],
        max: gaps.at(-1),
        slow: gaps.filter((ms) => ms > 34).length,
        over12_5: gaps.filter((ms) => ms > 12.5).length,
        wallP95: wall[113],
        wallMax: wall.at(-1),
      }
    }
    try {
      const first = await run(false)
      const cached = await run(true)
      return { first, cached, wheelReads, scrollReads, scrollEvents }
    } finally {
      Reflect.deleteProperty(el, "clientHeight")
      Reflect.deleteProperty(el, "scrollTop")
      el.removeEventListener("scroll", countScroll)
    }
  }, { messageID: lastAssistant, partID: textPart })
  console.info("stream-scroll", JSON.stringify(sample))
  if (process.env.PLAYWRIGHT_PRODUCTION === "1") {
    await expect(viewport.locator('[data-slot="timeline-recovery-window"]')).toHaveCount(0)
    expect(sample.first.p95).toBeLessThan(50)
    expect(sample.cached.p95).toBeLessThan(34)
  }
  expect(sample.wheelReads).toBe(0)
  expect(sample.scrollEvents).toBeGreaterThan(120)
  // Allow occasional geometry refreshes as newly mounted rows change height.
  expect(sample.scrollReads).toBeLessThan(sample.scrollEvents * 2)
  for (const pass of [sample.first, sample.cached]) {
    expect(pass.up).toBeGreaterThan(2000)
    expect(pass.down).toBeGreaterThan(1000)
  }
  await expect(page.getByText(/streaming-119/).first()).toBeAttached()
  await expect(page.getByText(/streaming-239/).first()).toBeAttached()
}

test("completed timeline reuses rows during a quick scroll reversal and releases them on idle", async ({ baseURL }, info) => {
  const app = await launchRenderer(info.outputPath("renderer-completed-scroll.cjs"))
  try {
    const page = await app.firstWindow()
    const history = messages.slice(0, -2) // Omit the running turn.
    await openFixture(page, true, undefined, history, undefined, false, undefined, {
      origin: baseURL,
      extraTasks: 500,
      idle: true,
    })
    const timeline = page.locator('[data-component="message-timeline"]')
    const viewport = timeline.locator(".scroll-view__viewport").first()
    await expect(page.getByText("Historical question 30", { exact: true })).toBeVisible()
    await expect.poll(() => viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(8)
    const result = await viewport.evaluate(async (el) => {
      await document.fonts.ready
      const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve))
      for (let i = 0; i < 20; i++) await frame()
      const rows = () => Array.from(el.querySelectorAll("[data-timeline-row][data-message-id]"))
      const gap = () => el.scrollHeight - el.clientHeight - el.scrollTop
      const initial = rows()
      const gaps: number[] = []
      let previous = await frame()
      const scroll = async (deltaY: number) => {
        el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY }))
        el.scrollTop += deltaY
        const now = await frame()
        gaps.push(now - previous)
        previous = now
      }
      for (let i = 0; i < 40; i++) await scroll(-72)
      const peak = gap()
      const crossed = rows().filter((row) => !initial.includes(row))
      for (let i = 0; i < 40; i++) await scroll(72)
      const retained = crossed.filter((row) => row.isConnected).length
      const sorted = gaps.toSorted((a, b) => a - b)
      return {
        peak,
        bottom: gap(),
        crossed: crossed.length,
        retained,
        mounted: rows().length,
        fps: (1000 * gaps.length) / gaps.reduce((sum, ms) => sum + ms, 0),
        p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
        max: sorted.at(-1),
      }
    })
    console.info("completed-scroll-reversal", JSON.stringify(result))
    expect(result.peak).toBeGreaterThan(1200)
    expect(result.bottom).toBeLessThan(8)
    expect(result.crossed).toBeGreaterThan(4)
    expect(result.retained).toBe(result.crossed)
    expect(result.p95).toBeLessThan(25)
    expect(result.max).toBeLessThan(50)
    await expect(timeline).not.toHaveAttribute("data-reading-history", "")
    await expect.poll(() => viewport.locator("[data-timeline-row][data-message-id]").count()).toBeLessThan(result.mounted)
    await expect(page.getByText("Historical question 30", { exact: true })).toBeInViewport()
  } finally {
    await app.close()
  }
})

test("scrolling history pauses looping activity animations and resumes them on idle", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openFixture(page, true)
  const timeline = page.locator('[data-component="message-timeline"]')
  const viewport = timeline.locator(".scroll-view__viewport").first()
  await expect(page.getByText("An answer in progress", { exact: true })).toBeVisible({ timeout: 40_000 })
  const infiniteStates = () =>
    page.evaluate(() =>
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations === Infinity)
        .map((animation) => animation.playState),
    )
  await expect.poll(async () => (await infiniteStates()).filter((state) => state === "running").length).toBeGreaterThan(0)
  await viewport.hover()
  await page.mouse.wheel(0, -600)
  await expect(timeline).toHaveAttribute("data-reading-history", "")
  await expect
    .poll(async () => {
      const states = await infiniteStates()
      return states.length > 0 && states.every((state) => state === "paused")
    })
    .toBe(true)
  await expect(timeline).not.toHaveAttribute("data-reading-history", "")
  await expect.poll(async () => (await infiniteStates()).filter((state) => state === "running").length).toBeGreaterThan(0)
})

test("leaving a session while reading history resumes paused looping animations", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openFixture(page, true)
  const timeline = page.locator('[data-component="message-timeline"]')
  const viewport = timeline.locator(".scroll-view__viewport").first()
  const infiniteStates = () =>
    page.evaluate(() =>
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations === Infinity)
        .map((animation) => animation.playState),
    )
  await expect(page.getByText("An answer in progress", { exact: true })).toBeVisible({ timeout: 40_000 })
  await expect.poll(async () => (await infiniteStates()).filter((state) => state === "running").length).toBeGreaterThan(0)
  await viewport.hover()
  await page.mouse.wheel(0, -600)
  const pausedBefore = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const step = () => {
          const current = document.querySelector('[data-component="message-timeline"]')
          if (!current?.hasAttribute("data-reading-history")) {
            requestAnimationFrame(step)
            return
          }
          const paused = document
            .getAnimations()
            .filter(
              (animation) =>
                animation.effect?.getComputedTiming().iterations === Infinity && animation.playState === "paused",
            ).length
          const home = document.querySelector('[aria-label="Open home"], [aria-label="打开首页"]')
          if (home instanceof HTMLElement) home.click()
          resolve(paused)
        }
        step()
      }),
  )
  expect(pausedBefore).toBeGreaterThan(0)
  await expect(timeline).toHaveCount(0)
  const spinner = page.locator('[data-component="task-row"] .animate-spin').first()
  await expect(spinner).toBeVisible()
  await expect.poll(async () => spinner.evaluate((el) => el.getAnimations().map((animation) => animation.playState))).toEqual([
    "running",
  ])
  await expect.poll(async () => (await infiniteStates()).filter((state) => state === "paused").length).toBe(0)
  await expect.poll(async () => (await infiniteStates()).filter((state) => state === "running").length).toBeGreaterThan(0)
})

async function launchRenderer(entry: string, windows = 1) {
  const executablePath = process.env.NOVAWAY_TEST_ELECTRON
  expect([60, 120]).toContain(electronFps)
  test.skip(!executablePath, "Set NOVAWAY_TEST_ELECTRON to the local Electron executable")
  await writeFile(
    entry,
    `
    const { app, BrowserWindow } = require("electron")
    app.setPath("userData", __dirname)
    app.whenReady().then(() => {
      for (let i = 0; i < ${windows}; i++) {
        const win = new BrowserWindow({
          show: false, frame: false, titleBarStyle: "hidden", width: 1600, height: 960,
          webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true, partition: "fixture-" + i }
        })
        win.webContents.setFrameRate(${electronFps})
        win.loadURL("about:blank")
      }
    })
  `,
  )
  return _electron.launch({ executablePath, args: [entry], timeout: 20000 })
}

test("isolated Electron window renders all three columns and restores a file", async ({ baseURL }, info) => {
  const app = await launchRenderer(info.outputPath("renderer-smoke.cjs"))
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(error.message))
    await openFixture(
      page,
      true,
      undefined,
      messages,
      { "desktop.txt": async () => "desktop smoke" },
      false,
      undefined,
      { origin: baseURL },
    )
    await expect(page.locator('[data-slot="task-title"]').first()).toBeVisible()
    await expect(page.locator('[data-component="prompt-input"]').first()).toBeVisible()
    const bar = page.locator('[data-component="workspace-titlebar"]')
    await expect(bar).toHaveCSS("-webkit-app-region", "drag")
    const tabs = bar.locator('[data-slot="titlebar-chat-tabs"]')
    const strip = tabs.locator('[data-slot="chat-group-strip"]').first()
    await expect(strip).toHaveCSS("-webkit-app-region", "no-drag")
    await expect(bar.locator('[data-action="toggle-right-panel"]')).toHaveCSS("-webkit-app-region", "no-drag")
    await expect(tabs).not.toHaveCSS("-webkit-app-region", "no-drag")
    await measureStreamingScroll(page)
    const panel = page.locator("#side-pane")
    await panel.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
    await panel.getByRole("treeitem", { name: "desktop.txt", exact: true }).click()
    await expect(panel.locator(".cm-content")).toHaveText("desktop smoke")
    await panel.locator('[data-component="side-pane-file-tab"]').click({ button: "middle" })
    await expect(panel.locator(".cm-content")).toHaveCount(0)
    await page.keyboard.press("Control+Shift+o")
    await expect(panel.locator(".cm-content")).toHaveText("desktop smoke")
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})

test("cached workspace editors switch without rewriting the command catalog", async ({ baseURL }, info) => {
  const app = await launchRenderer(info.outputPath("renderer-editor-switch.cjs"))
  try {
    const page = await app.firstWindow()
    // Exercise the cost of persisting a nearly full layout on every file switch.
    const tabs = Array.from({ length: 15 }, (_, i) => `file://packages/app/src/pages/session/session-file-${i}.tsx`)
    const scroll = Object.fromEntries(tabs.map((tab, i) => [tab, { x: i, y: 300 * i }]))
    const keys = Array.from({ length: 48 }, (_, i) => `${slug}/ses_archive_${i}`)
    const archived = {
      sessionTabs: Object.fromEntries(keys.map((key) => [key, { all: tabs, active: tabs[0] }])),
      sessionView: Object.fromEntries(keys.map((key) => [key, { scroll }])),
    }
    await page.addInitScript((layout) => {
      localStorage.setItem("novaway.global.dat:layout", layout)
    }, JSON.stringify(archived))
    const names = ["a.txt", "b.txt", "c.txt"]
    const files = Object.fromEntries(names.map((name) => [name, async () => "Contents of " + name]))
    await openFixture(page, true, undefined, messages, files, false, undefined, { origin: baseURL, extraTasks: 500 })
    const panel = page.locator("#side-pane")
    await panel.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
    for (const name of names) {
      await panel.getByRole("treeitem", { name, exact: true }).click()
      await expect(panel.locator(".cm-content:visible")).toHaveText("Contents of " + name)
    }
    // Measure synchronous activation and the following frame in the renderer.
    // Playwright's actionability and hit testing run outside this sample.
    const sample = await panel.evaluate(async (el, names) => {
      const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve))
      await document.fonts.ready
      for (let i = 0; i < 12; i++) await frame()
      const buttons = names.map((name) => el.querySelector<HTMLButtonElement>('[role="treeitem"][aria-label="' + name + '"]')!)
      const editors = new Set<Element>()
      const writes: Record<string, number> = {}
      const setItem = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        writes[key] = (writes[key] ?? 0) + 1
        return setItem.call(this, key, value)
      }
      const durations: number[] = []
      const frames: number[] = []
      const failures: number[] = []
      try {
        for (let i = 0; i < 30; i++) {
          const index = i % names.length
          const start = await frame()
          const click = performance.now()
          buttons[index]!.click()
          durations.push(performance.now() - click)
          frames.push((await frame()) - start)
          const editor = el.querySelector(".cm-content")
          if (editor) editors.add(editor)
          if (editor?.textContent !== "Contents of " + names[index] || buttons[index]?.ariaSelected !== "true") failures.push(i)
        }
      } finally {
        Storage.prototype.setItem = setItem
      }
      const stats = (times: number[]) => {
        const sorted = times.toSorted((a, b) => a - b)
        return { median: sorted[14], p95: sorted[28], max: sorted.at(-1), over50: times.filter((ms) => ms > 50).length }
      }
      return {
        activation: stats(durations),
        frames: stats(frames),
        editors: editors.size,
        failures,
        catalogWrites: writes["novaway.global.dat:command.catalog.v2"] ?? 0,
        layoutWrites: writes["novaway.global.dat:layout"] ?? 0,
      }
    }, names)
    console.info("editor-switch", JSON.stringify(sample))
    expect(sample.failures).toEqual([])
    expect(sample.editors).toBe(3)
    expect(sample.catalogWrites).toBe(0)
    expect(sample.layoutWrites).toBe(30)
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("novaway.global.dat:layout")!))
    expect(saved).toMatchObject(archived)
    expect(saved.sessionTabs[`${slug}/${sessionID}`].active).toBe("file://c.txt")
    await expect(panel.getByRole("treeitem", { name: names[2], exact: true })).toHaveAttribute("tabindex", "0")
    await expect(panel.getByRole("treeitem", { name: names[0], exact: true })).toHaveAttribute("tabindex", "-1")
  } finally {
    await app.close()
  }
})

test("Electron typing and divider latency during streaming", async ({ baseURL }, info) => {
  const app = await launchRenderer(info.outputPath("renderer-interactions.cjs"))
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on("pageerror", (error) => errors.push(error.message))
    const code = Array.from({ length: 1500 }, (_, i) => "export const item" + i + " = " + i).join("\n")
    await openFixture(page, true, undefined, messages, { "demo.ts": async () => code }, false, undefined, {
      origin: baseURL,
      extraTasks: 500,
    })
    const panel = page.locator("#side-pane")
    await panel.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
    await panel.getByRole("treeitem", { name: "demo.ts", exact: true }).click()
    await expect(panel.locator(".cm-content").first()).toBeVisible()
    const editor = page.locator('[data-component="prompt-input"]').first()
    await editor.click()
    await page.keyboard.insertText("检查任务执行中的输入延迟。".repeat(150))
    const cdp = await page.context().newCDPSession(page)
    await cdp.send("Performance.enable")
    const stream = await page.evaluateHandle(
      ({ sessionID, lastAssistant, textPart }) => {
        let n = 0
        const timer = setInterval(
          () =>
            window.interactionFixture!.push({
              type: "message.part.delta",
              properties: {
                sessionID,
                messageID: lastAssistant,
                partID: textPart,
                field: "text",
                delta: " perf-" + n++,
              },
            }),
          65,
        )
        return () => {
          clearInterval(timer)
          return n
        }
      },
      { sessionID, lastAssistant, textPart },
    )
    await expect(page.getByText(/perf-5/).first()).toBeAttached()
    const counters = async () =>
      Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]))
    const measure = async (phase: string, action: () => Promise<void>) => {
      const probe = await page.evaluateHandle(() => {
        const frames: number[] = []
        const inputs: number[] = []
        const keys: number[] = []
        const slowKeys: number[] = []
        const events = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (entry.name === "keydown") slowKeys.push(entry.duration)
          }
        })
        events.observe({ type: "event", durationThreshold: 16 })
        const tasks: number[] = []
        const observer = new PerformanceObserver((list) => tasks.push(...list.getEntries().map((e) => e.duration)))
        observer.observe({ type: "longtask" })
        let last = 0
        const tick = (now: number) => {
          if (last) frames.push(now - last)
          last = now
          frame = requestAnimationFrame(tick)
        }
        let frame = requestAnimationFrame(tick)
        const key = (event: KeyboardEvent) => {
          if (event.key.length === 1) requestAnimationFrame(() => keys.push(performance.now() - event.timeStamp))
        }
        const input = (event: Event) => {
          requestAnimationFrame(() => inputs.push(performance.now() - event.timeStamp))
        }
        document.addEventListener("keydown", key, true)
        document.addEventListener("input", input, true)
        return async () => {
          await new Promise(requestAnimationFrame)
          cancelAnimationFrame(frame)
          document.removeEventListener("keydown", key, true)
          document.removeEventListener("input", input, true)
          observer.disconnect()
          events.disconnect()
          const stats = (items: number[]) => {
            items.sort((a, b) => a - b)
            return {
              n: items.length,
              median: items[Math.floor(items.length / 2)],
              p95: items[Math.floor(items.length * 0.95)],
              max: items.at(-1),
              slow: items.filter((ms) => ms > 34).length,
            }
          }
          return {
            frames: { ...stats(frames), fps: (1000 * frames.length) / frames.reduce((sum, ms) => sum + ms, 0) },
            inputToFrame: stats(inputs),
            keyToFrame: stats(keys),
            reportedKeyDurations: stats(slowKeys),
            tasks,
          }
        }
      })
      const before = await counters()
      await action()
      const sample = await probe.evaluate((stop) => stop())
      const after = await counters()
      const ms = Object.fromEntries(
        ["TaskDuration", "ScriptDuration", "LayoutDuration", "RecalcStyleDuration"].map((name) => [
          name,
          Math.round(1000 * (after[name] - before[name])),
        ]),
      )
      const layouts = after.LayoutCount - before.LayoutCount
      const styles = after.RecalcStyleCount - before.RecalcStyleCount
      console.info("interaction", phase, JSON.stringify({ electronFps, ...sample, ms, layouts, styles }))
      expect(sample.frames.n).toBeGreaterThan(10)
      return sample
    }
    const typed = await measure("typing", async () => {
      await page.keyboard.type("typingLatency".repeat(8), { delay: 20 })
      for (let i = 0; i < 16; i++) {
        await cdp.send("Input.imeSetComposition", { text: "ni", selectionStart: 2, selectionEnd: 2 })
        await cdp.send("Input.insertText", { text: "你" })
      }
    })
    await expect(editor).toContainText("typingLatency".repeat(8) + "你".repeat(16))
    expect(typed.inputToFrame.n).toBeGreaterThanOrEqual(120)
    expect(typed.keyToFrame.n).toBeGreaterThanOrEqual(104)
    if (process.env.PLAYWRIGHT_PRODUCTION === "1") expect.soft(typed.inputToFrame.p95).toBeLessThan(50)
    const box = (await editor.boundingBox())!
    const clip = await editor.evaluate((el) => el.parentElement!.getBoundingClientRect().toJSON())
    const y = Math.max(clip.y, box.y) + 14
    const moveCaret = async () => {
      for (let i = 0; i < 24; i++) {
        await page.mouse.click(box.x + 30 + (i % 8) * 14, y, { delay: 24 })
      }
    }
    await measure("caret-click", moveCaret)
    await expect(editor).toBeFocused()
    await page.keyboard.press("Control+Shift+p")
    const dialog = page.locator('[data-component="dialog"]').first()
    await expect(dialog).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    const clicks = await measure("after-dialog", moveCaret)
    if (process.env.PLAYWRIGHT_PRODUCTION === "1") expect.soft(clicks.tasks.length).toBeLessThan(5)
    await expect(editor).toBeFocused()
    for (const side of ["left", "right"]) {
      const handle =
        side === "left"
          ? page.locator('[data-component="resize-handle"]').first()
          : panel.locator(':scope > [data-component="resize-handle"]')
      const box = (await handle.boundingBox())!
      const x = box.x + box.width / 2
      const y = box.y + box.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      const drag = await measure(side, async () => {
        for (let i = 0; i < 2; i++) {
          await page.mouse.move(x + 125, y, { steps: 35 })
          expect((await handle.boundingBox())!.x - box.x).toBeGreaterThan(105)
          await page.mouse.move(x, y, { steps: 35 })
        }
      })
      await page.mouse.up()
      if (process.env.PLAYWRIGHT_PRODUCTION === "1") {
        expect.soft(drag.frames.p95, side).toBeLessThan(electronFps === 120 ? 34 : 50)
      }
    }
    await editor.focus()
    await page.keyboard.press("Control+End")
    const lines = Array.from({ length: 2000 }, (_, i) => "检查第 " + i + " 行的执行情况和文件修改记录").join("\n")
    await editor.evaluate((el, lines) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData("text/plain", "\n" + lines)
      el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }))
    }, lines)
    const suffix = "draftLatency".repeat(6)
    const draft = await measure("multiline-draft", () => page.keyboard.type(suffix, { delay: 20 }))
    const content = await editor.evaluate((el) =>
      Array.from(el.childNodes, (node) => (node.nodeName === "BR" ? "\n" : node.textContent)).join(""),
    )
    expect(content.endsWith("\n" + lines + suffix)).toBe(true)
    expect(draft.keyToFrame.n).toBe(suffix.length)
    if (process.env.PLAYWRIGHT_PRODUCTION === "1") expect.soft(draft.keyToFrame.p95).toBeLessThan(50)
    const updates = await stream.evaluate((stop) => stop())
    expect(updates).toBeGreaterThan(30)
    await expect(page.getByText("perf-" + (updates - 1)).first()).toBeAttached()
    // Same compositor and window, without the application's editor or active deltas.
    await page.evaluate(() => {
      const input = document.createElement("textarea")
      input.style.cssText = "position:fixed;inset:20px;z-index:9999;width:400px;height:180px"
      input.value = "检查任务执行中的输入延迟。".repeat(150)
      document.body.append(input)
      input.focus()
    })
    await measure("native-textarea-idle", () => page.keyboard.type("typingLatency".repeat(8), { delay: 20 }))
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})

test("Electron streaming scroll soak with a concurrent code task", async ({ baseURL }, info) => {
  const seconds = Number(process.env.NOVAWAY_ELECTRON_SOAK_SECONDS ?? 0)
  test.skip(!seconds, "Set NOVAWAY_ELECTRON_SOAK_SECONDS for a sustained run")
  test.setTimeout(120_000 + seconds * 1000)
  const app = await launchRenderer(info.outputPath("renderer-soak.cjs"), 2)
  const errors: string[] = []
  try {
    await expect.poll(() => app.windows().length).toBe(2)
    const history = Array.from({ length: 6 }, (_, i) =>
      Array.from({ length: turnCount - 1 }, (_, j) => fixtureTurn(j, "old" + i, (6 - i) * turnCount)).flat(),
    )
      .flat()
      .concat(messages)
    const windows = await Promise.all(
      app.windows().map(async (page, index) => {
        page.on("pageerror", (error) => errors.push(error.message))
        await openFixture(page, true, undefined, history, undefined, false, undefined, {
          origin: baseURL,
          extraTasks: 500,
        })
        await expect(page.getByText("An answer in progress", { exact: true })).toBeVisible({ timeout: 40_000 })
        const cdp = await page.context().newCDPSession(page)
        await cdp.send("Performance.enable")
        const counters = async () =>
          Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]))
        const sample = async () => {
          await cdp.send("HeapProfiler.collectGarbage")
          const heap = await cdp.send("Runtime.getHeapUsage")
          return {
            heapMiB: Math.round(heap.usedSize / 1048576),
            nodes: await page.locator("*").count(),
            rows: await page.locator("[data-timeline-row]").count(),
            recovery: await page.locator('[data-slot="timeline-recovery-window"]').count(),
          }
        }
        const stream = await page.evaluateHandle(
          ({ index, sessionID, lastAssistant, textPart, seedLines, closeCode, codeEnabled }) => {
            const source = window.interactionFixture!
            const ids = { sessionID, messageID: lastAssistant }
            const seed = Array.from({ length: seedLines }, (_, i) => "const seed" + i + " = " + i + ";\n").join("")
            let n = 0
            const timer = setInterval(() => {
              if (n % 100 === 0) {
                const text = index ? "Code task\n\n```js\n" + seed : "Reading task\n\n"
                source.push({
                  type: "message.part.updated",
                  properties: { part: { ...ids, id: textPart, type: "text", text } },
                })
              }
              const delta =
                index && codeEnabled && (!closeCode || n % 100 < 5)
                  ? "const value" + n + " = " + n + ";\n"
                  : (index && n % 100 === 5 ? "```\n\nSummary" : "") + " update-" + n
              source.push({
                type: "message.part.delta",
                properties: { ...ids, partID: textPart, field: "text", delta },
              })
              window.dispatchEvent(new Event("fixture-delta"))
              n++
            }, 100)
            return () => {
              clearInterval(timer)
              return n
            }
          },
          {
            index,
            sessionID,
            lastAssistant,
            textPart,
            seedLines: Number(process.env.NOVAWAY_SOAK_CODE_LINES ?? 0),
            closeCode: process.env.NOVAWAY_SOAK_CLOSE_CODE === "1",
            codeEnabled: process.env.NOVAWAY_SOAK_CODE !== "0",
          },
        )
        const trace = async (enabled: boolean) => {
          if (enabled) {
            await cdp.send("Tracing.start", {
              transferMode: "ReturnAsStream",
              categories: "devtools.timeline,v8,blink,disabled-by-default-v8.cpu_profiler",
            })
            return
          }
          const complete = new Promise<string>((resolve) => {
            cdp.once("Tracing.tracingComplete", async ({ stream }) => {
              let output = ""
              while (true) {
                const chunk = await cdp.send("IO.read", { handle: stream })
                output += chunk.data
                if (chunk.eof) break
              }
              await cdp.send("IO.close", { handle: stream })
              resolve(output)
            })
          })
          await cdp.send("Tracing.end")
          return complete
        }
        return { page, sample, stream, counters, cdp, trace }
      }),
    )
    const page = windows[0].page
    const viewport = page.locator('[data-component="message-timeline"] .scroll-view__viewport')
    const codeEnabled = process.env.NOVAWAY_SOAK_CODE !== "0"
    if (codeEnabled) {
      await expect(windows[1].page.locator("pre").filter({ hasText: "const value" }).first()).toBeAttached({
        timeout: 30000,
      })
    }
    await viewport.hover()
    await page.mouse.wheel(0, -1000)
    const gap = () => viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
    await expect.poll(gap).toBeGreaterThan(300)
    const samples = () => Promise.all(windows.map((w) => w.sample()))
    const baseline = await samples()
    const before = await Promise.all(windows.map((w) => w.counters()))
    if (process.env.NOVAWAY_SOAK_TRACE === "1") await windows[0]!.trace(true)
    const probes = await Promise.all(
      windows.map((w) =>
        w.page.evaluateHandle((targetFps) => {
          const gaps: number[] = []
          const wall: number[] = []
          const stalls: { at: number; ms: number; heapMiB?: number; kind: string }[] = []
          const events = new AbortController()
          let lastScroll = -Infinity
          let lastDelta = -Infinity
          let deltaCount = 0
          window.addEventListener("fixture-delta", () => {
            lastDelta = performance.now()
            deltaCount++
          }, { signal: events.signal })
          const tasks: PerformanceEntry[] = []
          const viewport = document.querySelector('[data-component="message-timeline"] .scroll-view__viewport')
          const memory = performance as Performance & { memory?: { usedJSHeapSize: number } }
          viewport?.addEventListener("scroll", () => { lastScroll = performance.now() }, { passive: true, signal: events.signal })
          const observer = new PerformanceObserver((list) => tasks.push(...list.getEntries()))
          observer.observe({ type: "longtask" })
          let previous = 0
          let previousCall = 0
          const tick = (now: number) => {
            const called = performance.now()
            const ms = now - previous
            if (previous) {
              gaps.push(ms)
              wall.push(called - previousCall)
            }
            // A delta arrives every 100 ms. A 120 ms lookback would label
            // almost every stall as streaming, including scroll-only frames.
            if (previous && ms > 40) {
              const activity = [lastScroll >= previous && "scroll", lastDelta >= previous && "delta"]
              stalls.push({
                at: Math.round(performance.timeOrigin + previous),
                ms: Math.round(ms),
                heapMiB: memory.memory && Math.round(memory.memory.usedJSHeapSize / 1048576),
                kind: activity.filter(Boolean).join("+") || "idle",
              })
            }
            previous = now
            previousCall = called
            frame = requestAnimationFrame(tick)
          }
          let frame = requestAnimationFrame(tick)
          return () => {
            cancelAnimationFrame(frame)
            events.abort()
            tasks.push(...observer.takeRecords())
            observer.disconnect()
            gaps.sort((a, b) => a - b)
            wall.sort((a, b) => a - b)
            const longest = tasks.sort((a, b) => b.duration - a.duration)[0]
            return {
              frames: gaps.length,
              fps: (1000 * gaps.length) / gaps.reduce((sum, ms) => sum + ms, 0),
              median: gaps[Math.floor(gaps.length / 2)],
              stalls: stalls.sort((a, b) => b.ms - a.ms).slice(0, 20),
              overBudget: gaps.filter((n) => n > 1500 / targetFps).length,
              p95: gaps[Math.floor(gaps.length * 0.95)],
              p99: gaps[Math.floor(gaps.length * 0.99)],
              wallP95: wall[Math.floor(wall.length * 0.95)],
              wallMax: wall.at(-1),
              max: gaps.at(-1),
              over50: gaps.filter((n) => n > 50).length,
              over34: gaps.filter((n) => n > 34).length,
              deltaCount,
              longTasks: tasks.length,
              longestTask: longest?.duration ?? 0,
              longestTaskAt: longest && Math.round(performance.timeOrigin + longest.startTime),
            }
          }
        }, electronFps),
      ),
    )
    const start = Date.now()
    const scrollEnabled = process.env.NOVAWAY_SOAK_SCROLL !== "0"
    let moves = 0
    let peak = await gap()
    let returned = 0
    let turnGap = peak
    while (Date.now() - start < seconds * 1000) {
      if (scrollEnabled) {
        await page.mouse.wheel(0, moves % 80 < 40 ? -72 : 72)
        moves++
        if (moves % 80 === 40) {
          turnGap = await gap()
          peak = Math.max(peak, turnGap)
        }
        if (moves % 80 === 0 && turnGap - (await gap()) > 1000) returned++
      }
      else await page.waitForTimeout(100)
    }
    const metrics = await Promise.all(probes.map((probe) => probe.evaluate((stop) => stop())))
    const traces =
      process.env.NOVAWAY_SOAK_TRACE === "1" ? [await windows[0]!.trace(false)] : []
    const after = await Promise.all(windows.map((w) => w.counters()))
    const durations = ["TaskDuration", "ScriptDuration", "LayoutDuration", "RecalcStyleDuration"]
    console.info(
      "renderer-ms",
      after.map((sample, i) =>
        Object.fromEntries(durations.map((name) => [name, Math.round(1000 * (sample[name] - before[i][name]))])),
      ),
    )
    for (const [index, raw] of traces.entries()) {
      if (!raw) continue
      const events = (JSON.parse(raw) as { traceEvents?: { name: string; dur?: number; ph: string; args?: { data?: { url?: string; functionName?: string } } }[] }).traceEvents ?? []
      const totals = new Map<string, number>()
      const byFunction = new Map<string, number>()
      for (const event of events) {
        if (event.ph !== "X" || !event.dur) continue
        const name = event.args?.data?.functionName ?? event.name
        if (event.name === "FunctionCall") {
          const data = event.args?.data as
            | { functionName?: string; url?: string; lineNumber?: number; columnNumber?: number }
            | undefined
          const key = `${data?.functionName ?? "(anonymous)"} ${data?.url ?? ""}:${data?.lineNumber}:${data?.columnNumber}`
          byFunction.set(key, (byFunction.get(key) ?? 0) + event.dur / 1000)
        }
        if (!/FunctionCall|EvaluateScript|V8.Execute|UpdateLayoutTree|Layout|RecalculateStyles|GC|v8/i.test(name)) continue
        totals.set(name, (totals.get(name) ?? 0) + event.dur / 1000)
      }
      console.info("electron-trace", index, JSON.stringify([...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)))
      console.info(
        "electron-trace-functions",
        index,
        JSON.stringify([...byFunction.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)),
      )
    }
    const updates = await Promise.all(windows.map((w) => w.stream.evaluate((stop) => stop())))
    await expect(page.getByText("update-" + (updates[0] - 1)).first()).toBeAttached()
    const last = updates[1] - 1
    const summary = process.env.NOVAWAY_SOAK_CLOSE_CODE === "1" && last % 100 >= 5
    if (codeEnabled) {
      const marker = summary ? "update-" + last : "const value" + last + " ="
      await expect(windows[1].page.locator(summary ? "p" : "pre").filter({ hasText: marker }).first()).toBeAttached()
    }
    const end = await samples()
    console.info("electron-soak", JSON.stringify({ seconds, moves, peak, returned, updates, baseline, end, metrics, errors }))
    expect(errors).toEqual([])
    for (const sample of [...baseline, ...end]) expect(sample.recovery).toBe(0)
    if (scrollEnabled) {
      expect(returned).toBeGreaterThan(0)
      expect(peak).toBeGreaterThan(2000)
    }
    for (const metric of metrics) {
      expect(metric.frames).toBeGreaterThan(seconds)
      expect(metric.p95).toBeLessThan(50)
    }
    await Promise.all(windows.map((w) => w.cdp.detach()))
    end.forEach((value, index) => expect(value.heapMiB - baseline[index].heapMiB).toBeLessThan(24))
  } finally {
    await app.close()
  }
})

test("large sidebar stays bounded during multi-window scrolling and preview switching", async ({ browser }) => {
  const seconds = Number(process.env.NOVAWAY_SOAK_SECONDS ?? 0)
  test.skip(browser.browserType().name() !== "chromium", "Samples JavaScript heap with CDP")
  test.setTimeout(120_000 + seconds * 1000)
  const errors: string[] = []
  const windows = await Promise.all(
    Array.from({ length: seconds ? 3 : 1 }, async (_, index) => {
      const page = await browser.newPage({
        viewport: { width: index === 1 ? 1280 : 1440, height: 800 },
        colorScheme: index ? "dark" : "light",
        reducedMotion: index ? "reduce" : "no-preference",
      })
      page.on("pageerror", (error) => errors.push(error.message))
      const cdp = await page.context().newCDPSession(page)
      await openFixture(
        page,
        true,
        undefined,
        messages,
        {
          "notes.txt": async () => "Meeting notes",
          "summary.txt": async () => "Summary",
        },
        false,
        undefined,
        { extraTasks: seconds ? 5000 : 500 },
      )
      const scroll = page.locator('[data-slot="sidebar-task-scroll"]').first()
      await expect(scroll.locator('[data-slot="task-block"]').first()).toBeAttached()
      // Every tenth fixture session is a root. The fixture retains at most 250 roots
      // in the session list, so this checks the bounded virtualized shape directly.
      const roots = Math.min(1 + (seconds ? 500 : 50), 250)
      await expect(scroll.locator('[data-slot="task-block"]')).toHaveCount(Math.ceil(roots / 12))
      const panel = page.locator("#side-pane")
      await panel.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
      const step = async (i: number) => {
        const bottom = i % 2 === 1
        await scroll.evaluate((el, end) => {
          el.scrollTop = end ? el.scrollHeight : 0
        }, bottom)
        await expect(
          scroll
            .locator('[data-slot="task-block"]')
            [bottom ? "last" : "first"]()
            .locator('[data-component="task-row"]')
            .first(),
        ).toBeAttached()
        await panel.getByRole("treeitem", { name: bottom ? "summary.txt" : "notes.txt", exact: true }).click()
        await expect(panel.locator(".cm-content:visible").first()).toContainText(bottom ? "Summary" : "Meeting notes")
        expect(await scroll.locator('[data-component="task-row"]').count()).toBeLessThan(90)
      }
      await step(0)
      await step(1)
      await expect
        .poll(() =>
          page
            .locator('[data-component="chat-pane-layout"]')
            .first()
            .evaluate((el) => el.clientWidth),
        )
        .toBeGreaterThanOrEqual(438)
      const sample = async () => {
        await cdp.send("HeapProfiler.collectGarbage")
        return {
          heapMiB: Math.round((await cdp.send("Runtime.getHeapUsage")).usedSize / 1048576),
          nodes: await page.locator("*").count(),
          blocks: await scroll.locator('[data-slot="task-block"]').count(),
        }
      }
      return { page, step, sample }
    }),
  )
  try {
    const samples = () => Promise.all(windows.map((win) => win.sample()))
    const baseline = await samples()
    const start = Date.now()
    let cycles = 0
    do {
      await Promise.all(windows.map((win) => win.step(cycles)))
      cycles++
      if (cycles % 50 === 0) console.info("soak", cycles, await samples())
    } while (cycles < 4 || Date.now() - start < seconds * 1000)
    const end = await samples()
    console.info("sidebar soak", { cycles, baseline, end })
    expect(errors).toEqual([])
    end.forEach((value, index) => {
      expect(value.heapMiB - baseline[index].heapMiB).toBeLessThan(24)
      expect(value.nodes - baseline[index].nodes).toBeLessThan(500)
    })
  } finally {
    await Promise.all(windows.map((win) => win.page.close()))
  }
})

test("long HTML code scrolls inside the conversation column without widening the surrounding Markdown", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const prose = `After the code: ${"the explanation should wrap inside the conversation column. ".repeat(8)}`
  const text = [
    "Before the code",
    "",
    "```html",
    `<div style="${"padding: 1px; ".repeat(140)}">Prototype</div>`,
    "```",
    "",
    prose,
    "",
    "| Check | Result |",
    "| --- | --- |",
    "| Layout | Pass |",
  ].join("\n")
  const history = messages.slice(-2).map((message) => ({
    ...message,
    parts: message.parts.map((part) => (part.id === textPart ? { ...part, text } : part)),
  }))
  await openFixture(page, true, undefined, history)
  const markdown = page.locator('[data-component="markdown"]').filter({ hasText: "Before the code" })
  const code = markdown.locator("pre")
  await expect(code).toContainText("Prototype", { timeout: 40_000 })
  await expect(markdown.locator("table")).toContainText("Layout")

  for (const width of [1440, 800]) {
    await page.setViewportSize({ width, height: 900 })
    await expect
      .poll(() =>
        markdown.evaluate((root) => {
          const column = root.closest('[data-slot="session-turn-message-container"]')!
          const right = column.getBoundingClientRect().right - parseFloat(getComputedStyle(column).paddingRight)
          const content = [root, ...root.querySelectorAll("pre, p, table")]
          return Math.max(...content.map((node) => node.getBoundingClientRect().right - right))
        }),
      )
      .toBeLessThanOrEqual(1)
    expect(
      await code.evaluate((pre) => {
        pre.scrollLeft = pre.scrollWidth
        return pre.scrollLeft
      }),
    ).toBeGreaterThan(0)
  }
})

const taskRow = '[data-component="task-row"]'

test("desktop sidebar follows the pointer without a width transition during resizing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openFixture(page)
  const pane = page.locator("#side-pane")
  await pane.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  await expect.poll(() => pane.evaluate((el) => el.clientWidth)).toBeGreaterThan(600)
  const nav = page.locator('[data-component="sidebar-nav-desktop"]')
  const panel = nav.locator('[data-component="sidebar-panel-slot"]')
  await expect(panel.locator(taskRow).first()).toBeVisible()
  await expect(panel).toHaveCSS("transition-property", "width")
  const handle = page.locator('[data-component="resize-handle"]').first()
  const bounds = await handle.boundingBox()
  if (!bounds) throw new Error("Sidebar resize handle is not visible")
  const x = bounds.x + bounds.width / 2
  const y = bounds.y + bounds.height / 2
  const before = await panel.evaluate((el) => el.getBoundingClientRect().width)
  await handle.evaluate((el) => {
    el.addEventListener("gotpointercapture", () => el.setAttribute("data-captured", "true"))
    el.addEventListener("lostpointercapture", () => el.removeAttribute("data-captured"))
  })
  await page.mouse.move(x, y)
  await page.mouse.down()
  try {
    await page.mouse.move(x + 48, y)
    await expect(handle).toHaveAttribute("data-captured", "true")
    await expect(pane).toHaveCSS("transition-duration", "0s")
    await expect(panel).not.toHaveCSS("transition-property", "width")
    await expect(nav).not.toHaveCSS("transition-property", "width")
    await expect.poll(() => panel.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(before)
  } finally {
    await page.mouse.up()
  }
  await expect(panel).toHaveCSS("transition-property", "width")
  await expect(handle).not.toHaveAttribute("data-captured", "true")
  await expect(pane).not.toHaveCSS("transition-duration", "0s")
})

test("project metadata refresh keeps existing sidebar task rows mounted", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openFixture(page)
  const nav = page.locator('[data-component="sidebar-nav-desktop"]')
  const row = nav.locator(`${taskRow}[data-level="1"]`).filter({ hasText: rootTask.title })
  await expect(row).toBeVisible()
  await row.evaluate((el) => el.setAttribute("data-test-mount-marker", "original"))
  await expect.poll(() => page.evaluate(() => !!window.interactionFixture)).toBe(true)
  const renamed = "Renamed performance workspace"
  await page.evaluate(
    (properties) => window.interactionFixture!.push({ type: "project.updated", properties }, "global"),
    { ...project, name: renamed },
  )
  await expect(nav.getByText(renamed, { exact: true })).toBeVisible()
  await expect(row).toHaveAttribute("data-test-mount-marker", "original")
})

test("only the visible sidebar mounts its tasks; drawer and desktop show only roots and share archive state", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const fixture = await openFixture(page)
  const desktop = page.locator('[data-component="sidebar-nav-desktop"]')
  const mobile = page.locator('[data-component="sidebar-nav-mobile"]')
  const child = page.locator(taskRow).filter({ hasText: "Child performance task" })
  const desktopProjectRows = desktop.locator('[data-component="task-tree"]').locator(taskRow)
  const mobileProjectRows = mobile.locator('[data-component="task-tree"]').locator(taskRow)
  await expect(desktopProjectRows).toBeVisible({ timeout: 40_000 })
  await expect(child).toHaveCount(0)
  await expect(mobile).toHaveCount(0)
  await expect.poll(fixture.archiveCalls, { timeout: 30_000 }).toBe(1)

  await expect(desktop.locator("button[data-row-action][aria-expanded]")).toHaveCount(0)
  await page.setViewportSize({ width: 1100, height: 800 })
  await expect(desktop).toHaveCount(0)
  await expect(mobileProjectRows).toHaveCount(0)

  const trigger = page.getByRole("button", { name: /Toggle menu|切换菜单/ }).first()
  await trigger.click()
  await expect(mobile).not.toHaveAttribute("inert", "")
  await expect(mobile).toBeFocused()
  await expect(mobile.locator(`${taskRow}[data-level="1"]`).first()).toBeVisible()
  await expect(child).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(trigger).toBeFocused()
  await expect(mobile).toHaveAttribute("inert", "")
  await expect(mobileProjectRows).toHaveCount(0)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(desktopProjectRows).toBeVisible()
  await expect(child).toHaveCount(0)
  await expect(mobile).toHaveCount(0)
  expect(fixture.archiveCalls()).toBe(1)

  await desktop.getByRole("button", { name: /^(View|视图)$/ }).click()
  await page.getByRole("menuitem", { name: /Group by|分组方式/ }).hover()
  await page.getByRole("menuitemradio", { name: /By date|按日期/ }).click()
  await page.keyboard.press("Escape")
  if (await page.getByRole("menuitem", { name: /Group by|分组方式/ }).isVisible()) await page.keyboard.press("Escape")
  const today = desktop.getByRole("button", { name: /^(Today|今天)$/ })
  await expect(today).toHaveAttribute("aria-expanded", "true")
  await expect(today).toHaveText(/(Today|今天)\s*1/)
  await expect(desktopProjectRows).toHaveCount(1)
  await expect(child).toHaveCount(0)
  await today.click()
  await expect(desktopProjectRows).toHaveCount(0)
  await today.click()
  await expect(desktopProjectRows).toBeVisible()
  await expect(child).toHaveCount(0)
})

async function streamText(page: Page, marker: string) {
  await expect.poll(() => page.evaluate(() => !!window.interactionFixture)).toBe(true)
  await page.evaluate(
    ({ lastAssistant, textPart, marker }) => {
      const delta = Array.from({ length: 10 }, (_, n) => `\n\n${marker} paragraph ${n}.`).join("")
      window.interactionFixture!.push({
        type: "message.part.delta",
        properties: { messageID: lastAssistant, partID: textPart, field: "text", delta },
      })
    },
    { lastAssistant, textPart, marker },
  )
}

test("wheel scrolling during streaming defers viewport recovery scans until idle", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openFixture(page, true)
  const viewport = page.locator('[data-component="message-timeline"] .scroll-view__viewport')
  await expect(page.getByText("An answer in progress", { exact: true })).toBeVisible({ timeout: 40_000 })
  await streamText(page, "Wheel start")
  await expect(page.getByText("Wheel start paragraph 9.", { exact: true })).toBeInViewport()
  const gap = () => viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
  await viewport.hover()
  await page.mouse.wheel(0, -640)
  await expect.poll(gap).toBeGreaterThan(250)
  await viewport.evaluate((el) => {
    const query = el.querySelectorAll.bind(el)
    el.dataset.scans = "0"
    Object.defineProperty(el, "querySelectorAll", {
      configurable: true,
      value(selector: string) {
        if (selector.startsWith("[data-timeline-row]:not(")) el.dataset.scans = String(Number(el.dataset.scans) + 1)
        return query(selector)
      },
    })
  })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Performance.enable")
  const metrics = async () =>
    Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]))
  const before = await metrics()
  const frames = await viewport.evaluateHandle((el) => {
    let mounts = 0
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && (node.hasAttribute("data-timeline-row") || node.querySelector("[data-timeline-row]"))) mounts++
        }
      }
    })
    observer.observe(el, { childList: true, subtree: true })
    const gaps: number[] = []
    let previous = 0
    const sample = (now: number) => {
      if (previous) gaps.push(now - previous)
      previous = now
      frame = requestAnimationFrame(sample)
    }
    let frame = requestAnimationFrame(sample)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      return { gaps: gaps.sort((a, b) => a - b), mounts }
    }
  })
  for (let i = 0; i < 32; i++) {
    await page.mouse.wheel(0, i % 16 < 8 ? -44 : 44)
    if (i % 4 === 0) {
      await viewport.evaluate(() => window.dispatchEvent(new Event("novaway:overlay-closed")))
      await streamText(page, "Wheel update")
    }
  }
  const { gaps, mounts } = await frames.evaluate((stop) => stop())
  await frames.dispose()
  const after = await metrics()
  await cdp.detach()
  const renderedDuringScroll = await viewport.getByText("Wheel update paragraph 9.", { exact: true }).count()
  console.info("streaming-wheel", {
    mounts,
    layoutMs: Math.round(1000 * (after.LayoutDuration - before.LayoutDuration)),
    styleMs: Math.round(1000 * (after.RecalcStyleDuration - before.RecalcStyleDuration)),
    renderedDuringScroll,
    frames: gaps.length,
    p95FrameMs: gaps[Math.floor(gaps.length * 0.95)],
    over50ms: gaps.filter((gap) => gap > 50).length,
  })
  expect(await viewport.getAttribute("data-scans")).toBe("0")
  await expect(page.getByText("Wheel update paragraph 9.", { exact: true })).toHaveCount(8)
  await expect.poll(() => viewport.getAttribute("data-scans").then(Number)).toBeGreaterThan(0)
  await viewport.evaluate((el) => Reflect.deleteProperty(el, "querySelectorAll"))
  expect(await gap()).toBeGreaterThan(150)
})

test("streaming follows new content, quiet tool work stays idle, and scrolling up pauses follow", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openFixture(page, true)
  const viewport = page.locator('[data-component="message-timeline"] .scroll-view__viewport')
  const bottomGap = () => viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
  await expect(page.getByText("An answer in progress", { exact: true })).toBeVisible({ timeout: 40_000 })
  await expect.poll(bottomGap).toBeLessThanOrEqual(4)
  await streamText(page, "First streamed block")
  await expect(page.getByText("First streamed block paragraph 9.", { exact: true })).toBeInViewport()
  await expect.poll(bottomGap).toBeLessThanOrEqual(4)

  await expect(page.locator(`[data-component="task-tree"] ${taskRow} [data-task-status="running"]`)).toHaveCount(1)
  const idle = await viewport.evaluate(async (el) => {
    const sample = (frames: number) =>
      new Promise<number[]>((resolve) => {
        const gaps: number[] = []
        let previous = performance.now()
        const tick = (now: number) => {
          gaps.push(now - previous)
          previous = now
          if (gaps.length === frames) resolve(gaps)
          else requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
    // Allow initial virtual measurements and panel recovery timers to settle.
    await new Promise((resolve) => setTimeout(resolve, 1200))
    const getHeight = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight")!.get!
    let reads = 0
    Object.defineProperty(el, "scrollHeight", {
      configurable: true,
      get() {
        reads++
        return getHeight.call(el)
      },
    })
    try {
      const gaps = (await sample(45)).sort((a, b) => a - b)
      return { reads, frames: gaps.length, p95FrameMs: gaps[Math.floor(gaps.length * 0.95)] }
    } finally {
      Reflect.deleteProperty(el, "scrollHeight")
    }
  })
  console.info("quiet-chat", idle)
  expect(idle.reads).toBeLessThan(10)

  await viewport.focus()
  await viewport.press("PageUp")
  await expect.poll(bottomGap).toBeGreaterThan(250)
  const readingTop = await viewport.evaluate(
    (el) =>
      new Promise<number>((resolve) => {
        let top = el.scrollTop
        let stable = 0
        const tick = () => {
          stable = top === el.scrollTop ? stable + 1 : 0
          top = el.scrollTop
          if (stable >= 3) resolve(top)
          else requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
  )
  const editor = page.locator('[data-component="prompt-input"]')
  await editor.focus()
  const draft = "Keep this unsent draft while the answer streams"
  await Promise.all([editor.pressSequentially(draft, { delay: 8 }), streamText(page, "Second streamed block")])
  await expect(editor).toHaveText(draft)
  await expect(editor).toBeFocused()
  // The active turn remains mounted while reading earlier turns; an SSE update must not jump to it.
  await expect(page.getByText("Second streamed block paragraph 9.", { exact: true })).toBeAttached()
  await expect.poll(bottomGap).toBeGreaterThan(350)
  expect(Math.abs((await viewport.evaluate((el) => el.scrollTop)) - readingTop)).toBeLessThan(80)

  const pane = page.locator('[data-component="side-pane-frame"]')
  const open = page.locator('[data-action="toggle-right-panel"]')
  if ((await pane.getAttribute("data-open")) === "true") await open.click()
  await open.click()
  await expect(pane).toHaveAttribute("data-open", "true")
  const visibleHistory = () =>
    viewport.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return Array.from(el.querySelectorAll('[data-timeline-row="UserMessage"]')).some((row) => {
        const bounds = row.getBoundingClientRect()
        return bounds.top < rect.bottom && bounds.bottom > rect.top
      })
    })
  await expect.poll(visibleHistory).toBe(true)
  await expect.poll(bottomGap).toBeGreaterThan(150)
  await open.click()
  await expect(pane).toHaveAttribute("data-open", "false")
  await expect.poll(visibleHistory).toBe(true)
  await expect.poll(bottomGap).toBeGreaterThan(150)
})

test("opening a file preview keeps chat readable without another scroll", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  const pendingFile = Promise.withResolvers<string>()
  const fileRequested = Promise.withResolvers<void>()
  await openFixture(page, true, undefined, messages, {
    "first.json": async () => '{"first": true}',
    "second.json": () => {
      fileRequested.resolve()
      return pendingFile.promise
    },
  })
  const viewport = page.locator('[data-component="message-timeline"] .scroll-view__viewport')
  const latestReply = viewport.getByText("An answer in progress", { exact: true })
  await expect(latestReply).toBeInViewport({ timeout: 40_000 })
  const pane = page.locator('[data-component="side-pane-frame"]')
  await expect(pane).toHaveAttribute("data-open", "true")
  await pane.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  const tree = pane.locator('[data-component="side-pane-file-tree"]')
  await tree.getByRole("treeitem", { name: "first.json", exact: true }).click()
  await expect(pane.locator('[data-component="file-preview-header"]')).toContainText("first.json")
  const bottomGap = () => viewport.evaluate((root) => root.scrollHeight - root.clientHeight - root.scrollTop)
  await expect(latestReply).toBeInViewport()
  await expect.poll(bottomGap).toBeLessThanOrEqual(7)

  try {
    await tree.getByRole("treeitem", { name: "second.json", exact: true }).click()
    await fileRequested.promise
    await expect(latestReply).toBeInViewport()
    // Keep this read pending beyond the panel's one-shot resize recovery checks.
    await page.waitForTimeout(1200)

    // Simulate the layout clamp arriving without a native scroll notification. The virtual list
    // is still rendering the old, offscreen range; file completion must recover without a wheel.
    const clamped = await viewport.evaluate(
      (root) =>
        new Promise<boolean>((resolve) => {
          root.addEventListener(
            "scroll",
            (event) => {
              event.stopImmediatePropagation()
              const bounds = root.getBoundingClientRect()
              const mounted = root.querySelector('[data-timeline-row="AssistantPart"]')
              resolve(root.scrollTop === 0 && !!mounted && mounted.getBoundingClientRect().top >= bounds.bottom)
            },
            { capture: true, once: true },
          )
          root.scrollTop = 0
        }),
    )
    expect(clamped).toBe(true)
    pendingFile.resolve('{"second": true}')
    await expect(pane.locator('[data-component="file-preview-header"]')).toContainText("second.json")
    await expect(latestReply).toBeInViewport()
    await expect.poll(bottomGap).toBeLessThanOrEqual(7)
  } finally {
    pendingFile.resolve('{"second": true}')
  }
})

test("reconnect verifies only task status and does not overwrite newer status events", async ({ page }) => {
  await openFixture(page, true)
  await expect(page.getByText("An answer in progress", { exact: true })).toBeInViewport({ timeout: 40_000 })
  await expect.poll(() => page.evaluate(() => window.interactionFixture?.attempt)).toBe(1)
  const statusRequested = Promise.withResolvers<void>()
  const finishStatus = Promise.withResolvers<void>()
  await page.route(`${mock}/session/status**`, async (route) => {
    statusRequested.resolve()
    await finishStatus.promise
    await route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json: { [sessionID]: { type: "busy" } },
    })
  })
  const requests: string[] = []
  page.on("request", (request) => {
    if (request.url().startsWith(mock) && request.method() === "POST") requests.push(request.url())
  })
  const pushStatus = (type: "busy" | "idle") =>
    page.evaluate(
      ({ sessionID, type }) => {
        window.interactionFixture!.push({ type: "session.status", properties: { sessionID, status: { type } } })
      },
      { sessionID, type },
    )
  const banner = page.locator('[data-slot="session-connection-status"]')
  try {
    await pushStatus("busy")
    await page.evaluate(() => window.interactionFixture!.close())
    await expect(banner).toHaveText(/Reconnecting|正在重连/)
    await expect.poll(() => page.evaluate(() => window.interactionFixture?.attempt)).toBeGreaterThan(1)
    await pushStatus("busy")
    await statusRequested.promise
    await expect(banner).toHaveText(/Checking task status|正在核对任务状态/)
    await pushStatus("idle")
    const stop = page.getByRole("button", { name: /^(Stop|停止|停止任务)$/ })
    await expect(stop).toHaveCount(0)
    finishStatus.resolve()
    await expect(banner).toHaveCount(0)
    await expect(stop).toHaveCount(0)
    expect(requests).toEqual([])
  } finally {
    finishStatus.resolve()
  }
})

test("reconnect restores persisted missed output only when the current task is idle", async ({ page }) => {
  await openFixture(page, true)
  await expect(page.getByText("An answer in progress", { exact: true })).toBeInViewport({ timeout: 40_000 })
  const pushStatus = (type: "busy" | "idle") =>
    page.evaluate(
      ({ sessionID, type }) => {
        window.interactionFixture!.push({ type: "session.status", properties: { sessionID, status: { type } } })
      },
      { sessionID, type },
    )
  const response = Promise.withResolvers<void>()
  const requested = Promise.withResolvers<void>()
  let reads = 0
  await page.route(`${mock}/session/${sessionID}/message**`, async (route) => {
    reads++
    requested.resolve()
    await response.promise
    await route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json: messages.map((message) =>
        message.info.id !== lastAssistant
          ? message
          : {
              ...message,
              info: { ...message.info, time: { ...message.info.time, completed: Date.now() } },
              parts: message.parts.map((part) =>
                part.id !== textPart ? part : { ...part, text: "Recovered offline reply." },
              ),
            },
      ),
    })
  })
  const banner = page.locator('[data-slot="session-connection-status"]')
  try {
    await pushStatus("busy")
    await page.evaluate(() => window.interactionFixture!.close())
    await expect(banner).toHaveText(/Reconnecting|正在重连/)
    await expect.poll(() => page.evaluate(() => window.interactionFixture?.attempt)).toBeGreaterThan(1)
    await pushStatus("busy")
    await expect(banner).toHaveCount(0)
    expect(reads).toBe(0)

    await pushStatus("idle")
    await requested.promise
    await expect(banner).toHaveText(/Checking for missed output|正在补齐断线期间的输出/)
    response.resolve()
    await expect(page.getByText("Recovered offline reply.", { exact: true })).toBeVisible()
    await expect(banner).toHaveCount(0)
  } finally {
    response.resolve()
  }
})

test("stop stays pending until the task reports idle, even after HTTP acknowledgement", async ({ page }) => {
  await openFixture(page, true)
  const stop = page.getByRole("button", { name: /^(Stop|停止)$/ })
  await expect(stop).toBeEnabled({ timeout: 40_000 })
  const request = Promise.withResolvers<void>()
  const acknowledge = Promise.withResolvers<void>()
  let aborts = 0
  await page.route(`${mock}/session/${sessionID}/abort**`, async (route) => {
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": route.request().headers()["access-control-request-headers"] ?? "*",
    }
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers })
    aborts++
    request.resolve()
    await acknowledge.promise
    await route.fulfill({ headers, json: true })
  })
  try {
    await stop.click()
    await request.promise
    await expect(page.getByRole("button", { name: /Sending stop request|正在发送停止请求/ })).toBeDisabled()
    acknowledge.resolve()
    await expect(page.getByRole("button", { name: /Waiting for the task to stop|正在等待任务停止/ })).toBeDisabled()
    await page.evaluate((sessionID) => {
      window.interactionFixture!.push({ type: "session.status", properties: { sessionID, status: { type: "idle" } } })
    }, sessionID)
    await expect(page.getByRole("button", { name: /Waiting for the task to stop|正在等待任务停止/ })).toHaveCount(0)
    await expect(stop).toHaveCount(0)
    expect(aborts).toBe(1)
  } finally {
    acknowledge.resolve()
  }
})

test("rich streamed code keeps stable blocks while the tail updates", async ({ page }) => {
  await page.addInitScript(() => {
    const queryAll = Element.prototype.querySelectorAll
    Element.prototype.querySelectorAll = function (selectors: string) {
      const matches = queryAll.call(this, selectors)
      if (selectors === "pre" && !this.isConnected && this.tagName === "DIV") {
        const stable = Array.from(matches).filter((node) => node.textContent?.includes("StableBlock")).length
        const data = document.documentElement.dataset
        data.richStableDecorations = String(Number(data.richStableDecorations ?? 0) + stable)
      }
      return matches
    }
  })
  const stableCount = 12
  const prefix = Array.from({ length: stableCount }, (_, index) =>
    ["```js", `const StableBlock${index} = ${index}`, "```", ""].join("\n"),
  ).join("\n")
  const original =
    "A long completed Markdown paragraph. ".repeat(1850) +
    "\n\n```js\nconst LiveStart = 1\n" +
    "// streaming line\n".repeat(60)
  const history = messages.map((message) =>
    message.info.id !== lastAssistant
      ? message
      : {
          ...message,
          parts: message.parts.map((part) =>
            part.id !== textPart ? part : { ...part, text: `${prefix}\n${original}` },
          ),
        },
  )
  await openFixture(page, true, undefined, history)
  const viewport = page.locator('[data-component="message-timeline"] .scroll-view__viewport')
  await expect(viewport.locator("pre").filter({ hasText: "StableBlock" })).toHaveCount(stableCount, { timeout: 40_000 })
  await expect(viewport.locator("pre").filter({ hasText: "LiveStart" })).toBeVisible()
  const live = viewport.locator("pre").filter({ hasText: "LiveStart" })
  await expect(live.locator("code span")).toHaveCount(0)
  const stableBlock = await viewport.locator("pre").filter({ hasText: "StableBlock0" }).elementHandle()
  await page.evaluate(() => {
    document.documentElement.dataset.richStableDecorations = "0"
  })
  for (let index = 0; index < 6; index++) {
    const marker = `LiveSample${index}`
    await page.evaluate(
      ({ sessionID, lastAssistant, textPart, marker }) => {
        window.interactionFixture!.push({
          type: "message.part.delta",
          properties: {
            sessionID,
            messageID: lastAssistant,
            partID: textPart,
            field: "text",
            delta: `const ${marker} = 1\n`,
          },
        })
      },
      { sessionID, lastAssistant, textPart, marker },
    )
    await expect(viewport.locator("pre").filter({ hasText: marker })).toBeAttached()
  }
  const value = await page.locator("html").getAttribute("data-rich-stable-decorations")
  console.info("rich-markdown-stable-decorations", { updates: 6, stableBlocks: stableCount, processed: Number(value) })
  expect(Number(value)).toBe(0)
  expect(await stableBlock.evaluate((node) => node.isConnected)).toBe(true)
  await expect(viewport.locator("pre").filter({ hasText: "StableBlock" })).toHaveCount(stableCount)

  const appendSummary = (delta: string) =>
    page.evaluate(
      (properties) => window.interactionFixture!.push({ type: "message.part.delta", properties }),
      { sessionID, messageID: lastAssistant, partID: textPart, field: "text", delta },
    )
  await appendSummary("```\n\nSummary start")
  await expect(viewport.getByText("Summary start")).toBeAttached()
  await expect(live.locator("code span").first()).toBeAttached()
  await page.evaluate(() => {
    document.documentElement.dataset.richStableDecorations = "0"
  })
  await appendSummary(" with **details**")
  await expect(viewport.locator("strong").filter({ hasText: "details" })).toBeAttached()
  await appendSummary(" and more")
  await expect(viewport.getByText("Summary start with details and more")).toBeAttached()
  expect(await page.locator("html").getAttribute("data-rich-stable-decorations")).toBe("0")
  const assistant = history.find((message) => message.info.id === lastAssistant)!.info
  await page.evaluate(
    ({ sessionID, assistant, textPart }) => {
      window.interactionFixture!.push({
        type: "message.part.delta",
        properties: {
          sessionID,
          messageID: assistant.id,
          partID: textPart,
          field: "text",
          delta: '\n\n**Final rich reply**\n\n<span data-safety-probe onclick="void 0">Safe markup</span>',
        },
      })
      window.interactionFixture!.push({
        type: "message.updated",
        properties: { sessionID, info: { ...assistant, time: { ...assistant.time, completed: Date.now() } } },
      })
    },
    { sessionID, assistant, textPart },
  )
  await expect(viewport.locator("strong").filter({ hasText: "Final rich reply" })).toBeAttached()
  const probe = viewport.locator("[data-safety-probe]")
  await expect(probe).toHaveText("Safe markup")
  expect(await probe.getAttribute("onclick")).toBeNull()
  await expect(viewport.locator("pre").filter({ hasText: "LiveSample5" })).toHaveCount(1)
  await expect(live.locator("code span").first()).toBeAttached()
})

test("blank virtual viewport degrades to bounded, navigable history", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await openFixture(page, true)
  const viewport = page.locator('[data-component="message-timeline"] .scroll-view__viewport')
  const latest = viewport.getByText("An answer in progress", { exact: true })
  await expect(latest).toBeInViewport({ timeout: 40_000 })

  // The status snapshot arrives separately from the transcript. Compare the same live turn on both visits.
  await expect(page.getByRole("button", { name: /^(Stop|停止|停止任务)$/ }).first()).toBeVisible()
  const fault = await page.addStyleTag({
    content: "[data-timeline-row]:not([data-fallback-row] [data-timeline-row]) { visibility: hidden !important; }",
  })
  await page.setViewportSize({ width: 1500, height: 850 })
  const recovery = viewport.locator('[data-slot="timeline-recovery-window"]')
  await expect(recovery).toBeVisible()
  await fault.evaluate((style) => style.remove())
  const rows = recovery.locator("[data-fallback-row]")
  const keys = () => rows.evaluateAll((items) => items.map((item) => item.getAttribute("data-fallback-row")))
  const latestKeys = await keys()
  expect(latestKeys).toHaveLength(48)
  await expect(latest).toBeInViewport()

  await recovery.getByRole("button", { name: /Render earlier messages|显示更早/ }).click()
  await expect(recovery.getByRole("button", { name: /Show newer messages|显示较新的消息/ })).toBeVisible()
  const olderKeys = await keys()
  expect(olderKeys).toHaveLength(48)
  expect(olderKeys[0]).not.toBe(latestKeys[0])
  expect(olderKeys.some((key) => latestKeys.includes(key))).toBe(true)
  await recovery.getByRole("button", { name: /Jump to latest|跳转到最新/ }).click()
  await expect.poll(keys).toEqual(latestKeys)
  await expect(latest).toBeInViewport()
})

test("completing a turn does not rescan old artifacts or clone the composer DOM while typing", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => {
    const original = String.prototype.matchAll
    const clone = Range.prototype.cloneContents
    document.addEventListener("performance-probe-reset", () => {
      document.documentElement.dataset.historyPreviewScans = "0"
      document.documentElement.dataset.composerRangeClones = "0"
    })
    const increment = (key: string) => {
      const data = document.documentElement.dataset
      data[key] = String(Number(data[key] ?? 0) + 1)
    }
    String.prototype.matchAll = function (pattern) {
      if (String(this).startsWith("history-preview-probe-")) increment("historyPreviewScans")
      return original.call(this, pattern)
    }
    Range.prototype.cloneContents = function () {
      const node = this.startContainer
      const element = node instanceof Element ? node : node.parentElement
      if (element?.closest('[data-component="prompt-input"]')) increment("composerRangeClones")
      return clone.call(this)
    }
  })
  await openFixture(page, true)
  await expect(page.getByText("An answer in progress", { exact: true })).toBeVisible({ timeout: 40_000 })
  await expect(page.locator(`[data-component="task-tree"] ${taskRow} [data-task-status="running"]`)).toHaveCount(1)
  const initialScans = await page.locator("html").getAttribute("data-history-preview-scans")
  // Only running background jobs qualify for URL previews. Ordinary history must skip scanning.
  expect(Number(initialScans)).toBe(0)

  const editor = page.locator('[data-component="prompt-input"]')
  await editor.fill(Array.from({ length: 80 }, (_, i) => `Draft line ${i}`).join("\n"))
  await editor.press("Control+End")
  const completed = { ...messages.at(-1)!.info, time: { ...messages.at(-1)!.info.time, completed: now + 1000 } }
  await page.evaluate(
    ({ completed, sessionID }) => {
      document.dispatchEvent(new Event("performance-probe-reset"))
      window.interactionFixture!.push({ type: "message.updated", properties: { info: completed } })
      window.interactionFixture!.push({ type: "session.status", properties: { sessionID, status: { type: "idle" } } })
    },
    { completed, sessionID },
  )
  await page.keyboard.insertText(" — draft continues")
  await expect(editor).toContainText("Draft line 79 — draft continues")
  await expect(page.locator(`${taskRow} [data-task-status="running"]`)).toHaveCount(0)
  const counts = await page.locator("html").evaluate((el) => ({
    historicalScans: Number((el as HTMLElement).dataset.historyPreviewScans),
    composerClones: Number((el as HTMLElement).dataset.composerRangeClones),
  }))
  console.info("turn-completion-and-composer", counts)
  expect(counts).toEqual({ historicalScans: 0, composerClones: 0 })
})

test("artifact correction ignores late file verification and keeps the verification screenshot", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  let allowOld!: () => void
  const old = new Promise<void>((resolve) => {
    allowOld = resolve
  })
  const requested: string[] = []
  const older = ".proof-old/first.pdf"
  const newer = ".proof-new/final.pdf"
  const card = (path: string) => page.locator(`[data-preview-kind="file"][title="${directory}/${path}"]`)
  const image =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=="
  try {
    await openFixture(page, true, async (directoryPath) => {
      const path = directoryPath.endsWith("/") ? directoryPath.slice(0, -1) : directoryPath
      requested.push(path)
      if (path === ".proof-old") await old
      const file = path === ".proof-old" ? older : path === ".proof-new" ? newer : undefined
      return file
        ? [{ name: file.split("/").at(-1), path: file, absolute: `${directory}/${file}`, type: "file", ignored: false }]
        : []
    })
    await expect(page.getByText("An answer in progress", { exact: true })).toBeVisible({ timeout: 40_000 })
    // A status refresh after the idle event must reflect the completed turn as well.
    await page.route(`${mock}/session/status**`, (route) =>
      route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: {} }),
    )
    const completed = { ...messages.at(-1)!.info, time: { ...messages.at(-1)!.info.time, completed: now + 1000 } }
    await page.evaluate(
      ({ completed, older, sessionID, lastAssistant, textPart, image, now }) => {
        const push = window.interactionFixture!.push
        push({ type: "message.updated", properties: { info: completed } })
        push({ type: "session.status", properties: { sessionID, status: { type: "idle" } } })
        push({
          type: "message.part.updated",
          properties: {
            part: {
              id: textPart,
              messageID: lastAssistant,
              sessionID,
              type: "text",
              text: `Delivery ${older}`,
            },
          },
        })
        push({
          type: "message.part.updated",
          properties: {
            part: {
              id: "part_perf_31_d",
              callID: "call_perf_screenshot",
              messageID: lastAssistant,
              sessionID,
              type: "tool",
              tool: "browser_screenshot",
              state: {
                status: "completed",
                input: {},
                title: "Verification",
                output: "Screen captured",
                metadata: {},
                attachments: [{ type: "file", mime: "image/png", url: image, filename: "proof.png" }],
                time: { start: now, end: now + 100 },
              },
            },
          },
        })
      },
      { completed, older, sessionID, lastAssistant, textPart, image, now },
    )
    await expect.poll(() => requested.includes(".proof-old")).toBe(true)
    await expect(card(older)).toHaveCount(0)
    await expect(page.locator('[data-component="tool-evidence"] img')).toHaveAttribute("src", image)

    await page.evaluate(
      ({ newer, sessionID, lastAssistant, textPart }) => {
        window.interactionFixture!.push({
          type: "message.part.updated",
          properties: {
            part: {
              id: textPart,
              messageID: lastAssistant,
              sessionID,
              type: "text",
              text: `Corrected delivery ${newer}`,
            },
          },
        })
      },
      { newer, sessionID, lastAssistant, textPart },
    )
    await expect(card(newer)).toBeVisible()
    const oldResponse = page.waitForResponse((res) => new URL(res.url()).searchParams.get("path") === ".proof-old/")
    allowOld()
    await (await oldResponse).finished()
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    )
    await expect(card(newer)).toBeVisible()
    await expect(card(older)).toHaveCount(0)
    expect(requested.filter((path) => path === ".proof-new")).toHaveLength(1)
  } finally {
    allowOld()
  }
})

test("an SSE burst preserves the authoritative snapshot and its entire tail without resetting the heartbeat per token", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => {
    const original = window.setTimeout.bind(window)
    window.setTimeout = (handler, delay, ...args) => {
      if (delay === 15_000) {
        const data = document.documentElement.dataset
        data.heartbeatTimers = String(Number(data.heartbeatTimers ?? 0) + 1)
      }
      return original(handler, delay, ...args)
    }
  })
  await openFixture(page, true)
  await expect(page.getByText("An answer in progress", { exact: true })).toBeVisible({ timeout: 40_000 })
  await expect.poll(() => page.evaluate(() => !!window.interactionFixture)).toBe(true)
  const chunks = Array.from({ length: 160 }, (_, index) => ` token-${index};`)
  const snapshot = "Authoritative answer:"
  await page.evaluate(
    ({ lastAssistant, sessionID, textPart, snapshot, chunks }) => {
      document.documentElement.dataset.heartbeatTimers = "0"
      const push = window.interactionFixture!.push
      const replace = (text: string) =>
        push({
          type: "message.part.updated",
          properties: {
            sessionID,
            part: {
              id: textPart,
              messageID: lastAssistant,
              sessionID,
              type: "text",
              text,
            },
          },
        })
      const append = (delta: string) =>
        push({
          type: "message.part.delta",
          properties: {
            messageID: lastAssistant,
            sessionID,
            partID: textPart,
            field: "text",
            delta,
          },
        })
      replace("Temporary answer:")
      append(" obsolete text;")
      replace(snapshot)
      for (const chunk of chunks) append(chunk)
    },
    { lastAssistant, sessionID, textPart, snapshot, chunks },
  )
  // This checks the actual visible reply, not an internal accumulator.
  const text = page.locator(`[data-timeline-part-id="${textPart}"] [data-component="markdown"]`)
  await expect(text).toHaveText(snapshot + chunks.join(""), { timeout: 10_000 })
  const timers = Number(await page.locator("html").getAttribute("data-heartbeat-timers"))
  console.info("stream-burst", { chunks: chunks.length, heartbeatTimers: timers })
  expect(timers).toBeLessThanOrEqual(2)
})

const cpuThrottleRate = Number(process.env.PERF_CPU_RATE ?? 4)
const streamPaceMs = Number(process.env.PERF_STREAM_PACE_MS ?? 12)
const streamChunkSize = Math.max(0, Number(process.env.PERF_STREAM_CHUNK_SIZE ?? 0))

test(`long-session streaming stays responsive under ${cpuThrottleRate}x CPU throttling with 400 turns loaded`, async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const count = 400
  const timestamp = Date.now()
  const accumulatedAnswer =
    Array.from(
      { length: 40 },
      (_, index) => `Completed response paragraph ${index}: a previously streamed paragraph remains unchanged.`,
    ).join("\n\n") + "\n\nLong session streaming answer"
  const history = Array.from({ length: count }, (_, index) => {
    // Message IDs sort in chronological order in the real timeline.
    const key = String(index).padStart(3, "0")
    const userID = `msg_long_${key}_0`
    const assistantID = `msg_long_${key}_1`
    const created = timestamp - (count - index) * 1000
    const active = index === count - 1
    return [
      {
        info: {
          id: userID,
          sessionID,
          role: "user",
          agent: "build",
          time: { created },
          model: { providerID: "test", modelID: "test" },
        },
        parts: [
          {
            id: `part_long_${index}_u`,
            messageID: userID,
            sessionID,
            type: "text",
            text: `Long history request ${index}: inspect and improve the project carefully.`,
          },
        ],
      },
      {
        info: {
          id: assistantID,
          sessionID,
          role: "assistant",
          parentID: userID,
          agent: "build",
          mode: "build",
          modelID: "test",
          providerID: "test",
          time: { created, ...(active ? {} : { completed: created + 100 }) },
          path: { cwd: directory, root: directory },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        },
        parts: [
          {
            id: `part_long_${index}_a`,
            messageID: assistantID,
            sessionID,
            type: "text",
            text: active ? accumulatedAnswer : `Historical response ${index}: completed successfully.`,
          },
        ],
      },
    ]
  }).flat()
  const latestAssistant = history.at(-1)!.info.id
  const latestPart = `part_long_${count - 1}_a`

  await openFixture(page, true, undefined, history)
  const viewport = page.locator('[data-component="message-timeline"] .scroll-view__viewport')
  await expect(page.getByText("Long session streaming answer", { exact: true })).toBeVisible({ timeout: 40_000 })
  await expect.poll(() => page.evaluate(() => !!window.interactionFixture)).toBe(true)
  await page.waitForTimeout(800)
  const cpu = await page.context().newCDPSession(page)
  await cpu.send("Emulation.setCPUThrottlingRate", { rate: cpuThrottleRate })

  const sample = await page.evaluate(
    async ({ sessionID, latestAssistant, latestPart, streamPaceMs, streamChunkSize }) => {
      const longTasks: Array<{
        startTime: number
        duration: number
        attribution: Array<{ name: string; containerType: string; containerName: string }>
      }> = []
      const longFrames: Array<{
        startTime: number
        duration: number
        blockingDuration?: number
        scripts: Array<{ invoker: string; functionName: string; sourceURL: string; duration: number }>
      }> = []
      const observer = new PerformanceObserver((entries) => {
        for (const entry of entries.getEntries()) {
          const task = entry as PerformanceLongTaskTiming
          longTasks.push({
            startTime: task.startTime,
            duration: task.duration,
            attribution: task.attribution.map((item) => ({
              name: item.name,
              containerType: item.containerType,
              containerName: item.containerName,
            })),
          })
        }
      })
      observer.observe({ type: "longtask", buffered: false })
      let longFrameObserver: PerformanceObserver | undefined
      if (PerformanceObserver.supportedEntryTypes.includes("long-animation-frame")) {
        longFrameObserver = new PerformanceObserver((entries) => {
          for (const entry of entries.getEntries()) {
            const frame = entry as PerformanceEntry & {
              blockingDuration?: number
              scripts?: Array<{ invoker?: string; functionName?: string; sourceURL?: string; duration?: number }>
            }
            longFrames.push({
              startTime: frame.startTime,
              duration: frame.duration,
              blockingDuration: frame.blockingDuration,
              scripts: (frame.scripts ?? []).map((script) => ({
                invoker: script.invoker ?? "",
                functionName: script.functionName ?? "",
                sourceURL: script.sourceURL ?? "",
                duration: script.duration ?? 0,
              })),
            })
          }
        })
        longFrameObserver.observe({ type: "long-animation-frame", buffered: false } as PerformanceObserverInit)
      }
      const gaps: number[] = []
      let previous = performance.now()
      let frames = 0
      let maxFrameGapMs = 0
      let maxFrameGapAtMs = 0
      const chunks = Array.from(
        { length: streamChunkSize >= 1_024 ? 64 : 80 },
        (_, index) => ` streamed-${index};${"x".repeat(streamChunkSize)}`,
      )
      const finalTail = streamChunkSize >= 1_024 ? "z".repeat(32_768) : ""
      const expectedTail = chunks.join("") + finalTail
      const tailNode = document.querySelector(
        `[data-timeline-part-id="${latestPart}"] [data-component="markdown"] > p:last-of-type`,
      )?.firstChild
      const injectionStarted = performance.now()
      let lastDeltaSentAt = injectionStarted
      const tailRendered = new Promise<{ time: number; finalDeltaToDomMs: number }>((resolve) => {
        const finish = (time: number) => {
          observer.disconnect()
          longFrameObserver?.disconnect()
          clearTimeout(timeout)
          resolve({ time, finalDeltaToDomMs: time - lastDeltaSentAt })
        }
        const check = () => {
          const part = document.querySelector(`[data-timeline-part-id="${latestPart}"] [data-component="markdown"]`)
          if (part?.textContent?.includes(expectedTail)) finish(performance.now())
        }
        const observer = new MutationObserver(check)
        observer.observe(document.body, { subtree: true, childList: true, characterData: true })
        const timeout = setTimeout(() => finish(Number.NaN), 15_000)
        check()
      })
      let tailReady = false
      const framesDone = new Promise<void>((resolve) => {
        const tick = (now: number) => {
          const gap = now - previous
          gaps.push(gap)
          if (gap > maxFrameGapMs) {
            maxFrameGapMs = gap
            maxFrameGapAtMs = now - injectionStarted
          }
          previous = now
          frames++
          if (frames >= 60 && tailReady) resolve()
          else requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
      for (const delta of chunks) {
        lastDeltaSentAt = performance.now()
        window.interactionFixture!.push({
          type: "message.part.delta",
          properties: { messageID: latestAssistant, sessionID, partID: latestPart, field: "text", delta },
        })
        if (streamPaceMs > 0) await new Promise((resolve) => setTimeout(resolve, streamPaceMs))
      }
      if (finalTail) {
        lastDeltaSentAt = performance.now()
        window.interactionFixture!.push({
          type: "message.part.delta",
          properties: { messageID: latestAssistant, sessionID, partID: latestPart, field: "text", delta: finalTail },
        })
      }
      const injectionMs = performance.now() - injectionStarted
      const tail = await tailRendered
      tailReady = true
      const streamToTailMs = tail.time - injectionStarted
      await framesDone
      observer.disconnect()
      longFrameObserver?.disconnect()
      gaps.sort((a, b) => a - b)
      return {
        turns: 400,
        frames: gaps.length,
        p50FrameMs: gaps[Math.floor(gaps.length * 0.5)],
        p95FrameMs: gaps[Math.floor(gaps.length * 0.95)],
        maxFrameMs: gaps[gaps.length - 1],
        maxFrameGapAtMs,
        longTasks,
        longFrames,
        injectionMs,
        streamToTailMs,
        finalDeltaToDomMs: tail.finalDeltaToDomMs,
        keptTextNode: tailNode?.isConnected,
        expectedTail,
        renderedLength:
          document.querySelector(`[data-timeline-part-id="${latestPart}"] [data-component="markdown"]`)?.textContent
            ?.length ?? 0,
        renderedTail:
          document
            .querySelector(`[data-timeline-part-id="${latestPart}"] [data-component="markdown"]`)
            ?.textContent?.slice(-64) ?? "",
      }
    },
    { sessionID, latestAssistant, latestPart, streamPaceMs, streamChunkSize },
  )

  console.info("render-debug", {
    expectedLength: sample.expectedTail.length,
    renderedLength: sample.renderedLength,
    renderedTail: sample.renderedTail,
  })
  await expect(page.locator(`[data-timeline-part-id="${latestPart}"] [data-component="markdown"]`)).toContainText(
    sample.expectedTail,
    { timeout: 15_000 },
  )
  const streamToTailMs = sample.streamToTailMs
  await cpu.send("Emulation.setCPUThrottlingRate", { rate: 1 })
  const bottomGap = await viewport.evaluate(
    (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
  )
  console.info("long-session-bottom-gap", bottomGap)
  expect(bottomGap).toBeLessThan(8)
  if (!streamChunkSize) expect(sample.keptTextNode).toBe(true)
  console.info("long-session-streaming", {
    cpuThrottleRate,
    turns: sample.turns,
    frames: sample.frames,
    p50FrameMs: sample.p50FrameMs,
    p95FrameMs: sample.p95FrameMs,
    maxFrameMs: sample.maxFrameMs,
    maxFrameGapAtMs: sample.maxFrameGapAtMs,
    longTasks: JSON.stringify(sample.longTasks),
    longFrames: JSON.stringify(sample.longFrames),
    injectionMs: sample.injectionMs,
    streamToTailMs,
    finalDeltaToDomMs: sample.finalDeltaToDomMs,
    mountedRows: await viewport.locator('[data-timeline-row]:not([data-timeline-row="bottom-spacer"])').count(),
  })
  if (cpuThrottleRate <= 4) {
    expect(sample.finalDeltaToDomMs).toBeLessThan(150)
    expect(sample.p95FrameMs).toBeLessThan(50)
    expect(sample.maxFrameMs).toBeLessThan(100)
    expect(Math.max(0, ...sample.longTasks.map((task) => task.duration))).toBeLessThan(100)
  } else if (cpuThrottleRate <= 8) {
    expect(sample.p95FrameMs).toBeLessThan(75)
    expect(sample.maxFrameMs).toBeLessThan(100)
    expect(sample.finalDeltaToDomMs).toBeLessThan(100)
    expect(Math.max(0, ...sample.longTasks.map((task) => task.duration))).toBeLessThan(80)
  }
})

test("parallel chats keep drafts and stop requests scoped to their session", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 })
  await openFixture(page, true, undefined, messages, undefined, true)
  const titlebar = page.locator('[data-component="workspace-titlebar"]')
  const workspaceSearch = titlebar.getByRole("button", { name: /^(Search files|搜索文件)$/ })
  await expect(workspaceSearch).toBeVisible()
  const searchBefore = (await workspaceSearch.boundingBox())!
  const primaryTabs = titlebar.locator("[data-chat-group]")
  await expect(primaryTabs).toBeVisible()
  const tabsBefore = (await primaryTabs.boundingBox())!
  expect(Math.abs(tabsBefore.y + tabsBefore.height / 2 - (searchBefore.y + searchBefore.height / 2))).toBeLessThan(1)
  const main = page.locator(`[data-chat-session="${sessionID}"]`)
  const tools = page.locator('[data-component="side-pane-frame"]')
  const originalToolState = await tools.getAttribute("data-open")
  const toggleTools = titlebar.locator('[data-action="toggle-right-panel"]')
  await expect(toggleTools).toBeVisible()
  const toggleBox = (await toggleTools.boundingBox())!
  expect(toggleBox.x).toBeGreaterThanOrEqual(searchBefore.x + searchBefore.width)
  expect(toggleBox.y).toBe(searchBefore.y)
  await toggleTools.click()
  await expect(tools).toHaveAttribute("data-open", originalToolState === "true" ? "false" : "true")
  await expect(toggleTools).toHaveAttribute(
    "title",
    originalToolState === "true" ? /Open right panel|打开右侧面板/ : /Collapse right panel|折叠右侧面板/,
  )
  expect(await workspaceSearch.boundingBox()).toEqual(searchBefore)
  await toggleTools.click()
  await expect(tools).toHaveAttribute("data-open", originalToolState!)
  await expect(toggleTools).toHaveAttribute(
    "title",
    originalToolState === "true" ? /Collapse right panel|折叠右侧面板/ : /Open right panel|打开右侧面板/,
  )
  await page.getByRole("button", { name: /Open Chat Split|打开会话分屏/ }).click({ timeout: 40_000 })
  await page.getByRole("menuitem", { name: companionTask.title }).click()
  const tab = page.locator("[data-chat-group]").getByRole("button", { name: companionTask.title, exact: true })
  await tab.click({ button: "right" })
  await page.getByRole("menuitem", { name: /Open Below|在下方打开/ }).click()
  const companion = page.locator(`[data-chat-session="${companionTask.id}"]`)
  await expect(page.locator('[data-component="workspace-titlebar"]')).toHaveCount(1)
  await expect(page.getByRole("button", { name: /^(Search files|搜索文件)$/ })).toHaveCount(1)
  expect(await workspaceSearch.boundingBox()).toEqual(searchBefore)
  await expect(companion.locator('[data-component="workspace-header"]')).toContainText(companionTask.title)
  await workspaceSearch.click()
  await expect(page.getByRole("dialog")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toHaveCount(0)
  const viewport = (pane: typeof main) => pane.locator('[data-component="message-timeline"] .scroll-view__viewport')
  const scrollTop = (pane: typeof main) => viewport(pane).evaluate((element) => element.scrollTop)
  await expect.poll(() => scrollTop(main)).toBeGreaterThan(100)
  await expect.poll(() => scrollTop(companion)).toBeGreaterThan(100)
  await viewport(companion).hover()
  await page.mouse.wheel(0, -560)
  const bottomGap = (pane: typeof main) =>
    viewport(pane).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)
  await expect.poll(() => bottomGap(companion)).toBeGreaterThan(100)
  await expect.poll(() => bottomGap(main)).toBeLessThan(12)
  const editor = (pane: typeof main) => pane.locator('[contenteditable="true"]').first()
  await editor(main).fill("draft for A", { timeout: 25_000 })
  await editor(companion).fill("draft for B", { timeout: 25_000 })
  await expect(editor(main)).toHaveText("draft for A")
  await expect(editor(companion)).toHaveText("draft for B")
  await editor(main).fill("")
  await editor(companion).fill("")

  await page.evaluate((id) => {
    window.interactionFixture!.push({ type: "session.status", properties: { sessionID: id, status: { type: "busy" } } })
  }, companionTask.id)
  const aborts: string[] = []
  await page.route(`${mock}/session/*/abort**`, async (route) => {
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": route.request().headers()["access-control-request-headers"] ?? "*",
    }
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers })
    aborts.push(new URL(route.request().url()).pathname)
    return route.fulfill({ headers, json: true })
  })
  const stop = /^(Stop|停止)$/
  await companion.getByRole("button", { name: stop }).click({ timeout: 15_000 })
  await expect.poll(() => aborts).toEqual([`/session/${companionTask.id}/abort`])
  await expect(main.getByRole("button", { name: stop })).toBeEnabled()
  const operations: { path: string; body: unknown }[] = []
  await page.route(/\/session\/[^/]+\/(?:permissions\/[^/?]+|prompt_async)(?:\?|$)/, async (route) => {
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": route.request().headers()["access-control-request-headers"] ?? "*",
    }
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers })
    const path = new URL(route.request().url()).pathname
    operations.push({ path, body: route.request().postDataJSON() })
    return path.endsWith("/prompt_async")
      ? route.fulfill({ status: 204, headers })
      : route.fulfill({ headers, json: true })
  })
  await page.evaluate((id) => {
    window.interactionFixture!.push({ type: "session.status", properties: { sessionID: id, status: { type: "idle" } } })
    window.interactionFixture!.push({
      type: "permission.asked",
      properties: {
        id: "perm_split_b",
        sessionID: id,
        permission: "read",
        patterns: ["*"],
        metadata: {},
        always: [],
      },
    })
  }, companionTask.id)
  await companion.getByRole("button", { name: /Allow once|允许一次/i }).click({ timeout: 15_000 })
  await expect
    .poll(() => operations.map((item) => item.path))
    .toEqual([`/session/${companionTask.id}/permissions/perm_split_b`])
  await page.evaluate((id) => {
    window.interactionFixture!.push({
      type: "permission.replied",
      properties: { sessionID: id, requestID: "perm_split_b", reply: "once" },
    })
  }, companionTask.id)
  await companion.locator('input[type="file"]').setInputFiles({
    name: "companion-only.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ2sAAAAASUVORK5CYII=",
      "base64",
    ),
  })
  await expect(companion.getByAltText("companion-only.png")).toBeVisible()
  await expect(main.getByAltText("companion-only.png")).toHaveCount(0)
  await editor(companion).click()
  await editor(companion).pressSequentially("send only to B")
  await expect(editor(companion)).toHaveText("send only to B")
  await expect(companion.locator('[data-component="prompt-model-control"]')).toBeVisible({ timeout: 25_000 })
  await companion.getByRole("button", { name: /^(Send|发送)$/ }).click({ timeout: 15_000 })
  await expect
    .poll(() => operations.at(-1))
    .toMatchObject({
      path: `/session/${companionTask.id}/prompt_async`,
      body: {
        parts: expect.arrayContaining([
          expect.objectContaining({ type: "text", text: "send only to B" }),
          expect.objectContaining({ type: "file", filename: "companion-only.png" }),
        ]),
      },
    })
  await page
    .locator("[data-chat-group]")
    .filter({ has: page.getByRole("button", { name: companionTask.title, exact: true }) })
    .getByRole("button", { name: /Close tab|关闭标签页/ })
    .click()
  await expect(companion).toHaveCount(0)
  await expect(main.getByRole("button", { name: stop })).toBeEnabled()
  expect(aborts).toHaveLength(1)
})

test("chat drag respects available space and can merge before a tab without navigating", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 340 })
  await openFixture(page, false, undefined, messages, undefined, true)
  const task = page.locator('[data-component="task-row"][draggable="true"]').filter({ hasText: companionTask.title })
  const main = page.locator(`[data-chat-session="${sessionID}"]`)
  const parallel = page.locator(`[data-chat-session="${companionTask.id}"]`)
  const strips = page.locator("[data-chat-group]")
  const preview = page.locator('[data-component="chat-split-drop-preview"]')
  const area = page.locator('[data-component="chat-pane-layout"]')
  const dragEdge = async (edge: "left" | "above" | "below") => {
    await task.hover()
    const from = (await task.boundingBox())!
    const to = (await area.boundingBox())!
    const x = to.x + (edge === "left" ? 14 : to.width / 2)
    const y = to.y + (edge === "above" ? 14 : edge === "below" ? to.height - 14 : to.height / 2)
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 })
    await page.mouse.move(x, y, { steps: 16 })
    // Chromium dispatches native dragover on the next pointer movement after entering a target.
    await page.mouse.move(x + 2, y)
  }
  await expect.poll(async () => (await area.boundingBox())?.height ?? Infinity).toBeLessThan(360)
  await dragEdge("below")
  await expect(preview).toHaveCount(0)
  await page.mouse.up()
  await expect(strips).toHaveCount(1)

  await page.setViewportSize({ width: 2000, height: 1000 })
  await expect.poll(async () => (await area.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(640)
  for (const edge of ["left", "above"] as const) {
    const original = await main.locator('[data-component="prompt-input"]').elementHandle()
    await dragEdge(edge)
    await expect(preview).toHaveAttribute("data-edge", edge)
    await expect(preview).toContainText(companionTask.title)
    await expect(preview).toContainText(/New split|新建拆分/)
    await page.mouse.up()
    await expect(preview).toHaveCount(0)
    await expect(strips).toHaveCount(2)
    const moved = (await parallel.boundingBox())!
    const route = (await main.boundingBox())!
    expect(edge === "left" ? moved.x < route.x : moved.y < route.y).toBe(true)
    expect(
      await main
        .locator('[data-component="prompt-input"]')
        .evaluate((element, previous) => element === previous, original),
    ).toBe(true)
    const titlebar = page.locator('[data-component="workspace-titlebar"]')
    await expect(titlebar.getByRole("button", { name: companionTask.title, exact: true })).toBeVisible()
    await strips
      .filter({ has: page.getByRole("button", { name: companionTask.title, exact: true }) })
      .getByRole("button", { name: /Close tab|关闭标签/ })
      .click()
    await expect(strips).toHaveCount(1)
    await expect(main).toBeVisible()
    await original.dispose()
  }
  await dragEdge("below")
  await expect(preview).toBeVisible()
  await page.keyboard.press("Escape")
  await page.mouse.up()
  await expect(preview).toHaveCount(0)
  await expect(strips).toHaveCount(1)
  await dragEdge("below")
  await expect(preview).toBeVisible()
  await page.mouse.up()
  await expect(strips).toHaveCount(2)
  await expect(main).toBeVisible()
  await expect(parallel).toBeVisible()

  const rootRow = page.locator('[data-component="task-row"][data-level="1"]').filter({ hasText: rootTask.title })
  await main.locator('[data-component="prompt-input"]').click()
  await expect(rootRow).toHaveAttribute("aria-current", "true")
  await expect(task).not.toHaveAttribute("aria-current", "true")
  await parallel.locator('[data-component="prompt-input"]').click()
  await expect(task).toHaveAttribute("aria-current", "true")
  await expect(rootRow).not.toHaveAttribute("aria-current", "true")
  await expect(page).toHaveURL(new RegExp(`/session/${sessionID}$`))

  const firstTab = strips.first().getByRole("button", { name: rootTask.title, exact: true })
  const secondTab = strips.last().getByRole("button", { name: companionTask.title, exact: true })
  await expect(strips.locator('[data-slot="chat-tab"][data-active="true"]')).toHaveCount(2)
  await secondTab.dragTo(firstTab, { targetPosition: { x: 4, y: 8 } })
  await expect(strips).toHaveCount(1)
  const titles = strips.locator("button:not([aria-label])")
  await expect(titles).toHaveText([companionTask.title, rootTask.title])
  await expect(parallel).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/session/${sessionID}$`))
  await firstTab.click()
  await expect(main).toBeVisible()
  await expect(titles).toHaveText([companionTask.title, rootTask.title])

  await firstTab.press("Shift+F10")
  const earlier = page.getByRole("menuitem", { name: /Move Tab Earlier|标签前移/ })
  await expect(earlier).toBeVisible()
  await expect(page.locator('[role="menu"]:focus, [role="menuitem"]:focus')).toHaveCount(1)
  await page.keyboard.press("Home")
  await expect(earlier).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(titles).toHaveText([rootTask.title, companionTask.title])

  await strips.getByRole("button", { name: companionTask.title, exact: true }).click({ button: "right" })
  await page.getByRole("menuitem", { name: /Open to the Right|在右侧打开/ }).click()
  const topStrips = page.locator('[data-component="workspace-titlebar"] [data-chat-group]')
  await expect(topStrips).toHaveCount(2)
  await expect(topStrips.locator('[data-icon="split-panes"]')).toHaveCount(2)
  const separator = area.locator('[data-component="chat-pane-divider"]')
  await expect(separator).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
  const leftPane = (await main.boundingBox())!
  const rightPane = (await parallel.boundingBox())!
  expect(rightPane.x - (leftPane.x + leftPane.width)).toBeCloseTo((await separator.boundingBox())!.width)
  await expect(separator).toHaveCSS("width", "4px")
  await expect
    .poll(() => separator.evaluate((element) => getComputedStyle(element, "::before").borderLeftWidth))
    .toBe("1px")
  await expect
    .poll(() => separator.evaluate((element) => getComputedStyle(element, "::after").borderRightWidth))
    .toBe("1px")
  await expect(parallel).toBeVisible()
  await expect
    .poll(async () => {
      const left = (await topStrips.first().boundingBox())!
      const right = (await topStrips.last().boundingBox())!
      const body = (await parallel.boundingBox())!
      return Math.max(Math.abs(left.y - right.y), Math.abs(right.x - body.x))
    })
    .toBeLessThan(1)
  const secondStrip = topStrips.last()
  await secondStrip.getByRole("button", { name: /Open Chat Split|打开会话分屏/ }).click()
  await page.getByRole("menuitem", { name: nestedTask.title }).click()
  await secondStrip.getByRole("button", { name: nestedTask.title, exact: true }).click({ button: "right" })
  await page.getByRole("menuitem", { name: /Open Below|在下方打开/ }).click()
  await expect(strips).toHaveCount(3)
  await expect(topStrips).toHaveCount(2)
  const nested = page.locator(`[data-chat-session="${nestedTask.id}"]`)
  await expect(nested).toBeVisible()
  await expect(parallel).toBeVisible()
  const nestedBox = (await nested.boundingBox())!
  const parallelBox = (await parallel.boundingBox())!
  expect(nestedBox.x).toBeCloseTo(parallelBox.x)
  expect(nestedBox.y).toBeGreaterThanOrEqual(parallelBox.y + parallelBox.height)
  const nestedDivider = area.locator('[data-component="chat-pane-divider"][aria-orientation="horizontal"]')
  const handle = (await nestedDivider.boundingBox())!
  const pointer = { x: handle.x + handle.width / 2, y: handle.y + 1 }
  await page.mouse.move(pointer.x, pointer.y)
  await page.mouse.down()
  await page.mouse.move(pointer.x + 4, pointer.y)
  await page.mouse.up()
  expect(Math.abs(((await nestedDivider.boundingBox())?.y ?? 0) - handle.y)).toBeLessThan(0.5)
  await nestedDivider.press("ArrowDown")
  await expect(nestedDivider).toHaveAttribute("aria-valuenow", "55")
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(strips).toHaveCount(3)
  await expect(nested).toBeVisible()
  await expect(nestedDivider).toHaveAttribute("aria-valuenow", "55")
  const nestedTab = strips.getByRole("button", { name: nestedTask.title, exact: true })
  const dragNestedTo = async (target: typeof main, center = false) => {
    const source = (await nestedTab.boundingBox())!
    const destination = (await target.boundingBox())!
    const x = destination.x + destination.width / 2
    const y = destination.y + (center ? destination.height / 2 : destination.height - 14)
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
    await page.mouse.down()
    await page.mouse.move(x, y, { steps: 16 })
    await page.mouse.move(x + 2, y)
  }
  await dragNestedTo(nested)
  await expect(preview).toHaveCount(0)
  await page.mouse.up()
  await expect(strips).toHaveCount(3)
  await dragNestedTo(main)
  await expect(preview).toHaveAttribute("data-edge", "below")
  const planned = (await preview.boundingBox())!
  await page.mouse.up()
  await expect(strips).toHaveCount(3)
  const relocated = nested.locator("xpath=ancestor::*[@data-chat-group-body][1]")
  await expect.poll(async () => Math.abs(((await relocated.boundingBox())?.x ?? 0) - planned.x)).toBeLessThan(1)
  await expect.poll(async () => Math.abs(((await relocated.boundingBox())?.y ?? 0) - planned.y)).toBeLessThan(1)
  await dragNestedTo(main, true)
  const merge = area.locator('[data-component="chat-merge-drop-preview"]')
  await expect(merge).toContainText(/Move to this group|移入此组/)
  await page.mouse.up()
  await expect(merge).toHaveCount(0)
  await expect(strips).toHaveCount(2)
  await expect(strips.first().getByRole("button", { name: nestedTask.title, exact: true })).toBeVisible()
  await strips
    .first()
    .getByRole("button", { name: `Close tab: ${nestedTask.title}`, exact: true })
    .click()
  await expect(strips).toHaveCount(2)
  await expect(nested).toHaveCount(0)
})

test("tool split moves the browser without remounting and restores its group", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 })
  const url = "http://localhost:4499/split-history"
  let loads = 0
  await page.context().route(url, (route) => {
    loads++
    return route.fulfill({
      contentType: "text/html",
      body: '<input aria-label="Page form">',
    })
  })
  const files = { "pane-proof.json": async () => '{"pane": true}' }
  await openFixture(page, true, undefined, messages, files)
  const frame = page.locator('[data-component="side-pane-frame"]')
  await frame.locator('[data-component="side-pane-launcher-workspace-tree"]').click({ timeout: 40_000 })
  await page
    .locator('[data-component="side-pane-titlebar"]')
    .getByRole("button", { name: /Add panel tab|新增面板标签/ })
    .click()
  await page.getByRole("menuitem", { name: /^(Browser|浏览器)$/ }).click()
  const browser = frame.locator('[data-pane-tab="browser"]')
  const address = browser.getByPlaceholder(/Enter a URL or a local file path|输入地址或本地文件路径/)
  await address.fill(url, { timeout: 15_000 })
  await address.press("Enter")
  const embedded = browser.frameLocator("iframe").getByRole("textbox", { name: "Page form" })
  await embedded.fill("keep this page state", { timeout: 15_000 })
  await expect(embedded).toHaveValue("keep this page state")
  const historyEntry = await embedded.evaluate((element) => {
    const history = element.ownerDocument.defaultView!.history
    history.pushState({ paneProof: true }, "", "#retained")
    return history.length
  })
  const iframe = browser.locator("iframe")
  const originalFrame = await iframe.elementHandle()
  const original = await address.elementHandle()
  const tab = page.locator('[data-tool-tab="browser"]').getByRole("button", { name: /^(Browser|浏览器)$/ })
  const titlebar = frame.locator('[data-component="side-pane-titlebar"]')
  await expect(titlebar.locator('[data-tool-tab="browser"]')).toBeVisible()
  await tab.press("Shift+F10")
  const earlier = page.getByRole("menuitem", { name: /Move Tab Earlier|标签前移/ })
  await expect(earlier).toBeVisible()
  await expect(page.locator('[role="menu"]:focus, [role="menuitem"]:focus')).toHaveCount(1)
  await page.keyboard.press("Home")
  await expect(earlier).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(titlebar.locator("[data-tool-tab]").first()).toHaveAttribute("data-tool-tab", "browser")
  const header = (await titlebar.boundingBox())!
  const tabBox = (await tab.boundingBox())!
  expect(Math.abs(tabBox.y + tabBox.height / 2 - (header.y + header.height / 2))).toBeLessThan(1)
  const expectToolHeaderAligned = async () => {
    await expect
      .poll(async () => {
        const headerBox = (await titlebar.boundingBox())!
        const frameBox = (await frame.boundingBox())!
        return Math.abs(headerBox.x - frameBox.x - frameBox.width / 2 + headerBox.width / 2)
      })
      .toBeLessThan(1)
    expect((await tab.boundingBox())!.x).toBeGreaterThanOrEqual((await frame.boundingBox())!.x)
  }
  await expectToolHeaderAligned()
  const dropTarget = frame.locator('[data-action="side-pane-drop-target"]')
  const splitPreview = frame.locator('[data-component="side-pane-split-drop-preview"]')
  const dragToEdge = async (edge: "left" | "right" | "top" | "bottom") => {
    await tab.hover()
    const start = (await tab.boundingBox())!
    const target = (await dropTarget.boundingBox())!
    const x = start.x + start.width / 2
    const y = start.y + start.height / 2
    expect(
      await tab.evaluate((element, position) => element.contains(document.elementFromPoint(position.x, position.y)), {
        x,
        y,
      }),
    ).toBe(true)
    await page.mouse.move(x, y)
    await page.mouse.down()
    // Activate within the tab bar before moving over an embedded document.
    await page.mouse.move(x - 16, y, { steps: 4 })
    await expect(frame.locator('[data-component="side-pane-drag-shield"]')).toBeVisible()
    await page.mouse.move(
      target.x + (edge === "right" ? target.width - 20 : edge === "left" ? 20 : target.width / 2),
      target.y + (edge === "bottom" ? target.height - 20 : edge === "top" ? 20 : target.height / 2),
      { steps: 12 },
    )
  }
  await page.setViewportSize({ width: 940, height: 1000 })
  await expect.poll(async () => (await dropTarget.boundingBox())?.width ?? Infinity).toBeLessThan(480)
  await expectToolHeaderAligned()
  await dragToEdge("right")
  await expect(splitPreview).toHaveCount(0)
  await page.mouse.up()
  await expect(page.locator('[data-tool-group="secondary"]')).toHaveCount(0)
  await page.setViewportSize({ width: 1600, height: 1000 })
  await expect.poll(async () => (await dropTarget.boundingBox())?.width ?? 0).toBeGreaterThan(480)
  for (const edge of ["left", "top"] as const) {
    await dragToEdge(edge)
    await expect(splitPreview).toHaveAttribute("data-edge", edge === "top" ? "above" : "left")
    await expect(splitPreview).toContainText(/Browser|浏览器/)
    await expect(splitPreview).toContainText(/New split|新建拆分/)
    await page.mouse.up()
    await expect(splitPreview).toHaveCount(0)
    const primary = frame.locator('[data-pane-slot="primary"]')
    await expect(browser).toHaveAttribute("data-pane-slot", "secondary")
    const moved = (await browser.boundingBox())!
    const neighbor = (await primary.boundingBox())!
    expect(edge === "left" ? moved.x < neighbor.x : moved.y < neighbor.y).toBe(true)
    await expect(titlebar.locator('[data-tool-group="secondary"] [data-tool-tab="browser"]')).toBeVisible()
    await tab.click({ button: "right" })
    await page.getByRole("menuitem", { name: /Move to Other Group|移动到另一标签组/ }).click()
    await expect(page.locator('[data-tool-group="secondary"]')).toHaveCount(0)
  }
  await dragToEdge("right")
  await expect(splitPreview).toBeVisible()
  await page.mouse.up()
  await expect(frame.locator('[data-component="side-pane-split-divider"]')).toHaveAttribute(
    "aria-orientation",
    "vertical",
  )
  const topToolStrip = titlebar.locator('[data-tool-group="secondary"]')
  await expect(topToolStrip).toContainText(/Browser|浏览器/)
  const topStripBox = (await topToolStrip.boundingBox())!
  const secondaryBox = (await browser.boundingBox())!
  expect(Math.abs(topStripBox.y + topStripBox.height / 2 - (header.y + header.height / 2))).toBeLessThan(1)
  expect(Math.abs(topStripBox.x - secondaryBox.x)).toBeLessThan(9)
  expect(secondaryBox.y).toBeCloseTo((await dropTarget.boundingBox())!.y)
  await tab.click({ button: "right" })
  await page.getByRole("menuitem", { name: /Move to Other Group|移动到另一标签组/ }).click()
  await expect(page.locator('[data-tool-group="secondary"]')).toHaveCount(0)
  await dragToEdge("bottom")
  await expect(splitPreview).toBeVisible()
  await page.keyboard.press("Escape")
  await page.mouse.up()
  await expect(page.locator('[data-tool-group="secondary"]')).toHaveCount(0)
  await dragToEdge("bottom")
  await expect(splitPreview).toBeVisible()
  await page.mouse.up()
  await expect(browser).toHaveAttribute("data-pane-slot", "secondary")
  const primary = frame.locator('[data-pane-slot="primary"]')
  await primary.getByRole("treeitem", { name: "pane-proof.json", exact: true }).click()
  await expect(primary.locator('[data-component="file-preview-header"]')).toContainText("pane-proof.json")
  expect(await address.evaluate((current, previous) => current === previous, original)).toBe(true)
  await expect(address).toHaveValue(url)
  expect(await iframe.evaluate((current, previous) => current === previous, originalFrame)).toBe(true)
  await expect(embedded).toHaveValue("keep this page state")
  expect(loads).toBe(1)
  await tab.click({ button: "right" })
  await page.getByRole("menuitem", { name: /Move to Other Group|移动到另一标签组/ }).click()
  await expect(page.locator('[data-tool-group="secondary"]')).toHaveCount(0)
  await expect(embedded).toHaveValue("keep this page state")
  const embeddedHistory = await embedded.evaluate((element) => {
    const win = element.ownerDocument.defaultView!
    return { length: win.history.length, state: win.history.state, hash: win.location.hash }
  })
  expect(embeddedHistory).toEqual({ length: historyEntry, state: { paneProof: true }, hash: "#retained" })
  expect(loads).toBe(1)
  await tab.click({ button: "right" })
  await page.getByRole("menuitem", { name: /Open Below|在下方打开/ }).click()
  await expect(browser).toHaveAttribute("data-pane-slot", "secondary")
  const divider = frame.locator('[data-component="side-pane-split-divider"]')
  await expect(divider).toHaveAttribute("aria-orientation", "horizontal")
  const initialRatio = await divider.getAttribute("aria-valuenow")
  await divider.press("ArrowUp")
  await expect(divider).not.toHaveAttribute("aria-valuenow", initialRatio!)
  const savedRatio = await divider.getAttribute("aria-valuenow")
  // Open a fresh renderer with the same persisted workspace storage.
  const restored = await page.context().newPage()
  await restored.setViewportSize({ width: 1600, height: 1000 })
  await openFixture(restored, true, undefined, messages, files, false, undefined, { waitUntil: "commit" })
  const restoredFrame = restored.locator('[data-component="side-pane-frame"]')
  await expect(restored.locator('[data-tool-group="secondary"] [data-tool-tab="browser"]')).toBeVisible({
    timeout: 40_000,
  })
  await expect(restoredFrame.locator('[data-pane-tab="browser"]')).toHaveAttribute("data-pane-slot", "secondary")
  await expect(restoredFrame.locator('[data-component="side-pane-split-divider"]')).toHaveAttribute(
    "aria-valuenow",
    savedRatio!,
  )
  await restored.close()
})

test("legacy file splits still work after dropping a file onto the right pane", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 })
  await openFixture(page, false, undefined, messages, {
    "first.json": async () => '{"first": true}',
    "dropped.json": async () => '{"dropped": true}',
  })
  const frame = page.locator('[data-component="side-pane-frame"]')
  const first = frame.getByRole("treeitem", { name: "first.json", exact: true })
  await frame.locator('[data-component="side-pane-launcher-workspace-tree"]').click({ timeout: 40_000 })
  await first.click()
  const primary = frame.locator('[data-pane-slot="primary"]')
  await expect(primary.locator('[data-component="file-preview-header"]')).toContainText("first.json")

  const body = frame.locator('[data-action="side-pane-drop-target"]')
  const payload = await page.evaluateHandle(() => {
    const data = new DataTransfer()
    data.setData("text/plain", "file:dropped.json")
    return data
  })
  await body.dispatchEvent("dragover", { dataTransfer: payload })
  await body.dispatchEvent("drop", { dataTransfer: payload })
  await payload.dispose()
  await expect(primary.locator('[data-component="file-preview-header"]')).toContainText("dropped.json")
  const picker = primary.locator('[data-slot="file-switch"] select')
  await picker.selectOption({ label: "first.json" })
  await expect(primary.locator('[data-component="file-preview-header"]')).toContainText("first.json")
  await picker.selectOption({ label: "dropped.json" })
  await expect(primary.locator('[data-component="file-preview-header"]')).toContainText("dropped.json")
  const firstTab = frame.locator('[data-component="side-pane-file-tab"]').getByRole("button", { name: /first\.json/ })
  await firstTab.click()
  await expect(primary.locator('[data-component="file-preview-header"]')).toContainText("first.json")
  await firstTab.click({ button: "right" })
  await page.getByRole("menuitem", { name: /Open to the Right|在右侧打开/ }).click()
  const secondary = frame.locator('[data-pane-slot="secondary"]')
  await expect(secondary.locator('[data-component="file-preview-header"]')).toContainText("first.json")
  await expect(primary.locator('[data-component="file-preview-header"]')).toContainText("dropped.json")
  await frame.locator('[data-component="side-pane-split-divider"]').dblclick()
  await expect(secondary).toHaveCount(0)
  await expect(primary.locator('[data-component="file-preview-header"]')).toContainText("dropped.json")

  await page
    .locator('[data-tool-tab="preview"]')
    .getByRole("button", { name: /Close tab|关闭标签/ })
    .click()
  await expect(frame.locator('[data-component="side-pane-launcher-workspace-tree"]')).toBeVisible()
})

test("tool and chat groups stay scoped while switching workspace routes", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 })
  const otherDirectory = "/interaction-other-workspace"
  await openFixture(page, false, undefined, messages, undefined, true, undefined, { otherDirectory })
  const routeA = `/${slug}/session/${sessionID}`
  const routeB = `/${Buffer.from(otherDirectory).toString("base64url")}/session/${sessionID}`
  const frame = page.locator('[data-component="side-pane-frame"]')
  const secondaryTool = page.locator('[data-tool-group="secondary"] [data-tool-tab="browser"]')
  const groups = page.locator("[data-chat-group]")
  const workspaceFiles = frame.locator('[data-component="side-pane-launcher-workspace-tree"]')
  await workspaceFiles.click({ timeout: 40_000 })
  await page
    .locator('[data-component="side-pane-titlebar"]')
    .getByRole("button", { name: /Add panel tab|新增面板标签/ })
    .click()
  await page.getByRole("menuitem", { name: /^(Browser|浏览器)$/ }).click()
  await expect(page.locator('[data-component="dropdown-menu-content"]')).toHaveCount(0)
  await page
    .locator('[data-tool-tab="browser"]')
    .getByRole("button", { name: /^(Browser|浏览器)$/ })
    .press("Shift+F10")
  const below = page.getByRole("menuitem", { name: /Open Below|在下方打开/ })
  await expect(below).toBeVisible()
  await expect(page.locator('[role="menu"]:focus, [role="menuitem"]:focus')).toHaveCount(1)
  await page.keyboard.press("End")
  await expect(below).toBeFocused()
  await page.keyboard.press("Enter")
  await frame.locator('[data-component="side-pane-split-divider"]').press("ArrowUp")
  const ratio = await frame.locator('[data-component="side-pane-split-divider"]').getAttribute("aria-valuenow")
  await expect(secondaryTool).toBeVisible()

  await groups.getByRole("button", { name: /Open Chat Split|打开会话分屏/ }).click()
  await page.getByRole("menuitem", { name: companionTask.title }).click()
  await expect(page.locator('[data-component="dropdown-menu-content"]')).toHaveCount(0)
  await groups.getByRole("button", { name: companionTask.title, exact: true }).press("Shift+F10")
  await expect(below).toBeVisible()
  await expect(page.locator('[role="menu"]:focus, [role="menuitem"]:focus')).toHaveCount(1)
  await page.keyboard.press("End")
  await expect(below).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(groups).toHaveCount(2)

  await page.goto(routeB, { waitUntil: "commit" })
  await expect(groups).toHaveCount(1, { timeout: 40_000 })
  await expect(groups.getByRole("button", { name: rootTask.title, exact: true })).toBeVisible()
  await expect(groups.getByRole("button", { name: companionTask.title, exact: true })).toHaveCount(0)
  await expect(secondaryTool).toHaveCount(0)
  await expect(page.locator('[data-tool-tab="browser"]')).toHaveCount(0)

  await page.goto(routeA, { waitUntil: "commit" })
  await expect(groups).toHaveCount(2, { timeout: 40_000 })
  await expect(groups.last().getByRole("button", { name: companionTask.title, exact: true })).toBeVisible()
  await expect(secondaryTool).toBeVisible()
  await expect(frame.locator('[data-component="side-pane-split-divider"]')).toHaveAttribute("aria-valuenow", ratio!)
  const move = page.getByRole("menuitem", { name: /Move to Other Group|移动到另一标签组/ })
  await secondaryTool.getByRole("button", { name: /^(Browser|浏览器)$/ }).press("Shift+F10")
  await expect(move).toBeVisible()
  await expect(page.locator('[role="menu"]:focus, [role="menuitem"]:focus')).toHaveCount(1)
  await page.keyboard.press("End")
  await expect(move).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(secondaryTool).toHaveCount(0)
  await expect(frame.locator('[data-component="side-pane-split-divider"]')).toHaveCount(0)

  const companion = groups.getByRole("button", { name: companionTask.title, exact: true })
  await companion.press("Shift+F10")
  await expect(move).toBeVisible()
  await expect(page.locator('[role="menu"]:focus, [role="menuitem"]:focus')).toHaveCount(1)
  await page.keyboard.press("End")
  await expect(move).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(groups).toHaveCount(1)
  await expect(companion).toBeVisible()
})

test("terminal keeps its running connection while the tool tab splits and merges", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 })
  let createAttempts = 0
  let ticketAttempts = 0
  const id = "pty_split_fixture"
  const other = "pty_other_fixture"
  const history = "\x1b[32mBUILD\x1b[0m compiling file sample.ts\r\n".repeat(4000)
  const cursors: string[] = []
  let connections = 0
  let creates = 0
  let removes = 0
  await page.routeWebSocket(`ws://127.0.0.1:4474/pty/${id}/connect*`, (socket) => {
    connections++
    cursors.push(new URL(socket.url()).searchParams.get("cursor") ?? "")
    if (connections === 1) socket.send(history)
  })
  await page.routeWebSocket(`ws://127.0.0.1:4474/pty/${other}/connect*`, (socket) => socket.send("other\r\n"))
  await openFixture(page, true, undefined, messages, undefined, false, async (route) => {
    const url = new URL(route.request().url())
    if (!url.pathname.startsWith("/pty")) return false
    const method = route.request().method()
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "POST, PUT, DELETE, GET, OPTIONS",
      "access-control-allow-headers": route.request().headers()["access-control-request-headers"] ?? "*",
    }
    if (method === "OPTIONS") {
      await route.fulfill({ status: 204, headers })
      return true
    }
    if (url.pathname === `/pty/${id}/connect-token` || url.pathname === `/pty/${other}/connect-token`) {
      if (url.pathname === `/pty/${id}/connect-token`) ticketAttempts++
      if (ticketAttempts === 1) {
        await route.fulfill({ headers, status: 403, json: { message: "Forbidden" } })
        return true
      }
      if (ticketAttempts === 2) {
        await route.fulfill({ headers, status: 503, json: { message: "Temporarily unavailable" } })
        return true
      }
      await route.fulfill({ headers, json: { ticket: "fixture-ticket" } })
      return true
    }
    if (method === "POST" && url.pathname === "/pty") {
      if (++createAttempts === 1) {
        await route.fulfill({ headers, status: 500, json: { message: "Unexpected server error" } })
        return true
      }
      creates++
    }
    if (method === "DELETE") removes++
    const pty = {
      id: creates === 1 ? id : other,
      title: creates === 1 ? "Split fixture terminal" : "Other fixture terminal",
      status: "running",
      cwd: directory,
      pid: 100,
      command: "fixture",
      args: [],
    }
    await route.fulfill({ headers, json: method === "GET" && url.pathname === "/pty" ? [] : pty })
    return true
  })
  const frame = page.locator('[data-component="side-pane-frame"]')
  await frame.locator('[data-component="side-pane-launcher-workspace-tree"]').click({ timeout: 40_000 })
  await page
    .locator('[data-component="side-pane-titlebar"]')
    .getByRole("button", { name: /Add panel tab|新增面板标签/ })
    .click()
  await page.getByRole("menuitem", { name: /^(Terminal|终端)$/ }).click()
  const tool = frame.locator('[data-pane-tab="terminal"]')
  const tab = page.locator('[data-tool-tab="terminal"]').getByRole("button", { name: /^(Terminal|终端)$/ })
  const view = tool.locator('[data-component="terminal-frame"]')
  const reconnect = view.getByRole("button", { name: /^(Reconnect|重新连接)$/ })
  await expect(view.locator('[data-component="terminal-connect-error"]')).toBeVisible()
  await reconnect.click()
  await expect(view.getByRole("tab", { name: "Split fixture terminal" })).toBeVisible({ timeout: 40_000 })
  await expect(view.getByText(/PTY connect ticket rejected/)).toBeVisible()
  expect({ createAttempts, ticketAttempts, connections }).toEqual({ createAttempts: 2, ticketAttempts: 1, connections: 0 })
  await reconnect.click()
  expect(creates).toBe(1)
  await expect.poll(() => connections, { timeout: 30_000 }).toBe(1)
  expect(ticketAttempts).toBe(3)
  expect(creates).toBe(1)
  const original = await view.elementHandle()
  await tab.click({ button: "right" })
  await page.getByRole("menuitem", { name: /Open Below|在下方打开/ }).click()
  await expect(tool).toHaveAttribute("data-pane-slot", "secondary")
  await tab.click({ button: "right" })
  await page.getByRole("menuitem", { name: /Move to Other Group|移动到另一标签组/ }).click()
  await expect(tool).toHaveAttribute("data-pane-slot", "primary")
  expect(await view.evaluate((current, previous) => current === previous, original)).toBe(true)
  expect({ creates, connections, removes }).toEqual({ creates: 1, connections: 1, removes: 0 })
  await view.locator('[data-slot="terminal-new"] button').click()
  await expect(view.getByRole("tab", { name: "Other fixture terminal" })).toBeVisible()
  await view.getByRole("tab", { name: "Split fixture terminal" }).click()
  await expect.poll(() => cursors, { timeout: 15_000 }).toEqual(["0", String(history.length)])
  expect({ creates, removes }).toEqual({ creates: 2, removes: 0 })
})

test("tool panes nest four groups beside an existing browser without replacing it", async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1100 })
  await openFixture(page, true)
  const frame = page.locator('[data-component="side-pane-frame"]')
  const title = page.locator('[data-component="side-pane-titlebar"]')
  const primary = title.locator('[data-tool-group="primary"]')
  const add = primary.getByRole("button", { name: /Add panel tab|新增面板标签/ })
  const divider = frame.locator('[data-component="side-pane-split-divider"]')
  await frame.locator('[data-component="side-pane-launcher-workspace-tree"]').click({ timeout: 40_000 })
  await add.click()
  await page.getByRole("menuitem", { name: /^Browser$/ }).click()
  const browser = frame.locator('[data-pane-tab="browser"]')
  const original = await browser.elementHandle()
  await page.locator('[data-tool-tab="browser"] button').first().click({ button: "right" })
  await page.getByRole("menuitem", { name: /Open to the Right/ }).click()
  await expect(divider).toHaveCount(1)

  await add.click()
  await page.getByRole("menuitem", { name: /^Review$/ }).click()
  await expect(page.locator('[data-component="dropdown-menu-content"]')).toHaveCount(0)
  const source = (await primary.locator('[data-tool-tab="review"] button').first().boundingBox())!
  const target = (await frame.locator('[data-pane-slot="primary"]').boundingBox())!
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
  await page.mouse.down()
  await page.mouse.move(target.x + target.width / 2, target.y + target.height - 20, { steps: 12 })
  await expect(frame.locator('[data-component="side-pane-split-drop-preview"]')).toBeVisible()
  await page.mouse.up()
  await expect(divider).toHaveCount(2)
  await expect(title.locator('[data-tool-group="secondary"] [data-tool-tab="browser"]')).toBeVisible()
  await expect(frame.locator('[data-tool-group="third"] [data-tool-tab="review"]')).toBeVisible()
  expect(await browser.evaluate((element, previous) => element === previous, original)).toBe(true)
  const secondary = title.locator('[data-tool-group="secondary"]')
  await secondary.getByRole("button", { name: /Add panel tab|新增面板标签/ }).click()
  await page.getByRole("menuitem", { name: /^Terminal$/ }).click()
  await secondary.locator('[data-tool-tab="terminal"] button').first().click({ button: "right" })
  await page.getByRole("menuitem", { name: /Open Below/ }).click()
  await expect(divider).toHaveCount(3)
  await expect(frame.locator('[data-tool-group="fourth"] [data-tool-tab="terminal"]')).toBeVisible()
  await expect(title.locator('[data-tool-group="secondary"] [data-tool-tab="browser"]')).toBeVisible()
  const nested = divider.and(frame.locator('[aria-orientation="horizontal"]')).first()
  const ratio = await nested.getAttribute("aria-valuenow")
  await nested.press("ArrowUp")
  await expect(nested).not.toHaveAttribute("aria-valuenow", ratio!)
  const savedRatio = await nested.getAttribute("aria-valuenow")
  const restored = await page.context().newPage()
  await restored.setViewportSize({ width: 1800, height: 1100 })
  await openFixture(restored, true, undefined, messages, undefined, false, undefined, { waitUntil: "commit" })
  const restoredFrame = restored.locator('[data-component="side-pane-frame"]')
  await expect(restoredFrame.locator('[data-tool-group="fourth"] [data-tool-tab="terminal"]')).toBeVisible()
  const restoredDividers = restoredFrame.locator('[data-component="side-pane-split-divider"]')
  await expect(restoredDividers).toHaveCount(3)
  await expect(restoredDividers.and(restoredFrame.locator('[aria-orientation="horizontal"]')).first()).toHaveAttribute(
    "aria-valuenow",
    savedRatio!,
  )
  await restored.close()
  await frame.locator('[data-tool-group="third"] [data-tool-tab="review"] button').first().click()
  await nested.dblclick()
  await expect(divider).toHaveCount(2)
  await expect(frame.locator('[data-pane-tab="review"]')).toHaveAttribute("data-pane-slot", "primary")
  await expect(frame.locator('[data-tool-group="fourth"] [data-tool-tab="terminal"]')).toBeVisible()
  const browserTab = secondary.locator('[data-tool-tab="browser"]').getByRole("button", { name: /^Browser$/ })
  const browserPosition = (await browserTab.boundingBox())!
  const primaryBody = (await frame.locator('[data-pane-slot="primary"]').boundingBox())!
  await page.mouse.move(browserPosition.x + browserPosition.width / 2, browserPosition.y + browserPosition.height / 2)
  await page.mouse.down()
  await page.mouse.move(primaryBody.x + primaryBody.width / 2, primaryBody.y + primaryBody.height - 15, { steps: 16 })
  const preview = frame.locator('[data-component="side-pane-split-drop-preview"]')
  await expect(preview).toHaveAttribute("data-edge", "below")
  const planned = (await preview.boundingBox())!
  await page.mouse.up()
  await expect(frame.locator('[data-tool-group="secondary"] [data-tool-tab="browser"]')).toBeVisible()
  await expect.poll(async () => Math.abs(((await browser.boundingBox())?.x ?? 0) - planned.x)).toBeLessThan(1)
  await expect.poll(async () => Math.abs(((await browser.boundingBox())?.y ?? 0) - planned.y - 36)).toBeLessThan(1)
  await frame
    .locator('[data-tool-tab="browser"]')
    .getByRole("button", { name: /^Browser$/ })
    .press("Shift+F10")
  await page.getByRole("menuitem", { name: /Move to Other Group.*Terminal/ }).click()
  await expect(browser).toHaveAttribute("data-pane-slot", "fourth")
  await expect(divider).toHaveCount(1)
  const tabToDock = page.locator('[data-tool-tab="browser"] button').first()
  const dockSource = (await tabToDock.boundingBox())!
  const dockTarget = (await frame.locator('[data-pane-slot="primary"]').boundingBox())!
  await page.mouse.move(dockSource.x + dockSource.width / 2, dockSource.y + dockSource.height / 2)
  await page.mouse.down()
  await page.mouse.move(dockTarget.x + dockTarget.width / 2, dockTarget.y + dockTarget.height / 2, { steps: 16 })
  const merge = frame.locator('[data-component="side-pane-merge-drop-preview"]')
  await expect(merge).toContainText(/Move to this group|移入此组/)
  await page.mouse.up()
  await expect(merge).toHaveCount(0)
  await expect(browser).toHaveAttribute("data-pane-slot", "primary")
  await expect(divider).toHaveCount(1)
  expect(await browser.evaluate((element, previous) => element === previous, original)).toBe(true)
})

test("batch tasks pin, unpin, move to a custom group and undo archive", async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 960 })
  await openFixture(page, true, undefined, messages, undefined, true)
  const targets = [companionTask, nestedTask]
  const changes: (number | null)[] = []
  for (const item of targets) {
    await page.route(
      (url) => url.pathname === "/session/" + item.id,
      (route) => {
        if (route.request().method() !== "PATCH") return route.fallback()
        const { time } = route.request().postDataJSON()
        changes.push(time.archived)
        return route.fulfill({ json: { ...item, time: { ...item.time, archived: time.archived ?? undefined } } })
      },
    )
  }
  const select = async () => {
    await page.getByRole("button", { name: "View", exact: true }).first().click()
    await page.getByRole("menuitem", { name: "Select tasks" }).click()
    for (const item of targets) await page.getByRole("checkbox", { name: "Select task " + item.title }).check()
  }
  const rows = page.locator('[data-component="task-row"][data-level="1"]')
  await expect(rows).toHaveCount(3)
  await select()
  await page.getByRole("button", { name: "Pin", exact: true }).click()
  const pinned = page.locator('[data-sidebar-section="pinned"] [data-component="task-row"][data-level="1"]')
  await expect(pinned).toHaveCount(2)
  await select()
  await page.getByRole("button", { name: "Unpin", exact: true }).click()
  await expect(pinned).toHaveCount(0)
  await expect(rows).toHaveCount(3)
  await select()
  await page.getByRole("button", { name: "Label tasks" }).click()
  await page.getByLabel("Label name", { exact: true }).fill("Urgent")
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click()
  await expect(rows.locator('[data-slot="task-label"]')).toHaveCount(2)
  const labels = page.getByRole("combobox", { name: "All labels" })
  await labels.selectOption("Urgent")
  await expect(rows).toHaveCount(2)
  await labels.selectOption("")
  await expect(rows).toHaveCount(3)
  await select()
  await page.getByRole("button", { name: "Move to group" }).click()
  await page.getByRole("textbox", { name: "Group name" }).fill("Sprint review")
  await page.getByRole("button", { name: "Add group" }).click()
  await expect(page.locator('[data-component="batch-move"]')).toHaveCount(0)
  await expect(page.getByText("Sprint review", { exact: true }).first()).toBeVisible()
  await expect(rows).toHaveCount(3)
  await select()
  await page.getByRole("button", { name: "Batch archive" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "Archive" }).click()
  await expect(rows).toHaveCount(1)
  await page.getByRole("button", { name: "Undo", exact: true }).click()
  await expect(rows).toHaveCount(3)
  expect(changes).toEqual([expect.any(Number), expect.any(Number), null, null])
})

test("queued messages reorder without sending and remain editable", async ({ page }) => {
  await openFixture(page, true, undefined, messages, undefined, true)
  await expect(page.getByText("An answer in progress", { exact: true })).toBeVisible()
  await expect(page.locator('[data-task-status="running"]').first()).toBeVisible()
  const draft = page.locator('[data-component="prompt-input"]').first()
  const modes = page.locator('[data-component="followup-mode"] button')
  await expect(modes).toHaveCount(2)
  const positions = () => modes.evaluateAll((items) => items.map((item) => item.getBoundingClientRect().width))
  const widths = await positions()
  await modes.first().click()
  await expect(modes.first()).toHaveAttribute("aria-pressed", "true")
  await modes.last().click()
  await expect(modes.last()).toHaveAttribute("aria-pressed", "true")
  expect(await positions()).toEqual(widths)
  const rows = page.locator('[data-slot="queued-message"]')
  for (const text of ["First note", "Second note"]) {
    await draft.fill(text)
    await draft.press("Enter")
    await expect(rows.filter({ hasText: text })).toBeVisible()
  }
  const toggle = page.locator('[data-slot="queue-toggle"]')
  await toggle.press("Space")
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(toggle).toContainText("First note")
  await expect(rows).toHaveCount(0)
  await toggle.press("Enter")
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await expect(rows).toHaveCount(2)
  const dock = page.locator('[data-component="session-followup-dock"]')
  await dock.evaluate((el) => (el.style.width = "280px"))
  await expect.poll(() => rows.first().evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await dock.evaluate((el) => el.style.removeProperty("width"))
  await rows.last().getByRole("button", { name: "Move earlier" }).click()
  await expect(rows.first()).toContainText("Second note")
  await expect(rows.first().getByRole("button", { name: "Move earlier" })).toBeDisabled()
  await rows.first().getByRole("button", { name: "Move later" }).click()
  await expect(rows.first()).toContainText("First note")
  await rows.last().getByRole("button", { name: "Edit" }).click()
  await expect(draft).toContainText("Second note")
  await expect(rows).toHaveCount(1)
})

test("panel address history supports escape, back, forward and branching", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route("http://localhost:4499/**", (route) => route.fulfill({ contentType: "text/html", body: "page" }))
  await openFixture(page, true)
  const frame = page.locator('[data-component="side-pane-frame"]')
  await frame.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  await frame
    .getByRole("button", { name: /Add panel tab|新增面板标签/ })
    .first()
    .click()
  await page.getByRole("menuitem", { name: /^(Browser|浏览器)$/ }).click()
  const bar = frame.locator('[data-slot="browser-address"]')
  const address = bar.locator("input")
  const visit = async (path: string) => {
    await address.fill("http://localhost:4499/" + path)
    await address.press("Enter")
    await expect(frame.locator("#preview-panel iframe")).toHaveAttribute("src", "http://localhost:4499/" + path)
  }
  await visit("one")
  await visit("two")
  await address.fill("unfinished")
  await address.press("Escape")
  await expect(address).toHaveValue("http://localhost:4499/two")
  const back = bar.getByRole("button", { name: /Navigate back|返回/ })
  const forward = bar.getByRole("button", { name: /Navigate forward|前进/ })
  await back.click()
  await expect(address).toHaveValue("http://localhost:4499/one")
  await forward.click()
  await expect(address).toHaveValue("http://localhost:4499/two")
  await back.click()
  await visit("three")
  await expect(forward).toBeDisabled()
  await frame.screenshot({ path: test.info().outputPath("panel.png") })
})

test("file menu creates one visible terminal at the file directory", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 960 })
  const starts: string[] = []
  const id = "pty_file_fixture"
  await page.routeWebSocket(mock.replace("http", "ws") + "/pty/" + id + "/connect*", (socket) => socket.send("ready"))
  await openFixture(page, false, undefined, messages, { "notes.txt": async () => "hello" }, false, async (route) => {
    const url = new URL(route.request().url())
    if (!url.pathname.startsWith("/pty")) return false
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "POST, PUT, DELETE, GET, OPTIONS",
      "access-control-allow-headers": route.request().headers()["access-control-request-headers"] ?? "*",
    }
    const method = route.request().method()
    if (method === "POST" && url.pathname === "/pty") starts.push(route.request().postDataJSON().cwd)
    const json = url.pathname.endsWith("/connect-token")
      ? { ticket: "fixture" }
      : method === "GET" && url.pathname === "/pty"
        ? []
        : { id, title: "File terminal", status: "running", cwd: directory }
    await route.fulfill({ headers, json })
    return true
  })
  const frame = page.locator('[data-component="side-pane-frame"]')
  await frame.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  await frame.getByRole("treeitem", { name: "notes.txt", exact: true }).click()
  await frame.locator('[data-component="side-pane-file-tab"]').click({ button: "right" })
  await page.getByRole("menuitem", { name: "Open in terminal" }).click()
  await expect(frame.getByRole("tab", { name: "File terminal" })).toBeVisible()
  expect(starts).toEqual([directory + "/"])
})

test("file search stays in the focused editor and saves the edited text", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  let disk = "needle"
  await openFixture(page, false, undefined, messages, { "demo.txt": async () => disk }, false, async (route) => {
    if (new URL(route.request().url()).pathname !== "/file/write") return false
    if (route.request().method() === "POST") disk = route.request().postDataJSON().content
    await route.fulfill({
      headers: {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "POST, OPTIONS",
        "access-control-allow-headers": route.request().headers()["access-control-request-headers"] ?? "*",
      },
      json: true,
    })
    return true
  })
  const frame = page.locator('[data-component="side-pane-frame"]')
  await frame.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  await frame.getByRole("treeitem", { name: "demo.txt", exact: true }).click()
  const content = frame.locator(".cm-content")
  await expect(content).toHaveText("needle")
  await content.click()
  await page.keyboard.press("Control+a")
  await page.keyboard.press("Control+f")
  const query = frame.locator('[data-action="text-find-query"]')
  await expect(query).toBeFocused()
  await expect(query).toHaveValue("needle")
  await expect(frame.locator(".cm-tooltip-autocomplete")).toBeHidden()
  await expect(frame.locator('[data-component="side-pane-file-tab"]')).toHaveText("demo.txt")
  const footer = frame.locator('[data-slot="editor-position"]')
  await expect(footer).toBeVisible()
  expect(await footer.evaluate((node) => node.clientHeight)).toBeLessThanOrEqual(24)
  await frame.screenshot({ path: test.info().outputPath("editor.png") })
  await query.press("Escape")
  await expect(query).toHaveCount(0)
  await page.keyboard.press("Control+End")
  await page.keyboard.insertText(" saved")
  await page.keyboard.press("Control+s")
  await expect.poll(() => disk).toBe("needle saved")
  const composer = page.locator('[data-component="prompt-input"]').first()
  await composer.press("Control+f")
  await expect(query).toHaveCount(0)
})

test("narrow preview lets the workspace tree overlay the editor and dismisses on selection", async ({ page }) => {
  await page.setViewportSize({ width: 940, height: 800 })
  await openFixture(page, false, undefined, messages, {
    "one.txt": async () => "First",
    "two.txt": async () => "Second",
  })
  const panel = page.locator("#side-pane")
  await panel.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  await panel.getByRole("treeitem", { name: "one.txt", exact: true }).click()
  const tree = panel.locator('[data-component="side-pane-file-tree"]')
  await expect(tree).toHaveAttribute("data-overlay", "true")
  await expect(tree).toHaveAttribute("aria-hidden", "true")
  const reopen = async () => {
    await panel
      .getByRole("button", { name: /Add panel tab|新增面板标签/ })
      .first()
      .click()
    await page
      .getByRole("menuitem", { name: /Workspace files|工作区文件/i })
      .first()
      .click()
    await expect(tree).toHaveAttribute("aria-hidden", "false")
  }
  await reopen()
  await tree.getByRole("treeitem", { name: "two.txt", exact: true }).click()
  await expect(tree).toHaveAttribute("aria-hidden", "true")
  await expect(panel.locator(".cm-content:visible").first()).toHaveText("Second")
  await reopen()
  await tree.getByRole("treeitem", { name: "two.txt", exact: true }).press("Escape")
  await expect(tree).toHaveAttribute("aria-hidden", "true")
})

test("panel resize tracks the pointer and resets to responsive width", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openFixture(page, false)
  const panel = page.locator("#side-pane")
  await panel.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  const handle = panel.locator(':scope > [data-component="resize-handle"]')
  const width = async () => Math.round((await panel.boundingBox())!.width)
  await expect.poll(width).toBe(648)
  const box = (await handle.boundingBox())!
  await page.mouse.move(box.x + 2, box.y + 80)
  await page.mouse.down()
  await expect(page.locator("body")).toHaveAttribute("data-resizing", "")
  await expect(panel).toHaveCSS("transition-duration", "0s")
  await page.mouse.move(box.x - 78, box.y + 80)
  await expect.poll(width).toBe(728)
  await page.keyboard.press("Escape")
  await expect(page.locator("body")).not.toHaveAttribute("data-resizing", "")
  await page.mouse.up()
  await expect.poll(width).toBe(648)
  await expect(handle).not.toHaveAttribute("data-dragging", "")
  await page.mouse.move(box.x + 2, box.y + 80)
  await page.mouse.down()
  await page.mouse.move(box.x - 78, box.y + 80)
  await page.mouse.up()
  await expect(page.locator("body")).not.toHaveAttribute("data-resizing", "")
  await handle.press("ArrowRight")
  await expect.poll(width).toBe(712)
  await handle.press("End")
  await expect.poll(width).toBe(864)
  await page.setViewportSize({ width: 1200, height: 900 })
  await expect.poll(width).toBe(720)
  await handle.press("ArrowRight")
  await expect.poll(width).toBe(704)
  await handle.press("Enter")
  await expect.poll(width).toBe(540)
  await handle.press("Home")
  await expect.poll(width).toBe(320)
  await handle.dblclick()
  await expect.poll(width).toBe(540)
  const tree = panel.locator('[data-component="side-pane-file-tree"]')
  const edge = tree.locator('[data-component="resize-handle"]')
  await edge.hover()
  const treeWidth = (await tree.boundingBox())!.width
  const position = (await edge.boundingBox())!
  await page.mouse.down()
  await expect(tree).toHaveCSS("transition-duration", "0s")
  await page.mouse.move(position.x + position.width / 2 + 32, position.y + position.height / 2)
  await expect.poll(async () => (await tree.boundingBox())!.width).toBe(treeWidth + 32)
  await page.mouse.up()
})

test("panel image zoom and reversible edits survive switching files without text writes", async ({ page }) => {
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 800
    canvas.height = 400
    const ctx = canvas.getContext("2d")!
    ctx.fillStyle = "#236ada"
    ctx.fillRect(0, 0, 800, 400)
    ctx.fillStyle = "white"
    ctx.font = "bold 60px sans-serif"
    ctx.fillText("NovaWay", 60, 110)
    ctx.fillStyle = "#ff0000"
    ctx.fillRect(0, 0, 16, 16)
    return canvas.toDataURL().split(",")[1]
  })
  const writes: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/file/write") writes.push(request.url())
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await openFixture(page, false, undefined, messages, {
    "sample.png": async () => png,
    "notes.txt": async () => "memo",
  })
  const panel = page.locator("#side-pane")
  await panel.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  await panel.getByRole("treeitem", { name: "sample.png", exact: true }).click()
  const viewer = panel.locator('[data-component="pane-image-preview"]')
  const img = viewer.locator("img")
  await expect(viewer).toContainText("800 × 400")
  const width = (await img.boundingBox())!.width
  await viewer.locator('[data-action="pane-zoom-out"]').click()
  expect((await img.boundingBox())!.width).toBeLessThan(width)
  await viewer.locator('[data-action="pane-zoom-reset"]').click()
  await expect.poll(async () => (await img.boundingBox())!.width).toBe(800)
  await viewer.locator('[data-action="pane-zoom-fit"]').click()
  await viewer.getByRole("button", { name: "顺时针旋转 90°", exact: true }).click()
  await expect(viewer).toContainText("400 × 800")
  await expect(viewer.locator("a[download]")).toHaveAttribute("download", "sample-edited.png")
  await panel.getByRole("treeitem", { name: "notes.txt", exact: true }).click()
  await expect(panel.locator(".cm-content")).toHaveText("memo")
  await panel.locator('[data-slot="file-switch"] select').selectOption({ label: "sample.png" })
  await expect(viewer).toContainText("400 × 800")
  await viewer.getByRole("button", { name: "撤销上一步" }).click()
  await expect(viewer).toContainText("800 × 400")
  await viewer.getByRole("button", { name: "重做" }).click()
  await expect(viewer).toContainText("400 × 800")
  await viewer.getByRole("button", { name: "撤销上一步" }).click()
  await expect(viewer).toContainText("800 × 400")
  await panel.screenshot({ path: test.info().outputPath("image-preview.png") })
  await viewer.getByRole("button", { name: "水平翻转" }).click()
  await expect(viewer.locator("a[download]")).toBeVisible()
  const [download] = await Promise.all([page.waitForEvent("download"), viewer.locator("a[download]").click()])
  expect(download.suggestedFilename()).toBe("sample-edited.png")
  const bytes = await (await import("node:fs/promises")).readFile(await download.path())
  expect(bytes.subarray(1, 4).toString()).toBe("PNG")
  const pixels = await page.evaluate(async (data) => {
    const image = new Image()
    image.src = "data:image/png;base64," + data
    await image.decode()
    const canvas = document.createElement("canvas")
    canvas.width = image.width
    canvas.height = image.height
    const ctx = canvas.getContext("2d")!
    ctx.drawImage(image, 0, 0)
    return [image.width, image.height, ...ctx.getImageData(795, 5, 1, 1).data]
  }, bytes.toString("base64"))
  expect(pixels).toEqual([800, 400, 255, 0, 0, 255])
  await viewer.getByRole("button", { name: "还原" }).click()
  await expect(viewer.locator("a[download]")).toHaveCount(0)
  expect(writes).toEqual([])
})

test("panel PDF tools use bounded page numbers and percent zoom", async ({ page }) => {
  const { PDFDocument } = await import("pdf-lib")
  const doc = await PDFDocument.create()
  doc.addPage().drawText("First")
  doc.addPage().drawText("Second")
  const pdf = await doc.saveAsBase64()
  await page.setViewportSize({ width: 1440, height: 900 })
  await openFixture(page, false, undefined, messages, { "guide.pdf": async () => pdf })
  const panel = page.locator("#side-pane")
  await panel.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  await panel.getByRole("treeitem", { name: "guide.pdf", exact: true }).click()
  await panel.locator('[data-action="toggle-pdf-compat-tools"]').click()
  const input = panel.locator('[data-slot="pane-pages"] input')
  await expect(input).toBeEnabled()
  await input.fill("99")
  await input.press("Enter")
  await expect(input).toHaveValue("2")
  await expect(panel.locator('[data-slot="pane-pages"] button').last()).toBeDisabled()
  await panel.locator('[data-action="pane-zoom-in"]').click()
  await expect(panel.locator('iframe[title="guide.pdf"]').first()).toHaveAttribute("src", /#page=2&zoom=110$/)
  await panel.locator('[data-slot="pane-pages"] button').first().click()
  await expect(input).toHaveValue("1")
  await panel.locator('[data-action="pane-zoom-fit"]').click()
  await expect(panel.locator('iframe[title="guide.pdf"]').first()).toHaveAttribute("src", /#page=1&view=FitH$/)
})

test("gallery copies preserve originals and navigate from the selected attachment", async ({ page }) => {
  page.setDefaultTimeout(12000)
  await openFixture(page, true, undefined, messages, undefined, true)
  const input = page.locator('[data-component="composer-toolbar"] input[type="file"]').first()
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 200
    canvas.height = 100
    const context = canvas.getContext("2d")!
    context.fillStyle = "white"
    context.fillRect(0, 0, 200, 100)
    return canvas.toDataURL().split(",")[1]
  })
  const buffer = Buffer.from(png, "base64")
  await input.setInputFiles(["one.png", "two.png"].map((name) => ({ name, mimeType: "image/png", buffer })))
  const strip = page.locator('[data-component="prompt-attachments"]')
  const thumbnail = strip.getByAltText("two.png")
  await expect(thumbnail).toBeVisible()
  await thumbnail.evaluate((node) => node.setAttribute("data-before-typing", "true"))
  const composer = page.locator('[data-component="prompt-input"]').first()
  await composer.pressSequentially("Review these screenshots")
  await expect(thumbnail).toHaveAttribute("data-before-typing", "true")
  await thumbnail.click()
  const viewer = page.locator('[data-component="image-preview"]')
  await expect(viewer.getByAltText("two.png")).toBeVisible()
  const thumbs = viewer.locator('[data-slot="image-thumbnails"] button')
  await expect(thumbs).toHaveCount(2)
  await expect(thumbs.nth(1)).toHaveAttribute("aria-current", "true")
  await thumbs.first().click()
  await expect(viewer.getByAltText("one.png")).toBeVisible()
  await thumbs.nth(1).click()
  await expect(viewer.getByAltText("two.png")).toBeVisible()
  await page.keyboard.press("ArrowLeft")
  await expect(viewer.getByAltText("one.png")).toBeVisible()
  await viewer.locator('[data-action="prev"]').click()
  await expect(viewer.getByAltText("two.png")).toBeVisible()
  await viewer.locator('[data-action="edit"]').click()
  const canvas = viewer.locator("canvas")
  const pixel = () => canvas.evaluate((node) => [...node.getContext("2d")!.getImageData(100, 50, 1, 1).data])
  await viewer.getByRole("button", { name: /Remove solid background|移除纯色背景/ }).click()
  expect((await pixel())[3]).toBe(0)
  await viewer.getByRole("button", { name: /Undo|撤销/ }).click()
  expect(await pixel()).toEqual([255, 255, 255, 255])
  const rect = (await canvas.boundingBox())!
  await page.mouse.move(rect.x + 30, rect.y + 50)
  await page.mouse.down()
  await page.mouse.move(rect.x + 170, rect.y + 50, { steps: 5 })
  await page.mouse.up()
  expect((await pixel())[1]).toBeLessThan(100)
  await viewer.locator('input[type="number"]').fill("50")
  await viewer.locator('[data-action="attach"]').click()
  await expect(strip.locator("img")).toHaveCount(3)
  await expect(composer).toContainText("Review these screenshots")
  await expect(strip.getByAltText("two-edited.png")).toHaveJSProperty("naturalWidth", 50)
  const green = await strip.getByAltText("two-edited.png").evaluate((image: HTMLImageElement) => {
    const canvas = document.createElement("canvas")
    const context = canvas.getContext("2d")!
    context.drawImage(image, 0, 0)
    return context.getImageData(25, 12, 1, 1).data[1]
  })
  expect(green).toBeLessThan(255)
  await strip.getByAltText("one.png").click()
  await page.keyboard.press("Escape")
  await expect(viewer).toHaveCount(0)
})

test("file shortcuts cycle, close and reopen a large document at its old position", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await openFixture(page, true, undefined, messages, {
    "large.txt": async () => "indexed line\n".repeat(100000) + "final record",
    "second.txt": async () => "second document",
  })
  const pane = page.locator("#side-pane")
  await pane.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  const tabs = pane.locator('[data-component="side-pane-file-tab"]')
  const start = Date.now()
  await pane.getByRole("treeitem", { name: "large.txt", exact: true }).click()
  await expect(pane.locator(".cm-line").first()).toHaveText("indexed line")
  console.info("100001 line file open ms", Date.now() - start)
  await pane.getByRole("treeitem", { name: "second.txt", exact: true }).click()
  await expect(tabs).toHaveCount(2)
  await page.keyboard.press("Control+PageUp")
  await expect(tabs.first()).toHaveAttribute("data-active", "true")
  await tabs.first().click({ button: "middle" })
  await expect(tabs).toHaveCount(1)
  await page.keyboard.press("Control+Shift+o")
  await expect(tabs).toHaveCount(2)
  await expect(tabs.first()).toContainText("large.txt")
  await expect(tabs.first()).toHaveAttribute("data-active", "true")
  await pane.locator(".cm-content").press("Control+End")
  await expect(pane.locator(".cm-line").last()).toHaveText("final record")
})

test("file watcher skips evicted previews and refreshes the current file", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  const files = Array.from({ length: 42 }, (_, i) => "cache-" + String(i).padStart(2, "0") + ".txt")
  const reads = new Map<string, number>()
  const previews = Object.fromEntries(files.map((file) => [file, async () => {
    const count = (reads.get(file) ?? 0) + 1
    reads.set(file, count)
    return file + " version " + count
  }]))
  await openFixture(page, true, undefined, messages, previews)
  const pane = page.locator("#side-pane")
  await pane.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  const tabs = pane.locator('[data-component="side-pane-file-tab"]')
  const line = pane.locator(".cm-line").first()
  for (const file of files) {
    await pane.getByRole("treeitem", { name: file, exact: true }).click()
    await expect(line).toHaveText(file + " version 1")
    if (file === files.at(-1)) break
    await tabs.first().click({ button: "middle" })
    await expect(tabs).toHaveCount(0)
  }
  const first = files[0]!
  const last = files.at(-1)!
  await page.evaluate((paths) => {
    for (const file of paths) {
      window.interactionFixture!.push({ type: "file.watcher.updated", properties: { file, event: "change" } })
    }
  }, [first, last])
  await expect.poll(() => reads.get(last)).toBe(2)
  expect(reads.get(first)).toBe(1)
  await pane.getByRole("treeitem", { name: last, exact: true }).press("Home")
  await pane.getByRole("treeitem", { name: first, exact: true }).click()
  await expect(line).toHaveText(first + " version 2")
})

test("file load errors retry the same path and keep the tab", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  let available = false
  await openFixture(
    page,
    true,
    undefined,
    messages,
    { "retry.txt": async () => "recovered content" },
    false,
    async (route) => {
      const url = new URL(route.request().url())
      if (
        available ||
        url.pathname !== "/file/content" ||
        url.searchParams.get("path") !== "retry.txt" ||
        route.request().method() !== "GET"
      )
        return false
      await route.fulfill({
        status: 404,
        headers: { "access-control-allow-origin": "*" },
        json: { data: { message: "unavailable" } },
      })
      return true
    },
  )
  const panel = page.locator("#side-pane")
  await panel.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  await panel.getByRole("treeitem", { name: "retry.txt", exact: true }).click()
  const retry = panel.locator('[role="alert"] .nw-panel-action')
  await expect(retry).toBeVisible()
  available = true
  await retry.click()
  await expect(panel.locator(".cm-content")).toHaveText("recovered content")
  await expect(panel.locator('[data-component="side-pane-file-tab"]')).toHaveCount(1)
})

test("compact code menu groups commands and hides unavailable file actions", async ({ page }) => {
  page.setDefaultTimeout(12000)
  await page.setViewportSize({ width: 1600, height: 900 })
  await openFixture(page, true, undefined, messages, { "admin.html": async () => "<h1>test</h1>" })
  const pane = page.locator('[data-component="side-pane-frame"]')
  await pane.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  await pane.getByRole("treeitem", { name: "admin.html", exact: true }).click()
  const header = pane.locator('[data-component="file-preview-header"]')
  await expect(header).toContainText("admin.html")
  await expect(header.locator('[data-action="file-preview-save"]')).toHaveCount(0)
  await header.locator('[data-action="file-more"]').click()
  await expect(page.getByText("增加缩进", { exact: true })).toBeHidden()
  await page.getByText("代码编辑", { exact: true }).hover()
  await expect(page.getByText("增加缩进", { exact: true })).toBeVisible()
})

test("sent gallery skips document attachments and supports keyboard opening", async ({ page }) => {
  page.setDefaultTimeout(12000)
  const history = structuredClone(messages)
  const user = history.at(-2)!
  const url =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=="
  const files = ["left.png", "notes.txt", "right.png"].map((filename, i) => ({
    id: "part_perf_31_file" + i,
    messageID: user.info.id,
    sessionID,
    type: "file",
    filename,
    mime: i === 1 ? "text/plain" : "image/png",
    url: i === 1 ? "data:text/plain,hello" : url,
  }))
  Object.assign(user, { parts: [...user.parts, ...files] })
  await openFixture(page, true, undefined, history)
  const right = page.locator('[data-slot="user-message-attachment"]').filter({ has: page.getByAltText("right.png") })
  await right.press("Enter")
  const viewer = page.locator('[data-component="image-preview"]')
  await expect(viewer.getByAltText("right.png")).toBeVisible()
  await viewer.locator('[data-action="next"]').click()
  await expect(viewer.getByAltText("left.png")).toBeVisible()
  await expect(viewer).toContainText("1 / 2")
  await expect(viewer.locator('[data-action="attach"]')).toHaveCount(0)
})

test("gallery zoom follows the pointer, pans and resets when switching images", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openFixture(page, true, undefined, messages, undefined, true)
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 2400
    canvas.height = 1600
    return canvas.toDataURL().split(",")[1]
  })
  const buffer = Buffer.from(png, "base64")
  const input = page.locator('[data-component="composer-toolbar"] input[type="file"]').first()
  await input.setInputFiles(["wide.png", "other.png"].map((name) => ({ name, mimeType: "image/png", buffer })))
  await page.locator('[data-component="prompt-attachments"]').getByAltText("wide.png").click()
  const body = page.locator('[data-slot="image-preview-body"]')
  const image = body.getByAltText("wide.png")
  await expect(image).toHaveJSProperty("naturalWidth", 2400)
  const box = (await image.boundingBox())!
  const x = box.x + box.width * 0.6
  const y = box.y + box.height * 0.4
  await page.mouse.move(x, y)
  await page.keyboard.down("Control")
  await page.mouse.wheel(0, -160)
  await page.keyboard.up("Control")
  await expect(image).toHaveAttribute("data-zoomed", "true")
  const zoom = (await image.boundingBox())!
  expect(zoom.width).toBeGreaterThan(box.width)
  expect(Math.abs(zoom.x + zoom.width * 0.6 - x)).toBeLessThan(2)
  expect(Math.abs(zoom.y + zoom.height * 0.4 - y)).toBeLessThan(2)
  const before = await body.evaluate((el) => el.scrollTop)
  await page.mouse.down()
  await page.mouse.move(x, y - 60, { steps: 4 })
  await page.mouse.up()
  await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(before + 50)
  await page.keyboard.press("ArrowRight")
  await expect(body.getByAltText("other.png")).toHaveAttribute("data-zoomed", "false")
  await expect(body).toHaveJSProperty("scrollTop", 0)
})

test("file search keeps focus and cycles forward and backward without changing the document", async ({ page }) => {
  page.setDefaultTimeout(15000)
  await page.setViewportSize({ width: 1450, height: 900 })
  await openFixture(page, false, undefined, messages, { "find.txt": async () => "one two one two one" })
  const panel = page.locator('[data-component="side-pane-frame"]')
  await panel.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  await panel.getByRole("treeitem", { name: "find.txt", exact: true }).click()
  const content = panel.locator(".cm-content")
  await expect(content).toHaveText("one two one two one")
  await content.click()
  await page.keyboard.press("Control+Home")
  await page.keyboard.press("Control+f")
  const input = panel.locator('[data-action="text-find-query"]')
  await input.fill("one")
  const status = panel.locator('[data-component="preview-find"] [role="status"]')
  for (const [key, count] of [
    ["Enter", "1/3"],
    ["Enter", "2/3"],
    ["Shift+Enter", "1/3"],
    ["Shift+Enter", "3/3"],
    ["Enter", "1/3"],
  ]) {
    await page.keyboard.press(key)
    await expect(input).toBeFocused()
    await expect(status).toHaveText(count)
  }
  await page.keyboard.press("Escape")
  await expect(content).toBeFocused()
  await expect(content).toHaveText("one two one two one")
})

test("sidebar arrow navigation moves focus without switching the conversation", async ({ page }) => {
  page.setDefaultTimeout(15000)
  await openFixture(page, true, undefined, messages, undefined, true)
  const scroll = page.locator('[data-slot="sidebar-task-scroll"]').first()
  const titles = scroll.locator('button[data-slot="task-title"]')
  await expect(titles.nth(1)).toBeVisible()
  await titles.first().hover()
  const preview = page.locator('[data-slot="task-preview"]')
  await expect(preview).toBeVisible()
  await expect(preview.locator('[data-slot="task-preview-meta"]')).toBeInViewport()
  await page.screenshot({ path: test.info().outputPath("sidebar-preview.png"), animations: "disabled" })
  await page.keyboard.press("Escape")
  await expect(preview).toHaveCount(0)
  await titles.first().focus()
  await page.keyboard.press("ArrowDown")
  await expect(titles.nth(1)).toBeFocused()
  await page.keyboard.press("ArrowUp")
  await expect(titles.first()).toBeFocused()
  expect(page.url()).toContain(sessionID)
})

test("code outline requests symbols on demand and ignores closed results", async ({ page }) => {
  page.setDefaultTimeout(15000)
  await page.setViewportSize({ width: 1500, height: 900 })
  let requests = 0
  const result = Promise.withResolvers<void>()
  await openFixture(
    page,
    true,
    undefined,
    messages,
    { "demo.ts": async () => "export function hello() {}" },
    false,
    async (route) => {
      if (new URL(route.request().url()).pathname !== "/lsp/document-symbols") return false
      const headers = {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "POST, OPTIONS",
        "access-control-allow-headers": route.request().headers()["access-control-request-headers"] ?? "*",
      }
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers }).then(() => true)
      requests++
      const first = requests === 1
      if (first) await result.promise
      await route.fulfill({ headers, json: [{ name: first ? "Stale symbol" : "Fresh symbol" }] })
      return true
    },
  )
  const panel = page.locator('[data-component="side-pane-frame"]')
  await panel.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
  await panel.getByRole("treeitem", { name: "demo.ts", exact: true }).click()
  await expect(panel.locator(".cm-content")).toContainText("hello")
  const open = async () => {
    await panel.locator('[data-action="file-more"]').click()
    await page.getByText("导航与搜索", { exact: true }).hover()
    await page.getByText("符号大纲", { exact: true }).click()
  }
  expect(requests).toBe(0)
  try {
    await open()
    await expect.poll(() => requests).toBe(1)
    await panel.locator('[data-action="markdown-outline-jump"]').first().click()
    await open()
    await expect(panel.getByText("Fresh symbol")).toBeVisible()
  } finally {
    result.resolve()
  }
  await expect(panel.getByText("Stale symbol")).toHaveCount(0)
  expect(requests).toBe(2)
})
