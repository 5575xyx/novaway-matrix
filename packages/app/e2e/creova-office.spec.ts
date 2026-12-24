import type { Page } from "@playwright/test"
import { expect, test } from "./office-test"
import { resolve } from "node:path"

test.use({ channel: "chrome", video: "off", locale: "zh-CN" })

const directory = resolve(process.cwd(), "e2e", "fixtures")
const slug = Buffer.from(directory).toString("base64url")
const workspace = "/" + slug + "/session"
const input = '[data-component="prompt-input"]'
const templateAction = '[data-action="prompt-office-ppt-template"]'
const addAction = '[data-action="prompt-add"]'

test.beforeEach(async ({ page, officeApi }) => {
  test.skip(!officeApi || !process.env.NOVAWAY_OFFICE_ARCHIVE, "Requires the Office marketplace test archive")
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.addInitScript((worktree) => {
    const key = "novaway.global.dat:server"
    const value = JSON.parse(localStorage.getItem(key) || "{}")
    value.projects = { local: [{ worktree, expanded: true }] }
    localStorage.setItem(key, JSON.stringify(value))
  }, directory)
  const enabled = await officeApi!.request({
    url: "http://127.0.0.1:4096/plugin/office-suite?directory=" + encodeURIComponent(directory),
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: Buffer.from(JSON.stringify({ enabled: true, scope: "global" })).toString("base64"),
  })
  expect(enabled.status, Buffer.from(enabled.body, "base64").toString()).toBe(200)
})

async function capturePrompt(page: Page) {
  const model = {
    id: "test",
    providerID: "test",
    name: "Office fixture",
    api: { id: "test", url: "", npm: "" },
    capabilities: { input: { text: true }, output: { text: true }, toolcall: true },
    limit: { context: 100000, output: 8000 },
  }
  await page.route(/\/provider(\?|$)/, (route) =>
    route.fulfill({
      json: {
        all: [{ id: "test", name: "Test", env: [], options: {}, models: { test: model } }],
        connected: ["test"],
        default: { test: "test" },
      },
    }),
  )
  await page.route("**/prompt_async*", (route) => route.fulfill({ status: 204 }))
}

test("Creova receives the template preference in the open project session", async ({ page, officeApi }) => {
  const session = await officeApi!.request({
    url: "http://127.0.0.1:4096/session?directory=" + encodeURIComponent(directory),
    method: "POST",
    headers: { "content-type": "application/json" },
    body: Buffer.from(JSON.stringify({ title: "办公与开发共用会话" })).toString("base64"),
  })
  expect(session.status).toBe(200)
  const id = JSON.parse(Buffer.from(session.body, "base64").toString()).id
  await capturePrompt(page)
  await page.goto(workspace + "/" + id)
  const template = page.locator(templateAction)
  await expect(template).toHaveCount(0)
  await expect(page.getByRole("combobox", { name: /切换工作模式|Switch work mode/ })).toHaveCount(0)
  const sidebar = page.getByRole("navigation", { name: "项目和任务" })
  const project = sidebar.getByRole("button", { name: "fixtures", exact: true }).first()
  await expect(project).toBeVisible()
  await expect(sidebar.getByText("办公与开发共用会话", { exact: true }).first()).toBeVisible()
  await page.locator(addAction).click()
  await template.click()
  await page.getByRole("dialog").last().getByText("Swiss Grid 瑞士网格", { exact: true }).click()
  await page.locator(addAction).click()
  await expect(template).toContainText("Swiss Grid 瑞士网格")
  await page.keyboard.press("Escape")
  const text = "把以上材料整理成可编辑的演示文稿"
  await page.locator(input).fill(text)
  const submitted = page.waitForRequest(
    (request) => request.method() === "POST" && request.url().includes("/prompt_async"),
  )
  await page.locator('[data-action="prompt-submit"]').click()
  const request = await submitted
  expect(new URL(request.url()).pathname).toBe("/session/" + id + "/prompt_async")
  expect(request.postDataJSON()).toMatchObject({
    agent: "creova",
    parts: expect.arrayContaining([
      expect.objectContaining({ type: "text", text }),
      expect.objectContaining({
        type: "text",
        synthetic: true,
        text: expect.stringContaining("Swiss Grid 瑞士网格"),
        metadata: { pptxTemplate: "pptx-swiss-grid" },
      }),
    ]),
  })
  await expect(project).toBeVisible()
  await expect(page).toHaveURL(new RegExp("/session/" + id + "$"))
})

