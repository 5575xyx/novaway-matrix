import { expect, test, type Page } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"

// Use Playwright's pinned browser so goal-mode E2E behavior is consistent across developer machines and CI.
test.use({ video: "off" })
test.describe.configure({ timeout: 120_000 })

let directory: string

let rejectPlan = false
let onPlan: (() => Promise<void>) | undefined
const planner = createServer(async (req, res) => {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk)
  const prompt = Buffer.concat(chunks).toString()
  if (prompt.includes("interrupt-clock-fixture") && JSON.parse(prompt).stream) {
    res.writeHead(200, { "Content-Type": "text/event-stream" })
    res.write(
      'data: {"id":"hold","object":"chat.completion.chunk","created":1,"model":"test","choices":[{"index":0,"delta":{"role":"assistant","content":"Working on clock test"}}]}\n\n',
    )
    return
  }
  if (prompt.includes("durable task planner")) await onPlan?.()
  const tasks =
    rejectPlan || !prompt.includes("durable task planner")
      ? []
      : [
          {
            key: "inspect",
            title: "Inspect project",
            objective: "Read config",
            tool: "read",
            input: { filePath: join(directory, "novaway.json") },
          },
        ]
  res.setHeader("Content-Type", "application/json")
  res.end(
    JSON.stringify({
      id: "fixture",
      object: "chat.completion",
      created: 1,
      model: "test",
      choices: [
        { index: 0, message: { role: "assistant", content: JSON.stringify({ tasks }) }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
    }),
  )
})

test.afterAll(() => {
  planner.close()
})

test.beforeAll(async ({}, testInfo) => {
  // Keep the fixture inside Playwright output; Windows may retain open server handles.
  mkdirSync(testInfo.project.outputDir, { recursive: true })
  directory = mkdtempSync(join(testInfo.project.outputDir, "goal-mode-workspace-")).replaceAll("\\", "/")
  await new Promise<void>((resolve) => planner.listen(0, "127.0.0.1", resolve))
  const addr = planner.address()
  if (!addr || typeof addr === "string") throw new Error("Missing planner port")
  writeFileSync(
    join(directory, "novaway.json"),
    JSON.stringify({
      model: "test/test",
      provider: {
        test: {
          name: "Test",
          npm: "@ai-sdk/openai-compatible",
          env: [],
          models: { test: { name: "Goal fixture", limit: { context: 100000, output: 8000 } } },
          options: { baseURL: "http://127.0.0.1:" + addr.port + "/v1", apiKey: "fixture" },
        },
      },
    }),
  )
  execFileSync("git", ["init", "-q", directory])
  execFileSync("git", [
    "-C",
    directory,
    "-c",
    "user.name=NovaWay E2E",
    "-c",
    "user.email=e2e@example.test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "-qm",
    "goal mode fixture",
  ])
})

function workspaceRootSlug() {
  return Buffer.from(directory, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

async function registerWorkspace(page: Page) {
  const model = {
    id: "test",
    providerID: "test",
    name: "Goal fixture",
    api: { id: "test", url: "", npm: "" },
    capabilities: { input: { text: true }, output: { text: true }, toolcall: true },
    limit: { context: 100000, output: 8000 },
  }
  await page.route(/\/provider(\?|$)/, (route) =>
    route.fulfill({
      json: {
        all: [{ id: "test", name: "Goal fixture", source: "config", env: [], options: {}, models: { test: model } }],
        connected: ["test"],
        default: { test: "test" },
      },
    }),
  )
  await page.route(/\/(agent|app\/agents)(\?|$)/, (route) =>
    route.fulfill({
      json: [
        { name: "build", mode: "primary", model: { providerID: "test", modelID: "test" }, permission: [], options: {} },
      ],
    }),
  )
  await page.addInitScript(
    ({ directory, serverURL }) => {
      const value = JSON.stringify({
        list: [serverURL],
        projects: { local: [{ worktree: directory, expanded: true }] },
        lastProject: { local: directory },
      })
      localStorage.setItem("novaway.global.dat:server", value)
      localStorage.setItem("novaway.global.dat:server.v3", value)
    },
    {
      directory,
      serverURL: `http://${process.env.PLAYWRIGHT_SERVER_HOST ?? "127.0.0.1"}:${process.env.PLAYWRIGHT_SERVER_PORT ?? "4096"}`,
    },
  )
}

async function enableLongTask(page: Page) {
  const toggle = page.locator('[data-action="prompt-goal-long-task"]')
  await expect(async () => {
    const budget = page.locator('[aria-controls="prompt-goal-budget-listbox"]')
    if (await budget.isVisible()) return
    if (!(await page.locator('[data-action="prompt-goal-config"]').isVisible())) await enableGoal(page)
    if (!(await toggle.isVisible())) await page.locator('[data-action="prompt-goal-config"]').click({ timeout: 2000 })
    await toggle.click({ timeout: 2500 })
    await expect(budget).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 30000 })
}

async function ensureMenu(page: Page) {
  const goal = page.locator('[data-action="prompt-goal-mode"]')
  await expect(async () => {
    if (!(await goal.isVisible())) await page.locator('[data-action="prompt-add"]').click({ timeout: 2000 })
    await expect(goal).toBeVisible({ timeout: 1500 })
  }).toPass({ timeout: 30000 })
}

async function enableGoal(page: Page) {
  const config = page.locator('[data-action="prompt-goal-config"]')
  await expect(async () => {
    if (await config.isVisible()) return
    await ensureMenu(page)
    await page.locator('[data-action="prompt-goal-mode"]').click({ timeout: 2500 })
    await expect(config).toBeVisible({ timeout: 2000 })
  }).toPass({ timeout: 15000 })
}

async function selectMenuItem(page: Page, item: ReturnType<Page["locator"]>) {
  await expect(async () => {
    if (!(await item.isVisible())) await page.locator('[data-action="prompt-add"]').click({ timeout: 2000 })
    await item.click({ timeout: 3000 })
  }).toPass({ timeout: 15000 })
}

async function openGoalMenu(page: Page, sessionID?: string, beforeOpen?: () => Promise<unknown>) {
  const diagnostics = {
    pageErrors: [] as string[],
    consoleErrors: [] as string[],
    failedRequests: [] as string[],
    documentResponses: [] as string[],
    pendingRequests: new Set<string>(),
    navigationError: "",
  }
  page.on("pageerror", (error) => diagnostics.pageErrors.push(error.message))
  page.on("console", (message) => {
    if (message.type() === "error") diagnostics.consoleErrors.push(message.text())
  })
  page.on("request", (request) => diagnostics.pendingRequests.add(`${request.method()} ${request.url()}`))
  page.on("requestfinished", (request) => diagnostics.pendingRequests.delete(`${request.method()} ${request.url()}`))
  page.on("requestfailed", (request) => {
    diagnostics.pendingRequests.delete(`${request.method()} ${request.url()}`)
    diagnostics.failedRequests.push(`${request.method()} ${request.url()}: ${request.failure()?.errorText}`)
  })
  page.on("response", (response) => {
    if (response.request().isNavigationRequest()) {
      diagnostics.documentResponses.push(`${response.status()} ${response.url()}`)
    }
  })

  await registerWorkspace(page)
  const url = `/${workspaceRootSlug()}/session${sessionID ? `/${sessionID}` : ""}`
  await page.goto(url, { waitUntil: "commit", timeout: 15_000 }).catch((error: Error) => {
    diagnostics.navigationError = error.message
  })
  const prompt = page.locator('[data-component="prompt-input"]')
  await expect
    .poll(
      async () => {
        if (await prompt.isVisible()) return "ready"
        return JSON.stringify({
          url: page.url(),
          title: await page.title(),
          documentReadyState: await page.evaluate(() => document.readyState),
          bodyHtml: (
            await page
              .locator("body")
              .innerHTML()
              .catch(() => "<unavailable>")
          ).slice(0, 1000),
          bodyText: (
            await page
              .locator("body")
              .innerText()
              .catch(() => "<unavailable>")
          ).slice(0, 300),
          ...diagnostics,
          pendingRequests: [...diagnostics.pendingRequests].slice(0, 15),
          pendingRequestCount: diagnostics.pendingRequests.size,
        })
      },
      {
        timeout: 60_000,
        message: "Session prompt should render; last browser state and startup diagnostics are included",
      },
    )
    .toBe("ready")
  const add = page.locator('[data-action="prompt-add"]')
  await expect(add).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole("button", { name: "Goal fixture", exact: true })).toBeVisible({ timeout: 30000 })
  await beforeOpen?.()
  const goal = page.locator('[data-action="prompt-goal-mode"]')
  await ensureMenu(page)
  return goal
}

test("/goal opens goal mode from the composer", async ({ page }) => {
  await openGoalMenu(page)
  await page.keyboard.press("Escape")
  const editor = page.locator('[data-component="prompt-input"]')
  await editor.click()
  await editor.pressSequentially("/goal")
  await expect(page.locator('[data-slash-id="prompt.goal"]')).toBeVisible()
  await editor.press("Enter")
  await expect(page.locator('[data-action="prompt-goal-config"]')).toBeVisible()
})

test("the slash menu opens on / and filters localized command names", async ({ page }) => {
  await openGoalMenu(page)
  await page.keyboard.press("Escape")
  const editor = page.locator('[data-component="prompt-input"]')
  await editor.click()
  await editor.pressSequentially("/")
  const goal = page.locator('[data-slash-id="prompt.goal"]')
  await expect(goal).toBeVisible()
  await expect(goal).toContainText("目标模式")
  await editor.pressSequentially("目标")
  await expect(goal).toBeVisible()
  await expect(page.locator('[data-slash-id="workspace.toggle"]')).toHaveCount(0)
  await editor.press("Enter")
  await expect(page.locator('[data-action="prompt-goal-config"]')).toBeVisible()
})

test("slash categories open submenus without inserting a command until selection", async ({ page }, testInfo) => {
  await page.route(/\/command(\?|$)/, (route) =>
    route.fulfill({
      json: [
        { name: "review", source: "command" },
        { name: "pdf-tools", source: "skill", description: "Read PDF files" },
        { name: "slides", source: "skill", description: "Create a presentation" },
        {
          name: "operations-suite_operations-workbench-check",
          source: "skill",
          description: "Check the installed Operations Workbench Agent and Skills.",
        },
        {
          name: "office-suite_office-workbench-check",
          source: "skill",
          description: "Check the installed Office Workbench tools and scripts.",
        },
        { name: "docs.lookup", source: "mcp", description: "Search documentation" },
        { name: "translate", source: "command", description: "Translate text" },
      ].map((item) => ({ ...item, template: "", hints: [] })),
    }),
  )
  await openGoalMenu(page)
  await page.keyboard.press("Escape")
  const editor = page.locator('[data-component="prompt-input"]')
  const menu = page.locator('[data-component="slash-menu"]')
  const row = (id: string) => menu.locator('[data-slash-id="' + id + '"]')
  await editor.click()
  await editor.pressSequentially("/")
  await expect(row("category.skill")).toContainText("技能2")
  await expect(row("category.mcp")).toContainText("MCP")
  await expect(row("category.agent")).toHaveCount(0)
  await expect(row("custom.review")).toContainText("审查代码改动")
  await expect(menu.locator('[data-slash-id^="custom."]')).toHaveCount(2)
  await menu.screenshot({ path: testInfo.outputPath("slash-root.png") })
  await row("category.skill").click()
  await expect(editor).toHaveText("/")
  await expect(row("custom.pdf-tools")).toContainText("Read PDF files")
  await expect(row("custom.operations-suite_operations-workbench-check")).toHaveCount(0)
  await expect(row("custom.office-suite_office-workbench-check")).toHaveCount(0)
  await expect(menu.locator("[data-slash-id]")).toHaveCount(2)
  await menu.screenshot({ path: testInfo.outputPath("slash-skills.png") })
  await menu.locator('[data-slash-group="mcp"]').click()
  await expect(row("custom.docs.lookup")).toContainText("Search documentation")
  await expect(row("custom.pdf-tools")).toHaveCount(0)
  await menu.locator('[data-action="slash-back"]').click()
  await expect(row("custom.translate")).toContainText("翻译改动内容")
  await editor.press("Escape")
  await editor.press("ControlOrMeta+a")
  await editor.press("Delete")
  await editor.pressSequentially("/")
  await expect(row("category.skill")).toBeVisible()
  await row("category.skill").hover()
  await editor.press("ArrowRight")
  await expect(row("custom.slides")).toBeVisible()
  await editor.pressSequentially("slide")
  await expect(row("custom.pdf-tools")).toHaveCount(0)
  await editor.press("Enter")
  await expect(editor).toHaveText("/slides")
  await expect(menu).toHaveCount(0)
  await editor.press("ControlOrMeta+a")
  await editor.pressSequentially("/docs.lookup")
  await row("custom.docs.lookup").click()
  await expect(editor).toHaveText("/docs.lookup")
  await expect(menu).toHaveCount(0)
})

test("normalizing the workspace URL keeps the draft and goal configuration mounted", async ({ page }) => {
  const release = Promise.withResolvers<void>()
  const canonical = directory.includes(":/") ? directory.replaceAll("/", "\\") : directory + "/"
  await page.route(/\/path\?/, async (route) => {
    if (!new URL(route.request().url()).searchParams.has("directory")) return route.continue()
    await release.promise
    await route.fulfill({ json: { directory: canonical, worktree: canonical, state: "", home: "", config: "" } })
  })
  await openGoalMenu(page)
  await enableGoal(page)
  const editor = page.locator('[data-component="prompt-input"]')
  await editor.fill("Keep this draft")
  const node = await editor.elementHandle()
  release.resolve()
  const slug = Buffer.from(canonical).toString("base64url")
  await page.waitForURL((url) => url.pathname.startsWith("/" + slug + "/session"))
  expect(await node.evaluate((el) => el.isConnected)).toBe(true)
  await expect(editor).toHaveText("Keep this draft")
  await expect(page.locator('[data-action="prompt-goal-config"]')).toBeVisible()
})

test("/goal submits the objective without the command and pauses it", async ({ page }) => {
  const server = "http://127.0.0.1:" + (process.env.PLAYWRIGHT_SERVER_PORT ?? "4096")
  const response = await fetch(server + "/session", {
    method: "POST",
    headers: { "content-type": "application/json", "x-novaway-directory": directory },
    body: JSON.stringify({ title: "Goal slash submission" }),
  })
  const session = await response.json()
  await page.route("**/prompt_async*", (route) => route.fulfill({ status: 204 }))
  await openGoalMenu(page, session.id)
  await page.keyboard.press("Escape")
  const editor = page.locator('[data-component="prompt-input"]')
  const enter = async (text: string) => {
    await editor.click()
    await editor.fill(text)
    await expect(editor).toHaveText(text)
    await expect(page.locator('[data-action="prompt-submit"]')).toBeEnabled()
    await expect(page.locator('[data-slash-id="prompt.goal"]')).toBeVisible()
    await editor.press("Enter")
  }
  const created = page.waitForResponse((res) => res.url().includes("/goals") && res.request().method() === "POST", {
    timeout: 45000,
  })
  await enter("/goal Verify export")
  const result = await created
  expect(result.request().postDataJSON().description).toBe("Verify export")
  const panel = page.locator('[data-component="prompt-goal-running"]')
  await expect(panel).toContainText("Verify export")
  const releasePause = Promise.withResolvers<void>()
  const pauseStarted = Promise.withResolvers<void>()
  await page.route("**/session/" + session.id + "/goals/**", async (route) => {
    if (route.request().method() === "PATCH" && route.request().postDataJSON()?.status === "paused") {
      pauseStarted.resolve()
      await releasePause.promise
    }
    await route.continue()
  })
  await enter("/goal pause")
  await pauseStarted.promise
  await expect(panel.getByRole("button", { name: /暂停目标|Pause goal/ })).toBeDisabled()
  await expect(panel.getByRole("button", { name: /^(取消|Cancel)$/ })).toBeDisabled()
  releasePause.resolve()
  await expect(panel.getByRole("button", { name: /继续目标|Resume goal/ })).toBeVisible()
  const resume = page.waitForRequest(
    (req) => req.url().includes("/prompt_async") && req.postDataJSON()?.goalResumeOnly,
    { timeout: 15000 },
  )
  await enter("/goal resume")
  expect((await resume).postDataJSON().parts).toEqual([])
})

test("stopping a streamed goal pauses its clock across refreshes", async ({ page }) => {
  const server = "http://127.0.0.1:" + (process.env.PLAYWRIGHT_SERVER_PORT ?? "4096")
  const response = await fetch(server + "/session", {
    method: "POST",
    headers: { "content-type": "application/json", "x-novaway-directory": directory },
    body: JSON.stringify({ title: "Goal stop clock" }),
  })
  const session = await response.json()
  await openGoalMenu(page, session.id)
  await enableGoal(page)
  const editor = page.locator('[data-component="prompt-input"]')
  await editor.fill("interrupt-clock-fixture")
  const submit = page.locator('[data-action="prompt-submit"]')
  await submit.click()
  const panel = page.locator('[data-component="prompt-goal-running"]')
  const clock = panel.locator('[data-component="goal-elapsed"]')
  await expect(page.getByText("Working on clock test", { exact: false }).first()).toBeVisible({ timeout: 45000 })
  const seconds = async () => {
    const match = (await clock.innerText()).match(/(\d+):(\d{2})$/)
    if (!match) throw new Error("Missing goal time")
    return Number(match[1]) * 60 + Number(match[2])
  }
  await expect.poll(seconds).toBeGreaterThan(0)
  const stopped = page.waitForResponse((res) => res.url().includes("/abort") && res.request().method() === "POST")
  await submit.click()
  expect((await stopped).ok()).toBe(true)
  await expect(panel).toContainText(/任务已中断|Task interrupted/)
  const frozen = await clock.innerText()
  await page.reload()
  await expect(panel).toContainText(/任务已中断|Task interrupted/, { timeout: 30000 })
  await page.waitForResponse((res) => res.url().includes("/goals/") && res.request().method() === "GET")
  await expect(clock).toHaveText(frozen)
  await panel.getByRole("button", { name: /继续目标|Resume goal/ }).click()
  await expect(panel.getByRole("button", { name: /暂停目标|Pause goal/ })).toBeVisible({ timeout: 30000 })
  const startSeconds = await seconds()
  await expect.poll(seconds).toBeGreaterThan(startSeconds)
  const pause = page.waitForResponse((res) => res.url().includes("/goals/") && res.request().method() === "PATCH")
  await panel.getByRole("button", { name: /暂停目标|Pause goal/ }).click()
  const confirmed = await pause
  expect(confirmed.ok()).toBe(true)
  const pauseData = await confirmed.json()
  expect(pauseData.runLeaseUntil).toBeFalsy()
  const resume = panel.getByRole("button", { name: /继续目标|Resume goal/ })
  await expect(resume).toBeEnabled()
  expect(await seconds()).toBe(Math.floor(pauseData.activeMs / 1000))
  const readGoal = () =>
    page.waitForResponse((res) => res.url().includes("/goals/") && res.request().method() === "GET")
  const manual = await (await readGoal()).json()
  expect(manual).toMatchObject({ status: "paused", stop: { reason: "user" } })
  expect(manual.runLeaseUntil).toBeFalsy()
  await expect.poll(seconds).toBe(Math.floor(manual.activeMs / 1000))
  expect((await (await readGoal()).json()).activeMs).toBe(manual.activeMs)
  await resume.click()
  await expect(panel.getByRole("button", { name: /暂停目标|Pause goal/ })).toBeEnabled({ timeout: 15000 })
  await expect.poll(seconds).toBeGreaterThan(Math.floor(manual.activeMs / 1000))
  const interrupted = page.waitForResponse((res) => res.url().includes("/abort") && res.request().method() === "POST")
  await editor.press("Escape")
  expect((await interrupted).ok()).toBe(true)
  await expect(panel).toContainText(/任务已中断|Task interrupted/)
  const afterEscape = await (await readGoal()).json()
  expect(afterEscape.stop.reason).toBe("interrupted")
  await page.route("**/prompt_async*", (route) => route.fulfill({ status: 204 }))
  const followup = page.waitForRequest((req) => req.url().includes("/prompt_async") && req.method() === "POST")
  await editor.fill("Explain the last change")
  await submit.click()
  expect((await followup).postDataJSON()).not.toHaveProperty("goalExecution")
  expect((await (await readGoal()).json()).activeMs).toBe(afterEscape.activeMs)
  await expect(resume).toBeVisible()
})

test("blocked goal restores usage and offers resume", async ({ page }) => {
  const server = "http://127.0.0.1:" + (process.env.PLAYWRIGHT_SERVER_PORT ?? "4096")
  const response = await fetch(server + "/session", {
    method: "POST",
    headers: { "content-type": "application/json", "x-novaway-directory": directory },
    body: JSON.stringify({ title: "Goal usage" }),
  })
  const session = await response.json()
  const goal = {
    id: "goal_fixture",
    title: "Verify export",
    status: "blocked",
    progress: 20,
    stop: { reason: "blocked", detail: "Waiting for data" },
    usage: { tokens: 123, maxTokens: 500, turns: 2, activeMs: 62000 },
  }
  let resumed = false
  await page.route("**/session/" + session.id + "/goals**", (route) =>
    route.fulfill({
      json: route.request().url().includes("goal_fixture")
        ? resumed
          ? { ...goal, status: "in_progress", stop: undefined }
          : goal
        : [goal],
    }),
  )
  await registerWorkspace(page)
  await page.goto("/" + workspaceRootSlug() + "/session/" + session.id, { waitUntil: "commit" })
  const panel = page.locator('[data-component="prompt-goal-running"]')
  await expect(panel).toContainText("Waiting for data", { timeout: 45000 })
  await expect(panel).toContainText("123 tokens")
  await expect(panel).toContainText("377")
  await expect(panel).toContainText("1:02")
  await expect(panel.getByRole("button", { name: /恢复目标|继续目标|Resume goal/ })).toBeVisible()
  resumed = true
  await expect(panel).not.toContainText("Waiting for data", { timeout: 30000 })
  await expect(panel.getByRole("button", { name: /暂停目标|Pause goal/ })).toBeVisible()
})

test("目标模式：可以从加号菜单开启并显示配置入口", async ({ page }) => {
  await openGoalMenu(page)
  await enableGoal(page)

  const config = page.locator('[data-action="prompt-goal-config"]')
  await expect(config).toBeVisible()
  await expect(page.locator('[data-component="prompt-tool-chip-bar"] [data-action="prompt-goal-config"]')).toBeVisible()
  await expect(config.locator("xpath=ancestor::form")).toHaveCount(0)
  const configColor = (await config.evaluate((element) => getComputedStyle(element).color)).match(/\d+/g)!.map(Number)
  expect(configColor[1]).toBeGreaterThan(configColor[0])
  expect(configColor[1]).toBeGreaterThan(configColor[2])
  await expect(page.locator('[data-action="prompt-add"]')).toBeVisible()

  await page.getByRole("button", { name: /移除目标模式|Remove goal mode/ }).click()
  await expect(page.locator('[data-action="prompt-goal-config"]')).toBeHidden()
})

test.describe("加号菜单和斜杠菜单", () => {
  test.use({ locale: "zh-CN", viewport: { width: 1440, height: 1080 } })

  for (const scheme of ["light", "dark"] as const) {
    test(`不同功能使用对应的图标色 (${scheme})`, async ({ page }, testInfo) => {
      const server = "http://127.0.0.1:" + (process.env.PLAYWRIGHT_SERVER_PORT ?? "4096")
      const headers = { "x-novaway-directory": directory }
      const session = await page.request.post(server + "/session", { headers, data: { title: "Menu colors" } })
      expect(session.ok()).toBeTruthy()
      const chat = await session.json()
      const message = await page.request.post(`${server}/session/${chat.id}/message`, {
        headers,
        data: { noReply: true, parts: [{ type: "text", text: "Menu colors" }] },
      })
      expect(message.ok()).toBeTruthy()
      await page.addInitScript((mode) => localStorage.setItem("novaway-color-scheme", mode), scheme)
      await openGoalMenu(page, chat.id)
      const menu = page.locator(".add-menu-panel").first()
      await expect(menu).toHaveCSS("color-scheme", scheme)
      const icons = menu.locator('[data-slot="add-menu-icon"]')
      await expect(icons.first()).toBeVisible()
      const colors = await icons.evaluateAll((elements) =>
        elements
          .map((element) => getComputedStyle(element.querySelector('[data-slot="icon-svg"]') ?? element).color)
          .filter((color) => color !== "rgba(0, 0, 0, 0)"),
      )
      expect(colors.length).toBeGreaterThanOrEqual(8)
      expect(new Set(colors).size).toBe(colors.length)
      const bulb = 'svg:has(use[href="#NovaWay-icon-lu-lightbulb"])'
      const plan = menu.locator('[data-action="prompt-plan-mode"]').locator(bulb)
      await expect(plan).toBeVisible()
      const gold = await plan.evaluate((icon) => getComputedStyle(icon).color)
      await menu.screenshot({ path: testInfo.outputPath("add-menu-colors.png") })

      await page.keyboard.press("Escape")
      const trigger = page.locator('[data-action="prompt-permission-mode"]')
      await trigger.click()
      const permissions = page.locator('[data-component="dropdown-menu-content"]')
      const planItem = permissions.getByRole("menuitem", { name: /计划模式/ })
      await expect(planItem.locator(bulb)).toHaveCSS("color", gold)
      await permissions.screenshot({ path: testInfo.outputPath("permission-menu.png") })
      await planItem.click()
      await expect(trigger.locator(bulb)).toHaveCSS("color", gold)
      const editor = page.locator('[data-component="prompt-input"]')
      await editor.click()
      const commandsLoaded = page
        .waitForResponse((response) => response.url().includes("/command?"), { timeout: 30_000 })
        .catch(() => undefined)
      await editor.pressSequentially("/")
      // Command catalog is fetched asynchronously; when it lands after the slash menu opened, the
      // sync refresh can drop the flyout. Wait for the catalog, then re-enter the trigger so the
      // menu renders from the loaded list.
      await commandsLoaded
      await editor.press("Backspace")
      await editor.pressSequentially("/")
      const slashMenu = page.locator('[data-component="slash-menu"]')
      const commands = [
        "prompt.goal",
        "session.new",
        "session.undo",
        "session.revertTo",
        "session.compact",
        "session.fork",
        "preview.toggle",
      ]
      const selector = commands.map((id) => `[data-slash-id="${id}"] [data-slot="icon-svg"]`).join(",")
      const slashIcons = slashMenu.locator(selector)
      await expect(slashIcons).toHaveCount(commands.length)
      await expect
        .poll(() => slashIcons.evaluateAll((icons) => new Set(icons.map((icon) => getComputedStyle(icon).color)).size))
        .toBe(commands.length)
      await slashMenu.locator('[role="group"]').evaluate((list) => {
        list.scrollTop = list.scrollHeight
      })
      await expect(slashMenu.locator('[data-slash-id="preview.toggle"]')).toBeInViewport()
      await expect(slashMenu).toBeVisible()
      const popoverBox = await slashMenu.locator("xpath=..").boundingBox()
      if (!popoverBox) throw new Error("slash menu popover has no layout box")
      await page.screenshot({ path: testInfo.outputPath("slash-colors.png"), clip: popoverBox })
    })
  }
})

test("员工/团队选择器：从输入框工具栏打开并选择员工", async ({ page }) => {
  await page.route("**/expert-center/teams*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        {
          id: "team-research",
          name: "研究团队",
          capabilities: [],
          scenarios: [],
          memberPreview: [],
          autoEligible: true,
          memberCount: 2,
        },
      ]),
    })
  })
  await page.route("**/expert-center/experts*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        { id: "employee-research", name: "研究员工", role: "风险研究员", available: true, autoEligible: true },
        ...Array.from({ length: 33 }, (_, index) => ({
          id: "employee-" + index,
          name: "审查员 " + index,
          role: "质量审查",
          available: true,
        })),
      ]),
    })
  })

  await openGoalMenu(page)
  const selector = page.locator('[data-action="prompt-team-mode"]')
  await expect(selector).toBeVisible({ timeout: 30_000 })
  await selector.hover()

  const menu = page.locator('[data-component="hover-card-content"].team-mode-menu')
  await expect(menu).toBeVisible()
  const more = menu.locator('[data-action="team.open"]')
  await expect(more).toBeInViewport()
  const search = menu.getByRole("textbox", { name: /搜索员工或团队|Search employees or teams/ })
  const lens = menu.locator('label [data-slot="icon-svg"]')
  await expect(lens).toHaveCSS("width", "16px")
  await expect(lens).toHaveCSS("height", "16px")
  await expect(menu.locator('[data-selected="true"] .team-mode-check')).toBeVisible()
  const team = menu.locator("button.add-menu-row", { hasText: "研究团队" })
  await expect(team).not.toBeInViewport()
  await team.scrollIntoViewIfNeeded()
  await expect(team).toBeInViewport()
  await expect(search).toBeInViewport()
  await search.click()
  await search.fill("不存在的执行者")
  await expect(menu.getByRole("status")).toContainText(/没有匹配的员工或团队|No employees or teams match/)
  await search.fill("研究")
  // 加号浮层里的选择项是普通按钮，不使用 ARIA menuitem 角色。
  const employee = menu.locator("button.add-menu-row", { hasText: "研究员工" })
  await expect(employee).toBeVisible()
  await expect(team).toBeVisible()
  // 悬停浮层随筛选结果重新定位，搜索框本身必须一直在原地可用，才不至于打断输入。
  await expect(search).toBeVisible()
  await expect(search).toBeFocused()
  await employee.click()
  // 子菜单是悬停浮层，选中只改会话上的选择，不会连带关掉父级加号菜单。
  await expect(menu.locator('[data-selected="true"]')).toContainText("研究员工")
  await ensureMenu(page)
  await expect(selector.locator('[data-slot="team-mode-label"]')).toHaveText("研究员工")

  // The flyout covers its trigger on narrow screens. Releasing the opening click must not pick another employee.
  await page.keyboard.press("Escape")
  await page.setViewportSize({ width: 420, height: 620 })
  await ensureMenu(page)
  await selectMenuItem(page, selector)
  await search.fill("研究")
  await expect(menu.locator('[data-selected="true"]')).toContainText("研究员工")
  await expect(team).toBeInViewport()
  await team.click()
  await expect(menu.locator('[data-selected="true"]')).toContainText("研究团队")
  await ensureMenu(page)
  await expect(selector.locator('[data-slot="team-mode-label"]')).toHaveText("研究团队")
  await selector.hover()
  await expect(more).toBeInViewport()
  await more.click()
  await expect(page.locator('[data-workbench="teams"]')).toBeVisible()
})

