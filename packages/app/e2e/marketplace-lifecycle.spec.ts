import { expect, test } from "@playwright/test"
import { resolve } from "node:path"

const directory = resolve(process.cwd(), "..", "..")
const workspaceSlug = () =>
  Buffer.from(directory, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")

const entry = {
  packageId: "com.novaway.browser-marketplace-smoke",
  name: "Browser Marketplace Smoke",
  version: "0.1.0",
  description: "Browser lifecycle fixture",
  url: "https://example.test/browser-marketplace-smoke.zip",
  kind: "zip",
  sha256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  runtimeTargets: ["novaway-v2"],
  capabilities: ["skills"],
  permissions: ["filesystem.read"],
  categories: ["testing"],
  longDescription:
    "A controlled browser fixture with explicit permission metadata and a deliberately long description for layout verification. ".repeat(
      24,
    ),
}

test.beforeEach(async ({ page }) => {
  const config: Record<string, unknown> = {}
  await page.route(/https?:\/\/(?:localhost|127\.0\.0\.1):\d+\//, async (route) => {
    const url = new URL(route.request().url())
    if (url.port === (process.env.PLAYWRIGHT_PORT ?? "3210")) return route.fallback()
    const path = url.pathname
    const project = {
      id: "market-test",
      worktree: directory,
      vcs: "git",
      time: { created: 0, updated: 0 },
      sandboxes: [],
    }
    if (path === "/global/config" && route.request().method() === "PATCH")
      Object.assign(config, route.request().postDataJSON())
    const responses: Record<string, unknown> = {
      "/global/health": { healthy: true, version: "test" },
      "/global/config": config,
      "/config": {},
      "/path": { directory, worktree: directory, home: directory, config: directory, state: directory },
      "/project": [project],
      "/project/current": project,
      "/provider": { all: [], connected: [], default: {} },
      "/provider/auth": {},
      "/mcp": {},
      "/session/status": {},
      "/vcs": { branch: "test" },
      "/git": {
        changes: [],
        log: [],
        branches: [],
        branch: { branch: "test", ahead: 0, behind: 0 },
        remotes: [],
        stashes: [],
      },
    }
    if (path.startsWith("/extension/marketplace") || path === "/extension") return route.fallback()
    if (path.endsWith("/event")) {
      return route.fulfill({ contentType: "text/event-stream", body: ": fixture\n\n" })
    }
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(responses[path] ?? []) })
  })
})

test("workbench search, category navigation and SQL draft survive keyboard interactions", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => localStorage.setItem("novaway-color-scheme", "dark"))
  await page.route("**/extension/marketplace**", (route) =>
    route.fulfill({ json: { sources: [], installed: [], legacy: [] } }),
  )
  await page.route(/\/extension(?:\?.*)?$/, (route) => route.fulfill({ json: [] }))
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  const nav = page.getByRole("navigation").first()
  const settings = page.locator('[data-workbench="settings"]')
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  await nav.getByRole("button", { name: /^(Settings|设置)$/ }).click()
  await page.locator('[data-action="rail-menu-open-settings"]').click()
  const filter = settings.locator('input[role="combobox"]')
  await filter.fill("built-in browser by default")
  const browserRows = settings.locator('[data-category="browser"] [data-setting-label]')
  await expect(settings.getByRole("option").first()).toContainText("built-in browser by default")
  await expect(browserRows).toHaveCount(0)
  await filter.press("Enter")
  await expect(settings.locator('[data-category="browser"] [data-search-hit]')).toBeInViewport()
  await filter.fill("a")
  const options = settings.getByRole("option")
  await expect(options.first()).toHaveAttribute("aria-selected", "true")
  await filter.press("ArrowDown")
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true")
  await filter.press("ArrowUp")
  await expect(options.first()).toHaveAttribute("aria-selected", "true")
  await filter.press("Escape")
  await expect(filter).toHaveValue("")
  await filter.fill("general   font size")
  await expect(options.first()).toContainText(/界面字号|Interface size/)
  await filter.fill("字体大小")
  await expect(options.first()).toContainText(/界面字号|Interface size/)
  await filter.press("Enter")
  await expect(settings.locator('[data-search-hit] [data-action="settings-font-size"]')).toBeInViewport()
  await filter.fill("density")
  await filter.press("Enter")
  const density = settings.locator('[data-action="settings-density"]')
  await density.getByRole("button", { name: /Compact|紧凑/ }).click()
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact")
  await density.getByRole("button", { name: /Standard|标准/ }).click()
  await filter.fill("keybinds")
  await filter.press("Enter")
  await expect(settings.getByRole("heading", { name: /Keyboard shortcuts|键盘快捷键/ })).toBeVisible()
  await expect(filter).toHaveValue("")
  await page.screenshot({ path: test.info().outputPath("settings.png"), animations: "disabled" })
  await page.setViewportSize({ width: 560, height: 800 })
  const category = settings.locator("select.wb-category")
  await expect(category).toBeVisible()
  await expect(category).toHaveValue("keybinds")
  await category.selectOption("general")
  await expect(settings.getByRole("heading", { name: /^(General|常规|通用)$/ }).first()).toBeVisible()
  await page.screenshot({ path: test.info().outputPath("compact.png"), animations: "disabled" })
  const themes = settings.locator('[data-action="settings-color-theme"]')
  await settings
    .locator('[data-wb="section-links"] button')
    .filter({ hasText: /Appearance|外观/ })
    .click()
  await expect(themes).toBeInViewport()
  await expect(themes.locator("[data-theme-preset]")).toHaveCount(4)
  const jade = themes.locator('[data-theme-preset="osaka-jade"]')
  await jade.click()
  await expect(jade).toHaveAttribute("aria-pressed", "true")
  expect(await themes.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath("appearance-compact.png"), animations: "disabled" })
  await themes.locator('[data-theme-preset="novaway"]').click()
  await page.setViewportSize({ width: 1440, height: 900 })
  const executed: string[] = []
  await page.route(/\/database(?:\?|\/|$)/, (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === "/database")
      return route.fulfill({
        json: [
          { id: "first", name: "Primary", type: "sqlite" },
          { id: "second", name: "Archive", type: "sqlite" },
        ],
      })
    if (path.endsWith("/tables")) return route.fulfill({ json: [{ name: "orders" }] })
    if (path.endsWith("/query")) {
      executed.push(route.request().postDataJSON().connectionID)
      return route.fulfill({ json: { rows: [[1]], columns: ["id"], rowCount: 1, durationMs: 1 } })
    }
    return route.fulfill({ json: [] })
  })
  await nav.getByRole("button", { name: /^(Database|数据库)$/ }).click()
  const modal = page.locator('[data-slot="dialog-content"].wb-dialog')
  await page
    .locator('[data-workbench="database"] [data-wb="rail"]')
    .getByRole("button", { name: /Add connection|添加连接/ })
    .click()
  await expect(modal.locator('button[form="database-connection"]')).toBeInViewport()
  await page.screenshot({ path: test.info().outputPath("connection-dialog.png"), animations: "disabled" })
  const sqlite = modal.getByRole("radio", { name: "SQLite" })
  await expect(sqlite).toBeChecked()
  await sqlite.press("ArrowLeft")
  await expect(modal.getByRole("radio", { name: "MariaDB" })).toBeChecked()
  await expect(modal.getByPlaceholder("3306")).toHaveValue("3306")
  await modal.locator('[data-wb="database-types"] label').filter({ hasText: "PostgreSQL" }).click()
  await expect(modal.getByPlaceholder("5432")).toHaveValue("5432")
  await page.keyboard.press("Escape")
  await expect(modal).toBeHidden()
  const query = page.locator('[data-wb="query"]')
  const editor = query.locator("textarea")
  await editor.fill("SELECT 1")
  await query.locator("button[aria-expanded]").click()
  await expect(editor).toBeHidden()
  await query.locator("button[aria-expanded]").click()
  await expect(editor).toHaveValue("SELECT 1")
  await page.screenshot({ path: test.info().outputPath("database.png"), animations: "disabled" })
  await page.setViewportSize({ width: 560, height: 800 })
  const rail = page.locator('[data-workbench="database"] [data-wb="rail"]')
  const toggle = page.locator('[data-workbench="database"] [data-wb="rail-toggle"]')
  await expect(rail).toBeHidden()
  await toggle.click()
  await expect(query).toBeHidden()
  await rail.getByRole("button", { name: /Archive/ }).click()
  await rail.getByRole("button", { name: "main" }).click()
  await rail.getByRole("button", { name: /Quick query|快速查询/ }).click()
  await expect(rail).toBeHidden()
  await expect(editor).toHaveValue(/orders/)
  await expect(query).toContainText("Archive")
  expect(executed).toEqual([])
  await editor.press("Control+Enter")
  await expect.poll(() => executed).toEqual(["second"])
  await expect(page.locator('[data-wb="grid"]')).toContainText("id")
  await page.screenshot({ path: test.info().outputPath("database-compact.png"), animations: "disabled" })
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(rail).toBeVisible()
  await nav.getByRole("button", { name: /^(Knowledge|知识库|知识)$/ }).click()
  const search = page.locator('[data-workbench="knowledge"] [data-wb="topbar"] input')
  await page
    .locator('[data-workbench="knowledge"] [data-wb="rail"]')
    .getByRole("button", { name: /New collection|新建集合/ })
    .click()
  const create = modal.locator('button[form="collection-create"]')
  await expect(create).toBeDisabled()
  await modal.locator('input:not([type="file"]):not([type="checkbox"])').first().fill("Test collection")
  await expect(create).toBeEnabled()
  await expect(modal.locator('[data-wb="library-tools"] button[type="button"]')).toHaveCount(3)
  await page.screenshot({ path: test.info().outputPath("collection-dialog.png"), animations: "disabled" })
  await modal.locator('[data-slot="dialog-close-button"]').click()
  await expect(modal).toBeHidden()
  await search.fill("example")
  await search.press("Escape")
  await expect(search).toHaveValue("")
  await page.screenshot({ path: test.info().outputPath("knowledge.png"), animations: "disabled" })
  await page.setViewportSize({ width: 560, height: 800 })
  const collections = page.locator('[data-workbench="knowledge"] [data-wb="rail"]')
  const collectionToggle = page.locator('[data-workbench="knowledge"] [data-wb="rail-toggle"]')
  await expect(collections).toBeHidden()
  await collectionToggle.click()
  await expect(collections).toBeVisible()
  await collectionToggle.press("Escape")
  await expect(collections).toBeHidden()
  await expect(collectionToggle).toBeFocused()
  await page.screenshot({ path: test.info().outputPath("knowledge-compact.png"), animations: "disabled" })
})

test("desktop draft, scheduled templates and compact arena", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 860 })
  await page.route("**/extension/marketplace**", (route) =>
    route.fulfill({ json: { sources: [], installed: [], legacy: [] } }),
  )
  await page.route(/\/extension(?:\?.*)?$/, (route) => route.fulfill({ json: [] }))
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  await expect(page.locator('[data-component="session-new-hero"]').first()).toBeVisible()
  const tools = page.locator('[data-component="side-pane-empty"]')
  await expect(tools.locator('[data-launcher="browser"]')).toBeVisible()
  await tools.locator('[data-launcher="tree"]').focus()
  await page.keyboard.press("Tab")
  await expect(tools.locator('[data-launcher="file"]')).toBeFocused()
  await page.screenshot({ path: test.info().outputPath("draft.png"), animations: "disabled" })
  const views = page.locator('[data-component="sidebar-view-switch"]:visible')
  const tasks = views.getByRole("button", { name: /^(Tasks|任务)$/ })
  const files = views.getByRole("button", { name: /^(Files|文件)$/ })
  await tasks.press("ArrowRight")
  await expect(files).toBeFocused()
  await expect(files).toHaveAttribute("aria-pressed", "true")
  await files.press("Home")
  await expect(tasks).toBeFocused()
  await expect(tasks).toHaveAttribute("aria-pressed", "true")
  expect(await views.locator("button > span").evaluateAll((labels) =>
    labels.length === 2 && labels.every((label) => label.scrollWidth <= label.clientWidth),
  )).toBe(true)
  await expect(page.locator('[data-component="sidebar-recent-tasks"]:visible')).toBeInViewport()
  await page
    .getByRole("button", { name: /^(Scheduled tasks|定时任务)$/ })
    .first()
    .click()
  const schedules = page.locator('[data-workbench="automation"]')
  const templates = schedules.locator("[data-template]")
  await expect(templates).toHaveCount(4)
  await page.screenshot({ path: test.info().outputPath("schedules.png"), animations: "disabled" })
  await templates.first().click()
  await expect(page.locator("#automation-create-form textarea")).not.toHaveValue("")
  await page.keyboard.press("Escape")
  await expect(page.locator("#automation-create-form")).toBeHidden()
  const workflows = schedules.getByRole("button", { name: /^(Workflows|工作流)$/ })
  await workflows.click()
  await expect(workflows).toHaveAttribute("aria-pressed", "true")
  await page
    .getByRole("navigation")
    .first()
    .getByRole("button", { name: /^(Arena|竞技场)$/ })
    .click()
  const arena = page.locator('[data-workbench="arena"]')
  await expect(arena.locator('[data-wb="arena-empty"]')).toBeVisible()
  await page.setViewportSize({ width: 560, height: 760 })
  await expect
    .poll(() => arena.locator('[data-wb="arena-layout"]').evaluate((el) => getComputedStyle(el).flexDirection))
    .toBe("column")
  await arena.getByRole("textbox").fill("Compare two approaches")
  await expect(arena.locator('button[type="submit"]')).toBeEnabled()
  await page.screenshot({ path: test.info().outputPath("arena.png"), animations: "disabled" })
})

test("Arena keeps the latest selection when an older response finishes last", async ({ page }) => {
  const runs = ["slow", "latest"].map((id) => ({
    id,
    task: `Compare ${id}`,
    contenders: 2,
    createdAt: new Date().toISOString(),
  }))
  const pending = Promise.withResolvers<void>()
  const waiting = Promise.withResolvers<void>()
  await page.route(/\/arena\/runs(?:\?|\/|$)/, async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith("/runs")) return route.fulfill({ json: runs })
    if (path.endsWith("/slow")) {
      waiting.resolve()
      await pending.promise
    }
    await route.fulfill({
      json: {
        run: runs.find((run) => path.endsWith(`/${run.id}`)),
        results: [1, 2, 3, 4].map((id) => ({ id: "model-" + id, status: "completed", text: "output ".repeat(200) })),
      },
    })
  })
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  await page
    .getByRole("navigation")
    .first()
    .getByRole("button", { name: /^(Arena|竞技场)$/ })
    .click()
  const arena = page.locator('[data-workbench="arena"]')
  await waiting.promise
  await arena.getByRole("button", { name: /Compare latest/ }).click()
  await expect(arena.locator("main")).toContainText("Compare latest")
  const finished = page.waitForResponse(/\/arena\/runs\/slow/)
  pending.resolve()
  await (await finished).finished()
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  )
  await expect(arena.locator("main")).toContainText("Compare latest")
  await expect(arena.locator('[aria-current="true"]')).toContainText("Compare latest")
  const grid = arena.locator('[data-wb="arena-results"]')
  const cards = grid.locator("section:visible")
  await expect(cards).toHaveCount(4)
  await cards
    .nth(2)
    .getByRole("button", { name: /Focus|聚焦/ })
    .click()
  await expect(cards).toHaveCount(1)
  await expect(cards).toContainText("model-3")
  await cards.getByRole("button", { name: /Compare all|全部对比/ }).click()
  await page.setViewportSize({ width: 560, height: 720 })
  await expect(cards).toHaveCount(4)
  await expect.poll(() => grid.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
})

test("settings subpages fit the panel and section shortcuts target their own content", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 840 })
  await page.route("**/extension/marketplace**", (route) =>
    route.fulfill({ json: { sources: [], installed: [], legacy: [] } }),
  )
  await page.route(/\/extension(?:\?.*)?$/, (route) => route.fulfill({ json: [] }))
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  await page.locator('[data-action="rail-menu-trigger"]').click()
  await page.locator('[data-action="rail-menu-open-settings"]').click()
  const settings = page.locator('[data-workbench="settings"]')
  await expect(settings.locator('[data-category="usage"] [data-wb="settings-page"]')).toHaveCount(0)
  const search = settings.locator('input[role="combobox"]')
  for (const id of [
    "notifications",
    "voice",
    "automation",
    "emulator",
    "memory",
    "browser",
    "computer",
    "arena",
    "usage",
    "commands",
    "hooks",
    "rules",
    "agents",
    "skills",
    "mcp",
    "data",
  ]) {
    await search.fill(id)
    await search.press("Enter")
    const active = settings.locator('[data-slot="tabs-content"][data-selected]')
    const panel = active.locator('[data-wb="settings-page"]').first()
    await expect(panel.locator('[data-wb="setting-title"] h2').first(), id).toBeVisible()
    await expect.poll(() => panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), { message: id }).toBe(true)
    await page.screenshot({ path: test.info().outputPath(`${id}.png`), animations: "disabled" })
    if (["commands", "agents", "skills", "mcp"].includes(id)) {
      await panel.locator('button[data-icon="plus-small"][data-variant="primary"]').first().click()
      const modal = page.locator('[data-slot="dialog-content"].wb-dialog')
      const submit = modal.locator('[data-slot="dialog-footer"] button[type="submit"]')
      await expect(submit).toBeVisible()
      const original = page.viewportSize()!
      await page.setViewportSize({ width: 480, height: 430 })
      await expect(submit).toBeInViewport({ ratio: 1 })
      await expect.poll(() => modal.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
      await page.screenshot({ path: test.info().outputPath(`${id}-dialog.png`), animations: "disabled" })
      await page.keyboard.press("Escape")
      await expect(modal).toBeHidden()
      await page.setViewportSize(original)
    }
    if (id === "voice") {
      const engine = panel.locator('[data-voice-choice="engine"] button')
      const mode = panel.locator('[data-voice-choice="mode"] button')
      await expect(engine.first()).toBeDisabled()
      await panel.locator('[data-slot="switch-control"]').first().click()
      await engine.last().click()
      await expect(engine.last()).toHaveAttribute("aria-pressed", "true")
      await expect(panel.locator('input[placeholder*="transcriptions"]')).toBeVisible()
      await mode.last().press("Space")
      await expect(mode.last()).toHaveAttribute("aria-pressed", "true")
      await engine.first().click()
      await expect(panel.locator('input[placeholder*="transcriptions"]')).toBeHidden()
      await expect(mode.last()).toHaveAttribute("aria-pressed", "true")
    }
    const links = panel.locator('[data-wb="section-links"] button')
    if (await links.count()) {
      await links.last().click()
      await expect(panel.locator("[data-settings-anchor]:focus"), id).toBeInViewport()
    }
  }
})