for (const existing of [true, false]) {
  test("Creova shares the " + (existing ? "current session" : "project draft") + " with the operations view", async ({ page, officeApi }) => {
    test.skip(!process.env.NOVAWAY_OPERATIONS_ARCHIVE)
    const request = async (path: string, method: string, data: object) => {
      const result = await officeApi!.request({
        url: "http://127.0.0.1:4096/" + path + "?directory=" + encodeURIComponent(directory),
        method,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify(data)).toString("base64"),
      })
      const body = Buffer.from(result.body, "base64").toString()
      expect(result.status, body).toBe(200)
      return JSON.parse(body)
    }
    await request("plugin/operations-suite", "PATCH", { enabled: true, scope: "global" })
    const id = existing ? (await request("session", "POST", { title: "运营和办公复用项目会话" })).id : undefined
    const original = workspace + (id ? "/" + id : "")
    await capturePrompt(page)
    const created: string[] = []
    page.on("request", (req) => {
      if (req.method() === "POST" && new URL(req.url()).pathname === "/session") created.push(req.url())
    })
    await page.goto(original)
    const text = "基于本项目销售汇报起草公众号文案，不要发布"
    await page.locator(input).fill(text)
    const entry = page.getByRole("button", { name: "运营工作台", exact: true })
    await entry.click()
    const view = page.locator('[data-component="plugin-surface-view"]')
    const pane = view.locator('[data-component="pulse-chat"]')
    await expect(view.locator('[data-slot="pulse-publish-entry"]')).toBeVisible()
    await expect(pane.locator(input)).toHaveText(text)
    if (id) await expect(pane).toHaveAttribute("data-session-id", id)
    const toggle = view.getByRole("button", { name: "显示/隐藏对话" })
    await toggle.click()
    await expect(pane).toHaveCount(0)
    await toggle.click()
    await expect(pane.locator(input)).toHaveText(text)
    await pane.locator(input).fill(text + "。只写草稿。")
    await view.getByRole("button", { name: "返回", exact: true }).click()
    await expect(page).toHaveURL(new RegExp(original + "$"))
    await expect(page.locator(input)).toHaveText(text + "。只写草稿。")
    expect(created).toHaveLength(0)
    await entry.click()
    await expect(pane.locator(input)).toHaveText(text + "。只写草稿。")
    const submitted = page.waitForRequest((req) => req.method() === "POST" && req.url().includes("/prompt_async"))
    await pane.locator('[data-action="prompt-submit"]').click()
    const sent = await submitted
    const target = new URL(sent.url()).pathname.split("/")[2]
    expect(sent.postDataJSON().agent).toBe("creova")
    if (id) expect(target).toBe(id)
    expect(created).toHaveLength(id ? 0 : 1)
    await expect(pane).toHaveAttribute("data-session-id", target)
    await view.getByRole("button", { name: "返回", exact: true }).click()
    await expect(page).toHaveURL(new RegExp(workspace + "/" + target + "$"))
    await request("plugin/operations-suite", "PATCH", { enabled: false, scope: "global" })
    await expect(entry).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(workspace + "/" + target + "$"))
  })
}