test("员工/团队选择器：没有可用执行者时仍可切回仅主助手", async ({ page }) => {
  await page.route("**/expert-center/teams*", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) })
  })
  await page.route("**/expert-center/experts*", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) })
  })
  await page.route("**/kernel*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ features: [{ id: "team_orchestration", enabled: true }] }),
    })
  })

  await openGoalMenu(page)
  const selector = page.locator('[data-action="prompt-team-mode"]')
  await expect(selector).toBeVisible({ timeout: 60_000 })
  await selectMenuItem(page, selector)
  const menu = page.locator('[data-component="hover-card-content"].team-mode-menu')
  await expect(menu.getByRole("status")).toContainText(/暂时没有可用员工或团队|No employees or teams are available/)
  const off = menu.locator("button.add-menu-row", { hasText: /主助手直接处理|Main assistant handles it/ })
  await expect(off).toBeVisible()
  await expect(async () => {
    if (!(await off.isVisible())) await selectMenuItem(page, selector)
    await off.click({ timeout: 2000 })
  }).toPass({ timeout: 30000 })
  // 选中后浮层标出当前选择；子菜单是悬停受控浮层，不会连带关闭父级加号菜单。
  await expect(menu.locator('[data-selected="true"]')).toContainText(/主助手直接处理|Main assistant handles it/)
  await ensureMenu(page)
  // 空目录时入口不消失：总控开启、加号菜单里的协作子菜单始终可再进，便于用户切回委托团队。
  await expect(selector).toBeVisible()
})
test("员工/团队总控关闭时：输入区不显示协作入口", async ({ page }) => {
  await page.route("**/expert-center/teams*", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) })
  })
  await page.route("**/expert-center/experts*", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) })
  })
  await page.route("**/kernel*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ features: [{ id: "team_orchestration", enabled: false }] }),
    })
  })

  await openGoalMenu(page)
  await expect(page.locator('[data-action="prompt-team-mode"]')).toHaveCount(0)
})