async function openMarketplace(page: import("@playwright/test").Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => {
    localStorage.setItem("novaway-theme-id", "novaway")
    localStorage.setItem("novaway-color-scheme", "light")
  })
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  const extensions = page.getByRole("button", { name: /^(Extensions|扩展)$/ }).first()
  await expect(extensions).toBeVisible({ timeout: 45_000 })
  await extensions.click()
  await expect(page.getByText(/Extensions|扩展/).first()).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-component="marketplace-hero"]')).toBeVisible()
  expect(
    await page
      .locator('[data-component="marketplace-hero"] h1')
      .evaluate((element) => parseFloat(getComputedStyle(element).fontSize)),
  ).toBeGreaterThanOrEqual(28)
  for (const width of [1440, 768]) {
    await page.setViewportSize({ width, height: 900 })
    const header = page.locator('[data-component="extensions-header"]')
    await expect(header).toBeVisible()
    if (width === 1440) await expect.poll(() => header.evaluate((element) => element.clientWidth)).toBeGreaterThan(900)
    const navigation = page.locator('nav[aria-label="Extension navigation"], nav[aria-label="扩展导航"]').first()
    await expect(navigation).toBeVisible()
    await expect(navigation).toBeInViewport({ ratio: 1 })
    expect(await header.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    await expect(navigation.locator('[aria-current="page"]')).toHaveCount(1)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.screenshot({
    path: test.info().outputPath("market-discovery.png"),
    fullPage: true,
    animations: "disabled",
  })
}

test("marketplace browser lifecycle covers discovery, source management, install, update and uninstall", async ({
  page,
}) => {
  const pageErrors: string[] = []
  page.on("pageerror", (error) => pageErrors.push(error.message))
  let installed = false
  let installedVersion = "0.1.0"
  let sourceEnabled = true
  let sourceName = "NovaWay Official"
  const customSources: Array<{
    id: string
    name: string
    type: "claude" | "novaway" | "auto"
    url: string
    enabled: boolean
    lastError?: string
  }> = []
  let operationNumber = 0
  let operationPolls = 0
  let failNextInstall = false
  let catalogErrorNext = false
  let extensionEnabled = true
  let failSourceRefreshNext = false
  const operations: Array<Record<string, unknown>> = []
  const operation = (operationType: string, phase = "completed") => {
    operationNumber += 1
    const value = {
      operationId: `browser-operation-${operationNumber}`,
      operationType,
      packageId: entry.packageId,
      phase,
      installationStatus: phase === "completed" && operationType === "uninstall" ? "absent" : "installed",
      activationStatus: phase === "completed" && operationType === "uninstall" ? "disabled" : "active",
      consumerStatus: phase === "completed" && operationType === "uninstall" ? "undiscovered" : "usable",
      cleanupStatus: phase === "completed" ? "completed" : "pending",
      disposeStatus: phase === "completed" ? "completed" : "pending",
      requiresRestart: false,
      progress: phase === "completed" ? 100 : 40,
      startedAt: Date.now(),
      ...(phase === "completed" ? { finishedAt: Date.now() } : {}),
      ...(phase === "failed"
        ? { errorCode: "MARKETPLACE_OPERATION_FAILED", recoveryHint: "Retry the installation." }
        : {}),
    }
    operations.push(value)
    return value
  }
  const installedRecord = () => ({
    ...entry,
    name: entry.packageId,
    version: installed ? installedVersion : undefined,
    source: entry.url,
    installedAt: Date.now(),
    root: `/isolated/marketplace/${entry.packageId}@0.1.0`,
    files: 4,
    bytes: 1878,
    previous:
      installed && operations.some((item) => item.operationType === "update")
        ? { version: "0.1.0", source: entry.url, installedAt: Date.now() - 1_000, files: 4, bytes: 1878 }
        : undefined,
  })

  await page.route("**/extension/marketplace**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const pathname = url.pathname
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })

    if (pathname.endsWith("/extension/marketplace") && request.method() === "GET") {
      const errors = catalogErrorNext ? ["offline: showing the last cached catalog"] : []
      catalogErrorNext = false
      await json({
        installed: installed ? [installedRecord()] : [],
        legacy: [],
        sources: [
          {
            id: "novaway-official",
            name: sourceName,
            type: "novaway",
            url: "https://example.test/catalog.json",
            enabled: sourceEnabled,
            trust: "official",
            builtin: true,
            createdAt: 0,
            updatedAt: 0,
          },
          ...customSources.map((source) => ({
            ...source,
            trust: "unverified" as const,
            builtin: false,
            createdAt: 1,
            updatedAt: 1,
          })),
        ],
        novaway: [{ ...entry, version: installed ? "0.2.0" : entry.version }],
        zcode: [],
        claude: [],
        updates:
          installed && installedVersion !== "0.2.0"
            ? [{ name: entry.packageId, state: "outdated", available: "0.2.0" }]
            : [],
        errors,
      })
      return
    }
    if (pathname.endsWith("/extension/marketplace/operations") && request.method() === "GET") {
      const pending = operations.find((item) => item.operationType === "install" && item.phase === "staging")
      if (pending) {
        operationPolls += 1
        if (operationPolls >= 2) {
          Object.assign(pending, {
            phase: "completed",
            progress: 100,
            cleanupStatus: "completed",
            disposeStatus: "completed",
            finishedAt: Date.now(),
          })
        }
      }
      await json(operations)
      return
    }
    if (pathname.endsWith("/extension/marketplace/legacy/migrations") && request.method() === "GET") {
      await json([])
      return
    }
    if (pathname.endsWith("/extension/marketplace/install") && request.method() === "POST") {
      if (failNextInstall) {
        failNextInstall = false
        operation("install", "failed")
        await json({ message: "fixture install failed" }, 400)
        return
      }
      const wasInstalled = installed
      installed = true
      installedVersion = wasInstalled ? "0.2.0" : "0.1.0"
      const lifecycleOperation = operation(wasInstalled ? "update" : "install", wasInstalled ? "completed" : "staging")
      await json({ ...installedRecord(), operationId: lifecycleOperation.operationId })
      return
    }
    if (pathname.endsWith("/extension/marketplace/sources") && request.method() === "POST") {
      const body = JSON.parse(request.postData() ?? "{}") as {
        name?: string
        type?: "claude" | "zcode" | "auto"
        url?: string
      }
      const source = {
        id: `browser-source-${customSources.length + 1}`,
        name: body.name ?? "Browser source",
        type: body.type ?? "auto",
        url: body.url ?? "https://example.test/custom.json",
        enabled: true,
      }
      customSources.push(source)
      await json({ ...source, trust: "unverified", createdAt: 1, updatedAt: 1 })
      return
    }
    if (pathname.includes("/extension/marketplace/sources/") && request.method() === "PATCH") {
      const body = JSON.parse(request.postData() ?? "{}") as {
        enabled?: boolean
        name?: string
        url?: string
        type?: "claude" | "zcode" | "auto"
      }
      const sourceId = pathname.split("/").pop() ?? ""
      if (sourceId === "novaway-official") {
        if (body.enabled !== undefined) sourceEnabled = body.enabled
        if (body.name) sourceName = body.name
        await json({
          id: sourceId,
          name: sourceName,
          type: "novaway",
          url: "https://example.test/catalog.json",
          enabled: sourceEnabled,
          trust: "official",
          builtin: true,
          createdAt: 0,
          updatedAt: 1,
        })
      } else {
        const source = customSources.find((item) => item.id === sourceId)
        if (source) Object.assign(source, body)
        await json({
          ...(source ?? { id: sourceId, name: "missing", type: "auto", url: "", enabled: false }),
          trust: "unverified",
          builtin: false,
          createdAt: 1,
          updatedAt: 1,
        })
      }
      return
    }
    if (pathname.endsWith("/refresh") && request.method() === "POST") {
      const sourceId = pathname.split("/").at(-2) ?? ""
      const source = customSources.find((item) => item.id === sourceId)
      if (failSourceRefreshNext) {
        failSourceRefreshNext = false
        if (source) source.lastError = "preflight failed: invalid catalog fixture"
        await json({ message: "preflight failed" }, 400)
        return
      }
      if (source) delete source.lastError
      await json({
        ...(source ?? {
          id: sourceId,
          name: "refreshed",
          type: "auto",
          url: "https://example.test/custom.json",
          enabled: true,
        }),
        trust: "unverified",
        builtin: false,
        createdAt: 1,
        updatedAt: 2,
      })
      return
    }
    if (pathname.includes("/extension/marketplace/sources/") && request.method() === "DELETE") {
      const sourceId = pathname.split("/").pop() ?? ""
      const index = customSources.findIndex((item) => item.id === sourceId)
      if (index >= 0) customSources.splice(index, 1)
      await json(true)
      return
    }
    if (pathname.endsWith("/update/preview") && request.method() === "POST") {
      await json({
        currentVersion: "0.1.0",
        targetVersion: "0.2.0",
        sourceChanged: false,
        sourceUrlChanged: false,
        permissionsAdded: [],
        permissionsRemoved: [],
        dependenciesAdded: {},
        dependenciesRemoved: [],
        conflictsAdded: [],
        conflictsRemoved: [],
        digestChanged: false,
        requiresConfirmation: false,
      })
      return
    }
    if (pathname.includes(`/extension/marketplace/${entry.packageId}/rollback`) && request.method() === "POST") {
      installedVersion = "0.1.0"
      await json({ ...installedRecord(), operationId: operation("rollback").operationId })
      return
    }
    if (pathname.includes(`/extension/marketplace/${entry.packageId}`) && request.method() === "DELETE") {
      installed = false
      await json(true)
      operation("uninstall")
      return
    }
    await route.continue()
  })
  await page.route(/\/extension(?:\?.*)?$/, async (route) => {
    const request = route.request()
    if (request.method() === "GET") {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify([
          {
            name: entry.packageId,
            version: "0.1.0",
            description: entry.description,
            root: "/isolated/marketplace/com.novaway.browser-marketplace-smoke@0.1.0",
            source: "plugin",
            enabled: extensionEnabled,
          },
        ]),
      })
      return
    }
    if (request.method() === "PATCH") {
      const body = JSON.parse(request.postData() ?? "{}") as { enabled?: boolean }
      extensionEnabled = body.enabled ?? extensionEnabled
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          name: entry.packageId,
          root: "/isolated/marketplace/com.novaway.browser-marketplace-smoke@0.1.0",
          source: "plugin",
          enabled: extensionEnabled,
        }),
      })
      return
    }
    await route.continue()
  })
  await page.route("**/plugin/contributions**", (route) =>
    route.fulfill({ contentType: "application/json", body: "[]" }),
  )

  page.on("dialog", (dialog) => void dialog.accept())
  await openMarketplace(page)
  await expect(page.locator('[data-component="marketplace-hero"]')).toBeVisible()
  await expect(page.locator('[data-component="marketplace-filters"]')).toBeVisible()
  const initialCard = page.locator('[data-component="market-entry"]').filter({ hasText: entry.name })
  await expect(initialCard).toBeVisible()
  await expect(initialCard).toHaveAttribute("data-market-trust", "verified")
  await page.getByRole("combobox", { name: /^(Source|来源)$/ }).selectOption("novaway-official")
  await expect(initialCard).toHaveAttribute("data-market-source", "novaway-official")
  await expect(
    page.locator('[data-component="market-entry"]:not([data-market-source="novaway-official"])'),
  ).toHaveCount(0)
  await page.getByRole("combobox", { name: /^(Source|来源)$/ }).selectOption("all")

  const sourceNameInput = page.getByRole("textbox", { name: /Source name|名称/i }).first()
  const smokeEntry = page.locator('[data-component="market-entry"]').filter({ hasText: entry.name })
  await smokeEntry.getByRole("button", { name: /Details|详情/ }).click()
  const detailsDialog = page.locator('[data-component="marketplace-details-dialog"]')
  await expect(detailsDialog).toContainText("filesystem.read")
  await expect(detailsDialog).toContainText("novaway-v2")
  expect(await detailsDialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath("market-details.png"), animations: "disabled" })
  await detailsDialog.getByRole("button", { name: /Close|关闭/ }).click()

  await expect(detailsDialog).toHaveCount(0)
  const searchInput = page.getByRole("textbox", { name: /Search names|搜索名称/ })
  await searchInput.fill("Browser Marketplace")
  await expect(smokeEntry).toBeVisible()
  await expect(page.locator('[data-component="market-entry"]').filter({ hasText: "ppt-master" })).toHaveCount(0)
  await searchInput.fill("")
  const categoryFilter = page.getByRole("combobox", { name: /Use case|用途|Category|分类/ })
  await categoryFilter.selectOption("testing")
  await expect(smokeEntry).toBeVisible()
  await categoryFilter.selectOption("all")
  await searchInput.fill("no-such-plugin")
  await expect(page.getByText(/No extensions match the filters|没有符合筛选条件的扩展/)).toBeVisible()
  await searchInput.press("Escape")
  await expect(searchInput).toHaveValue("")
  await expect(smokeEntry).toBeVisible()
  await page.getByRole("button", { name: /Marketplace sources|市场源/ }).click()
  await expect(page.locator('[data-component="marketplace-sources-dialog"]')).toBeVisible()
  await expect(
    page
      .locator('[data-component="marketplace-sources-dialog"]')
      .getByText(/official|官方/i)
      .first(),
  ).toBeVisible()
  const sourceModal = page.locator('.wb-dialog:has([data-component="marketplace-sources-dialog"])')
  await expect
    .poll(() =>
      sourceModal.evaluate((element) => {
        const box = element.getBoundingClientRect()
        return Math.abs(box.left + box.right - window.innerWidth)
      }),
    )
    .toBeLessThan(2)
  await page.screenshot({ path: test.info().outputPath("market-sources.png"), animations: "disabled" })
  const addSource = async (name: string, type: "auto" | "claude" | "zcode") => {
    await sourceNameInput.fill(name)
    await page.getByRole("combobox", { name: /Source type|源类型/ }).selectOption(type)
    await page.getByRole("textbox", { name: "URL" }).fill(`https://example.test/${type}.json`)
    await page.getByRole("button", { name: /Add source|添加源/ }).click()
    await expect(page.getByText(name, { exact: true })).toBeVisible()
  }
  await addSource("Browser Test Source", "auto")
  await addSource("Claude Test Source", "claude")
  await addSource("NovaWay Test Source", "novaway")

  const customSource = page.locator('[data-source-id="browser-source-1"]')
  await customSource.getByRole("button", { name: /Edit|编辑/ }).click()
  await sourceNameInput.fill("Browser Test Source Edited")
  await page.getByRole("textbox", { name: "URL" }).fill("https://example.test/browser-source-edited.json")
  await page.getByRole("button", { name: /Save source|保存源/ }).click()
  await expect(page.getByText("Browser Test Source Edited", { exact: true })).toBeVisible()
  const editedSource = page.locator('[data-source-id="browser-source-1"]')
  await editedSource.getByRole("button", { name: /Disable|停用/ }).click()
  await expect(editedSource).toContainText(/disabled|已停用/)
  await editedSource.getByRole("button", { name: /Enable|启用/ }).click()
  await editedSource.getByRole("button", { name: /Refresh|刷新/ }).click()
  failSourceRefreshNext = true
  await editedSource.getByRole("button", { name: /Refresh|刷新/ }).click()
  await expect(editedSource).toContainText("preflight failed")
  await page
    .locator('[data-component="marketplace-sources-dialog"]')
    .getByRole("button", { name: /Close|关闭/ })
    .last()
    .click()

  await smokeEntry.getByRole("button", { name: /Install|安装/ }).click()
  await expect(page.locator('[data-component="market-operation-history"]')).not.toHaveAttribute("open", "")
  await page.locator('[data-component="market-operation-history"] summary').click()
  await expect(page.locator('[data-component="market-operation-history"]')).toContainText("completed")
  await expect(page.getByText(/Installed|已安装/).first()).toBeVisible()

  await page.getByRole("button", { name: /Update|更新/ }).click()
  await expect(page.locator('[data-component="market-operation-history"]')).toContainText("install")
  await expect(smokeEntry.getByRole("button", { name: /Remove|卸载/ })).toBeVisible()
  await smokeEntry.getByRole("button", { name: /Roll back|回滚/ }).click()
  await expect(page.locator('[data-component="market-operation-history"]')).toContainText("rollback")

  await page.getByRole("button", { name: /Marketplace sources|市场源/ }).click()
  await expect(page.locator('[data-component="marketplace-sources-dialog"]')).toBeVisible()
  await editedSource.getByRole("button", { name: /Remove|删除/ }).click()
  await page
    .getByRole("button", { name: /Delete|删除/ })
    .last()
    .click()
  await expect(page.locator('[data-source-id="browser-source-1"]')).toHaveCount(0)
  await page
    .locator('[data-component="marketplace-sources-dialog"]')
    .getByRole("button", { name: /Close|关闭/ })
    .last()
    .click()
  await expect(smokeEntry.getByRole("button", { name: /Remove|卸载/ })).toBeVisible()
  await smokeEntry.getByRole("button", { name: /Remove|卸载/ }).click()
  await page
    .getByRole("button", { name: /Uninstall|卸载/ })
    .last()
    .click()
  await expect(page.locator('[data-component="market-operation-history"]')).toContainText("uninstall")
  await expect(smokeEntry.getByRole("button", { name: /Install|安装/ })).toBeVisible()

  failNextInstall = true
  await smokeEntry.getByRole("button", { name: /Install|安装/ }).click()
  await expect(page.locator('[data-component="market-operation-history"]')).toContainText("failed")
  await expect(page.locator('[data-component="market-operation-history"]')).toContainText("MARKETPLACE")
  await smokeEntry.getByRole("button", { name: /Install|安装/ }).click()
  await expect(page.locator('[data-component="market-operation-history"]')).toContainText("completed")

  catalogErrorNext = true
  await page.getByRole("button", { name: /Refresh catalog|刷新目录/ }).click()
  await expect(page.locator('[data-component="market-catalog-errors"]')).toContainText("offline")
  await expect(smokeEntry).toBeVisible()
  await page.getByRole("button", { name: /Marketplace sources|市场源/ }).click()
  await expect(page.locator('[data-component="marketplace-sources-dialog"]')).toBeVisible()
  await page
    .locator('[data-component="marketplace-sources-dialog"]')
    .getByRole("button", { name: /Close|关闭/ })
    .last()
    .click()
  await searchInput.fill("Browser Marketplace")
  await smokeEntry.getByRole("button", { name: /Details|详情/ }).click()
  await page
    .locator('[data-component="marketplace-details-dialog"]')
    .getByRole("button", { name: /Close|关闭/ })
    .evaluate((element) => (element as HTMLButtonElement).click())
  await page.locator('[data-component="market-operation-history"] summary').click()
  await searchInput.fill("")
  await searchInput.scrollIntoViewIfNeeded()
  await page.screenshot({ path: test.info().outputPath("market-light.png"), fullPage: true })
  await page.evaluate(() => {
    localStorage.setItem("novaway-color-scheme", "dark")
    window.dispatchEvent(new StorageEvent("storage", { key: "novaway-color-scheme", newValue: "dark" }))
  })
  await page.screenshot({ path: test.info().outputPath("market-dark.png"), fullPage: true })
  await page.setViewportSize({ width: 768, height: 900 })
  const visibleMarketplace = page.locator('[data-component="marketplace"]:visible').last()
  await expect
    .poll(async () => visibleMarketplace.evaluate((element) => element.scrollWidth <= element.clientWidth), {
      timeout: 5_000,
    })
    .toBe(true)
  await page.screenshot({ path: test.info().outputPath("market-narrow.png"), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole("button", { name: /^(Installed|已安装)$/ }).click()
  await expect(page.getByText(entry.packageId, { exact: true }).first()).toBeVisible()
  await page.screenshot({ path: test.info().outputPath("installed-dark.png"), fullPage: true })
  const managed = page.locator('[data-wb="installed"]')
  const find = managed.getByRole("searchbox")
  await find.fill("PDF")
  await expect(managed.getByText(entry.packageId, { exact: true })).toHaveCount(0)
  await expect(managed.locator('[data-component="builtin-extension-row"]').first()).toBeVisible()
  await find.press("Escape")
  await managed.locator("summary").first().click()
  await expect(managed.locator("details code").first()).toBeVisible()
  const extensionSwitch = page.getByRole("switch", { name: entry.packageId, exact: true })
  await expect(extensionSwitch).toHaveAttribute("aria-checked", "true")
  await extensionSwitch.evaluate((element) => (element as HTMLInputElement).click())
  await expect(extensionSwitch).toHaveAttribute("aria-checked", "false")
  await expect(managed.locator("details code").first()).toBeVisible()
  await extensionSwitch.evaluate((element) => (element as HTMLInputElement).click())
  await expect(extensionSwitch).toHaveAttribute("aria-checked", "true")
  await page.getByRole("button", { name: "Marketplace", exact: true }).first().click()
  await searchInput.fill("Browser Marketplace")
  await page.getByRole("button", { name: /^(Installed|已安装)$/ }).click()
  await page.getByRole("button", { name: "Marketplace", exact: true }).first().click()
  await expect(searchInput).toHaveValue("Browser Marketplace")
  expect(pageErrors).toEqual([])
})

test("team directory supports role search, arrow navigation and detail focus return", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 820 })
  await page.route("**/extension/marketplace**", (route) =>
    route.fulfill({ json: { sources: [], installed: [], legacy: [] } }),
  )
  await page.route(/\/extension(?:\?.*)?$/, (route) => route.fulfill({ json: [] }))
  await page.route("**/expert-center/teams**", (route) =>
    route.fulfill({
      json: [
        {
          id: "delivery",
          name: "Studio Delivery",
          capabilities: ["Delivery"],
          scenarios: [],
          memberCount: 1,
          memberPreview: [{ name: "Morgan", role: "Reviewer" }],
          autoEligible: true,
        },
      ],
    }),
  )
  await page.route("**/expert-center/experts**", (route) =>
    route.fulfill({
      json: [
        {
          id: "morgan",
          name: "Morgan",
          position: "Engineer",
          department: { id: "design", name: "Design" },
          role: "Reviewer",
          capabilities: ["Accessibility"],
          available: true,
          autoEligible: false,
          description: "Reviews interface changes before release.",
        },
      ],
    }),
  )
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  await page
    .getByRole("navigation")
    .first()
    .getByRole("button", { name: /^(Teams|团队)$/ })
    .click({ timeout: 8000 })
  const panel = page.locator('[data-component="expert-directory"]')
  const expert = panel.locator('[data-executor-kind="expert"]')
  await expect(expert).toBeVisible()
  await page.setViewportSize({ width: 740, height: 820 })
  await expect(panel.getByText(/^(1 employee|1 名员工)$/)).toBeVisible()
  await panel.screenshot({ path: test.info().outputPath("teams.png"), animations: "disabled" })
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  const search = panel.getByRole("textbox")
  await search.fill("Reviewer")
  await expect(expert).toBeVisible()
  await expect(panel.locator('[data-executor-kind="team"]')).toHaveCount(0)
  await search.press("Escape")
  await expect(search).toHaveValue("")
  const tabs = panel.getByRole("tab")
  await tabs.first().press("ArrowLeft")
  await expect(tabs.last()).toBeFocused()
  await expect(tabs.last()).toHaveAttribute("aria-selected", "true")
  await expert.press("Enter")
  await expect(panel.getByRole("complementary")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(expert).toBeFocused()
})

test("chat focus restores panels and preserves drafts", async ({ page }) => {
  await prepareDock(page, "ses_focus_demo")
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  const focus = page.locator('[data-action="toggle-chat-focus"]').first()
  const input = page.locator('[data-component="prompt-input"]').first()
  const width = (name: string) =>
    page
      .locator('[data-component="' + name + '"]')
      .first()
      .evaluate((el) => el.clientWidth)
  await expect(page.locator('[data-component="side-pane-empty"]').first()).toBeVisible()
  await input.fill("draft")
  await expect.poll(() => width("sidebar-panel-slot")).toBeGreaterThan(100)
  await expect(page.locator('[data-action="toggle-right-panel"]')).toHaveCount(1)
  const left = await width("sidebar-panel-slot")
  const right = await width("side-pane-frame")
  await focus.click()
  await expect(focus).toHaveAttribute("aria-pressed", "true")
  await expect.poll(() => width("sidebar-panel-slot")).toBe(0)
  await expect.poll(() => width("side-pane-frame")).toBe(0)
  const art = page.locator('[data-slot="titlebar-landscape"]')
  await expect(art).toHaveCSS("pointer-events", "none")
  await expect.poll(() => art.evaluate((el) => el.clientWidth)).toBeGreaterThan(160)
  await page.locator('[data-component="workspace-titlebar"]').screenshot({
    path: test.info().outputPath("titlebar.png"),
    animations: "disabled",
  })
  await page.keyboard.press("Control+Alt+z")
  await expect(focus).toHaveAttribute("aria-pressed", "false")
  await expect.poll(() => width("sidebar-panel-slot")).toBe(left)
  await expect.poll(() => width("side-pane-frame")).toBe(right)
  await expect(input).toHaveText("draft")
  await page.locator('[data-action="toggle-right-panel"]').first().click()
  await expect.poll(() => width("side-pane-frame")).toBe(0)
  await focus.click()
  await focus.click()
  await expect.poll(() => width("side-pane-frame")).toBe(0)
  await focus.click()
  await page.locator('[data-action="show-session-sidebar"]').first().click()
  await expect(focus).toHaveAttribute("aria-pressed", "false")
  await expect.poll(() => width("sidebar-panel-slot")).toBe(left)
  await expect.poll(() => width("side-pane-frame")).toBe(0)
  await focus.click()
  await page.locator('[data-action="toggle-right-panel"]').first().click()
  await expect(focus).toHaveAttribute("aria-pressed", "false")
  await expect.poll(() => width("side-pane-frame")).toBe(right)
  await focus.click()
  await page.setViewportSize({ width: 720, height: 860 })
  await expect(focus).toBeHidden()
  await page.setViewportSize({ width: 1360, height: 860 })
  await expect(focus).toHaveAttribute("aria-pressed", "false")
  await expect(input).toHaveText("draft")
})