test("Creova keeps its composer and opens the slash menu after command requests return 499", async ({ page }) => {
  let commandRequests = 0
  let recovered = false
  await page.route(/\/command(\?|$)/, (route) => {
    commandRequests++
    if (recovered) {
      return route.fulfill({
        json: [{ name: "restored", source: "command", template: "Recovered command", hints: [] }],
      })
    }
    return route.fulfill({ status: 499, body: "" })
  })
  const commandFailure = page.waitForEvent("console", {
    predicate: (message) => message.text().includes("Failed to load workspace slash commands"),
  })
  await capturePrompt(page)
  await page.goto(workspace)
  const editor = page.locator(input)
  await expect(editor).toBeVisible()
  await expect(page.locator('[data-component="active-workbench"]').filter({ visible: true })).toHaveText("Creova")
  await expect(page.getByRole("combobox", { name: /切换工作模式|Switch work mode/ })).toHaveCount(0)
  await expect(page.locator('[data-action="prompt-office-plugins"]')).toHaveCount(0)
  await expect(page.locator(templateAction)).toHaveCount(0)
  await editor.click()
  await editor.pressSequentially("/")
  const menu = page.locator('[data-component="slash-menu"]')
  await expect(menu.locator('[data-slash-id="prompt.goal"]')).toBeVisible()
  await commandFailure
  expect(commandRequests).toBeGreaterThanOrEqual(2)
  await expect(page.getByText(/无法重新加载 fixtures/)).toHaveCount(0)
  await editor.press("Escape")
  await expect(menu).toHaveCount(0)
  recovered = true
  const before = commandRequests
  await editor.fill("")
  await editor.pressSequentially("/rest")
  await menu.locator('[data-slash-id="custom.restored"]').click()
  await expect(editor).toHaveText("/restored")
  await expect(menu).toHaveCount(0)
  await editor.fill("")
  await editor.pressSequentially("/")
  await expect(menu.locator('[data-slash-id="custom.restored"]')).toBeVisible()
  expect(commandRequests).toBe(before + 1)
})

test("a slow workspace command list keeps the active slash selection and loads only once", async ({ page }) => {
  const release = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  let requests = 0
  await page.route(/\/command(\?|$)/, async (route) => {
    requests++
    started.resolve()
    await release.promise
    await route.fulfill({ json: [{ name: "inspect", source: "command", template: "Inspect", hints: [] }] })
  })
  await capturePrompt(page)
  await page.goto(workspace)
  const editor = page.locator(input)
  const menu = page.locator('[data-component="slash-menu"]')
  const goal = menu.locator('[data-slash-id="prompt.goal"]')
  try {
    await editor.click()
    await editor.pressSequentially("/")
    await started.promise
    await goal.hover()
    await expect(goal).toHaveClass(/bg-hover/)
  } finally {
    await page.mouse.move(0, 0)
    release.resolve()
  }
  await expect(menu.locator('[data-slash-id="custom.inspect"]')).toBeVisible()
  await expect(goal).toHaveClass(/bg-hover/)
  await editor.press("Enter")
  await expect(page.locator('[data-action="prompt-goal-config"]')).toBeVisible()
  expect(requests).toBe(1)
})

test("a late command response cannot replace the refreshed plugin commands", async ({ page, officeApi }) => {
  const release = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  let requests = 0
  await page.route(/\/command(\?|$)/, async (route) => {
    const first = ++requests === 1
    if (first) {
      started.resolve()
      await release.promise
    }
    const name = first ? "obsolete" : "updated"
    await route.fulfill({
      headers: { "x-test-command": name },
      json: [{ name, source: "command", template: name, hints: [] }],
    })
  })
  await capturePrompt(page)
  await page.goto(workspace)
  const editor = page.locator(input)
  const menu = page.locator('[data-component="slash-menu"]')
  const updated = menu.locator('[data-slash-id="custom.updated"]')
  try {
    await editor.click()
    await editor.pressSequentially("/")
    await started.promise
    await expect(menu.locator('[data-slash-id="prompt.goal"]')).toBeVisible()
    const result = await officeApi!.request({
      url: "http://127.0.0.1:4096/plugin/office-suite?directory=" + encodeURIComponent(resolve(process.cwd(), "e2e")),
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: Buffer.from(JSON.stringify({ enabled: false, scope: "global" })).toString("base64"),
    })
    expect(result.status).toBe(200)
    await expect(updated).toBeVisible()
    const late = page.waitForResponse((response) => response.headers()["x-test-command"] === "obsolete")
    release.resolve()
    await (await late).finished()
  } finally {
    release.resolve()
  }
  await editor.press("Escape")
  await editor.fill("")
  await editor.pressSequentially("/")
  await expect(updated).toBeVisible()
  await expect(menu.locator('[data-slash-id="custom.obsolete"]')).toHaveCount(0)
})