test("目标模式：长期任务配置可以打开验收标准和工具预算", async ({ page }) => {
  await openGoalMenu(page)
  await enableGoal(page)

  await enableLongTask(page)
  await expect(
    page.locator('textarea[placeholder*="完成后运行测试"], textarea[placeholder*="run tests"]'),
  ).toBeVisible()
  const budget = page.locator('[aria-controls="prompt-goal-budget-listbox"]')
  await expect(budget).toBeVisible()
  await budget.click()
  const options = page.locator("#prompt-goal-budget-listbox [role=option]")
  await expect(options).toHaveCount(6)
  await options.first().click()
  await expect(budget).toContainText(/20/)
  await budget.click()
  await expect(options.first()).toHaveAttribute("aria-selected", "true")
})

test("长期目标提交：浏览器实际发送验收标准、预算和幂等键，并绑定当前会话", async ({ page }) => {
  const serverURL = `http://${process.env.PLAYWRIGHT_SERVER_HOST ?? "127.0.0.1"}:${process.env.PLAYWRIGHT_SERVER_PORT ?? "4096"}`
  const sessionResponse = await fetch(`${serverURL}/session`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-novaway-directory": directory },
    body: JSON.stringify({ title: "durable goal launch fixture" }),
  })
  expect(sessionResponse.ok).toBe(true)
  const sessionID = Reflect.get(await sessionResponse.json(), "id")
  if (typeof sessionID !== "string") throw new Error("Session API response did not include an id")

  await openGoalMenu(page, sessionID)
  await enableGoal(page)
  await enableLongTask(page)
  await expect(page.locator('[data-action="prompt-goal-config"]')).toBeVisible()

  const criteria = page.locator('textarea[placeholder*="完成后运行测试"], textarea[placeholder*="run tests"]')
  await expect(criteria).toBeVisible()
  await criteria.fill("测试必须通过\n结果包含可复核证据")
  const budget = page.locator('[aria-controls="prompt-goal-budget-listbox"]')
  await expect(budget).toBeVisible()
  await budget.evaluate((element: HTMLButtonElement) => element.click())
  const option50 = page.getByRole("option", { name: "50 calls", exact: true })
  await expect(option50).toBeVisible()
  await option50.evaluate((element: HTMLButtonElement) => element.click())
  await expect(page.locator('[data-action="prompt-goal-config"]')).toBeVisible()

  await page.keyboard.press("Escape")
  await expect(criteria).toBeHidden()
  await expect(page.locator('[data-action="prompt-goal-config"]')).toBeVisible()
  const promptInput = page.locator('[data-component="prompt-input"]')
  await promptInput.click()
  await promptInput.pressSequentially("实现并验证示例长期目标")
  await expect(promptInput).toHaveText("实现并验证示例长期目标")
  await expect(page.locator('[data-action="prompt-goal-config"]')).toBeVisible()
  const launchResponse = page.waitForResponse(
    (response) => response.url().includes("/goals/launch") && response.request().method() === "POST",
    { timeout: 30_000 },
  )
  const submit = page.locator('[data-action="prompt-submit"]')
  await expect(submit).toBeEnabled({ timeout: 5_000 })
  await submit.click({ timeout: 10_000 })
  const response = await launchResponse
  const responseText = await response.text()
  expect(response.ok(), `Goal launch failed: ${response.status()} ${responseText}`).toBe(true)
  const request = response.request()
  const payload = request.postDataJSON()
  const result = await response.json()

  expect(result.goal.id).toMatch(/^goal_req_/)
  expect(result.goal.status).toBe("in_progress")
  expect(result.run.id).toMatch(/^sa_/)
  expect(["queued", "running"]).toContain(result.run.status)

  expect(payload.planningMode).toBe("model")
  expect(result.run.graph.planHash).not.toBe("initial")
  expect(payload.title).toBe("实现并验证示例长期目标")
  expect(payload.description).toBe("实现并验证示例长期目标")
  expect(payload.text).toBe("实现并验证示例长期目标")
  expect(payload.successCriteria).toEqual(["测试必须通过", "结果包含可复核证据"])
  expect(payload.budget).toEqual({ toolCalls: 50 })
  expect(payload.executionConfig.mode).toBe("durable")
  expect(payload.idempotencyKey).toBeTruthy()
  expect(request.url()).toContain("/session/")
})