test("connected models show capabilities and keep recent choices unique", async ({ page }) => {
  await prepareDock(page, "ses_model_picker")
  const long = "Vision " + "extended ".repeat(10) + "Pro"
  const models = Object.fromEntries(
    ["basic", "vision"].map((id) => [
      id,
      {
        id,
        providerID: "test",
        name: id === "vision" ? long : "Basic",
        api: { id, url: "", npm: "" },
        capabilities: {
          reasoning: id === "vision",
          input: { text: true, image: id === "vision" },
          output: { text: true },
        },
        ...(id === "vision" ? { limit: { context: 128000, output: 4000 } } : {}),
      },
    ]),
  )
  const provider = { id: "test", name: "Test Provider", source: "config", env: [], options: {}, models }
  await page.route(
    (url) => url.pathname === "/provider",
    (route) => route.fulfill({ json: { all: [provider], connected: ["test"], default: { test: "basic" } } }),
  )
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  const trigger = page.locator('[data-action="prompt-model"]').first()
  await expect(trigger).toContainText("Basic")
  await trigger.press("Enter")
  const picker = page.locator(".model-picker:visible").last()
  const vision = picker.locator('[data-key="test:vision"]')
  await expect(vision).toContainText(/128,000/)
  await expect(vision).toContainText(/Reasoning|推理/)
  await expect(vision).toContainText(/image|图像/)
  await expect(vision.getByTitle(long)).toBeVisible()
  await picker.locator('[data-key="test:basic"]').hover()
  await expect(picker.locator('[data-key="test:basic"]')).not.toContainText("context")
  const input = picker.getByRole("textbox")
  await input.fill("vision")
  await expect(picker.locator('[data-slot="list-item"]')).toHaveCount(1)
  await input.press("Enter")
  await expect(trigger).toContainText("Vision")
  await expect(picker).toBeHidden()
  await expect(page.locator('[data-component="prompt-input"]').first()).toBeFocused()
  await trigger.press("Enter")
  await expect(picker.getByText(/Recently used|最近使用/)).toBeVisible()
  await expect(vision).toHaveCount(1)
  await expect(vision).toHaveAttribute("data-selected", "true")
  const summary = vision.locator('[data-component="model-summary"] > span:last-child')
  await expect
    .poll(() =>
      summary.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1),
    )
    .toBe(true)
  await picker.screenshot({ path: test.info().outputPath("connected-models.png"), animations: "disabled" })
  const capabilities = picker.locator('[data-action="model-capability"]')
  await capabilities.selectOption("reasoning")
  await expect(picker.locator('[data-slot="list-item"]')).toHaveCount(1)
  await capabilities.selectOption("image")
  await expect(vision).toBeVisible()
  await capabilities.selectOption("all")
  const pin = picker.getByRole("button", { name: "Favorite model Basic" })
  await pin.click()
  await expect(pin).toHaveAttribute("aria-pressed", "true")
  await expect(trigger).toContainText("Vision")
  await page.keyboard.press("Escape")
  await trigger.press("Enter")
  await capabilities.selectOption("favorites")
  await expect(picker.locator('[data-slot="list-item"]')).toHaveCount(1)
  await expect(pin).toHaveAttribute("aria-pressed", "true")
  await pin.click()
  await expect(picker.locator('[data-slot="list-item"]')).toHaveCount(0)
})

test("model picker opens by keyboard and browses providers without connecting", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 820 })
  await page.route("**/extension/marketplace**", (route) =>
    route.fulfill({ json: { sources: [], installed: [], legacy: [] } }),
  )
  await page.route(/\/extension(?:\?.*)?$/, (route) => route.fulfill({ json: [] }))
  const all = ["Ollama", "DeepSeek", "OpenAI"].map((name) => ({
    id: name.toLowerCase(),
    name,
    source: "config",
    env: [],
    options: {},
    models: {},
  }))
  await page.route(/\/provider(?:\?.*)?$/, (route) => route.fulfill({ json: { all, connected: [], default: {} } }))
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  const trigger = page.locator('[data-action="prompt-model"]').first()
  await expect(trigger).toBeVisible()
  await trigger.press("Enter")
  const picker = page.locator(".model-picker:visible").last()
  await expect(picker.getByText("DeepSeek", { exact: true })).toBeVisible()
  await picker.screenshot({ path: test.info().outputPath("models.png"), animations: "disabled" })
  await picker.getByRole("button", { name: /Show more providers|查看更多供应商/ }).click()
  const input = picker.getByRole("textbox")
  await expect(input).toBeFocused()
  await input.fill("ollama")
  await expect(picker.locator('[data-slot="list-item"]')).toHaveCount(1)
  await input.press("Escape")
  await expect(picker).toHaveCount(0)
})

test("split chat keeps answered questions, checklist and turn actions usable", async ({ page }) => {
  const sessionID = "ses_split_review"
  await prepareDock(page, sessionID)
  await page.setViewportSize({ width: 1120, height: 900 })
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => sessionStorage.setItem("fixture-copy", text) },
    }),
  )
  const created = Date.now() - 3000
  const user = {
    id: "msg_001",
    sessionID,
    role: "user",
    time: { created },
    agent: "build",
    model: { providerID: "fixture", modelID: "fixture" },
  }
  const assistant = {
    id: "msg_002",
    sessionID,
    role: "assistant",
    parentID: user.id,
    modelID: "fixture",
    providerID: "fixture",
    mode: "build",
    agent: "build",
    path: { cwd: directory, root: directory },
    cost: 0,
    time: { created, completed: created + 2400 },
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  }
  const todos = ["Check dependencies", "Build desktop", "Verify output"].map((content, i) => ({
    id: String(i),
    content,
    status: "completed",
    priority: "medium",
  }))
  const question = { header: "Scope", question: "Which target should I check?", options: [] }
  const text = "## Dependencies\n\nReady.\n\n## Build\n\nComplete.\n\n## Output\n\nVerified."
  const tool = (id: string, tool: string, input: object, metadata: object) => ({
    id,
    sessionID,
    messageID: assistant.id,
    type: "tool",
    tool,
    callID: "call_" + id,
    state: {
      status: "completed",
      input,
      metadata,
      title: tool,
      output: "",
      time: { start: created, end: created + 10 },
    },
  })
  await page.route(
    (url) => url.pathname === `/session/${sessionID}/message`,
    (route) =>
      route.fulfill({
        json: [
          {
            info: user,
            parts: [
              {
                id: "prt_001",
                sessionID,
                messageID: user.id,
                type: "text",
                text: "Check the build and summarize the results",
              },
            ],
          },
          {
            info: assistant,
            parts: [
              tool("prt_002", "bash", { command: "bun run build", description: "Build desktop" }, {}),
              tool("prt_003", "question", { questions: [question] }, { answers: [["Desktop"]] }),
              tool("prt_004", "todowrite", { todos }, { todos }),
              { id: "prt_005", sessionID, messageID: assistant.id, type: "text", text },
            ],
          },
        ],
      }),
  )
  await page.goto(`/${workspaceSlug()}/session/${sessionID}`, { waitUntil: "commit" })
  const history = page.locator('[data-history] > [data-component="turn-fold-trigger"]')
  await expect(history).toHaveAttribute("aria-expanded", "false")
  await history.press("Enter")
  await expect(history).toHaveAttribute("aria-expanded", "true")
  const answers = page.locator('[data-component="question-answers"]')
  await expect(answers).toContainText("Desktop")
  await expect.poll(() => answers.evaluate((el) => el.clientWidth)).toBeGreaterThan(240)
  const header = page.locator('[data-component="workspace-header"]').first()
  const status = header.locator('[data-component="status-panel-expand"]')
  const panel = header.locator('[data-component="status-panel-expanded"]')
  await expect(status).toHaveAttribute("aria-expanded", "false")
  await expect(status).toHaveText("Git")
  await expect(panel).toBeHidden()
  await status.press("Enter")
  await expect(panel).toBeVisible()
  await status.press("Escape")
  await expect(panel).toBeHidden()
  await expect(status).toBeFocused()
  const checklist = page.locator('[data-component="todo-grouped-overview"]')
  const toggle = checklist.locator(":scope > button")
  await expect(checklist.locator('[data-slot="task-meter"]')).toHaveAttribute("data-complete", "true")
  await page.screenshot({ path: test.info().outputPath("split-chat.png"), animations: "disabled" })
  await toggle.press("Enter")
  await expect(checklist.locator('[data-slot="task-list"]')).toContainText("Verify output")
  await toggle.press("Enter")
  await expect(checklist.locator('[data-slot="task-list"]')).toBeHidden()
  await history.click()
  await expect(history).toHaveAttribute("aria-expanded", "false")
  const actions = page.locator('[data-component="turn-actions"]')
  await expect(actions).toHaveCSS("opacity", "1")
  const save = actions.locator('[data-icon="pin"]')
  await save.press("Enter")
  await expect(save).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("Control+Alt+f")
  const search = page.locator('[data-component="conversation-search"]')
  await search.getByRole("button", { name: /^(Saved|收藏)$/ }).click()
  const hit = search.locator('[data-slot="conversation-hit"]')
  await expect(hit).toContainText("Check the build")
  await hit.getByRole("button", { name: /Save turn|收藏此轮/ }).click()
  await page.keyboard.press("Escape")
  await expect(save).toHaveAttribute("aria-pressed", "false")
  await actions.locator('[data-icon="copy"]').click()
  await expect(actions.getByRole("status")).toHaveText(/Copied|已复制/)
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("fixture-copy"))).toBe(text)
  await page.screenshot({ path: test.info().outputPath("split-actions.png"), animations: "disabled" })
  const toolbar = page.locator('[data-component="composer-toolbar"]:visible').first()
  await expect.poll(() => toolbar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await expect.poll(() => toolbar.evaluate((el) => el.clientHeight)).toBeLessThan(56)
})

test("assistant code wraps independently and copies the original source", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 900 })
  await page.route("**/extension/marketplace**", (route) =>
    route.fulfill({ json: { sources: [], installed: [], legacy: [] } }),
  )
  await page.route(/\/extension(?:\?.*)?$/, (route) => route.fulfill({ json: [] }))
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => sessionStorage.setItem("fixture-copy", text) },
    }),
  )
  const sessionID = "ses_markdown_fixture"
  const created = Date.now()
  const row = {
    id: sessionID,
    title: "Release notes",
    directory,
    projectID: "market-test",
    slug: sessionID,
    version: "test",
    time: { created, updated: created },
  }
  const code = `const modules = "${"workspace/".repeat(12)}index.ts"`
  const text = [
    "## Build summary",
    "",
    "### Source files",
    "",
    "```ts",
    code,
    "```",
    "",
    "```sh",
    "bun run build",
    "```",
    "",
    "### Module status",
    "",
    "| Module | Status |",
    "| --- | --- |",
    "| Desktop | Ready |",
    "| Renderer | Ready |",
  ].join("\n")
  const user = {
    id: "msg_001",
    sessionID,
    role: "user",
    time: { created },
    agent: "build",
    model: { providerID: "fixture", modelID: "fixture" },
  }
  const assistant = {
    id: "msg_002",
    sessionID,
    role: "assistant",
    time: { created, completed: created + 1 },
    parentID: user.id,
    modelID: "fixture",
    providerID: "fixture",
    mode: "build",
    agent: "build",
    path: { cwd: directory, root: directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  }
  await page.route(/\/session(?:\?.*)?$/, (route) => route.fulfill({ json: [row] }))
  // An incomplete team overview must not take down the conversation.
  await page.route(`**/session/${sessionID}/team**`, (route) => route.fulfill({ json: { members: [] } }))
  await page.route(
    (url) => [`/session/${sessionID}`, `/session/${sessionID}/message`].includes(url.pathname),
    (route) =>
      route.fulfill({
        json: new URL(route.request().url()).pathname.endsWith("/message")
          ? [
              {
                info: { ...user, id: "msg_000", time: { created: created - 10 } },
                parts: [{ id: "prt_000", sessionID, messageID: "msg_000", type: "text", text: "Earlier build notes" }],
              },
              {
                info: user,
                parts: [{ id: "prt_001", sessionID, messageID: user.id, type: "text", text: "Summarize the build" }],
              },
              { info: assistant, parts: [{ id: "prt_002", sessionID, messageID: assistant.id, type: "text", text }] },
            ]
          : row,
      }),
  )
  await page.goto(`/${workspaceSlug()}/session/${sessionID}`, { waitUntil: "commit" })
  const blocks = page.locator('[data-component="text-part"] [data-component="markdown-code"]')
  await expect(blocks).toHaveCount(2)
  const find = page.locator('[data-action="find-conversation"]').first()
  await find.click()
  const search = page.locator('[data-component="conversation-search"]')
  const query = search.getByRole("searchbox")
  await expect(query).toBeFocused()
  await query.fill("build")
  const selected = search.locator('[data-slot="conversation-hit"][data-active="true"]')
  await expect(selected).toContainText("Summarize")
  await query.press("ArrowDown")
  await expect(selected.locator("mark")).toHaveText("Build")
  await query.press("ArrowDown")
  await expect(selected.locator("mark")).toHaveText("build")
  await query.press("ArrowDown")
  await expect(selected).toContainText("Earlier build notes")
  await query.press("ArrowUp")
  await expect(selected).toContainText("Summarize")
  await query.press("ArrowDown")
  await query.fill("build summary")
  await expect(selected.locator("mark")).toHaveText("Build summary")
  const hit = search.locator('[data-slot="conversation-hit"]')
  await expect(hit).toContainText("Summarize the build")
  await hit.getByRole("button", { name: /Save turn|收藏此轮/ }).click()
  await query.fill("not-in-this-thread")
  await expect(search.getByRole("status")).toBeVisible()
  await query.fill("Summarize")
  await query.press("Enter")
  await expect(search).toBeHidden()
  await page.keyboard.press("Control+Alt+f")
  await search.getByRole("button", { name: /^(Saved|收藏)$/ }).click()
  await expect(hit).toContainText("Build summary")
  await hit.getByRole("button", { name: /Save turn|收藏此轮/ }).click()
  await expect(search.getByRole("status")).toBeVisible()
  await expect(query).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(search).toBeHidden()
  const first = blocks.first()
  await expect(first).toHaveAttribute("data-language", "ts")
  await expect(blocks.last()).toHaveAttribute("data-language", "sh")
  const fold = first.locator('[data-slot="markdown-fold-button"]')
  await fold.press("Enter")
  await expect(first.locator("pre")).toBeHidden()
  await expect(blocks.last().locator("pre")).toBeVisible()
  await first.locator('[data-slot="markdown-copy-button"]').click()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("fixture-copy")?.trim())).toBe(code)
  await fold.press("Enter")
  await expect(first.locator("pre")).toBeVisible()
  const wrap = first.locator('[data-slot="markdown-wrap-button"]')
  await wrap.press("Enter")
  await expect(wrap).toHaveAttribute("aria-pressed", "true")
  await expect(blocks.last().locator('[data-slot="markdown-wrap-button"]')).toHaveAttribute("aria-pressed", "false")
  await expect.poll(() => first.locator("pre").evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await first.locator('[data-slot="markdown-copy-button"]').click()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("fixture-copy"))).toBe(code)
  const reply = first.locator("xpath=..")
  await expect(reply.locator("table")).toBeVisible()
  await expect(reply.locator("table")).toHaveCSS("overflow-x", "auto")
  const controls = first.locator(":scope > button")
  await expect(controls).toHaveCount(4)
  expect(
    await controls.evaluateAll((buttons) => {
      const boxes = buttons.map((button) => button.getBoundingClientRect())
      return boxes.every((box, i) => box.width > 0 && (!i || boxes[i - 1].right <= box.left))
    }),
  ).toBe(true)
  const outline = reply.locator('[data-slot="reply-outline"]')
  await outline.locator("summary").click()
  await expect(outline.getByRole("button")).toHaveCount(3)
  const entries = outline.getByRole("button")
  await outline.locator("summary").press("ArrowDown")
  await expect(entries.first()).toBeFocused()
  await page.keyboard.press("End")
  await expect(entries.last()).toBeFocused()
  await page.keyboard.press("ArrowUp")
  await expect(entries.nth(1)).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(outline.locator("summary")).toBeFocused()
  await expect(entries.first()).toBeHidden()
  await page.keyboard.press("Enter")
  await outline.getByRole("button", { name: "Module status" }).click()
  await expect(reply.getByRole("heading", { name: "Module status" })).toBeFocused()
  await expect(reply.getByRole("heading", { name: "Module status" })).toBeInViewport()
  const viewCode = first.getByRole("button", { name: "View code" })
  await viewCode.click()
  const reader = page.locator('[data-component="response-reader"]')
  await expect(reader).toBeVisible()
  await expect(reader.locator("pre")).toHaveText(code)
  await reader.getByRole("button", { name: "Increase text size" }).click()
  await expect(reader.locator("article > [data-component=markdown]")).toHaveCSS("zoom", "1.1")
  await reader.getByRole("button", { name: "110%" }).click()
  await expect(reader.locator("article > [data-component=markdown]")).toHaveCSS("zoom", "1")
  await reader.getByRole("button", { name: "Wrap lines" }).click()
  await expect(reader.locator("article")).toHaveAttribute("data-wrap", "true")
  const download = page.waitForEvent("download")
  await reader.getByRole("button", { name: "Download" }).click()
  const source = await download
  expect(source.suggestedFilename()).toBe("code.ts")
  expect(await (await import("node:fs/promises")).readFile(await source.path(), "utf8")).toBe(code)
  await page.keyboard.press("Escape")
  await expect(reader).toHaveCount(0)
  await expect(viewCode).toBeFocused()
  const replyActions = page.locator('[data-slot="text-part-copy-wrapper"]').last()
  const copyResponse = replyActions.getByRole("button", { name: "Copy response" })
  await copyResponse.press("Enter")
  await expect(replyActions.getByRole("button", { name: "Copied" })).toHaveAttribute("data-icon", "check")
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("fixture-copy"))).toBe(text)
  const readResponse = replyActions.getByRole("button", { name: "Read response" })
  await readResponse.press("Space")
  await expect(reader.locator("table")).toBeVisible()
  await reader.getByRole("button", { name: "Close", exact: true }).click()
  await expect(reader).toHaveCount(0)
  await expect(readResponse).toBeFocused()
  await reply.screenshot({ path: test.info().outputPath("reply.png"), animations: "disabled" })
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new Error("Clipboard unavailable")
    }
  })
  const copy = blocks.last().locator('[data-slot="markdown-copy-button"]')
  await copy.click()
  await expect(copy).toHaveAttribute("aria-label", /Copy failed|复制失败/)
  await expect(copy).not.toHaveAttribute("data-copied", "true")
})

async function prepareDock(page: import("@playwright/test").Page, id: string, options?: { globalChat: true }) {
  await page.setViewportSize({ width: 1360, height: 860 })
  await page.route("**/extension/marketplace**", (route) =>
    route.fulfill({ json: { sources: [], installed: [], legacy: [] } }),
  )
  await page.route(/\/extension(?:\?.*)?$/, (route) => route.fulfill({ json: [] }))
  const now = Date.now()
  const row = {
    id,
    title: "Workspace review",
    directory: options?.globalChat ? resolve(directory, "global-chat", "sessions", id) : directory,
    projectID: options?.globalChat ? "global-chat" : "market-test",
    scope: "project",
    slug: id,
    version: "test",
    time: { created: now, updated: now },
  }
  await page.route(
    (url) => url.pathname === "/session",
    (route) => route.fulfill({ json: [row] }),
  )
  await page.route(
    (url) => url.pathname === `/session/${id}`,
    (route) => route.fulfill({ json: row }),
  )
  await page.route(
    (url) => url.pathname === `/session/${id}/team`,
    (route) => route.fulfill({ json: { members: [], tasks: [] } }),
  )
}