test("the project draft offers Office starters and lets the user preview a template", async ({ page }) => {
  await page.goto(workspace)
  await page.getByRole("button", { name: "演示模板", exact: true }).click()
  const strip = page.locator('[data-component="office-ppt-template-strip"]')
  await expect(strip.locator("img").first()).toBeVisible()
  await strip.getByRole("button", { name: "Swiss Grid 瑞士网格", exact: true }).click()
  const chip = page.locator('[data-component="prompt-office-ppt-template-chip"]')
  await expect(chip).toContainText("Swiss Grid 瑞士网格")
  await chip.click()
  const picker = page.getByRole("dialog").last()
  const card = picker
    .getByText("Swiss Grid 瑞士网格", { exact: true })
    .locator("xpath=ancestor::div[contains(@class,'group')]")
    .first()
  await card.hover()
  await card.getByRole("button", { name: "看版式" }).click()
  await expect(page.getByRole("dialog").last()).toContainText("Swiss Grid 瑞士网格 预览")
  await expect(page.getByRole("dialog").last().getByRole("img")).toHaveCount(6)
})

test("an Office link's template takes precedence over saved project preferences", async ({ page }) => {
  const template = page.locator(templateAction)
  for (const selection of ["pptx-swiss-grid", "auto", "pptx-swiss-grid"]) {
    await page.goto(workspace + "?office=ppt&pptTemplate=" + selection)
    await page.locator(addAction).click()
    await expect(template).toBeVisible()
    if (selection === "auto") await expect(template).not.toContainText("Swiss Grid 瑞士网格")
    else await expect(template).toContainText("Swiss Grid 瑞士网格")
  }
})

test("marketplace toggle in another project updates the current Creova composer", async ({ page, officeApi }) => {
  await page.goto(workspace)
  const template = page.locator(templateAction)
  await page.locator(addAction).click()
  await expect(template).toBeVisible()
  const other = resolve(process.cwd(), "e2e")
  for (const enabled of [false, true]) {
    const result = await officeApi!.request({
      url: "http://127.0.0.1:4096/plugin/office-suite?directory=" + encodeURIComponent(other),
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: Buffer.from(JSON.stringify({ enabled, scope: "global" })).toString("base64"),
    })
    expect(result.status, Buffer.from(result.body, "base64").toString()).toBe(200)
    if (enabled) await expect(template).toBeVisible()
    else await expect(template).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(workspace + "$"))
  }
})

test("the final marketplace choice wins while an earlier project refresh is pending", async ({ page, officeApi }) => {
  await page.goto(workspace)
  const template = page.locator(templateAction)
  await page.locator(input).fill("保留本项目里的草稿")
  await page.locator(addAction).click()
  await expect(template).toBeVisible()
  const other = resolve(process.cwd(), "e2e")
  const toggle = async (enabled: boolean) => {
    const result = await officeApi!.request({
      url: "http://127.0.0.1:4096/plugin/office-suite?directory=" + encodeURIComponent(other),
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: Buffer.from(JSON.stringify({ enabled, scope: "global" })).toString("base64"),
    })
    expect(result.status).toBe(200)
  }
  const paused = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await page.route(
    "**/extension/reload*",
    async (route) => {
      paused.resolve()
      await release.promise
      await route.fallback()
    },
    { times: 1 },
  )
  await toggle(false)
  await paused.promise
  try {
    await toggle(true)
    await toggle(false)
  } finally {
    release.resolve()
  }
  await expect(template).toHaveCount(0)
  await toggle(true)
  await expect(template).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.locator(input)).toContainText("保留本项目里的草稿")
  await expect(page).toHaveURL(new RegExp(workspace + "$"))
})