test("invalid model plan pauses the goal and resumes planning on the same run", async ({ request }) => {
  const server = "http://127.0.0.1:" + (process.env.PLAYWRIGHT_SERVER_PORT ?? "4096")
  const headers = { "x-novaway-directory": directory }
  const session = await (await request.post(server + "/session", { headers, data: { title: "Retry planning" } })).json()
  const url = server + "/session/" + session.id + "/goals"
  rejectPlan = true
  const launch = await request.post(url + "/launch", {
    headers,
    data: { idempotencyKey: session.id, title: "Retry planning" },
  })
  expect(launch.ok()).toBe(true)
  const { goal, run } = await launch.json()
  expect(goal.status).toBe("paused")
  expect(goal.stop.reason).toBe("error")
  expect(run.status).toBe("paused")
  expect(run.checkpointID).toBeTruthy()
  const retryURL = server + "/super-agent/runs/" + run.id + "/resume"
  const retry = await request.post(retryURL, { headers })
  rejectPlan = false
  expect(retry.ok()).toBe(true)
  expect(await retry.json()).toMatchObject({ id: run.id, status: "paused" })
  expect(await (await request.get(url, { headers })).json()).toMatchObject([
    { id: goal.id, status: "paused", stop: { reason: "error" } },
  ])
  // Pause while the model is still computing. A late response must leave the checkpoint intact.
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  onPlan = () => {
    started.resolve()
    return release.promise
  }
  const pending = request.post(retryURL, { headers })
  await started.promise
  onPlan = undefined
  const pause = await request.post(server + "/super-agent/runs/" + run.id + "/pause", { headers, data: {} })
  release.resolve()
  expect(pause.ok()).toBe(true)
  const interrupted = await (await pending).json()
  expect(interrupted).toMatchObject({ id: run.id, status: "paused", graph: { planHash: "initial" } })
  const pausedGoals = await (await request.get(url, { headers })).json()
  expect(pausedGoals[0].status).toBe("paused")
  expect(pausedGoals[0].stop).toBeUndefined()
  const resume = await request.post(retryURL, { headers })
  expect(resume.ok()).toBe(true)
  const resumed = await resume.json()
  expect(resumed.id).toBe(run.id)
  expect(resumed.status).toBe("running")
  expect(resumed.graph.planHash).not.toBe("initial")
  const goals = await (await request.get(url, { headers })).json()
  expect(goals).toHaveLength(1)
  expect(goals[0].id).toBe(goal.id)
  expect(goals[0].stop).toBeUndefined()
})