test("rail appearance stays open across a slow pointer crossing and commits clicked preferences", async ({ page }) => {
  await prepareDock(page, "ses_appearance")
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  const menu = page.locator('[data-action="rail-menu-trigger"]')
  const appearance = page.locator('[data-action="rail-appearance-trigger"]')
  const dark = page.locator('[data-quick-scheme="dark"]')
  const jade = page.locator('[data-quick-theme="osaka-jade"]')
  const root = page.locator("html")
  await expect(page.locator('[data-component="prompt-input"]')).toBeVisible()
  await page.clock.install()
  await menu.click()
  await appearance.hover()
  await expect(dark).toBeVisible()

  // A diagonal move towards the top row crosses the neighboring Settings item.
  await page.locator('[data-action="rail-menu-open-settings"]').hover()
  await page.clock.fastForward(500)
  await expect(appearance).toHaveAttribute("aria-expanded", "true")
  await appearance.click()
  await expect(appearance).toHaveAttribute("aria-expanded", "true")
  await expect(dark).toBeVisible()
  await dark.hover()
  await expect(root).toHaveAttribute("data-color-scheme", "light")
  await dark.click()
  await expect(root).toHaveAttribute("data-color-scheme", "dark")
  await expect(dark).toHaveAttribute("aria-pressed", "true")
  await jade.click()
  await expect(root).toHaveAttribute("data-theme", "osaka-jade")
  await expect(jade).toHaveAttribute("aria-pressed", "true")
  const serif = page.locator('[data-quick-font-style="serif"]')
  await serif.click()
  await expect(serif).toHaveAttribute("aria-pressed", "true")
  const slider = page.locator('[data-action="rail-appearance-panel"]').getByRole("slider").last()
  const bounds = await slider.boundingBox()
  if (!bounds) throw new Error("Content width slider missing")
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width + 60, bounds.y + bounds.height / 2, { steps: 12 })
  await page.clock.fastForward(500)
  await page.mouse.up()
  await expect(slider).toHaveValue(await slider.evaluate((el: HTMLInputElement) => el.max))
  await expect(appearance).toHaveAttribute("aria-expanded", "true")
  await page.keyboard.press("Escape")
  await expect(appearance).toBeHidden()
  await expect(jade).toBeHidden()
  await page.reload({ waitUntil: "commit" })
  await expect(root).toHaveAttribute("data-color-scheme", "dark")
  await expect(root).toHaveAttribute("data-theme", "osaka-jade")
  await menu.click()
  await appearance.hover()
  await expect(page.locator('[data-component="prompt-input"]')).toBeVisible()
  await expect(jade).toBeVisible()
  await expect(serif).toHaveAttribute("aria-pressed", "true")
  await page.mouse.click(900, 120)
  await expect(appearance).toBeHidden()
  await expect(jade).toBeHidden()
})

test("editor expands and recovers unsent versions without losing attachments", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await prepareDock(page, "ses_versions")
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  const draft = page.locator('[data-component="prompt-input"]').first()
  const add = page.locator('[data-action="prompt-add"]').first()
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  await draft.fill("Before deletion")
  await expect(draft).toHaveText("Before deletion")
  await add.click()
  await page.locator('[data-action="prompt-expand"]').click()
  const expanded = page.locator('[data-editor-expanded="true"]')
  await expect(expanded).toBeInViewport()
  expect((await expanded.boundingBox())!.height).toBeGreaterThan(200)
  await draft.press("Escape")
  await expect(expanded).toHaveCount(0)
  await draft.press("Control+Shift+Space")
  await expect(expanded).toBeVisible()
  await draft.press("Escape")
  await draft.fill("")
  await draft.fill("Replacement")
  await page
    .locator('input[type="file"][multiple][accept*="image"]')
    .first()
    .setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") })
  const attachment = page.locator('[data-slot="prompt-attachment"]')
  await expect(attachment).toHaveCount(1)
  const history = page.locator('[data-component="draft-history"]')
  const open = async () => {
    await add.click()
    await page.locator('[data-action="prompt-history"]').click()
    await expect(history).toBeVisible()
  }
  await open()
  await history.getByText("Before deletion").click()
  await expect(draft).toHaveText("Before deletion")
  await expect(attachment).toHaveCount(1)
  await open()
  await history.getByText("Replacement").click()
  await expect(draft).toHaveText("Replacement")
  await open()
  await history.getByText("Clear history").click()
  await expect(history.getByText("Replacement")).toHaveCount(0)
})

test("attachments reorder by keyboard and drag without clearing the draft", async ({ page }) => {
  await prepareDock(page, "ses_attachments")
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  const draft = page.locator('[data-component="prompt-input"]').first()
  await draft.fill("Keep this draft")
  await page
    .locator('input[type="file"][multiple][accept*="image"]')
    .first()
    .setInputFiles(
      ["one.txt", "two.txt", "three.txt"].map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) })),
    )
  const tray = page.locator('[data-component="prompt-attachments"]')
  const items = tray.locator('[data-slot="prompt-attachment"]')
  await expect(items).toHaveCount(3)
  await items.first().getByRole("button").last().press("Alt+ArrowRight")
  await expect(items.nth(1)).toContainText("one.txt")
  await items.last().dragTo(items.first(), { steps: 8 })
  await expect(items.first()).toContainText("three.txt")
  await tray.getByRole("button", { name: "Remove all attachments" }).click()
  await expect(tray).toBeHidden()
  await expect(draft).toHaveText("Keep this draft")
})

test("archive pagination keeps the first page when retrying a failed cursor", async ({ page }) => {
  await prepareDock(page, "ses_archived_demo")
  await page.addInitScript((worktree) => {
    localStorage.setItem(
      "novaway.global.dat:server",
      JSON.stringify({
        list: [],
        projects: { local: [{ worktree, expanded: true }] },
        lastProject: { local: worktree },
      }),
    )
  }, directory)
  let failed = false
  await page.route(
    (url) => url.pathname === "/experimental/session",
    (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("cursor")
      if (cursor && !failed) {
        failed = true
        return route.fulfill({ status: 500, json: {} })
      }
      const id = cursor ? "ses_older" : "ses_recent"
      const updated = cursor ? 1700000000000 : 1700000000100
      return route.fulfill({
        headers: { "access-control-expose-headers": "x-next-cursor", "x-next-cursor": cursor ? "" : String(updated) },
        json: [
          {
            id,
            slug: id,
            directory,
            projectID: "market-test",
            version: "test",
            time: { created: updated, updated, archived: updated },
            title: cursor ? "Older archive" : "Recent archive",
          },
        ],
      })
    },
  )
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  await page.locator('[data-action="sidebar-archive-records"]').first().click()
  const archive = page.locator("main.archive-page")
  await expect(archive.getByText("Recent archive")).toBeVisible()
  await archive.getByRole("button", { name: /Load more archived|加载更多归档/ }).click()
  const retry = archive.getByRole("button", { name: /Retry|重试/ })
  await expect(retry).toBeVisible()
  await expect(archive.getByText("Recent archive")).toBeVisible()
  await retry.click()
  await expect(archive.getByText("Older archive")).toBeVisible()
  await expect(archive.getByText("Recent archive")).toBeVisible()
})

test("conversation search loads older pages and reveals a rendered match", async ({ page }) => {
  const sessionID = "ses_archive_search"
  await prepareDock(page, sessionID)
  const visited: string[] = []
  await page.route(
    (url) => url.pathname === "/session/" + sessionID + "/message",
    (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("before") ?? ""
      visited.push(cursor)
      const next = cursor === "" ? "previous" : cursor === "previous" ? "earliest" : ""
      const offset = cursor === "" ? 100 : cursor === "previous" ? 50 : 0
      return route.fulfill({
        headers: { "access-control-expose-headers": "x-next-cursor", "x-next-cursor": next },
        json: Array.from({ length: 35 }, (_, index) => {
          const number = index + offset
          const id = "msg_" + String(number).padStart(4, "0")
          return {
            info: {
              id,
              sessionID,
              role: "user",
              time: { created: 1700000000000 + number },
              agent: "build",
              model: { providerID: "fixture", modelID: "fixture" },
            },
            parts: [
              {
                id: "prt_" + id,
                sessionID,
                messageID: id,
                type: "text",
                text: number === 0 ? "Earliest EVERGREEN then evergreen marker" : "Timeline note " + number,
              },
            ],
          }
        }),
      })
    },
  )
  await page.goto("/" + workspaceSlug() + "/session/" + sessionID, { waitUntil: "commit" })
  const origin = page.getByText("Timeline note 134", { exact: true }).first()
  await expect(origin).toBeInViewport()
  await origin.hover()
  await page.mouse.wheel(0, -380)
  const anchor = page.getByText("Timeline note 131", { exact: true }).first()
  await expect(anchor).toBeInViewport()
  // Wait for the wheel gesture and virtualizer measurements to settle before recording the position.
  await expect
    .poll(async () => {
      const y = (await anchor.boundingBox())?.y
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            let frames = 10
            const next = () => (--frames ? requestAnimationFrame(next) : resolve())
            requestAnimationFrame(next)
          }),
      )
      return y !== undefined && y === (await anchor.boundingBox())?.y
    })
    .toBe(true)
  const start = (await anchor.boundingBox())!.y
  await expect(anchor).toBeInViewport()
  // Playwright locator.click scrolls the sticky header into view before dispatching pointerdown.
  const findButton = page.locator('[data-action="find-conversation"]').first()
  await expect(findButton).toBeInViewport()
  const box = (await findButton.boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  const search = page.locator('[data-component="conversation-search"]')
  const input = search.getByRole("searchbox")
  await input.fill("evergreen")
  await expect(search.getByRole("status")).toBeVisible()
  await search.getByRole("button", { name: "Load full history" }).click()
  await expect(search.locator("mark")).toHaveText(["EVERGREEN", "evergreen"])
  await search.getByRole("button", { name: "Next match" }).click()
  await expect(search.getByText("2 / 2")).toBeVisible()
  await input.press("ArrowUp")
  await expect(search.getByText("1 / 2")).toBeVisible()
  await input.press("ArrowDown")
  expect(visited).toContain("previous")
  expect(visited).toContain("earliest")
  await page.evaluate(() => {
    const split = () => {
      for (const message of document.querySelectorAll('[data-component="user-message"]')) {
        const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!(node instanceof Text) || !node.data.includes("evergreen")) continue
          node.splitText(node.data.indexOf("evergreen") + 4)
        }
      }
    }
    new MutationObserver(split).observe(document.body, { childList: true, subtree: true })
    split()
  })
  await input.press("Enter")
  await expect(search).toBeHidden()
  await expect
    .poll(() => page.evaluate(() => Array.from(CSS.highlights.get("conversation-match") ?? [])[0]?.toString()))
    .toBe("evergreen")
  await expect(page.getByText("Earliest EVERGREEN then evergreen marker", { exact: true }).first()).toBeInViewport()
  await page.locator('[data-action="return-to-reading"]').click()
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  )
  await expect(anchor).toBeInViewport()
  await expect.poll(async () => Math.abs(((await anchor.boundingBox())?.y ?? -1) - start)).toBeLessThan(12)
  await expect(page.locator('[data-action="return-to-reading"]')).toHaveCount(0)
})

test("scaled draft keeps shortcuts and submit reachable across desktop sizes", async ({ page }) => {
  test.setTimeout(100_000)
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" })
  await page.addInitScript(() => localStorage.setItem("novaway-color-scheme", "system"))
  await prepareDock(page, "ses_scale_demo")
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  const hero = page.locator('[data-component="session-new-hero"]').first()
  const submit = hero.locator('[data-action="prompt-submit"]')
  await expect(hero).toBeVisible()
  for (const [width, height] of [
    [3840, 2160],
    [2560, 1440],
    [1920, 1080],
    [1366, 768],
    [1280, 720],
  ]) {
    const mode = width === 2560 || width === 1366 ? "light" : "dark"
    await page.emulateMedia({ reducedMotion: "reduce", colorScheme: mode })
    await expect(page.locator("html")).toHaveAttribute("data-color-scheme", mode)
    for (const scale of [1, 1.25, 1.5, 1.75, 2]) {
      await page.setViewportSize({ width: Math.round(width / scale), height: Math.round(height / scale) })
      await page.evaluate(
        () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
      )
      await expect(submit).toBeVisible()
      await submit.scrollIntoViewIfNeeded()
      await expect(submit).toBeInViewport()
      const toolbar = hero.locator('[data-component="composer-toolbar"]')
      await expect
        .poll(() =>
          toolbar.evaluate((node) => {
            const controls = Array.from(node.querySelectorAll("button")).filter(
              (button) => button.getClientRects().length,
            )
            return controls.some((button, i) => {
              const a = button.getBoundingClientRect()
              return controls.slice(i + 1).some((other) => {
                if (button.contains(other) || other.contains(button)) return false
                const b = other.getBoundingClientRect()
                return (
                  Math.min(a.right, b.right) > Math.max(a.left, b.left) + 1 &&
                  Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 1
                )
              })
            })
          }),
        )
        .toBe(false)
      await expect
        .poll(() =>
          hero.evaluate((el) => {
            const bounds = el.getBoundingClientRect()
            return Math.max(
              ...Array.from(el.querySelectorAll("button, [role=textbox], a"))
                .filter((node) => node.getClientRects().length)
                .map((node) => {
                  const rect = node.getBoundingClientRect()
                  return Math.max(bounds.left - rect.left, rect.right - bounds.right)
                }),
            )
          }),
        )
        .toBeLessThanOrEqual(1)
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
        .toBeLessThanOrEqual(1)
      if (scale === 1.5) await page.screenshot({ path: test.info().outputPath("draft-" + width + "-" + mode + ".png") })
    }
  }
  await hero
    .locator('[data-component="draft-shortcuts"]')
    .getByRole("button", { name: /Knowledge|知识库/ })
    .click()
  await expect(page.locator('[data-workbench="knowledge"]')).toBeVisible()
})

test("global search opens from the sidebar and keyboard without querying project files", async ({ page }) => {
  await prepareDock(page, "ses_global_palette", { globalChat: true })
  await page.goto("/global-chat/session", { waitUntil: "commit" })
  await page.locator('[data-component="session-new-hero"]').first().waitFor()
  const context = page.locator('[data-component="composer-context"]')
  await expect(context.getByRole("button")).toHaveCount(1)
  await expect(context).not.toContainText("global-chat")
  await context.getByRole("button").click()
  await expect(page.locator('[data-action="prompt-project-open"]')).toBeVisible()
  await page.keyboard.press("Escape")
  const requests: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/find/file") requests.push(request.url())
  })
  await page
    .locator('[data-component="sidebar-actions"]:visible')
    .getByRole("button", { name: /^(Search|搜索)$/ })
    .click()
  const search = page.getByPlaceholder(/Search commands and recent tasks|搜索命令和最近任务/)
  await expect(search).toBeFocused()
  await expect(page.locator('[data-key="command:project.open"]')).toBeVisible()
  await search.fill("Knowledge")
  await expect(page.getByRole("dialog").getByText("Knowledge", { exact: true })).toBeVisible()
  await search.press("Escape")
  await expect(search).toBeHidden()
  await page.keyboard.press("Control+k")
  await search.fill("Workspace review")
  await expect(page.locator('[data-key="session:global-chat:ses_global_palette"]')).toBeVisible()
  await search.press("Enter")
  await expect(page).toHaveURL(/global-chat\/session\/ses_global_palette$/)
  expect(requests).toEqual([])
})

test("palette shows files before slow workspaces and retries failed searches", async ({ page }) => {
  await prepareDock(page, "ses_slow_palette")
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  await page.locator('[data-component="session-new-hero"]').first().waitFor()
  let release!: () => void
  const delay = new Promise<void>((resolve) => {
    release = resolve
  })
  let fail = true
  await page.route(
    (url) => url.pathname === "/session" && url.searchParams.has("roots"),
    async (route) => {
      await delay
      if (fail) return route.fulfill({ status: 503, json: {} })
      return route.fulfill({ json: [] })
    },
  )
  await page.route(
    (url) => url.pathname === "/find/file",
    (route) => route.fulfill({ json: ["needle.ts"] }),
  )
  await page.keyboard.press("Control+Shift+p")
  const dialog = page.getByRole("dialog")
  await page.getByPlaceholder(/Search files, commands|Search files and commands/).fill("needle")
  try {
    await expect(dialog.getByText("needle.ts", { exact: true })).toBeVisible()
  } finally {
    release()
  }
  const status = dialog.locator('[data-slot="palette-status"]')
  await expect(status.getByRole("button")).toBeVisible()
  fail = false
  await status.getByRole("button").click()
  await expect(status).toBeHidden()
  await expect(dialog.getByText("needle.ts", { exact: true })).toBeVisible()
})

test("command palette opens knowledge from the keyboard", async ({ page }) => {
  await prepareDock(page, "ses_palette_demo")
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  await page.locator('[data-component="session-new-hero"]').first().waitFor()
  await page.keyboard.press("Control+Shift+p")
  const search = page.getByPlaceholder(/Search files, commands|搜索文件、命令/)
  await search.fill("Knowledge")
  await expect(page.getByRole("dialog").getByText("Knowledge", { exact: true })).toBeVisible()
  await search.press("Enter")
  await expect(page.locator('[data-workbench="knowledge"]')).toBeVisible()
})

test("branch picker filters long names and keeps creation separate", async ({ page }) => {
  await prepareDock(page, "ses_branch_demo")
  const long = "feature/" + "nested-".repeat(15) + "SearchTarget"
  await page.route(
    (url) => url.pathname === "/git",
    (route) =>
      route.fulfill({
        json: {
          changes: [],
          log: [],
          branches: [{ name: "main" }, { name: long }],
          branch: { branch: "main", ahead: 0, behind: 0 },
          remotes: [],
          stashes: [],
        },
      }),
  )
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  const context = page.locator('[data-component="composer-context"]').first()
  const trigger = context.getByRole("button", { name: "main" })
  await expect(trigger).toHaveAttribute("title", "main")
  await trigger.press("Enter")
  const picker = page.locator('[data-component="branch-picker"]')
  const filter = picker.getByRole("searchbox")
  await expect(filter).toBeFocused()
  await filter.dispatchEvent("keydown", { key: "Escape", isComposing: true, bubbles: true })
  await expect(picker).toBeVisible()
  await filter.fill("searchtarget")
  await expect(picker.getByTitle(long)).toBeVisible()
  await expect(picker.getByTitle("main")).toHaveCount(0)
  await filter.fill("nothing-here")
  await expect(picker.getByRole("status")).toBeVisible()
  await expect(picker.locator('[data-action="prompt-git-new-branch-input"]')).toHaveValue("")
  await filter.fill("")
  await filter.press("Escape")
  await expect(picker).toBeHidden()
  await expect(trigger).toBeFocused()
})

test("home shortcuts persist custom order, visibility and pins", async ({ page }) => {
  await prepareDock(page, "ses_prefs")
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  const shortcuts = page.locator("[data-shortcut]")
  const customize = page.locator('[data-action="customize-shortcuts"]')
  const panel = page.locator('[data-component="shortcut-editor"]')
  const rows = panel.locator('[draggable="true"]')
  await customize.click()
  await rows.nth(1).getByRole("button", { name: "Move up" }).click()
  await expect(rows.first()).toContainText("Knowledge")
  await rows.last().dragTo(rows.first())
  await expect(rows.nth(1)).toContainText("Knowledge")
  await rows.nth(1).getByRole("button", { name: "Pin", exact: true }).click()
  await expect(rows.first()).toContainText("Knowledge")
  await rows.nth(1).getByRole("button", { name: "Hide" }).click()
  await page.keyboard.press("Escape")
  await expect(shortcuts).toHaveCount(2)
  await page.reload()
  await expect(shortcuts).toHaveCount(2)
  await expect(shortcuts.first()).toHaveAttribute("data-shortcut", "knowledge.open")
  await customize.click()
  await expect(rows.first().getByRole("button", { name: "Unpin" })).toBeVisible()
  await panel.getByRole("button", { name: "Reset" }).click()
  await page.keyboard.press("Escape")
  await expect(shortcuts).toHaveCount(3)
  await expect(shortcuts.first()).toHaveAttribute("data-shortcut", "project.open")
})

test("recent sessions hide while drafting and reopen the correct session", async ({ page }) => {
  const id = "ses_recent_demo"
  await prepareDock(page, id)
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  const hero = page.locator('[data-component="session-new-hero"]').first()
  await expect(hero.locator('[data-component="draft-shortcuts"] button')).toHaveCount(3)
  const recent = hero.getByRole("link", { name: /Workspace review/ })
  await expect(recent).toBeVisible()
  const editor = hero.locator('[data-component="prompt-input"]')
  await page.evaluate(() => document.fonts.ready)
  await editor.click({ trial: true })
  const top = await editor.evaluate((node) => node.getBoundingClientRect().top)
  await editor.fill("Draft")
  await expect.poll(() => editor.evaluate((node) => node.getBoundingClientRect().top)).toBeCloseTo(top, 0)
  await expect(hero.locator('[data-component="draft-shortcuts"]')).toBeHidden()
  await expect(recent).toBeHidden()
  await editor.fill("")
  await recent.press("Enter")
  await expect(page).toHaveURL(new RegExp("/session/" + id + "$"))
  await page.locator('[data-component="workspace-titlebar"]').first().waitFor()
  await page.goBack()
  await expect(recent).toHaveAttribute("data-resume", "true")
  await expect(recent).toContainText("Continue working")
})

