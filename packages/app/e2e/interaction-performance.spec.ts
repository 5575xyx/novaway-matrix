import { expect, test, type Page } from "@playwright/test"

test.describe.configure({ timeout: 120_000 })

const mock = "http://127.0.0.1:4474"
const directory = "/interaction-performance"
const slug = Buffer.from(directory).toString("base64url")
const sessionID = "ses_perf_main"
const childID = "ses_perf_child"
const turnCount = 32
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
const project = {
  id: "performance",
  worktree: directory,
  sandboxes: [],
  time: { created: now },
  icon: { color: "blue" },
}
const messages = Array.from({ length: turnCount }, (_, index) => {
  const key = `perf_${String(index).padStart(2, "0")}`
  const user = `msg_${key}_a`
  const assistant = `msg_${key}_b`
  const created = now - (turnCount - index) * 1000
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
}).flat()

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
) {
  let archiveCalls = 0
  await page.addInitScript(
    ({ mock, directory }) => {
      localStorage.setItem("novaway.settings.dat:defaultServerUrl", mock)
      localStorage.setItem(
        "novaway.global.dat:server",
        JSON.stringify({
          list: [{ type: "http", http: { url: mock } }],
          projects: { local: [{ worktree: directory, expanded: true }] },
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
    { mock, directory },
  )
  await page.route(`${mock}/**`, async (route) => {
    const url = new URL(route.request().url())
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": route.request().headers()["access-control-request-headers"] ?? "*",
    }
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers })
    const json = (data: unknown) => route.fulfill({ headers, json: data })
    switch (url.pathname) {
      case "/global/health":
        return json({ healthy: true, version: "0.0.0-test", sessionLibrary: "perf" })
      case "/project":
        return json([project])
      case "/project/current":
        return json(project)
      case "/session":
        return json(
          (url.searchParams.get("directory") ?? route.request().headers()["x-novaway-directory"]) === directory
            ? [rootTask, childTask]
            : [],
        )
      case "/experimental/session":
        if (url.searchParams.get("archived") === "true") archiveCalls++
        return json([])
      case `/session/${sessionID}`:
        return json(rootTask)
      case `/session/${childID}`:
        return json(childTask)
      case `/session/${sessionID}/message`:
        return json(longChat ? history : [])
      case `/session/${sessionID}/team`:
      case `/session/${childID}/team`:
        return json({ members: [], tasks: [] })
      case "/path":
        return json({ home: "/", config: "/", state: "/", worktree: directory, directory })
      case "/provider":
        return json({ all: [], connected: [], default: {} })
      case "/session/status":
        return json(longChat ? { [sessionID]: { type: "busy" } } : {})
      case "/config":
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
  await page.goto(`/${slug}/session/${sessionID}`, { waitUntil: "domcontentloaded" })
  return { archiveCalls: () => archiveCalls }
}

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
  await page.mouse.move(x, y)
  await page.mouse.down()
  try {
    await page.mouse.move(x + 48, y)
    await expect(panel).not.toHaveCSS("transition-property", "width")
    await expect(nav).not.toHaveCSS("transition-property", "width")
    await expect.poll(() => panel.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(before)
  } finally {
    await page.mouse.up()
  }
  await expect(panel).toHaveCSS("transition-property", "width")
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

test("only the visible sidebar mounts its tasks; drawer and desktop share collapse and archive state", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const fixture = await openFixture(page)
  const desktop = page.locator('[data-component="sidebar-nav-desktop"]')
  const mobile = page.locator('[data-component="sidebar-nav-mobile"]')
  const child = page.locator(`${taskRow}[data-level="2"]`).filter({ hasText: "Child performance task" })
  await expect(child).toBeVisible({ timeout: 40_000 })
  await expect(mobile).toHaveCount(0)
  await expect.poll(fixture.archiveCalls, { timeout: 30_000 }).toBe(1)

  const expand = page.locator(`${taskRow}[data-level="1"]`).getByRole("button", { expanded: true })
  await expand.click()
  await expect(child).toHaveCount(0)
  await page.setViewportSize({ width: 1100, height: 800 })
  await expect(desktop).toHaveCount(0)
  await expect(mobile.locator(taskRow)).toHaveCount(0)

  const trigger = page.getByRole("button", { name: /Toggle menu|切换菜单/ }).first()
  await trigger.click()
  await expect(mobile).not.toHaveAttribute("inert", "")
  await expect(mobile).toBeFocused()
  await expect(mobile.locator(`${taskRow}[data-level="1"]`)).toBeVisible()
  await expect(child).toHaveCount(0)
  await mobile.locator(`${taskRow}[data-level="1"]`).locator("button[data-row-action][aria-expanded=false]").click()
  await expect(child).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(trigger).toBeFocused()
  await expect(mobile).toHaveAttribute("inert", "")
  await expect(mobile.locator(taskRow)).toHaveCount(0)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(child).toBeVisible()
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
  await expect(child).toHaveCount(1)
  await today.click()
  await expect(child).toHaveCount(0)
  await today.click()
  await expect(child).toBeVisible()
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

  await expect(page.locator(`${taskRow} [data-task-status="running"]`)).toHaveCount(1)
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
  const open = page.getByTitle(/Toggle side pane|切换 Side Pane/)
  const close = pane.getByRole("button", { name: /Collapse side pane|折叠侧栏/ })
  if ((await pane.getAttribute("data-open")) === "true") await close.click()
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
  await close.click()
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
  const original = "```js\nconst LiveStart = 1\n"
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
          delta: '```\n\n**Final rich reply**\n\n<span data-safety-probe onclick="void 0">Safe markup</span>',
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
})

test("blank virtual viewport degrades to bounded, navigable history", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 })
  await openFixture(page, true)
  const viewport = page.locator('[data-component="message-timeline"] .scroll-view__viewport')
  const latest = viewport.getByText("An answer in progress", { exact: true })
  await expect(latest).toBeInViewport({ timeout: 40_000 })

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
  await expect(page.locator(`${taskRow} [data-task-status="running"]`)).toHaveCount(1)
  const initialScans = await page.locator("html").getAttribute("data-history-preview-scans")
  expect(Number(initialScans)).toBe(turnCount - 1)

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
      const injectionStarted = performance.now()
      let lastDeltaSentAt = injectionStarted
      const tailRendered = new Promise<{ time: number; finalDeltaToPaintMs: number }>((resolve) => {
        const finish = (time: number) => {
          observer.disconnect()
          longFrameObserver?.disconnect()
          clearTimeout(timeout)
          resolve({ time, finalDeltaToPaintMs: time - lastDeltaSentAt })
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
          if (frames >= 60) resolve()
          else requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
      for (const delta of chunks) {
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
      } else {
        lastDeltaSentAt = performance.now()
      }
      const injectionMs = performance.now() - injectionStarted
      const tail = await tailRendered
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
        finalDeltaToPaintMs: tail.finalDeltaToPaintMs,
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
    finalDeltaToPaintMs: sample.finalDeltaToPaintMs,
    renderedTurns: await viewport.locator('[data-timeline-row="UserMessage"]').count(),
  })
  if (cpuThrottleRate <= 4) {
    expect(sample.p95FrameMs).toBeLessThan(50)
    expect(sample.maxFrameMs).toBeLessThan(100)
    expect(Math.max(0, ...sample.longTasks.map((task) => task.duration))).toBeLessThan(100)
  } else if (cpuThrottleRate <= 8) {
    expect(sample.p95FrameMs).toBeLessThan(75)
    expect(sample.maxFrameMs).toBeLessThan(100)
    expect(sample.finalDeltaToPaintMs).toBeLessThan(100)
    expect(Math.max(0, ...sample.longTasks.map((task) => task.duration))).toBeLessThan(80)
  }
})