test("清除浏览器本地状态后仍从服务端恢复活跃 durable Goal", async ({ page }) => {
  const serverURL = `http://${process.env.PLAYWRIGHT_SERVER_HOST ?? "127.0.0.1"}:${process.env.PLAYWRIGHT_SERVER_PORT ?? "4096"}`
  const headers = { "content-type": "application/json", "x-novaway-directory": directory }
  const sessionResponse = await fetch(`${serverURL}/session`, {
    method: "POST",
    headers,
    body: JSON.stringify({ title: "durable goal recovery fixture" }),
  })
  expect(sessionResponse.ok).toBe(true)
  const sessionID = Reflect.get(await sessionResponse.json(), "id")
  if (typeof sessionID !== "string") throw new Error("Session API response did not include an id")
  const goalResponse = await fetch(`${serverURL}/session/${sessionID}/goals`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      title: "恢复的长期目标",
      description: "浏览器存储丢失时仍能恢复服务端运行状态",
      status: "in_progress",
      successCriteria: ["目标仍可见并可控"],
      executionConfig: { maxIterations: 20, mode: "durable", superAgentRunId: "goal-recovery-fixture" },
    }),
  })
  expect(goalResponse.ok).toBe(true)
  const goalID = Reflect.get(await goalResponse.json(), "id")
  if (typeof goalID !== "string") throw new Error("Goal API response did not include an id")
  const routedGoals = await fetch(`${serverURL}/session/${sessionID}/goals?${new URLSearchParams({ directory })}`)
  expect(routedGoals.ok).toBe(true)
  expect(((await routedGoals.json()) as Array<{ id: string }>).map((goal) => goal.id)).toContain(goalID)
  const releaseReview = Promise.withResolvers<void>()
  let reviews = 0
  const checkedItems: (string | undefined)[] = []
  let runStatus = "running"
  const runTransitions: string[] = []
  const goalTransitions: string[] = []
  const goalReads: Array<{ status: string; responseStatus: number; url: string }> = []
  const goalReadRequests = new WeakSet<object>()
  page.on("request", (request) => {
    if (!request.url().includes(`/session/${sessionID}/goals/${goalID}`) || request.method() !== "GET") return
    goalReadRequests.add(request)
  })
  page.on("response", async (response) => {
    const request = response.request()
    if (!goalReadRequests.has(request)) return
    const value = Reflect.get(await response.json().catch(() => ({})), "status")
    if (typeof value === "string") {
      goalReads.push({ status: value, responseStatus: response.status(), url: response.url() })
    }
  })
  page.on("request", (request) => {
    if (!request.url().includes(`/session/${sessionID}/goals/`) || request.method() !== "PATCH") return
    const status = request.postDataJSON().status
    if (typeof status === "string") goalTransitions.push(status)
  })
  await page.route("**/super-agent/runs/goal-recovery-fixture**", async (route) => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname.endsWith("/events"))
      return route.fulfill({
        json: [
          {
            runID: "goal-recovery-fixture",
            sequence: 1,
            at: 2,
            type: "run_status_changed",
            payload: { from: "running", to: "needs_review", error: "sk-private-fixture" },
          },
        ],
      })
    if (pathname.endsWith("/evidence"))
      return route.fulfill({
        json: [{ id: "build", acceptanceIDs: ["a"], capturedAt: 1, source: "C:\\Users\\sensitive-fixture" }],
      })
    if (pathname.endsWith("/verifications")) {
      return route.fulfill({
        json: [
          { acceptanceID: "a", createdAt: 1, outcome: "fail", reason: "obsolete error" },
          { acceptanceID: "a", createdAt: 2, outcome: "pass", evidenceIDs: ["build"] },
          { acceptanceID: "b", createdAt: 3, outcome: "fail", reason: "missing report" },
        ],
      })
    }
    if (pathname.endsWith("/verify-finish")) {
      checkedItems.push(route.request().postDataJSON().acceptanceID)
      reviews++
      await releaseReview.promise
      return route.fulfill({ json: { run: { id: "goal-recovery-fixture", status: "needs_review" }, completed: false } })
    }
    if (pathname.endsWith("/cancel")) {
      const cancelledGoal = await fetch(`${serverURL}/session/${sessionID}/goals/${goalID}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ status: "cancelled" }),
      })
      expect(cancelledGoal.ok).toBe(true)
      runTransitions.push("cancel")
      return route.fulfill({ json: { id: "goal-recovery-fixture", status: "cancelled" } })
    }
    if (runStatus === "offline") return route.fulfill({ status: 503 })
    if (pathname.endsWith("/pause")) {
      runTransitions.push("pause")
      runStatus = "paused"
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ id: "goal-recovery-fixture", status: runStatus }),
      })
      return
    }
    if (pathname.endsWith("/resume")) {
      runTransitions.push("resume")
      runStatus = "running"
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ id: "goal-recovery-fixture", status: runStatus }),
      })
      return
    }
    if (pathname.endsWith("/goal-recovery-fixture") && route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "goal-recovery-fixture",
          status: runStatus,
          supportsCriterionReview: true,
          goal: {
            acceptanceCriteria: [
              { id: "a", text: "Build", required: true },
              { id: "b", text: "Report", required: true },
            ],
          },
          graph: {
            nodes: [
              { id: "one", title: "检查代码", status: "succeeded" },
              { id: "two", title: "运行测试", status: "running" },
              { id: "three", title: "生成报告", status: "pending" },
            ],
          },
        }),
      })
      return
    }
    await route.continue()
  })

  const sessionPageResponses: string[] = []
  page.on("response", async (response) => {
    if (!response.url().includes(`/session/${sessionID}`)) return
    const contentType = response.headers()["content-type"] ?? ""
    const body = contentType.includes("json") ? await response.text().catch(() => "<unreadable>") : ""
    sessionPageResponses.push(`${response.status()} ${response.url()} ${body.slice(0, 400)}`)
  })
  page.on("requestfailed", (request) => {
    if (request.url().includes(`/session/${sessionID}`))
      sessionPageResponses.push(`FAILED ${request.url()} ${request.failure()?.errorText}`)
  })
  await registerWorkspace(page)
  const browserGoalList = page.waitForResponse(
    (response) => response.request().method() === "GET" && response.url().includes(`/session/${sessionID}/goals?`),
  )
  await page.goto(`/${workspaceRootSlug()}/session/${sessionID}`, { waitUntil: "commit" })
  const browserGoalListResponse = await browserGoalList
  expect(browserGoalListResponse.ok()).toBe(true)
  expect(((await browserGoalListResponse.json()) as Array<{ id: string }>).map((goal) => goal.id)).toContain(goalID)
  await expect
    .poll(
      async () =>
        (await page.locator('[data-component="prompt-goal-running"]').count()) || JSON.stringify(sessionPageResponses),
    )
    .toBe(1, { timeout: 60_000 })
  await expect(page.locator('[data-component="prompt-goal-running"]')).toContainText("恢复的长期目标")
  await expect(page.locator('[data-component="prompt-goal-running"]')).toContainText(
    /长期执行中|running in background/i,
    { timeout: 30000 },
  )
  const goalBanner = page.locator('[data-component="prompt-goal-running"]')
  const cancelButton = goalBanner.getByRole("button", { name: /^(取消|Cancel)$/ })
  const steps = goalBanner.locator('[data-component="goal-steps"]')
  await expect(steps).toContainText("1/3")
  await expect(steps).toContainText("运行测试")
  const details = goalBanner.locator("summary")
  await details.click()
  const plan = goalBanner.locator('[data-component="goal-plan"] li')
  await expect(plan).toHaveCount(3)
  await expect(plan.first()).toContainText(/已完成|Completed/)
  await expect(plan.last()).toContainText(/待执行|Pending/)
  await expect(goalBanner.getByText("目标仍可见并可控")).toBeVisible()
  runStatus = "offline"
  await expect(goalBanner).toContainText(/暂时无法获取任务状态|Task status unavailable/)
  await expect(cancelButton).toBeDisabled()
  await expect(plan.nth(1)).toBeVisible()
  await expect(plan.nth(1)).toContainText(/状态待确认|Status unknown/)
  await details.press("Enter")
  await expect(goalBanner.getByText("目标仍可见并可控")).toBeHidden()
  await expect(steps.getByText("运行测试", { exact: false })).toHaveCount(0)
  await expect(goalBanner.getByRole("button", { name: /暂停目标|Pause goal/ })).toHaveCount(0)
  const retry = page.waitForResponse(
    (response) => response.url().includes("/super-agent/runs/goal-recovery-fixture") && response.status() === 503,
  )
  await goalBanner.getByRole("button", { name: /重新核对|Retry status check/ }).click()
  const disconnectedClock = goalBanner.locator('[data-component="goal-elapsed"]')
  const disconnectedTime = await disconnectedClock.innerText()
  await retry
  await page.waitForResponse(
    (res) => res.url().includes("/super-agent/runs/goal-recovery-fixture") && res.status() === 503,
  )
  await expect(disconnectedClock).toHaveText(disconnectedTime)
  runStatus = "running"
  await goalBanner.getByRole("button", { name: /暂停目标|Pause goal/ }).click()
  await expect.poll(() => runTransitions).toEqual(["pause"])
  await expect(steps).not.toContainText("运行测试")
  await details.click()
  await expect(plan.nth(1)).toContainText(/已暂停|Paused/)
  await details.click()
  expect(goalTransitions).toEqual([])
  await goalBanner.getByRole("button", { name: /继续目标|Resume goal/ }).click()
  await expect.poll(() => runTransitions).toEqual(["pause", "resume"])
  expect(goalTransitions).toEqual([])
  for (const [status, label] of [
    ["waiting_approval", /等待权限审批|Waiting for approval/],
    ["waiting_input", /等待你的回复|Waiting for your reply/],
    ["waiting_external", /等待外部结果|Waiting for external results/],
    ["verifying", /正在验证结果|Verifying results/],
  ] as const) {
    runStatus = status
    await expect(goalBanner).toContainText(label, { timeout: 15000 })
    if (status === "verifying" || status === "waiting_external") await expect(cancelButton).toBeDisabled()
    await expect(goalBanner.getByRole("button", { name: /暂停目标|继续目标|Pause goal|Resume goal/ })).toHaveCount(0)
  }
  runStatus = "needs_review"
  await expect(goalBanner).toContainText("missing report", { timeout: 15000 })
  await expect(goalBanner).not.toContainText("obsolete error")
  await expect(goalBanner).toContainText(/未通过 1|Unverified 1/)
  const review = goalBanner.getByRole("button", { name: /复核目标|Review goal/ })
  const single = goalBanner.getByRole("button", { name: /复核本项证据|Recheck evidence/ })
  const downloading = page.waitForEvent("download")
  await goalBanner.getByRole("button", { name: /导出脱敏诊断|Export redacted diagnostics/ }).click()
  const download = await downloading
  const diagnostic = await (await import("node:fs/promises")).readFile(await download.path(), "utf8")
  expect(diagnostic).not.toMatch(/sk-private-fixture|sensitive-fixture|goal-recovery-fixture|missing report/)
  expect(JSON.parse(diagnostic)).toMatchObject({
    status: "needs_review",
    transitions: [{ from: "running", to: "needs_review" }],
    runHash: expect.stringMatching(/^[a-f0-9]{24}$/),
  })
  await expect(single).toHaveCount(1)
  await single.click()
  await expect(single).toBeDisabled()
  await expect(review).toBeDisabled()
  await expect(cancelButton).toBeDisabled()
  releaseReview.resolve()
  await expect(page.getByText(/复核后仍有待处理|Tasks or checks still need attention/).first()).toBeVisible()
  await expect(review).toBeEnabled()
  expect(reviews).toBe(1)
  expect(checkedItems).toEqual(["b"])
  await review.click()
  await expect.poll(() => checkedItems).toEqual(["b", undefined])
  await expect(review).toBeEnabled()
  runStatus = "running"
  await expect(goalBanner.getByRole("button", { name: /暂停目标|Pause goal/ })).toBeVisible()
  expect(runTransitions).toEqual(["pause", "resume"])
  await cancelButton.click()
  await expect.poll(() => runTransitions).toEqual(["pause", "resume", "cancel"])
  const cancelledState = await fetch(`${serverURL}/session/${sessionID}/goals/${goalID}`, { headers })
  expect(cancelledState.ok).toBe(true)
  expect(Reflect.get(await cancelledState.json(), "status")).toBe("cancelled")
  await expect
    .poll(() => goalReads, { timeout: 30_000 })
    .toEqual(expect.arrayContaining([expect.objectContaining({ status: "cancelled", responseStatus: 200 })]))
  await expect(page.locator(`[data-component="prompt-goal-running"]:has-text("恢复的长期目标")`)).toHaveCount(0, {
    timeout: 30_000,
  })
  expect(goalTransitions).toEqual([])
  await page.reload()
  await expect(page.locator('[data-component="prompt-goal-running"]')).toHaveCount(0)
})

test("PPT 制作：菜单直接激活模板胶囊，输入框上方可改选和移除", async ({ page }) => {
  test.setTimeout(240_000)
  await registerWorkspace(page)
  // Creova 会话需要默认代理 creova 加上一个办公代理，+ 菜单才会出现「PPT制作」。
  await page.route(/\/(agent|app\/agents)(\?|$)/, (route) =>
    route.fulfill({
      json: [
        {
          name: "build",
          mode: "primary",
          model: { providerID: "test", modelID: "test" },
          permission: [],
          options: {},
        },
        {
          name: "creova",
          mode: "primary",
          model: { providerID: "test", modelID: "test" },
          permission: [],
          options: {},
        },
        {
          name: "creova-office",
          mode: "primary",
          model: { providerID: "test", modelID: "test" },
          permission: [],
          options: { modeGroup: "office", officeCoordinator: true, defaultSkill: "office" },
        },
      ],
    }),
  )
  await page.goto(`/${workspaceRootSlug()}/session`, { waitUntil: "commit", timeout: 15_000 }).catch(() => {})
  const prompt = page.locator('[data-component="prompt-input"]')
  await expect(prompt).toBeVisible({ timeout: 150_000 })
  await expect(page.getByRole("button", { name: "Goal fixture", exact: true })).toBeVisible({ timeout: 30000 })
  await page.locator('[data-action="prompt-add"]').click()
  const item = page.locator('[data-action="prompt-office-ppt-template"]').last()
  await expect(item).toBeVisible({ timeout: 15_000 })
  await expect(item).toContainText("PPT制作")
  await item.click()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  const chip = page.locator('[data-component="prompt-office-ppt-template-chip"]')
  await expect(chip).toBeVisible()
  await expect(chip).toContainText("PPT制作")
  await expect(chip).toHaveAttribute("data-ppt-accent", "#C43E1C")
  await expect(chip).toHaveCSS("color", "rgb(196, 62, 28)")
  const chipBox = await chip.boundingBox()
  const promptBox = await prompt.boundingBox()
  expect(chipBox).not.toBeNull()
  expect(promptBox).not.toBeNull()
  expect(chipBox!.y + chipBox!.height).toBeLessThanOrEqual(promptBox!.y)
  // 胶囊点击后才打开画廊，选好后仍停留在输入框上方。
  await chip.click()
  await page.getByRole("dialog").last().getByText("Swiss Grid 瑞士网格", { exact: true }).click()
  await expect(chip).toContainText("Swiss Grid 瑞士网格")
  await expect(chip).toHaveAttribute("data-ppt-accent", "#E44226")
  await expect(chip).toHaveCSS("color", "rgb(228, 66, 38)")
  // 点胶囊重新打开画廊，Esc 关闭时保持原选择。
  await chip.click()
  await expect(page.getByRole("dialog").last()).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(chip).toContainText("Swiss Grid 瑞士网格")
  // 悬停后叉掉，回到 PPT 制作入口。
  await chip.hover()
  await chip.getByRole("button", { name: /移除 PPT 模板|Remove PPT template/ }).click()
  await expect(chip).toHaveCount(0)
  await page.locator('[data-action="prompt-add"]').click()
  await expect(item).toContainText("PPT制作")
})

test.describe("办公首页模板与示例图标", () => {
  test.use({ locale: "zh-CN" })

  test("演示模板横滑选择真实预览模板，常用示例显示对应文件类型图标", async ({ page }) => {
    test.setTimeout(240_000)
    await registerWorkspace(page)
    await page.route(/\/(agent|app\/agents)(\?|$)/, (route) =>
      route.fulfill({
        json: [
          {
            name: "build",
            mode: "primary",
            model: { providerID: "test", modelID: "test" },
            permission: [],
            options: {},
          },
          {
            name: "creova",
            mode: "primary",
            model: { providerID: "test", modelID: "test" },
            permission: [],
            options: {},
          },
          {
            name: "creova-office",
            mode: "primary",
            model: { providerID: "test", modelID: "test" },
            permission: [],
            options: {
              modeGroup: "office",
              officeCoordinator: true,
              defaultSkill: "office",
              officeStarters: [
                {
                  group: "演示模板",
                  scene: "ppt",
                  title: "管理层决策汇报",
                  detail: "PPT · 决策简报",
                  prompt: "使用管理层决策汇报模板制作可编辑 PPT。",
                },
                {
                  group: "常用",
                  scene: "document",
                  title: "合同修订对照",
                  detail: "Word · 条款差异",
                  prompt: "生成供法务复核的 Word 对照稿。",
                },
                {
                  group: "常用",
                  scene: "data",
                  title: "明细对账",
                  detail: "Excel · 差异清单",
                  prompt: "在 Excel 中输出明细、差异和汇总。",
                },
                {
                  group: "常用",
                  scene: "ppt",
                  title: "月度经营汇报",
                  detail: "PPT · 可编辑图表",
                  prompt: "生成可编辑 PPTX，标注图表的数据来源。",
                },
                {
                  group: "常用",
                  scene: "knowledge",
                  title: "多份资料归纳",
                  detail: "PDF · 来源索引",
                  prompt: "生成可追溯的摘要与 FAQ。",
                },
                {
                  group: "常用",
                  scene: "communication",
                  title: "客户沟通",
                  detail: "邮件 · 回复草稿",
                  prompt: "起草一封可直接审阅的回复。",
                },
              ],
            },
          },
        ],
      }),
    )
    await page.goto(`/${workspaceRootSlug()}/session`, { waitUntil: "commit", timeout: 15_000 }).catch(() => {})
    const prompt = page.locator('[data-component="prompt-input"]')
    await expect(prompt).toBeVisible({ timeout: 150_000 })

    // 「演示模板」展示内置真实模板的预览，而不是插件清单里的占位文案。
    const strip = page.locator('[data-component="office-ppt-template-strip"]')
    await expect(strip).toBeVisible({ timeout: 30_000 })
    const stripBox = await strip.boundingBox()
    const promptBox = await prompt.boundingBox()
    expect(stripBox).not.toBeNull()
    expect(promptBox).not.toBeNull()
    expect(stripBox!.y + stripBox!.height).toBeLessThan(promptBox!.y)
    expect(await strip.locator('[data-component="office-ppt-template"]').count()).toBeGreaterThanOrEqual(20)
    await expect(strip.getByRole("button", { name: "管理层决策汇报" })).toHaveCount(0)
    await expect(strip.getByRole("button", { name: "Swiss Grid 瑞士网格", exact: true })).toBeVisible()
    await expect(strip.locator("img").first()).toHaveAttribute(
      "src",
      /\/assets\/office-ppt-templates\/.+\/preview\/cover\.jpg$/,
    )
    expect(await strip.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)

    // 从首页点真实模板：直接选中该模板并触发输入框上的模板胶囊。
    const swiss = strip.locator('[data-ppt-template="pptx-swiss-grid"]')
    await swiss.click()
    await expect(swiss).toHaveAttribute("aria-pressed", "true")
    const chip = page.locator('[data-component="prompt-office-ppt-template-chip"]')
    await expect(chip).toBeVisible()
    await expect(chip).toContainText("Swiss Grid 瑞士网格")
    const chipBox = await chip.boundingBox()
    expect(chipBox).not.toBeNull()
    expect(chipBox!.y + chipBox!.height).toBeLessThanOrEqual(promptBox!.y)

    // 「常用」里的不同文档用应用已有的文件类型图标，而不是统一的场景线框图标。
    await page.getByRole("button", { name: "常用", exact: true }).click()
    const expectStarterIcon = async (title: string, type: string, fill: string) => {
      const card = page.locator('[data-component="office-starter"]').filter({ hasText: title })
      await expect(card).toHaveAttribute("data-document-type", type)
      await expect.poll(() => card.locator('[data-component="file-icon"]').innerHTML()).toContain(fill)
    }
    await expectStarterIcon("合同修订对照", "word", "#185ABD")
    await expectStarterIcon("明细对账", "excel", "#107C41")
    await expectStarterIcon("月度经营汇报", "ppt", "#C43E1C")
    await expectStarterIcon("多份资料归纳", "pdf", "#D65532")
    await expectStarterIcon("客户沟通", "mail", "#42a5f5")

    // 场景卡片填入提示词后，其他场景和快捷入口仍保留，方便误点时改选。
    const picker = page.locator('[data-component="office-home-picker"]')
    await picker.getByRole("button", { name: /合同修订对照/ }).click()
    await expect(prompt).toContainText("生成供法务复核的 Word 对照稿。")
    await expect(picker).toBeVisible()
    await expect(page.getByText("更多办公示例", { exact: true })).toHaveCount(0)
    // office 模式下通用文本快捷（draft-shortcuts）按设计隐藏，改由办公首页卡片承载入口；
    // 选中一个场景后，其他场景卡片仍保留，方便误点时改选。
    await expect(picker.getByRole("button", { name: /多份资料归纳/ })).toBeVisible()
    await picker.getByRole("button", { name: /明细对账/ }).click()
    await expect(prompt).toContainText("在 Excel 中输出明细、差异和汇总。")
    await page.getByRole("button", { name: "演示模板", exact: true }).click()
    await expect(strip).toBeVisible()
  })
})