test.describe("external directory approval dock", () => {
  test.use({ locale: "zh-CN" })

  for (const mode of ["default", "acceptEdits"] as const) {
    test(`shows the actual access scope in ${mode} mode`, async ({ page }) => {
      const id = "ses_external_fixture"
      await prepareDock(page, id)
      const multi = mode === "acceptEdits"
      const scheme = multi ? "dark" : "light"
      await page.addInitScript((value) => localStorage.setItem("novaway-color-scheme", value), scheme)
      await page.route(
        (url) => url.pathname === "/config",
        (route) => route.fulfill({ json: { permission_mode: mode } }),
      )
      const filepath = "D:\\设计资料\\季度报告\\销售分析.xlsx"
      const patterns = multi
        ? Array.from({ length: 15 }, (_, i) => `D:/共享资料/${"archive/".repeat(10)}项目${i}/*`)
        : ["D:/设计资料/季度报告/*"]
      const request = {
        sessionID: id,
        id: "per_external",
        permission: "external_directory",
        metadata: multi ? {} : { filepath },
        patterns,
        always: patterns,
      }
      await page.route(
        (url) => url.pathname === "/permission",
        (route) => route.fulfill({ json: [request] }),
      )
      const replies: string[] = []
      await page.route(
        (url) => url.pathname === `/session/${id}/permissions/${request.id}`,
        (route) => {
          replies.push(route.request().postDataJSON().response)
          return route.fulfill({ json: true })
        },
      )
      await page.goto(`/${workspaceSlug()}/session/${id}`, { waitUntil: "commit" })
      const dock = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
      await expect(dock).toContainText("允许访问工作区外")
      await expect(dock).not.toContainText("external_directory")
      await expect(dock.getByRole("group", { name: "授权范围" }).locator("code")).toHaveText(patterns)
      if (!multi) await expect(dock.getByRole("group", { name: "访问目标" })).toContainText(filepath)
      const content = dock.locator('[data-slot="permission-content"]')
      for (const width of [1360, 390, 340]) {
        await page.setViewportSize({ width, height: 800 })
        await expect(dock.getByRole("button", { name: "拒绝" })).toBeInViewport({ ratio: 1 })
        await expect(dock.getByRole("button", { name: "始终允许" })).toBeInViewport({ ratio: 1 })
        await expect(dock.getByRole("button", { name: "允许一次" })).toBeInViewport({ ratio: 1 })
        expect(await content.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
        await dock.screenshot({ path: test.info().outputPath(`external-${width}.png`), animations: "disabled" })
      }
      if (multi) {
        await content.locator("code").last().scrollIntoViewIfNeeded()
        await expect(content.locator("code").last()).toBeInViewport()
      }
      expect(replies).toEqual([])
      await dock.getByRole("button", { name: multi ? "拒绝" : "始终允许" }).click()
      await expect.poll(() => replies).toEqual([multi ? "reject" : "always"])
    })
  }
})

test("approval dock separates the requested path from the persistent scope and recovers from a denied response", async ({
  page,
}) => {
  const id = "ses_approval_fixture"
  await prepareDock(page, id)
  const path = `docs/${"workspace/".repeat(6)}overview.md`
  await page.route(
    (url) => url.pathname === "/permission",
    (route) =>
      route.fulfill({
        json: [
          { sessionID: id, id: "per_review", permission: "read", patterns: [path], metadata: {}, always: ["docs/**"] },
        ],
      }),
  )
  await page.route(
    (url) => url.pathname === "/session/status",
    (route) => route.fulfill({ json: { [id]: { type: "busy" } } }),
  )
  const todos = ["Collect files", "Review changes", "Summarize findings"].map((content, index) => ({
    id: `todo_${index}`,
    content,
    priority: "medium",
    status: ["completed", "in_progress", "pending"][index],
  }))
  await page.route(
    (url) => url.pathname === `/session/${id}/todo`,
    (route) => route.fulfill({ json: todos }),
  )
  const replies: string[] = []
  await page.route(
    (url) => url.pathname === `/session/${id}/permissions/per_review`,
    (route) => {
      replies.push(route.request().postDataJSON().response)
      return route.fulfill({ status: 403, json: { message: "Fixture rejection" } })
    },
  )
  await page.goto(`/${workspaceSlug()}/session/${id}`, { waitUntil: "commit" })
  const dock = page.locator('[data-component="dock-prompt"][data-kind="permission"]')
  await expect(dock).toBeVisible()
  await expect(dock.getByRole("group").first()).toContainText(path)
  await expect(dock.getByRole("group").last()).toContainText("docs/**")
  const once = dock.getByRole("button", { name: /Allow once|允许一次/ })
  await expect(once).toBeInViewport({ ratio: 1 })
  await dock.screenshot({ path: test.info().outputPath("approval.png"), animations: "disabled" })
  await once.press("Enter")
  await expect.poll(() => replies).toEqual(["once"])
  await expect(once).toBeEnabled()
  const panel = page.locator('[data-component="status-panel"]')
  const mini = panel.locator('[data-component="status-panel-mini"]')
  await expect(mini).toBeVisible()
  const bounds = await mini.boundingBox()
  if (!bounds) throw new Error("Status summary missing")
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  const progress = panel.getByRole("progressbar").first()
  await expect(progress).toHaveAttribute("max", "3")
  await expect(progress).toHaveAttribute("value", "1")
  const section = panel.locator('[data-section="todo"]')
  await expect(section.locator('[data-status="in_progress"]')).toContainText("Review changes")
  await section.screenshot({ path: test.info().outputPath("progress.png"), animations: "disabled" })
  await expect(dock).toBeVisible()
})

test("question dock keeps answers on failure and ignores composing shortcuts", async ({ page }) => {
  const id = "ses_question_fixture"
  await prepareDock(page, id)
  const questions = [
    {
      header: "Format",
      question: "Choose a report format",
      options: [
        { label: "Markdown", description: "Editable summary" },
        { label: "PDF", description: "Ready to share" },
      ],
    },
    {
      header: "Sections",
      question: "Which sections should be included?",
      multiple: true,
      options: [
        { label: "Overview", description: "Key findings" },
        { label: "Details", description: "Include notes" },
      ],
    },
  ]
  await page.route(
    (url) => url.pathname === "/question",
    (route) => route.fulfill({ json: [{ sessionID: id, id: "que_review", questions }] }),
  )
  const replies: string[][][] = []
  await page.route(
    (url) => url.pathname === "/question/que_review/reply",
    (route) => {
      replies.push(route.request().postDataJSON().answers)
      return route.fulfill({ status: 503, json: { message: "Unavailable" } })
    },
  )
  await page.goto(`/${workspaceSlug()}/session/${id}`, { waitUntil: "commit" })
  const dock = page.locator('[data-component="dock-prompt"][data-kind="question"]')
  await dock.getByRole("radio", { name: /Markdown/ }).click()
  const steps = dock.locator('[data-slot="question-progress-segment"]')
  await steps.last().click()
  await expect(steps.last()).toHaveAttribute("aria-current", "step")
  const option = dock.getByRole("checkbox", { name: /Overview/ })
  await option.click()
  await dock.locator('button[data-slot="question-option"]').last().click()
  const input = dock.locator("textarea")
  await input.fill("附录")
  await input.dispatchEvent("keydown", { key: "Enter", ctrlKey: true, isComposing: true, bubbles: true })
  await expect(input).toBeVisible()
  expect(replies).toEqual([])
  await input.press("Enter")
  await dock.screenshot({ path: test.info().outputPath("question.png"), animations: "disabled" })
  const submit = dock.getByRole("button", { name: /Submit|提交/ })
  await submit.click()
  await expect.poll(() => replies).toEqual([[["Markdown"], ["Overview", "附录"]]])
  await expect(submit).toBeEnabled()
  await expect(option).toBeChecked()
  await steps.first().click()
  await expect(dock.getByRole("radio", { name: /Markdown/ })).toBeChecked()
})

test("background retry targets only the failed watcher and keeps its session", async ({ page }) => {
  const id = "ses_retry_fixture"
  await prepareDock(page, id)
  const job = {
    id: "job_monitor",
    type: "monitor",
    title: "Watch build",
    status: "error",
    started_at: 20000,
    metadata: { sessionID: id, sessionId: id, command: "echo ready", timeout: 30, resumable: true },
  }
  let attempts = 0
  await page.route(
    (url) => url.pathname === "/session/" + id + "/background",
    (route) =>
      route.fulfill({
        json: [
          job,
          {
            ...job,
            id: "job_sub",
            type: "subscribe",
            title: "Watch changes",
            metadata: { ...job.metadata, url: "https://example.invalid", every: 10, auth: true },
          },
        ],
      }),
  )
  await page.route("**/background/job_monitor/retry**", (route) => {
    expect(route.request().method()).toBe("POST")
    expect(route.request().postDataJSON()).toEqual({ startedAt: 20000 })
    attempts++
    return route.fulfill({ json: { ...job, status: "running", started_at: Date.now() } })
  })
  await page.goto("/" + workspaceSlug() + "/session/" + id, { waitUntil: "commit" })
  const open = page
    .getByRole("navigation")
    .first()
    .getByRole("button", { name: /Background tasks/ })
  await page.locator('[data-component="workspace-titlebar"]').first().waitFor()
  await open.click()
  const center = page.locator('[data-component="background-task-center"]')
  await expect(center).toContainText("Request headers")
  const retry = center.getByRole("button", { name: "Retry", exact: true })
  await expect(retry).toHaveCount(1)
  await retry.click()
  await expect.poll(() => attempts).toBe(1)
  await expect(center).toBeHidden()
  await open.click()
  await expect(center.locator('[data-state="running"]')).toContainText("Watch build")
  await expect(retry).toHaveCount(0)
})

test("settings save distinguishes a rejected write from a successful retry", async ({ page }) => {
  await prepareDock(page, "ses_settings_save")
  let refused = false
  await page.route(
    (url) => url.pathname === "/global/config",
    (route) => {
      if (route.request().method() !== "PATCH" || refused) return route.fallback()
      refused = true
      return route.fulfill({ status: 400, json: { message: "Rejected fixture" } })
    },
  )
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  await page.locator('[data-action="rail-menu-trigger"]').click()
  await page.locator('[data-action="rail-menu-open-settings"]').click()
  const settings = page.locator('[data-workbench="settings"]')
  const changes = settings.locator('[data-component="preference-history"]')
  const navigation = settings.locator('[data-action="settings-show-navigation"] [data-slot="switch-control"]')
  await navigation.click()
  await changes.locator("summary").click()
  await expect(changes.getByText("Navigation controls")).toBeVisible()
  await changes.getByRole("button", { name: "Reset" }).click()
  await expect(changes.getByText("Navigation controls")).toHaveCount(0)
  await changes.getByText("Recently changed").click()
  await changes.getByText("Navigation controls").click()
  await expect(settings.locator('[data-search-hit] [data-action="settings-show-navigation"]')).toBeInViewport()
  const toggle = settings.locator('[data-action="settings-auto-compact"] [data-slot="switch-control"]')
  const status = settings.locator('[data-slot="config-save-status"]')
  await toggle.click()
  await expect(status).toHaveAttribute("data-state", "failed")
  await status.getByRole("button", { name: "Retry" }).click()
  await expect(status).toHaveAttribute("data-state", "saved")
})

test("provider model check recovers after a failed discovery request", async ({ page }) => {
  await prepareDock(page, "ses_provider_check")
  const provider = { id: "demo", name: "Demo provider", source: "api", env: [], options: {}, models: {} }
  await page.route(
    (url) => url.pathname === "/provider",
    (route) => route.fulfill({ json: { all: [provider], connected: ["demo"], default: {} } }),
  )
  await page.route(
    (url) => url.pathname === "/global/config",
    (route) => route.fulfill({ json: { provider: { demo: { options: { baseURL: "https://example.invalid/v1" } } } } }),
  )
  await page.route(
    (url) => url.pathname === "/auth/demo",
    (route) => route.fulfill({ json: [{ type: "api", key: "fixture-demo-only" }] }),
  )
  let attempts = 0
  await page.route(
    (url) => url.pathname === "/provider/models",
    (route) =>
      ++attempts === 1
        ? route.fulfill({ status: 400, json: { data: { status: 401, message: "fixture-demo-only" } } })
        : attempts === 2
          ? route.fulfill({ status: 429, json: {} })
          : route.fulfill({ json: { models: [{ id: "demo", name: "Demo" }] } }),
  )
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  await page.locator('[data-action="rail-menu-trigger"]').click()
  await page.locator('[data-action="rail-menu-open-settings"]').click()
  const settings = page.locator('[data-workbench="settings"]')
  const search = settings.locator('input[role="combobox"]')
  await search.fill("providers")
  await search.press("Enter")
  const check = settings.locator('[data-action="check-provider-models"]')
  const status = settings.locator('[data-slot="provider-check"]')
  await check.click()
  await expect(status).toHaveAttribute("data-state", "failed")
  await expect(status).toContainText("Access denied")
  await expect(status).not.toContainText("fixture-demo-only")
  await check.click()
  await expect(status).toContainText("Rate limited")
  await check.click()
  await expect(status).toHaveAttribute("data-state", "ok")
  await expect(status).toContainText("Inference not tested")
  await expect(status).toContainText("ms")
  await expect(status).not.toContainText("fixture-demo-only")
})

test("background output bounds long logs and resumes following on demand", async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => sessionStorage.setItem("log-copy", text) },
    }),
  )
  const id = "ses_background_fixture"
  await prepareDock(page, id)
  const output = Array.from({ length: 720 }, (_, n) => `[build] Rendering module ${n + 1} of 720`).join("\n")
  await page.route(
    (url) => url.pathname === `/session/${id}/background`,
    (route) =>
      route.fulfill({
        json: [
          {
            id: "job_failed",
            type: "shell",
            status: "error",
            title: "Dependency check",
            error: "Missing lockfile",
            started_at: 10000,
            completed_at: 15000,
          },
          {
            id: "job_build",
            type: "shell",
            status: "running",
            title: "Desktop build",
            started_at: Date.now() - 32000,
            output,
          },
        ],
      }),
  )
  await page.goto(`/${workspaceSlug()}/session/${id}`, { waitUntil: "commit" })
  const panel = page.locator('[data-component="status-panel"]')
  const mini = panel.locator('[data-component="status-panel-mini"]')
  await expect(mini.locator('[data-component="status-panel-ticker"]')).toBeVisible()
  await page
    .getByRole("navigation")
    .first()
    .getByRole("button", { name: /Background tasks|后台任务/ })
    .click()
  const center = page.locator('[data-component="background-task-center"]')
  await expect(center).toContainText("Desktop build")
  await expect(center.getByRole("button").first()).toContainText("Desktop build")
  await center.screenshot({ path: test.info().outputPath("background-center.png"), animations: "disabled" })
  await center.getByRole("combobox").selectOption("error")
  await expect(center.getByRole("button")).toContainText("Missing lockfile")
  await expect(center.getByRole("button")).toContainText("5s")
  await center.getByRole("searchbox").fill("lockfile")
  await expect(center.getByRole("button")).toContainText("Dependency check")
  await center.getByRole("searchbox").fill(id)
  await expect(center.getByRole("button")).toContainText("Dependency check")
  await center.getByRole("searchbox").fill("desktop")
  await expect(center.getByRole("status")).toBeVisible()
  await center.getByRole("combobox").selectOption("all")
  await center.getByRole("button", { name: /Desktop build/ }).click()
  await expect(center).toBeHidden()
  const bounds = await mini.boundingBox()
  if (!bounds) throw new Error("Status summary missing")
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height - 5)
  const section = panel.locator('[data-section="background"]')
  await section.locator('[data-component="status-section-toggle"]').click()
  await section.getByText("Desktop build", { exact: true }).click()
  const pane = page.locator('[data-component="background-output"]')
  const log = pane.locator("pre")
  await expect(log.locator("span").first()).toHaveCSS("display", "block")
  await expect(log).toContainText("module 221 of 720")
  await expect(log).not.toContainText("module 220 of 720")
  const viewport = pane.locator('div[tabindex="0"]')
  const atEnd = () => viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 2)
  await expect.poll(atEnd).toBe(true)
  await pane.evaluate((el) => (el.style.height = "360px"))
  await expect(pane).toHaveCSS("height", "360px")
  await expect.poll(atEnd).toBe(true)
  await viewport.evaluate((el) => (el.scrollTop = 0))
  const follow = pane.locator('[data-component="side-pane-background-follow"]')
  await expect(follow).toBeVisible()
  await pane.evaluate((el) => el.style.removeProperty("height"))
  await pane.locator('[data-action="copy-background-output"]').click()
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("log-copy")))
    .toBe(output.split("\n").slice(-500).join("\n"))
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(0)
  await pane.screenshot({ path: test.info().outputPath("output.png"), animations: "disabled" })
  await follow.click()
  await expect.poll(atEnd).toBe(true)
  await expect(follow).toBeHidden()
})

test("workspace launcher previews follow the active tool in both color schemes", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("novaway-color-scheme", "system")
    localStorage.setItem("novaway.global.dat:language", JSON.stringify({ locale: "zh" }))
  })
  await prepareDock(page, "ses_workspace_preview")
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  const tools = page.locator('[data-component="side-pane-empty"]')
  const start = page.locator('[data-component="sidebar-actions"]:visible > button').first()
  await expect(start).toBeInViewport()
  await expect(tools.locator('[data-launcher="super-agent"]')).toHaveCount(0)
  for (const mode of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" })
    await expect(page.locator("html")).toHaveAttribute("data-color-scheme", mode)
    for (const tool of ["terminal"]) {
      await tools.locator(`[data-launcher="${tool}"]`).hover()
      await expect(tools.locator(`[data-preview="${tool}"]`)).toHaveCSS("opacity", "1")
      await expect(tools.locator('[data-preview="default"]')).toHaveCSS("opacity", "0")
    }
    await expect(page.locator('[data-component="session-new-hero"]').first()).toBeInViewport()
    await page.screenshot({ path: test.info().outputPath(`workspace-${mode}.png`), animations: "disabled" })
  }
})

test("completed process hides narration and preserves independent operation summaries", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("novaway.global.dat:language", JSON.stringify({ locale: "zh" })))
  const script = `python -c "from pptx import Presentation; from pptx.util import Inches, Pt
report = Presentation()
report.save('reports/${"monthly-report-".repeat(7)}final.pptx')"`
  const id = "ses_fold_fixture"
  await prepareDock(page, id)
  const created = new Date(new Date().getFullYear() - 1, 10, 23, 18, 42).getTime()
  const user = {
    id: "msg_001",
    sessionID: id,
    role: "user",
    time: { created },
    agent: "build",
    model: { providerID: "fixture", modelID: "fixture" },
  }
  const assistant = {
    id: "msg_002",
    sessionID: id,
    role: "assistant",
    time: { created, completed: created + 537000 },
    parentID: user.id,
    modelID: "fixture",
    providerID: "fixture",
    mode: "build",
    agent: "build",
    path: { cwd: directory, root: directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  }
  const text = (id: string, text: string) => ({ id, sessionID: user.sessionID, messageID: assistant.id, type: "text", text })
  const tool = (id: string, command: string, error = false) => ({
    id,
    sessionID: user.sessionID,
    messageID: assistant.id,
    type: "tool",
    tool: "bash",
    callID: id,
    state: {
      ...(error ? { status: "error", error: "Command failed" } : { status: "completed", output: "OK" }),
      input: { command, description: "Check workspace" },
      title: "Check workspace",
      metadata: {},
      time: { start: created, end: created + (command === script ? 80000 : 1) },
    },
  })
  await page.route(
    (url) => url.pathname === `/session/${id}/message`,
    (route) => route.fulfill({
      json: [
        { info: user, parts: [{ ...text("prt_001", "检查项目构建和测试结果"), messageID: user.id }] },
        {
          info: assistant,
          parts: [
            text("prt_002", "我先检查了项目配置，再运行类型检查和构建。"),
            tool("prt_003", "bun typecheck"),
            tool("prt_004", script),
            text("prt_004a", "接下来调整配置文件。"),
            {
              id: "prt_004b",
              sessionID: id,
              messageID: assistant.id,
              type: "tool",
              callID: "edit_config",
              tool: "edit",
              state: {
                status: "completed",
                input: { filePath: "src/config.ts", oldString: "old", newString: "first\nsecond" },
                title: "src/config.ts",
                metadata: { filediff: { file: "src/config.ts", additions: 2, deletions: 1 } },
                output: "OK",
                time: { start: created, end: created + 250 },
              },
            },
            text("prt_005", "构建已通过，接下来检查测试结果。"),
            tool("prt_006", "bun test", true),
            text("prt_007", "类型检查和构建均已通过。测试中有一项失败，详情可展开上方的执行记录查看。"),
          ],
        },
      ],
    }),
  )
  await page.goto(`/${workspaceSlug()}/session/${id}`, { waitUntil: "commit" })
  const history = page.locator('[data-history] > [data-component="turn-fold-trigger"]')
  await expect(history).toHaveAttribute("aria-expanded", "false")
  await expect(history).toContainText(/用时.*8.*57/)
  const workspace = page.locator('[data-component="conv-frame"] > [data-component="workspace-header"]')
  await expect(workspace.locator('[data-slot="workspace-branch"]')).toBeVisible()
  await expect(workspace.locator('[data-slot="workspace-title"]')).toBeHidden()
  const header = page.locator('[data-component="assistant-message-header"]')
  await expect(header.locator("time")).toContainText("18:42")
  const container = header.locator("..")
  for (const width of ["340px", ""]) {
    await container.evaluate((el, width) => (el.style.width = width), width)
    await expect.poll(() => container.evaluate((el) => {
      const time = el.querySelector("time")!
      const rect = time.getBoundingClientRect()
      const actions = el.querySelector('[data-slot="user-message-copy-wrapper"]')!.getBoundingClientRect()
      return time.scrollWidth <= time.clientWidth && rect.right <= el.getBoundingClientRect().right &&
        (rect.top >= actions.bottom || rect.right <= actions.left)
    })).toBe(true)
  }
  await expect(page.getByText("类型检查和构建均已通过。测试中有一项失败，详情可展开上方的执行记录查看。", { exact: true })).toBeVisible()
  await expect(page.getByText("我先检查了项目配置，再运行类型检查和构建。", { exact: true })).not.toBeInViewport()
  await page.screenshot({ path: test.info().outputPath("finished.png"), animations: "disabled" })
  const title = page.locator('[data-slot="conversation-title"]')
  await title.hover()
  await title.getByRole("button", { name: "重命名" }).click()
  const editor = page.locator('input[data-slot="session-title-child"]')
  await expect(editor).toBeFocused()
  await editor.press("Escape")
  await expect(title.getByRole("heading")).toBeVisible()
  await history.click()
  const folds = page.locator('[data-variant="history"] [data-component="turn-fold-trigger"]')
  await expect(folds).toHaveCount(3)
  await expect(folds.first()).toContainText("检查类型 · 生成 PPT")
  await expect(folds.first().locator('[data-slot="fold-count"]')).toHaveText("· 2 条命令")
  await expect(folds.last().locator('[data-slot="fold-count"]')).toHaveText("· 1 条命令")
  await expect(folds.last()).toContainText("运行测试")
  await expect(folds.last().locator('[data-slot="fold-failure"]')).toBeVisible()
  for (const fold of [folds.first(), folds.last()]) await expect(fold).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByText("构建已通过，接下来检查测试结果。", { exact: true })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath("collapsed.png"), animations: "disabled" })
  await folds.first().click()
  await expect(folds.first()).toHaveAttribute("aria-expanded", "true")
  await expect(folds.last()).toHaveAttribute("aria-expanded", "false")
  const commands = page.locator('[data-slot="fold-command"]')
  await expect(commands.first()).toBeVisible()
  await expect(commands.first()).toHaveText("bun typecheck")
  await expect(commands.nth(1)).toHaveText(script)
  const titles = page.locator('[data-tool="bash"] [data-slot="basic-tool-tool-title"]')
  await expect(titles.first().locator("[aria-label]")).toHaveAttribute("aria-label", "已运行")
  await expect(titles.nth(1).locator("[aria-label]")).toHaveAttribute("aria-label", "已运行 1分 20秒")
  const command = commands.nth(1)
  const fits = () =>
    command.evaluate((node) => {
      const trigger = node.closest('[data-slot="collapsible-trigger"]')!
      const title = trigger.querySelector('[data-slot="basic-tool-tool-title"]')!
      const bounds = node.getBoundingClientRect()
      return (
        title.scrollWidth <= title.clientWidth + 1 &&
        node.clientWidth > 0 &&
        node.scrollWidth > node.clientWidth &&
        getComputedStyle(node).textOverflow === "ellipsis" &&
        bounds.height <= parseFloat(getComputedStyle(node).lineHeight) + 1 &&
        bounds.bottom <= trigger.getBoundingClientRect().bottom + 1
      )
    })
  await expect.poll(fits).toBe(true)
  const rail = command.locator('xpath=ancestor::*[@data-slot="fold-step"][1]')
  await rail.evaluate((el) => (el.style.width = "300px"))
  await expect.poll(fits).toBe(true)
  await rail.evaluate((el) => el.style.removeProperty("width"))
  await folds.nth(1).click()
  const file = page.locator('[data-tool="edit"]')
  await expect(file.locator('[data-slot="message-part-title-filename"]')).toContainText("config.ts")
  await expect(file.locator('[data-slot="diff-changes-additions"]')).toHaveText("+2")
  await expect(file.locator('[data-slot="diff-changes-deletions"]')).toHaveText("-1")
  await expect(file.locator('[data-slot="message-part-title-filename"]')).toBeInViewport()
  await page.screenshot({ path: test.info().outputPath("expanded.png"), animations: "disabled" })
  const trigger = rail.locator('[data-slot="collapsible-trigger"]').first()
  await expect(trigger).toHaveAttribute("aria-expanded", "false")
  await trigger.click()
  await expect(rail.locator('[data-slot="bash-pre"]')).toContainText(script)
  await trigger.click()
  await expect(trigger).toHaveAttribute("aria-expanded", "false")
  await folds.first().press("Space")
  await expect(folds.first()).toHaveAttribute("aria-expanded", "false")
  await history.press("Enter")
  await expect(history).toHaveAttribute("aria-expanded", "false")
  await history.press("Enter")
  const collapse = page.getByRole("button", { name: "收起过程", exact: true })
  await collapse.click()
  await expect(history).toBeFocused()
  await expect(history).toHaveAttribute("aria-expanded", "false")
  await expect(collapse).toBeHidden()
  await expect(page.getByText("类型检查和构建均已通过。测试中有一项失败，详情可展开上方的执行记录查看。", { exact: true })).toBeInViewport()
})

test("interruption recovery stays single-flight and permits retry on error", async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text: string) => sessionStorage.setItem("error-copy", text) },
    }),
  )
  const id = "ses_interrupt_fixture"
  await prepareDock(page, id)
  const created = Date.now()
  const user = {
    id: "msg_001",
    sessionID: id,
    role: "user",
    time: { created },
    agent: "build",
    model: { providerID: "fixture", modelID: "fixture" },
  }
  const assistant = {
    id: "msg_002",
    sessionID: id,
    role: "assistant",
    time: { created, completed: created + 1 },
    parentID: user.id,
    modelID: "fixture",
    providerID: "fixture",
    mode: "build",
    agent: "build",
    path: { cwd: directory, root: directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    error: { name: "UnknownError", data: { message: "Service temporarily unavailable" } },
  }
  await page.route(
    (url) => url.pathname === `/session/${id}/message`,
    (route) =>
      route.fulfill({
        json: [
          {
            info: user,
            parts: [{ id: "prt_001", sessionID: id, messageID: user.id, type: "text", text: "Check the build" }],
          },
          {
            info: assistant,
            parts: [
              {
                id: "prt_002",
                sessionID: id,
                messageID: assistant.id,
                type: "tool",
                tool: "bash",
                callID: "call_001",
                state: {
                  status: "completed",
                  input: { command: "bun run build", description: "Build desktop" },
                  output: [...Array.from({ length: 60 }, (_, i) => `Compiled module ${i + 1}`), "Build complete"].join(
                    "\n",
                  ),
                  title: "Build desktop",
                  metadata: {},
                  time: { start: created, end: created + 1 },
                },
              },
            ],
          },
        ],
      }),
  )
  const latch = Promise.withResolvers<void>()
  let requests = 0
  await page.route(
    (url) => url.pathname === `/session/${id}/resume`,
    async (route) => {
      requests++
      await latch.promise
      await route.fulfill({ status: 503, json: { message: "Unavailable" } })
    },
  )
  await page.goto(`/${workspaceSlug()}/session/${id}`, { waitUntil: "commit" })
  const bar = page.locator('[data-component="session-interrupted-bar"]')
  const resume = bar.locator('[data-action="session-error-resume"]')
  await expect(bar).toContainText("Service temporarily unavailable")
  const card = page.locator('[data-component="session-error"]')
  const details = card.locator("button[aria-expanded]")
  await expect(details).toHaveAttribute("aria-expanded", "false")
  await details.press("Enter")
  const raw = card.locator("pre")
  await expect(raw).toContainText("Service temporarily unavailable")
  await card.locator('[data-slot="error-details"] button').click()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("error-copy"))).toBe(await raw.textContent())
  await card.screenshot({ path: test.info().outputPath("error-card.png"), animations: "disabled" })
  await details.press("Enter")
  await expect(raw).toBeHidden()
  await bar.screenshot({ path: test.info().outputPath("resume.png"), animations: "disabled" })
  try {
    await resume.click()
    await expect(resume).toBeDisabled()
    await expect.poll(() => requests).toBe(1)
  } finally {
    latch.resolve()
  }
  await expect(resume).toBeEnabled()
  await expect(bar.getByRole("alert")).toContainText("Unavailable")
  await expect(resume).toHaveAccessibleName(/Retry|重试/)
  await bar.screenshot({ path: test.info().outputPath("retry.png"), animations: "disabled" })
  await resume.click()
  await expect.poll(() => requests).toBe(2)
  const fold = page.locator('[data-component="turn-fold-trigger"]').first()
  await expect(fold).toContainText(/Build desktop|构建项目/)
  await fold.click()
  const tool = page.locator('[data-tool="bash"]')
  await tool.locator('[data-slot="collapsible-trigger"]').first().click({ timeout: 5000 })
  const output = tool.locator('[data-component="bash-output"]')
  await expect(output).toContainText("Build complete")
  const viewport = output.locator('[data-slot="bash-scroll"]')
  const start = output.locator('[data-icon="arrow-up"]')
  const end = output.locator('[data-icon="arrow-down-to-line"]')
  await expect(start).toBeDisabled()
  await end.click()
  await expect(end).toBeDisabled()
  await expect.poll(() => viewport.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2)
  await expect.poll(() => output.evaluate((el) => el.clientWidth)).toBeGreaterThan(280)
  await page.mouse.move(5, 5)
  // The timeline can move while the tool expands. Scroll the toolbar itself into view once stable.
  await start.scrollIntoViewIfNeeded()
  await start.click({ trial: true })
  const toolbarVisible = () =>
    output.locator('[data-slot="bash-copy"] button').evaluateAll(
      (buttons) =>
        buttons.length === 3 &&
        buttons.every((button) => {
          const box = button.getBoundingClientRect()
          return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
        }),
    )
  await expect
    .poll(async () => {
      if (await toolbarVisible()) return true
      await output
        .locator('[data-slot="bash-copy"]')
        .evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }))
      return toolbarVisible()
    })
    .toBe(true)
  await output.screenshot({ path: test.info().outputPath("terminal.png"), animations: "disabled" })
  await start.click()
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(0)
  await fold.click()
  await expect(fold).toHaveAttribute("aria-expanded", "false")
})

test("turn changes preview on hover without expanding the timeline", async ({ page }) => {
  const id = "ses_hover_diff"
  await prepareDock(page, id)
  const diffs = Array.from({ length: 5 }, (_, i) => {
    const file = `src/lib/version${i}.ts`
    return {
      file,
      additions: 1,
      deletions: 1,
      status: "modified",
      patch: `--- a/${file}\n+++ b/${file}\n@@ -42 +42 @@\n-const oldValue = 1\n+const newValue = 2\n`,
    }
  })
  const info = {
    id: "msg_001",
    sessionID: id,
    role: "user",
    time: { created: Date.now() },
    agent: "build",
    model: { providerID: "fixture", modelID: "fixture" },
    summary: { diffs },
  }
  await page.route(
    (url) => url.pathname === `/session/${id}/message`,
    (route) => route.fulfill({ json: [{ info, parts: [] }] }),
  )
  await page.goto(`/${workspaceSlug()}/session/${id}`, { waitUntil: "commit" })
  const rows = page.locator('[data-slot="session-turn-diff-trigger"]')
  const preview = page.locator('[data-component="turn-diff-preview"]')
  const more = page.locator('[data-slot="session-turn-diffs-more"]')
  await expect(rows).toHaveCount(3)
  const height = await more.evaluate((node) => node.parentElement!.offsetHeight)
  await rows.first().hover()
  await expect(preview.locator("header")).toContainText(diffs[0].file)
  await expect(preview.getByText("newValue", { exact: false }).first()).toBeVisible()
  expect(await more.evaluate((node) => node.parentElement!.offsetHeight)).toBe(height)
  await preview.hover()
  await expect(preview).toBeVisible()
  await page.mouse.move(5, 5)
  await expect(preview).toHaveCount(0)
  await more.click()
  await expect(rows).toHaveCount(5)
  await more.click()
  await expect(rows).toHaveCount(3)
})

test("review keeps the full path accessible for nested files", async ({ page }) => {
  const id = "ses_diff_fixture"
  await prepareDock(page, id)
  const file = "src/desktop/components/workbench/terminal/connection-state.ts"
  const diff = {
    file,
    before: "const version = 1\n",
    after: "const version = 2\n",
    patch: `--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-const version = 1\n+const version = 2\n`,
    additions: 1,
    deletions: 1,
    status: "modified",
  }
  const info = {
    id: "msg_001",
    sessionID: id,
    role: "user",
    time: { created: Date.now() },
    agent: "build",
    model: { providerID: "fixture", modelID: "fixture" },
    summary: {
      diffs: [
        diff,
        {
          ...diff,
          additions: 2,
          file: "src/mobile/connection-state.ts",
          patch: diff.patch.replaceAll(file, "src/mobile/connection-state.ts"),
        },
      ],
    },
  }
  await page.route(
    (url) => url.pathname === `/session/${id}/message`,
    (route) => route.fulfill({ json: [{ info, parts: [] }] }),
  )
  await page.goto(`/${workspaceSlug()}/session/${id}`, { waitUntil: "commit" })
  await page.locator('[data-launcher="review"]').click({ timeout: 8000 })
  await expect(page.locator('[data-slot="tool-strip"] [data-tool-tab="review"]')).toBeVisible()
  await expect(page.locator('[data-component="workspace-header"] [data-slot="workspace-title"]')).toBeHidden()
  const filename = page.locator('[data-slot="session-turn-diff-filename"]').first()
  await expect(filename).toBeVisible()
  await expect.poll(() => filename.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath("tool-tabs.png"), animations: "disabled" })
  const name = page.locator('[data-slot="session-review-file-name-container"]').first()
  await expect(name).toHaveAttribute("title", file, { timeout: 6000 })
  await expect(name).toContainText("connection-state.ts")
  const toggle = page.locator('[data-slot="session-review-toggle-all"]')
  await expect(toggle).toHaveAccessibleName(/Expand all|展开全部/)
  await name.click()
  await expect(toggle).toHaveAccessibleName(/Collapse all|收起全部/)
  const navigator = page.locator('[data-component="review-navigator"]')
  await navigator.getByRole("button", { name: "Remaining 2 / 2" }).click()
  await expect(navigator.locator("summary").first()).toBeVisible()
  await navigator.getByRole("checkbox").first().check()
  await expect(navigator.getByText("Remaining 1 / 2")).toBeVisible()
  await navigator.getByRole("button", { name: "Flat list" }).click()
  await expect(navigator.locator("summary")).toHaveCount(0)
  await expect(navigator.getByRole("checkbox").first()).toBeChecked()
  await navigator.getByText("Remaining 1 / 2").click()
  const diffView = page.locator('[data-slot="session-review-diff-wrapper"]').first()
  await expect(diffView).toBeVisible()
  await expect(diffView.getByText("const version = 2", { exact: false }).first()).toBeVisible()
  await page
    .locator('[data-component="session-review"]')
    .first()
    .screenshot({
      path: test.info().outputPath("review.png"),
      animations: "disabled",
    })
  const review = page.locator('[data-component="session-review"]').first()
  await review.evaluate((el) => (el.style.width = "340px"))
  await expect(toggle.locator("span[data-slot=session-review-expand-all-label]")).toBeHidden()
  await expect(toggle).toHaveAccessibleName(/Collapse all|收起全部/)
  const order = review.getByRole("combobox", { name: "Sort changes" })
  await order.selectOption("size")
  await expect(name).toHaveAttribute("title", "src/mobile/connection-state.ts")
  await order.selectOption("path")
  await expect(name).toHaveAttribute("title", file)
  const search = review.getByRole("searchbox")
  await search.fill("src\\MOBILE  connection")
  await expect(name).toHaveAttribute("title", "src/mobile/connection-state.ts")
  await expect(review.getByRole("status")).toContainText("1 / 2")
  await expect(toggle).toHaveAccessibleName(/Expand all|展开全部/)
  await toggle.click()
  await expect(diffView).toBeVisible()
  await toggle.click()
  await search.fill("missing-file")
  await expect(toggle).toBeDisabled()
  await search.press("Escape")
  await expect(search).toHaveValue("")
  await expect(name).toHaveAttribute("title", file)
  await expect(diffView).toBeVisible()
  await toggle.click()
  await expect(diffView).toBeHidden()
  await search.press("Enter")
  const selected = review.locator('[data-file][data-slot="accordion-item"][data-selected]')
  await expect(selected).toHaveAttribute("data-file", file)
  await expect(diffView).toBeVisible()
  await review.getByRole("button", { name: "Next change" }).click()
  await expect(selected).toHaveAttribute("data-file", "src/mobile/connection-state.ts")
  await search.press("Shift+Enter")
  await expect(selected).toHaveAttribute("data-file", file)
  await expect.poll(() => review.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
  const reopen = async () => {
    await page.reload()
    const launcher = page.locator('[data-launcher="review"]')
    await expect(launcher.or(navigator).first()).toBeVisible()
    if (await launcher.isVisible()) await launcher.click()
  }
  await reopen()
  await expect(navigator.getByText("Remaining 1 / 2")).toBeVisible()
  diff.patch = diff.patch.replace("version = 2", "version = 3")
  diff.after = "const version = 3\n"
  await reopen()
  await expect(navigator.getByText("Remaining 2 / 2")).toBeVisible()
})

test("clean git history exposes review progress and directory navigation", async ({ page }) => {
  await prepareDock(page, "ses_git_history")
  const commit = {
    hash: "a".repeat(40),
    subject: "Review navigation",
    author: "Editor",
    date: "2026-01-01",
    parents: [],
    refs: [],
  }
  await page.route(
    (url) => url.pathname === "/git",
    (route) =>
      route.fulfill({
        json: {
          changes: [],
          log: [commit],
          branches: [{ name: "main" }],
          branch: { branch: "main", ahead: 0, behind: 0 },
          remotes: [],
          stashes: [],
        },
      }),
  )
  await page.route("**/git/commit/**", (route) =>
    route.fulfill({
      json: {
        ...commit,
        body: "",
        authorEmail: "test@example.invalid",
        files: ["src/app.ts", "src/ui/panel.ts"].map((file) => ({ file, additions: 1, deletions: 0, binary: false })),
      },
    }),
  )
  await page.goto(`/${workspaceSlug()}/session`, { waitUntil: "commit" })
  await page.locator('[data-component="composer-context"]').first().getByRole("button", { name: "main" }).click()
  await page.locator('[data-action="prompt-git-graph"]').click()
  const dialog = page.getByRole("dialog", { name: "Git graph" })
  await dialog.getByText("Review navigation").first().click()
  const review = dialog.locator('[data-component="review-navigator"]')
  await review.getByText("Remaining 2 / 2").click()
  const pending = review.locator('[data-slot="review-pending"]')
  await pending.click()
  await review.getByRole("checkbox").first().click()
  await expect(review.getByRole("checkbox")).toHaveCount(1)
  await pending.click()
  await expect(review.getByRole("checkbox")).toHaveCount(2)
  await expect(review.getByText("Remaining 1 / 2")).toBeVisible()
  await review.getByText("panel.ts", { exact: true }).click()
  await expect(dialog.locator(".bg-selected").filter({ hasText: "src/ui/panel.ts" })).toBeVisible()
  await page.reload()
  await page.locator('[data-component="composer-context"]').first().getByRole("button", { name: "main" }).click()
  await page.locator('[data-action="prompt-git-graph"]').click()
  await dialog.getByText("Review navigation").first().click()
  await expect(review.getByText("Remaining 1 / 2")).toBeVisible()
  await page.setViewportSize({ width: 640, height: 540 })
  await expect(review).toBeInViewport()
  expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
})

test("large conversation search skips excluded turns and limits rendered matches", async ({ page }) => {
  const id = "ses_index_perf"
  await prepareDock(page, id)
  await page.addInitScript(() => {
    const matchAll = String.prototype.matchAll
    String.prototype.matchAll = function (pattern) {
      if (String(this).startsWith("archive-probe")) {
        const data = document.documentElement.dataset
        data.turnScans = String(Number(data.turnScans ?? 0) + 1)
      }
      return matchAll.call(this, pattern)
    }
  })
  await page.route(
    (url) => url.pathname === "/session/" + id + "/message",
    (route) =>
      route.fulfill({
        json: Array.from({ length: 400 }, (_, i) => {
          const messageID = "msg_" + String(i).padStart(4, "0")
          return {
            info: {
              id: messageID,
              sessionID: id,
              role: "user",
              time: { created: 1700000000000 + i },
              agent: "build",
              model: { providerID: "fixture", modelID: "fixture" },
            },
            parts: [
              {
                id: "prt_" + messageID,
                sessionID: id,
                messageID,
                type: "text",
                text: "archive-probe " + i + " " + "sample ".repeat(100) + (i % 4 === 0 ? " rare-text" : ""),
              },
            ],
          }
        }),
      }),
  )
  await page.goto("/" + workspaceSlug() + "/session/" + id, { waitUntil: "commit" })
  await page.locator('[data-action="find-conversation"]').first().click()
  const search = page.locator('[data-component="conversation-search"]')
  const input = search.getByRole("searchbox")
  await input.fill("rare")
  await expect(search.getByText("1 / 100")).toBeVisible()
  const scans = () => page.evaluate(() => Number(document.documentElement.dataset.turnScans))
  const before = await scans()
  await input.fill("rare-text")
  await expect(search.locator("mark").first()).toHaveText("rare-text")
  expect((await scans()) - before).toBe(100)
  await input.fill("sample")
  await expect(search.getByText("1 / 40000")).toBeVisible()
  await expect(search.locator("[data-slot=conversation-hit]")).toHaveCount(40)
})

test("desktop wallpaper preserves detail and adjustable blur across reloads", async ({ page }) => {
  await prepareDock(page, "ses_wallpaper")
  await page.setViewportSize({ width: 1680, height: 900 })
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  const controls = page.locator('[data-action="wallpaper"]')
  const open = async () => {
    await page.locator('[data-app-startup-screen="ready"]').waitFor()
    await page.locator('[data-action="rail-menu-trigger"]').click()
    await page.locator('[data-action="rail-menu-open-settings"]').click()
    await expect(controls.getByRole("button").last()).toBeEnabled()
  }
  await open()
  const picker = controls.locator('input[type="file"]')
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 1200
    canvas.height = 600
    const ctx = canvas.getContext("2d")!
    ctx.fillStyle = "white"
    ctx.fillRect(0, 0, 1200, 600)
    ctx.fillStyle = "black"
    ctx.fillRect(590, 0, 20, 600)
    return canvas.toDataURL().split(",")[1]
  })
  await picker.setInputFiles({ name: "sky.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") })
  const range = controls.getByRole("slider").first()
  await expect(range).toHaveValue("16", { timeout: 10000 })
  await range.press("ArrowRight")
  const blur = controls.getByRole("slider").last()
  await expect(blur).toHaveValue("2")
  await blur.press("Home")
  expect(
    await page.evaluate(async () => {
      const img = new Image()
      img.src = document.documentElement.style.getPropertyValue("--desktop-wallpaper").split('"')[1]
      await img.decode()
      const ctx = document.createElement("canvas").getContext("2d")!
      ctx.drawImage(img, -580, 0)
      return (
        img.width === 1200 &&
        img.height === 600 &&
        ctx.getImageData(20, 10, 1, 1).data[0] < 20 &&
        ctx.getImageData(2, 10, 1, 1).data[0] > 235
      )
    }),
  ).toBe(true)
  await picker.setInputFiles({ name: "bad.png", mimeType: "image/png", buffer: Buffer.from("bad") })
  await expect(controls.getByRole("alert")).toBeVisible({ timeout: 5000 })
  await page.reload()
  const frame = page.locator('[data-component="conv-frame"]').first()
  const wallpaper = () =>
    page.evaluate(() => {
      const layer = getComputedStyle(document.body, "::after")
      return [layer.position, layer.width, layer.height, layer.opacity, layer.pointerEvents]
    })
  await expect.poll(wallpaper).toEqual(["fixed", "1680px", "900px", "0.17", "none"])
  await page.setViewportSize({ width: 2200, height: 900 })
  await expect.poll(wallpaper).toEqual(["fixed", "2200px", "900px", "0.17", "none"])
  const shores = frame.locator('[data-slot="chat-shores"]')
  await expect
    .poll(() => shores.evaluate((node) => parseFloat(getComputedStyle(node, "::before").width)))
    .toBeGreaterThan(0)
  await page.setViewportSize({ width: 1680, height: 900 })
  await open()
  await expect(blur).toHaveValue("0")
  expect(await page.evaluate(() => getComputedStyle(document.body, "::after").filter)).toBe("blur(0px)")
  await expect(range).toHaveValue("17", { timeout: 5000 })
  expect(await wallpaper()).toEqual(["fixed", "1680px", "900px", "0.17", "none"])
  const mode = (value: string) => controls.locator(`[data-background-mode="${value}"]`)
  const preset = (id: string) => page.locator(`[data-theme-preset="${id}"]`)
  await mode("none").click()
  await expect(page.locator("html")).not.toHaveAttribute("data-wallpaper", "")
  await preset("osaka-jade").click()
  await expect(mode("shared")).toHaveAttribute("aria-pressed", "true")
  await expect(range).toHaveValue("17")
  await mode("personal").click()
  await expect(range).toHaveCount(0)
  await picker.setInputFiles({ name: "jade.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") })
  await expect(range).toHaveValue("16")
  await blur.press("ArrowRight")
  await page.reload()
  await open()
  await expect(mode("personal")).toHaveAttribute("aria-pressed", "true")
  await expect(blur).toHaveValue("3")
  await preset("novaway").click()
  await expect(mode("none")).toHaveAttribute("aria-pressed", "true")
  await mode("shared").click()
  await expect(range).toHaveValue("17")
  await expect(blur).toHaveValue("0")
  await controls.getByRole("button", { name: /Remove|移除/ }).click()
  await expect(range).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--desktop-wallpaper"))).toBe("")
})

test("materials library adds historical files to the active draft without sending", async ({ page }) => {
  await prepareDock(page, "ses_current")
  const id = "ses_history"
  const parts = ["summary.md", "tasks.csv"].map((filename, i) => ({
    id: "prt_" + i,
    sessionID: id,
    messageID: "msg_files",
    type: "file",
    filename,
    mime: "text/plain",
    url: "data:text/plain;base64,aGVsbG8=",
  }))
  const message = { info: { id: "msg_files", sessionID: id, role: "user", time: { created: Date.now() } }, parts }
  await page.route(
    (url) => url.pathname === "/experimental/session",
    (route) =>
      route.fulfill({
        json: new URL(route.request().url()).searchParams.has("archived")
          ? []
          : [{ id, directory, title: "Earlier chat" }],
      }),
  )
  await page.route(
    (url) => url.pathname === "/session/" + id + "/message",
    (route) => route.fulfill({ json: [message] }),
  )
  await page.route(
    (url) => url.pathname === "/session/" + id + "/message/msg_files",
    (route) => route.fulfill({ json: message }),
  )
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  const draft = page.locator('[data-component="prompt-input"]').first()
  await draft.fill("Compare both files")
  await page.locator('[data-action="prompt-add"]').first().click()
  await page.locator('[data-action="prompt-materials"]').click()
  const library = page.locator("main.library")
  await expect(library.locator("article")).toHaveCount(2)
  await library
    .locator("article")
    .first()
    .getByRole("button", { name: /Favorite file|收藏文件/ })
    .click()
  const favorites = library.getByRole("button", { name: /^Favorites$|我的收藏/ })
  await favorites.click()
  await expect(library.locator("article")).toHaveCount(1)
  await library.getByRole("button", { name: /Grid view|网格视图/ }).click()
  await expect(library.locator('[data-mode="grid"] article')).toHaveCount(1)
  await favorites.click()
  await expect(library.locator("article")).toHaveCount(2)
  await library.getByRole("button", { name: /Spreadsheets|电子表格/ }).click()
  await expect(library.locator("article")).toHaveCount(1)
  await expect(library.locator("article")).toContainText("tasks.csv")
  await library
    .getByRole("button", { name: /^(All|全部)$/ })
    .first()
    .click()
  await library.locator("article input").first().check()
  await library.locator("article input").last().check()
  await library.getByRole("button", { name: /Add 2 to chat|添加所选 2/ }).click()
  await expect(library).toBeHidden()
  await expect(page.locator('[data-slot="prompt-attachment"]')).toHaveCount(2)
  await expect(draft).toHaveText("Compare both files")
})

test("materials library keeps a saved copy after the source disappears and reloads", async ({ page }) => {
  await prepareDock(page, "ses_current")
  let removed = false
  const id = "ses_source"
  const message = {
    info: { id: "msg_source", sessionID: id, role: "user", time: { created: Date.now() } },
    parts: [
      {
        id: "prt_source",
        sessionID: id,
        messageID: "msg_source",
        type: "file",
        filename: "saved.txt",
        mime: "text/plain",
        url: "data:text/plain;base64,aGVsbG8=",
      },
    ],
  }
  await page.route(
    (url) => url.pathname === "/experimental/session",
    (route) => route.fulfill({ json: removed ? [] : [{ id, directory, title: "Source" }] }),
  )
  await page.route(
    (url) => url.pathname === "/session/" + id + "/message",
    (route) => route.fulfill({ json: removed ? [] : [message] }),
  )
  await page.route(
    (url) => url.pathname === "/session/" + id + "/message/msg_source",
    (route) => (removed ? route.fulfill({ status: 404, json: {} }) : route.fulfill({ json: message })),
  )
  const open = async () => {
    await page.locator('[data-app-startup-screen="ready"]').waitFor()
    await page.locator('[data-action="prompt-add"]').first().click()
    await page.locator('[data-action="prompt-materials"]').click()
  }
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  await open()
  const library = page.locator("main.library")
  const dialog = library.locator("dialog")
  await library.getByText("saved.txt", { exact: true }).click()
  await expect(dialog.locator("pre")).toHaveText("hello")
  await dialog.getByRole("button", { name: /Save local copy|保存本机副本/ }).click()
  const copies = library.getByRole("button", { name: /Local copies|本机副本/ })
  await expect(copies).toHaveAttribute("aria-pressed", "true")
  removed = true
  await page.reload({ waitUntil: "commit" })
  await open()
  await copies.click()
  await library.getByText("saved.txt", { exact: true }).click()
  await expect(dialog.locator("pre")).toHaveText("hello")
  const download = page.waitForEvent("download")
  await dialog.locator("a[download]").click()
  const file = await download
  expect(file.suggestedFilename()).toBe("saved.txt")
  expect(await (await import("node:fs/promises")).readFile(await file.path(), "utf8")).toBe("hello")
  await page.keyboard.press("Escape")
  await library
    .locator("article")
    .getByRole("button", { name: /Add to chat|添加到对话/i })
    .click()
  await expect(page.locator('[data-slot="prompt-attachment"]')).toHaveCount(1)
  await expect(library).toBeHidden()
  await open()
  await copies.click()
  await library.getByText("saved.txt", { exact: true }).click()
  page.once("dialog", (d) => d.accept())
  await dialog.getByRole("button", { name: /Delete local copy|删除本机副本/ }).click()
  await expect(library.locator("article")).toHaveCount(0)
  await library.getByRole("button", { name: /Chat files|会话文件/ }).click()
  await expect(library.locator("article")).toHaveCount(1)
})

for (const family of ["docx", "pptx", "xlsx"]) {
  test("materials library native editor " + family, async ({ page }) => {
    await prepareDock(page, "ses_template")
    await page.route(
      (url) => url.pathname === "/experimental/session",
      (route) => route.fulfill({ json: [] }),
    )
    const open = async () => {
      await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
      await page.locator('[data-app-startup-screen="ready"]').waitFor()
      await page.locator('[data-action="prompt-add"]').first().click()
      await page.locator('[data-action="prompt-materials"]').click()
    }
    await open()
    const library = page.locator("main.library")

    await library.locator("[data-create-office=" + family + "]").click()
    const header = library.locator("[data-library-office] > header")
    const filename = await header.locator("strong").innerText()
    expect(filename.endsWith("." + family)).toBeTruthy()
    const host = page.locator("[data-office-editor-host]")
    if (family === "docx") {
      const editor = host.locator("[contenteditable]").filter({ hasText: /Word/ }).first()
      await expect(editor).toBeVisible({ timeout: 20000 })
      await editor.click()
      await page.keyboard.press("ControlOrMeta+a")
      await page.keyboard.type("Native panel saved value")
    } else if (family === "xlsx") {
      await expect(host.locator('[data-u-comp="formula-bar"]').first()).toBeVisible({ timeout: 20000 })
      await expect(async () => {
        const rect = await host.locator("canvas").evaluateAll(
          (elements) =>
            elements
              .map((element) => {
                const box = element.getBoundingClientRect()
                return { x: box.x, y: box.y, width: box.width, height: box.height }
              })
              .sort((a, b) => b.width * b.height - a.width * a.height)[0],
        )
        await page.mouse.dblclick(rect.x + 70, rect.y + 45)
        await expect(page.locator('[data-u-comp="editor"]:focus')).toHaveCount(1, { timeout: 1500 })
      }).toPass({ timeout: 15_000 })
      await page.keyboard.type("Native panel saved value")
      await page.keyboard.press("Enter")
    } else {
      const notes = host.locator(".notes-pane textarea")
      await expect(notes).toBeVisible({ timeout: 20000 })
      await notes.fill("Native panel saved value")
      await notes.blur()
    }

    const save = header.getByRole("button", { name: /^Save$|^保存$/ })
    await expect(save).toBeEnabled()
    if (family !== "pptx") await save.click()
    await expect(header.getByRole("status")).toHaveText(/Saved locally|已保存到本机/, { timeout: 20000 })
    await header.locator("button").first().click()
    await open()
    await library.getByRole("button", { name: /Local copies|本机副本/ }).click()
    await library.locator("article").getByText(filename, { exact: true }).click()
    await expect(header.getByRole("status")).toHaveText(/Saved locally|已保存到本机/, { timeout: 20000 })
    const downloading = page.waitForEvent("download")
    await header.getByRole("button", { name: /Download|下载/ }).click()
    const file = await downloading
    const zip = await (
      await import("jszip")
    ).default.loadAsync(await (await import("node:fs/promises")).readFile(await file.path()))
    const xml = await Promise.all(zip.file(/[.]xml$/).map((part) => part.async("string")))
    expect(xml.join("")).toContain("Native panel saved value")
  })
}

for (const [template, ext, expected] of [
  ["minutes", "docx", /Attendees|参会人员/],
  ["brief", "pptx", /Next steps|下一步/],
  ["plan", "xlsx", /Owner|负责人/],
] as const) {
  test("materials library starter " + template + " keeps the draft", async ({ page }) => {
    await prepareDock(page, "ses_template")
    await page.route(
      (url) => url.pathname === "/experimental/session",
      (route) => route.fulfill({ json: [] }),
    )
    const open = async () => {
      await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
      await page.locator('[data-app-startup-screen="ready"]').waitFor()
      await page.locator('[data-component="prompt-input"]').first().fill("Original draft")
      await page.locator('[data-action="prompt-add"]').first().click()
      await page.locator('[data-action="prompt-materials"]').click()
    }
    await open()
    const library = page.locator("main.library")

    await library.locator('[data-template="' + template + '"]').click()
    const header = library.locator("[data-library-office] > header")
    await expect(header.getByRole("status")).toHaveText(/Saved locally|已保存到本机/, { timeout: 20000 })
    const downloading = page.waitForEvent("download")
    await header.getByRole("button", { name: /Download|下载/ }).click()
    const file = await downloading
    expect(file.suggestedFilename().endsWith("." + ext)).toBeTruthy()
    const zip = await (
      await import("jszip")
    ).default.loadAsync(await (await import("node:fs/promises")).readFile(await file.path()))
    const xml = await Promise.all(zip.file(/[.]xml$/).map((part) => part.async("string")))
    expect(xml.join("")).toMatch(expected)
    const bar = library.locator(".lib-assist")
    await bar.locator(".lib-suggestion").click()
    await expect(bar.locator("input")).not.toHaveValue("")
    await bar.locator("input").fill("Check this document")
    await bar.locator('button[type="submit"]').click()
    await expect(library).toBeHidden()
    const draft = page.locator('[data-component="prompt-input"]').first()
    await expect(draft).toContainText("Original draft")
    await expect(draft).toContainText("Check this document")
    await expect(page.locator('[data-slot="prompt-attachment"]')).toHaveCount(1)
  })
}

for (const template of ["todo", "minutes", "brief", "plan"]) {
  test("materials library review " + template, async ({ page }) => {
    const long = "Vision " + "extended ".repeat(10) + "Pro"
    const models = Object.fromEntries(
      ["basic", "vision"].map((id) => [
        id,
        {
          id,
          providerID: "test",
          name: id === "vision" ? long : "Basic",
          api: { id, url: "", npm: "" },
          capabilities: {
            reasoning: id === "vision",
            input: { text: true, image: id === "vision" },
            output: { text: true },
          },
          ...(id === "vision" ? { limit: { context: 128000, output: 4000 } } : {}),
        },
      ]),
    )
    const provider = { id: "test", name: "Test Provider", source: "config", env: [], options: {}, models }
    await page.route(
      (url) => url.pathname === "/provider",
      (route) => route.fulfill({ json: { all: [provider], connected: ["test"], default: { test: "basic" } } }),
    )
    await prepareDock(page, "ses_template")
    await page.route(
      (url) => url.pathname === "/experimental/session",
      (route) => route.fulfill({ json: [] }),
    )
    const open = async () => {
      await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
      await page.locator('[data-app-startup-screen="ready"]').waitFor()
      await page.locator('[data-action="prompt-add"]').first().click()
      await page.locator('[data-action="prompt-materials"]').click()
    }
    await open()
    const library = page.locator("main.library")

    let calls = 0
    await page.route(
      (url) => url.pathname === "/chat",
      async (route) => {
        calls++
        const data = JSON.parse(route.request().postDataJSON().message)
        expect(data.fields.some((field: { id: number }) => field.id === 0)).toBeFalsy()
        await route.fulfill({
          json: {
            text: JSON.stringify([
              { id: 1, text: "Suggested wording" },
              { id: 2, text: "Unwanted wording" },
            ]),
          },
        })
      },
    )
    await library.locator('[data-template="' + template + '"]').click()
    const bar = library.locator(".lib-assist")
    await bar.locator("input").fill("Make it clearer")
    const review = library.locator(".lib-review")
    await bar.locator("[data-revise]").click()
    const checks = review.locator('input[type="checkbox"]')
    await expect(checks.nth(2)).toBeVisible()
    const original = await review.locator("label span").nth(1).innerText()
    await checks.first().uncheck()
    await review.locator("select").selectOption({ index: 1 })
    expect(calls).toBe(0)
    await review.locator("footer button").last().click()
    await expect(review.locator("textarea")).toHaveCount(2)
    await review.locator("textarea").first().fill("Approved wording")
    await checks.last().uncheck()
    await review.locator("footer button").last().click()
    await expect(review).toHaveCount(0)
    const undo = library.locator("header").getByRole("button", { name: /Undo AI|撤销 AI/ })
    await expect(undo).toBeEnabled({ timeout: 20000 })
    await bar.locator("input").fill("Review")
    await bar.locator("[data-revise]").click()
    await expect(review).toContainText("Approved wording")
    await expect(review).not.toContainText("Unwanted wording")
    await review.locator("footer button").first().click()
    await undo.click()
    await expect(undo).toHaveCount(0)
    await bar.locator("input").fill("Review")
    await bar.locator("[data-revise]").click()
    await expect(review.locator("label span").nth(1)).toHaveText(original)
    expect(calls).toBe(1)
  })
}

test("materials library creates editable files independently of chat", async ({ page }) => {
  await prepareDock(page, "ses_template")
  await page.route(
    (url) => url.pathname === "/experimental/session",
    (route) => route.fulfill({ json: [] }),
  )
  const open = async () => {
    await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
    await page.locator('[data-app-startup-screen="ready"]').waitFor()
    await page.locator('[data-action="prompt-add"]').first().click()
    await page.locator('[data-action="prompt-materials"]').click()
  }
  await open()
  const library = page.locator("main.library")
  const editor = library.locator(".lib-editor")
  const back = editor.locator("header button").first()
  await library.locator('[data-template="todo"]').click()
  await editor.locator("textarea").first().fill("Review changes")
  await editor.getByRole("checkbox").first().check()
  await back.click()
  await open()
  await library.getByRole("button", { name: /Local copies|本机副本/ }).click()
  await library
    .getByText(/^(To-do list|待办事项清单)[.]md$/)
    .first()
    .click()
  await expect(editor.locator("textarea").first()).toHaveValue("Review changes")
  await expect(editor.getByRole("checkbox").first()).toBeChecked()
  await back.click()
  await library.locator(".lib-create summary").click()
  await library.locator(".lib-create button").filter({ hasText: /(Progress tracker|进度跟踪表).*CSV/ }).click()
  await editor.getByLabel("A2").fill('a,"b"')
  await back.click()
  await library
    .getByText(/^(Progress tracker|进度跟踪表)[.]csv$/)
    .first()
    .click()
  await expect(editor.getByLabel("A2")).toHaveValue('a,"b"')
  const downloading = page.waitForEvent("download")
  await editor.getByRole("button", { name: /Download|下载/ }).click()
  const file = await downloading
  expect(await (await import("node:fs/promises")).readFile(await file.path(), "utf8")).toContain('"a,""b""",,,')
  await back.click()
  await library.locator(".lib-create summary").click()
  await library
    .locator(".lib-create button")
    .filter({ hasText: /(Project brief|项目简报).*MD/ })
    .click()
  await editor.locator("textarea").first().fill("Project overview")
  await back.click()
  await library
    .getByText(/^(Project brief|项目简报)[.]md$/)
    .first()
    .click()
  await expect(editor.locator("textarea").first()).toHaveValue("Project overview")
})

test("materials library imports and previews a local image without sending it", async ({ page }) => {
  await prepareDock(page, "ses_image")
  await page.route(
    (url) => url.pathname === "/experimental/session",
    (route) => route.fulfill({ json: [] }),
  )
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  await page.locator('[data-action="prompt-add"]').first().click()
  await page.locator('[data-action="prompt-materials"]').click()
  const library = page.locator("main.library")
  await library.locator("[data-library-import]").setInputFiles({
    name: "pixel.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
      "base64",
    ),
  })
  await library.getByText("pixel.png", { exact: true }).click()
  await expect(library.locator("dialog img")).toHaveJSProperty("naturalWidth", 1)
  await expect(page.locator('[data-slot="prompt-attachment"]')).toHaveCount(0)
})

test("materials library renders local Office and PDF documents read-only", async ({ page }) => {
  await prepareDock(page, "ses_docs")
  await page.route(
    (url) => url.pathname === "/experimental/session",
    (route) => route.fulfill({ json: [] }),
  )
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  await page.locator('[data-action="prompt-add"]').first().click()
  await page.locator('[data-action="prompt-materials"]').click()
  const library = page.locator("main.library")
  for (const extension of ["docx", "xlsx", "pptx", "pdf"]) {
    const real = extension === "xlsx" || extension === "pptx" ? "-real" : ""
    const name = "office-panel-22856" + real + "." + extension
    await library.locator("[data-library-import]").setInputFiles(resolve("e2e/fixtures", name))
    await library.getByText(name, { exact: true }).click()
    const preview = library.locator('[data-office-preview="' + extension + '"]')
    if (extension === "pdf") {
      await expect
        .poll(() =>
          preview.locator("canvas").evaluateAll((nodes) => {
            const canvas = nodes[0] as HTMLCanvasElement | undefined
            if (!canvas) return false
            const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data
            return pixels.some((value, index) => index % 4 === 0 && value < 220 && pixels[index + 3] === 255)
          }),
        )
        .toBe(true)
    } else {
      await expect(preview.getByText(extension === "docx" ? "初始段落" : "初始内容").first()).toBeVisible()
    }
    const edit = library.locator("dialog").getByRole("button", { name: /Open editor|打开编辑器/ })
    if (extension === "docx") {
      await edit.click()
      await expect(
        library.locator("[data-office-editor-host] [contenteditable]").filter({ hasText: "初始段落" }).first(),
      ).toBeVisible({ timeout: 20000 })
      await library.locator("[data-library-office] header button").first().click()
      continue
    }
    await expect(edit).toHaveCount(extension === "pdf" ? 0 : 1)
    await page.keyboard.press("Escape")
    await expect(library.locator("dialog")).toHaveCount(0)
  }
  await library.getByRole("button", { name: /Grid view|网格视图/ }).click()
  for (const format of ["docx", "xlsx", "pptx", "pdf"]) {
    const cover = library
      .locator("article")
      .filter({ hasText: "." + format })
      .locator(".lib-thumbnail")
    await cover.scrollIntoViewIfNeeded()
    if (format === "pdf") await expect(cover.locator("canvas")).toBeVisible()
    else await expect(cover.getByText(format === "docx" ? "初始段落" : "初始内容").first()).toBeVisible()
  }
  await expect(page.locator('[data-slot="prompt-attachment"]')).toHaveCount(0)
})

test("materials library switches sheets from a chat attachment and keeps broken files downloadable", async ({
  page,
}) => {
  await prepareDock(page, "ses_current")
  const xlsx = await import("xlsx")
  const book = xlsx.utils.book_new()
  for (const name of ["Sales", "Totals"])
    xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([[name + " data"]]), name)
  const id = "ses_sheets"
  const message = {
    info: { id: "msg_workbook", sessionID: id, role: "user", time: { created: Date.now() } },
    parts: [
      {
        id: "prt_book",
        sessionID: id,
        messageID: "msg_workbook",
        type: "file",
        filename: "sales.xlsx",
        mime: "application/octet-stream",
        url: "data:application/octet-stream;base64," + xlsx.write(book, { type: "base64", bookType: "xlsx" }),
      },
    ],
  }
  await page.route(
    (url) => url.pathname === "/experimental/session",
    (route) => route.fulfill({ json: [{ id, directory, title: "Sales report" }] }),
  )
  await page.route(
    (url) => url.pathname === "/session/" + id + "/message",
    (route) => route.fulfill({ json: [message] }),
  )
  await page.route(
    (url) => url.pathname === "/session/" + id + "/message/msg_workbook",
    (route) => route.fulfill({ json: message }),
  )
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  await page.locator('[data-action="prompt-add"]').first().click()
  await page.locator('[data-action="prompt-materials"]').click()
  const library = page.locator("main.library")
  await library.getByText("sales.xlsx", { exact: true }).click()
  const dialog = library.locator("dialog")
  await expect(dialog.locator("table")).toContainText("Sales data")
  await dialog.getByRole("button", { name: /Next page|下一页/ }).click()
  await expect(dialog.locator("table")).toContainText("Totals data")
  await dialog.getByRole("button", { name: /Previous page|上一页/ }).click()
  await expect(dialog.locator("table")).toContainText("Sales data")
  await page.keyboard.press("Escape")
  await expect(dialog).toHaveCount(0)
  await library
    .locator("[data-library-import]")
    .setInputFiles({ name: "broken.pdf", mimeType: "application/pdf", buffer: Buffer.from("bad file") })
  await library.getByText("broken.pdf", { exact: true }).click()
  await expect(dialog.getByText(/Preview unavailable|暂不支持预览/)).toBeVisible()
  await expect(dialog.locator("a[download]")).toHaveAttribute("download", "broken.pdf")
})

test("materials library remembers explicit previews and exports duplicate names", async ({ page }) => {
  await prepareDock(page, "ses_zip")
  await page.route(
    (url) => url.pathname === "/experimental/session",
    (route) => route.fulfill({ json: [] }),
  )
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  const library = page.locator("main.library")
  const open = async () => {
    await page.locator('[data-app-startup-screen="ready"]').waitFor()
    await page.locator('[data-action="prompt-add"]').first().click()
    await page.locator('[data-action="prompt-materials"]').click()
  }
  await open()
  for (const [i, value] of ["first", "second"].entries()) {
    await library
      .locator("[data-library-import]")
      .setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from(value) })
    await expect(library.locator("article")).toHaveCount(i + 1)
  }
  await library.getByRole("button", { name: /Grid view|网格视图/ }).click()
  await expect(library.locator(".lib-thumbnail pre")).toHaveCount(2)
  await library.locator(".lib-thumbnail").filter({ hasText: "first" }).click()
  await expect(library.locator("dialog pre")).toHaveText("first")
  await page.keyboard.press("Escape")
  await page.reload({ waitUntil: "commit" })
  await open()
  await library.getByRole("button", { name: /Local copies|本机副本/ }).click()
  const recent = library.getByRole("button", { name: /Recently used|最近使用/ })
  await recent.click()
  await expect(library.locator("article")).toHaveCount(1)
  await recent.click()
  await library.getByRole("checkbox", { name: /Select visible|选择当前结果/ }).check()
  const downloading = page.waitForEvent("download")
  await library.getByRole("button", { name: /Download ZIP|下载 ZIP/ }).click()
  const file = await downloading
  const zip = await (
    await import("jszip")
  ).default.loadAsync(await (await import("node:fs/promises")).readFile(await file.path()))
  const values = await Promise.all(["notes.txt", "notes (2).txt"].map((name) => zip.file(name)!.async("string")))
  expect(values.sort()).toEqual(["first", "second"])
})

test("materials library combines local folder and tag filters after reload", async ({ page }) => {
  await prepareDock(page, "ses_organize")
  await page.route(
    (url) => url.pathname === "/experimental/session",
    (route) => route.fulfill({ json: [] }),
  )
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  const library = page.locator("main.library")
  const open = async () => {
    await page.locator('[data-app-startup-screen="ready"]').waitFor()
    await page.locator('[data-action="prompt-add"]').first().click()
    await page.locator('[data-action="prompt-materials"]').click()
  }
  await open()
  for (const name of ["first.txt", "second.txt"]) {
    await library.locator("[data-library-import]").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(name) })
    await expect(library.getByText(name, { exact: true })).toBeVisible()
  }
  await library.getByRole("checkbox", { name: /Select visible|选择当前结果/ }).check()
  const organize = library.getByRole("button", { name: /Organize files|整理资料/ })
  await organize.click()
  const form = library.locator("dialog form")
  await form.locator("input[list]").fill("Research")
  await form.getByLabel(/Tags|标签/).first().fill("Shared, Draft")
  await form.locator('[type="submit"]').click()
  await expect(library.locator("article").filter({ hasText: "#Shared" })).toHaveCount(2)
  await library.locator("article").filter({ hasText: "second.txt" }).getByRole("checkbox").check()
  await organize.click()
  await form.getByLabel(/Tags|标签/).first().fill("Final")
  await form.locator('[type="submit"]').click()
  await expect(library.getByText(/#Final/)).toBeVisible()
  await page.reload({ waitUntil: "commit" })
  await open()
  await library.getByRole("button", { name: /Local copies|本机副本/ }).click()
  await library.getByLabel(/All folders|全部文件夹/).selectOption("Research")
  await library.getByLabel(/All tags|全部标签/).selectOption("Shared")
  await expect(library.locator("article")).toHaveCount(1)
  await expect(library.locator("article")).toContainText("first.txt")
})

test("materials library preserves a renamed favorite across reload, download and chat reuse", async ({ page }) => {
  await prepareDock(page, "ses_rename")
  await page.route(
    (url) => url.pathname === "/experimental/session",
    (route) => route.fulfill({ json: [] }),
  )
  const library = page.locator("main.library")
  const open = async () => {
    await page.locator('[data-app-startup-screen="ready"]').waitFor()
    await page.locator('[data-action="prompt-add"]').first().click()
    await page.locator('[data-action="prompt-materials"]').click()
  }
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  await open()
  await library.locator("[data-library-import]").setInputFiles([
    { name: "part10.txt", mimeType: "text/plain", buffer: Buffer.from("hello") },
    { name: "part2.txt", mimeType: "text/plain", buffer: Buffer.from("ok") },
  ])
  await expect(library.locator("article")).toHaveCount(2)
  await expect(library.getByRole("status")).toContainText("7 B")
  const sort = library.getByLabel(/Sort by|排序方式/)
  await sort.selectOption("byName")
  await expect(library.locator("article").first()).toContainText("part2.txt")
  await sort.selectOption("largest")
  const row = library.locator("article").first()
  await expect(row).toContainText("part10.txt")
  await row.getByRole("button", { name: /Favorite file|收藏文件/ }).click()
  await row.getByRole("button", { name: /Rename copy|重命名副本/ }).click()
  const dialog = library.locator("dialog")
  await dialog.locator("input").fill("renamed.pdf")
  await expect(dialog.locator('[type="submit"]')).toBeDisabled()
  await dialog.locator("input").fill("renamed.txt")
  await dialog.locator('[type="submit"]').click()
  await expect(row).toContainText("renamed.txt")
  await page.reload({ waitUntil: "commit" })
  await open()
  await library.getByRole("button", { name: /Local copies|本机副本/ }).click()
  await library.getByRole("button", { name: /^Favorites$|我的收藏/ }).click()
  await expect(library.locator("article")).toHaveCount(1)
  await row.getByText("renamed.txt", { exact: true }).click()
  await expect(dialog.locator("pre")).toHaveText("hello")
  const downloading = page.waitForEvent("download")
  await dialog.locator("a[download]").click()
  expect((await downloading).suggestedFilename()).toBe("renamed.txt")
  await page.keyboard.press("Escape")
  await row.getByRole("button", { name: /Add to chat|添加到对话/ }).click()
  await expect(page.locator('[data-slot="prompt-attachment"]')).toContainText("renamed.txt")
})

test("materials library saves a batch, retries only missing files and opens the preserved copy", async ({ page }) => {
  await prepareDock(page, "ses_current")
  const id = "ses_batch"
  const message = (name: string, files: string[]) => ({
    info: { id: name, role: "user", sessionID: id, time: { created: 458 } },
    parts: files.map((filename) => ({
      type: "file",
      filename,
      id: "prt_" + filename,
      sessionID: id,
      messageID: name,
      mime: "text/plain",
      url: "data:text/plain;base64," + Buffer.from("data " + filename).toString("base64"),
    })),
  })
  const pair = message("msg_pair", ["a.txt", "b.txt"])
  const other = message("msg_other", ["c.txt"])
  let pairReads = 0
  let otherReads = 0
  await page.route(
    (url) => url.pathname === "/experimental/session",
    (route) => route.fulfill({ json: [{ id, directory, title: "History" }] }),
  )
  const path = "/session/" + id + "/message"
  await page.route(
    (url) => url.pathname === path,
    (route) => route.fulfill({ json: [pair, other] }),
  )
  await page.route(
    (url) => url.pathname === path + "/msg_pair",
    (route) => {
      pairReads++
      return route.fulfill({ json: pair })
    },
  )
  await page.route(
    (url) => url.pathname === path + "/msg_other",
    (route) => {
      otherReads++
      return otherReads === 1 ? route.fulfill({ status: 404, json: {} }) : route.fulfill({ json: other })
    },
  )
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  await page.locator('[data-action="prompt-add"]').first().click()
  await page.locator('[data-action="prompt-materials"]').click()
  const library = page.locator("main.library")
  await expect(library.locator("article")).toHaveCount(3)
  const select = library.getByRole("checkbox", { name: /Select visible|选择当前结果/ })
  const save = library.getByRole("button", { name: /Save selected locally|保存所选到本机/ })
  await select.check()
  await save.click()
  const dialog = library.locator("dialog")
  await expect(dialog.getByText("c.txt", { exact: true })).toBeVisible()
  await expect(dialog.getByRole("status")).toContainText(/Failed 1|失败 1/)
  await dialog.getByRole("button", { name: /Retry|重试/ }).click()
  await expect(dialog.getByRole("status")).toContainText(/Saved 3|已保存 3/)
  await dialog.getByRole("button", { name: /Close|关闭/ }).click()
  const unsaved = library.getByRole("button", { name: /Not saved locally|未保存到本机/ })
  await unsaved.click()
  await expect(library.locator("article")).toHaveCount(0)
  await unsaved.click()
  await select.check()
  await save.click()
  await expect(dialog.getByRole("status")).toContainText(/Already saved 3|跳过已有副本 3/)
  await dialog.getByRole("button", { name: /Close|关闭/ }).click()
  await library
    .locator("article")
    .filter({ hasText: "a.txt" })
    .getByRole("button", { name: /Open copy|打开副本/ })
    .click()
  await expect(dialog.locator("pre")).toHaveText("data a.txt")
  await dialog.getByRole("button", { name: /Add to chat|添加到对话/ }).click()
  await expect(page.locator('[data-slot="prompt-attachment"]')).toContainText("a.txt")
  expect(pairReads).toBe(1)
  expect(otherReads).toBe(2)
})

test("materials library drawer, tag search and dragging selected files work in compact layout", async ({ page }) => {
  await prepareDock(page, "ses_details")
  await page.route(
    (url) => url.pathname === "/experimental/session",
    (route) => route.fulfill({ json: [] }),
  )
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  await page.locator('[data-action="prompt-add"]').first().click()
  await page.locator('[data-action="prompt-materials"]').click()
  const library = page.locator("main.library")
  const names = ["brief.txt", "budget.txt", "summary.txt"]
  await library
    .locator("[data-library-import]")
    .setInputFiles(names.map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from("sample") })))
  const row = (name: string) => library.locator("article").filter({ hasText: name })
  const details = (name: string) => row(name).getByRole("button", { name: /File details|文件详情/ })
  const drawer = library.locator("dialog.lib-details")
  const form = library.locator("dialog form")
  await expect(library.locator("article")).toHaveCount(3)
  await library.getByRole("button", { name: /Chat uploads|对话附件/ }).click()
  await expect(library.locator("article")).toHaveCount(0)
  await library.getByRole("button", { name: /^(Local import|本机导入)$/ }).click()
  await expect(library.locator("article")).toHaveCount(3)
  await details("brief.txt").click()
  await expect(drawer).toContainText("6 B")
  await drawer.getByRole("button", { name: /Organize files|整理资料/ }).click()
  await form.locator("input[list]").fill("Research")
  await form
    .getByLabel(/Tags|标签/)
    .first()
    .fill("Plan")
  await form.locator('[type="submit"]').click()
  await expect(form).toHaveCount(0)
  const search = library.getByRole("searchbox")
  await search.fill("research #plan brief")
  await expect(library.locator("article")).toHaveCount(1)
  await search.fill("")
  await row("budget.txt").getByRole("checkbox").check()
  await row("summary.txt").getByRole("checkbox").check()
  await row("budget.txt").dragTo(library.locator('[data-lib-folder="Research"]'))
  await expect(library.locator("article").filter({ hasText: "Research" })).toHaveCount(3)
  await page.screenshot({ path: test.info().outputPath("library.png") })
  await page.setViewportSize({ width: 850, height: 700 })
  await details("brief.txt").click()
  await expect(drawer).toBeInViewport()
  await expect(drawer.getByText("Research")).toBeVisible()
  await page.screenshot({ path: test.info().outputPath("details.png") })
  await drawer.getByRole("button", { name: "#Plan" }).click()
  await expect(library.locator("article")).toHaveCount(1)
  await expect(library.locator("article")).toContainText("brief.txt")
  expect(await library.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
  await details("brief.txt").click()
  await drawer.getByRole("button", { name: /Preview and download|预览与下载/ }).click()
  await expect(library.locator("dialog pre")).toHaveText("sample")
})

test("archive records keep filters through scoped file reuse and retry only failed restores", async ({ page }) => {
  await prepareDock(page, "ses_current")
  const now = Date.now()
  const records = ["Alpha brief", "Beta brief", "Older notes"].map((title, i) => ({
    id: "ses_arc" + i,
    slug: "arc" + i,
    scope: "project",
    title,
    projectID: "market-test",
    version: "test",
    directory: i === 2 ? "E:/other" : directory,
    time: { created: 1, updated: 100 + i, archived: i === 2 ? 0 : now - i * 60000 },
  }))
  const reads: string[] = []
  const writes: string[] = []
  let retry = false
  await page.route(
    (url) => url.pathname === "/experimental/session",
    (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("cursor")
      if (cursor && !retry) {
        retry = true
        return route.fulfill({ status: 500, json: {} })
      }
      return route.fulfill({
        headers: { "access-control-expose-headers": "x-next-cursor", "x-next-cursor": cursor ? "" : "100" },
        json: cursor ? [records[2]] : records.slice(0, 2),
      })
    },
  )
  for (const row of records) {
    await page.route(
      (url) => url.pathname === "/session/" + row.id + "/message",
      (route) => {
        reads.push(row.id)
        return route.fulfill({
          json: [
            {
              info: { id: "msg_" + row.id, sessionID: row.id, role: "user", time: { created: now - 600000 } },
              parts: [
                {
                  id: "prt_" + row.id,
                  type: "file",
                  mime: "text/plain",
                  filename: row.title + ".txt",
                  url: "data:text/plain;base64,dGVzdA==",
                },
              ],
            },
          ],
        })
      },
    )
    await page.route(
      (url) => url.pathname === "/session/" + row.id,
      (route) => {
        if (route.request().method() !== "PATCH") return route.fallback()
        writes.push(row.id)
        if (row.id === "ses_arc1" && writes.filter((id) => id === row.id).length === 1)
          return route.fulfill({ status: 500, json: {} })
        return route.fulfill({ json: { ...row, time: { created: 1, updated: now } } })
      },
    )
  }
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  await page.locator('[data-action="sidebar-archive-records"]').first().click()
  const archive = page.locator("main.archive-page")
  const rows = archive.locator("article")
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toContainText("Alpha")
  await archive.getByRole("button", { name: /Load more archived|加载更多归档/ }).click()
  const again = archive.getByRole("button", { name: /Retry|重试/ })
  await expect(again).toBeVisible()
  await expect(rows).toHaveCount(2)
  await again.click()
  await expect(rows).toHaveCount(3)
  await expect(rows.last()).toContainText(/Unknown date|归档时间未知/)
  await page.screenshot({ path: test.info().outputPath("archive.png") })
  await archive.getByRole("combobox").first().selectOption("E:/other")
  await expect(rows).toHaveCount(1)
  await archive.getByRole("combobox").first().selectOption("")
  await archive.getByRole("button", { name: /Last 7 days|最近 7 天/ }).click()
  await expect(rows).toHaveCount(2)
  await archive.getByRole("searchbox").fill("brief alpha")
  await expect(rows).toHaveCount(1)
  await rows.first().getByRole("checkbox").check()
  await rows
    .first()
    .getByRole("button", { name: /View files|查看资料/ })
    .click()
  const library = page.locator("main.library")
  await expect(library.locator("article")).toHaveCount(1)
  await expect(library.locator("article")).toContainText("Alpha brief.txt")
  await expect(library.locator(".lib-templates")).toHaveCount(0)
  await library.getByRole("button", { name: /Back to archive|返回归档记录/ }).click()
  await expect(archive.getByRole("searchbox")).toHaveValue("brief alpha")
  await expect(rows.first().getByRole("checkbox")).toBeChecked()
  expect(writes).toEqual([])
  expect(reads).toEqual(["ses_arc0"])
  await archive.getByRole("searchbox").fill("brief")
  await archive.locator(".archive-selection input").check()
  await archive
    .locator(".archive-selection")
    .getByRole("button", { name: /View files|查看资料/ })
    .click()
  await expect(library.locator("article")).toHaveCount(2)
  await page.screenshot({ path: test.info().outputPath("archive-files.png") })
  await library.getByLabel(/All source conversations|全部来源会话/).selectOption("ses_arc1")
  await expect(library.locator("article")).toHaveCount(1)
  await expect(library.locator("article")).toContainText("Beta brief.txt")
  await library.getByRole("button", { name: /Back to archive|返回归档记录/ }).click()
  await archive
    .locator(".archive-selection")
    .getByRole("button", { name: /Restore 2|恢复 2/ })
    .click()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText("Beta")
  await expect(rows.first().getByRole("checkbox")).toBeChecked()
  await again.click()
  await expect(rows).toHaveCount(0)
  expect(writes.sort()).toEqual(["ses_arc0", "ses_arc1", "ses_arc1"])
})

test("archive records search older pages and attach a file without restoring its conversation", async ({ page }) => {
  await prepareDock(page, "ses_active")
  const cursors: string[] = []
  const updated = Date.now()
  const id = "ses_last"
  await page.route((url) => url.pathname === "/experimental/session", (route) => {
    const query = new URL(route.request().url()).searchParams
    if (query.get("limit") !== "100") return route.fulfill({ json: [] })
    const cursor = query.get("cursor") ?? ""
    cursors.push(cursor)
    const next = !cursor ? "200" : cursor === "200" ? "100" : ""
    return route.fulfill({
      headers: { "access-control-expose-headers": "x-next-cursor", "x-next-cursor": next },
      json: [{ id: next || id, title: next || "Historical notes", directory, time: { created: updated, updated, archived: updated } }],
    })
  })
  const message = {
    info: { id: "msg_file", role: "user", sessionID: id, time: { created: updated } },
    parts: [{ id: "prt_file", type: "file", filename: "history.txt", mime: "text/plain", url: "data:text/plain;base64,aGk=" }],
  }
  await page.route((url) => url.pathname === "/session/" + id + "/message", (route) => route.fulfill({ json: [message] }))
  await page.route((url) => url.pathname === "/session/" + id + "/message/msg_file", (route) => route.fulfill({ json: message }))
  await page.goto("/" + workspaceSlug() + "/session", { waitUntil: "commit" })
  await page.locator('[data-app-startup-screen="ready"]').waitFor()
  const draft = page.locator('[data-component="prompt-input"]').first()
  await draft.fill("Continue the review")
  await page.locator('[data-action="sidebar-archive-records"]').first().click()
  const archive = page.locator("main.archive-page")
  await archive.getByRole("searchbox").fill("historical")
  await archive.getByRole("button", { name: /Load all archived|加载全部归档/ }).click()
  await expect(archive.locator("article")).toHaveCount(1)
  expect(cursors).toEqual(["", "200", "100"])
  await page.setViewportSize({ width: 850, height: 700 })
  await expect(archive.locator("article")).toBeInViewport()
  expect(await archive.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
  await archive.locator("article").getByRole("button", { name: /View files|查看资料/ }).click()
  await page.locator("main.library article").getByRole("button", { name: /Add to chat|添加到对话/ }).click()
  await expect(page.locator('[data-slot="prompt-attachment"]')).toContainText("history.txt")
  await expect(draft).toHaveText("Continue the review")
})
