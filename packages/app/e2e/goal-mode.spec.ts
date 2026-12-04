import { expect, test, type Page } from "@playwright/test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync } from "node:fs"
import { join } from "node:path"

// Use Playwright's pinned browser so goal-mode E2E behavior is consistent across developer machines and CI.
test.use({ video: "off" })
test.describe.configure({ timeout: 120_000 })

let directory: string

test.beforeAll(({}, testInfo) => {
  // Keep the fixture inside Playwright output; Windows may retain open server handles.
  mkdirSync(testInfo.project.outputDir, { recursive: true })
  directory = mkdtempSync(join(testInfo.project.outputDir, "goal-mode-workspace-")).replaceAll("\\", "/")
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
  await beforeOpen?.()
  await add.click()
  const goal = page.locator('[data-action="prompt-goal-mode"]')
  await expect(goal).toBeVisible()
  return goal
}

test("目标模式：可以从加号菜单开启并显示配置入口", async ({ page }) => {
  const goal = await openGoalMenu(page)
  await goal.click()

  await expect(page.locator('[data-action="prompt-goal-config"]')).toBeVisible()
  await expect(page.locator('[data-action="prompt-add"]')).toBeVisible()

  await page.getByRole("button", { name: /移除目标模式|Remove goal mode/ }).click()
  await expect(page.locator('[data-action="prompt-goal-config"]')).toBeHidden()
})

test("专家选择器：从加号菜单悬停打开并选择专家", async ({ page }) => {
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
        { id: "employee-research", name: "研究专家", role: "风险研究员", available: true, autoEligible: true },
      ]),
    })
  })

  await registerWorkspace(page)
  await page.goto(`/${workspaceRootSlug()}/session`, { waitUntil: "commit", timeout: 60_000 })
  await expect(page.locator('[data-component="prompt-input"]')).toBeVisible({ timeout: 60_000 })
  const add = page.locator('[data-action="prompt-add"]')
  await expect(add).toBeVisible({ timeout: 30_000 })
  await add.click()
  const expert = page.locator('[data-action="prompt-expert"]')
  await expect(expert).toBeVisible()
  await expert.hover()
  const panel = page.locator('[data-component="hover-card-content"]')
  await expect(panel).toBeVisible()
  await expect(panel.getByRole("button", { name: /研究专家/ })).toBeVisible()
  await expect(panel.getByRole("button", { name: /研究团队/ })).toBeVisible()
  await panel.getByRole("button", { name: /研究专家/ }).click()
  await expect(panel.getByRole("button", { name: /研究专家/ })).toBeVisible()
})

test("专家选择器：没有可用执行者时仍可关闭协作", async ({ page }) => {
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

  await registerWorkspace(page)
  await page.goto(`/${workspaceRootSlug()}/session`, { waitUntil: "commit", timeout: 60_000 })
  await expect(page.locator('[data-component="prompt-input"]')).toBeVisible({ timeout: 60_000 })
  await page.locator('[data-action="prompt-add"]').click()
  await page.locator('[data-action="prompt-expert"]').hover()
  const panel = page.locator('[data-component="hover-card-content"]')
  await expect(panel).toBeVisible()
  const off = panel.locator('[data-action="team-mode-off"]')
  await off.click()
  await expect(off).toHaveAttribute("data-selected", "true")
})
test("执行者选择器：可以显式切回仅主助手并隐藏协作授权", async ({ page }) => {
  await page.route("**/expert-center/teams*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        {
          id: "team-review",
          name: "审查团队",
          capabilities: [],
          scenarios: [],
          memberPreview: [],
          autoEligible: true,
          memberCount: 1,
        },
      ]),
    })
  })
  await page.route("**/expert-center/experts*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        { id: "employee-review", name: "审查专家", role: "review", available: true, autoEligible: true },
      ]),
    })
  })
  await page.route("**/expert-center/teams*", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) })
  })
  await page.route("**/kernel*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ features: [{ id: "team_orchestration", enabled: true }] }),
    })
  })

  await registerWorkspace(page)
  await page.goto(`/${workspaceRootSlug()}/session`, { waitUntil: "commit", timeout: 60_000 })
  await expect(page.locator('[data-component="prompt-input"]')).toBeVisible({ timeout: 60_000 })
  const add = page.locator('[data-action="prompt-add"]')
  await expect(add).toBeVisible({ timeout: 30_000 })
  await add.click()
  const expert = page.locator('[data-action="prompt-expert"]')
  await expect(expert).toBeVisible()
  await expert.hover()

  const panel = page.locator('[data-component="hover-card-content"]')
  await expect(panel).toBeVisible()
  const off = panel.locator('[data-action="team-mode-off"]')
  await expect(off).toBeVisible()
  await off.click()
  await expect(off).toHaveAttribute("data-selected", "true")

  // Explicit off is a real authorization change, not merely a visual label.
  await expect(panel.getByText(/不启用专家协作|without expert collaboration/)).toBeVisible()
})

test("总控关闭时：主助手输入区不显示协作入口", async ({ page }) => {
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

  await registerWorkspace(page)
  await page.goto(`/${workspaceRootSlug()}/session`, { waitUntil: "commit", timeout: 60_000 })
  await expect(page.locator('[data-component="prompt-input"]')).toBeVisible({ timeout: 60_000 })
  await page.locator('[data-action="prompt-add"]').click()
  await expect(page.locator('[data-action="prompt-expert"]')).toHaveCount(0)
})
test("目标模式：长期任务配置可以打开验收标准和工具预算", async ({ page }) => {
  const goal = await openGoalMenu(page)
  await goal.click()

  const config = page.locator('[data-action="prompt-goal-config"]')
  await config.click()
  await expect(page.locator('[data-action="prompt-goal-long-task"]')).toBeVisible()
  await page.locator('[data-action="prompt-goal-long-task"]').click()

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

  const goal = await openGoalMenu(page, sessionID)
  await goal.click()
  await page.locator('[data-action="prompt-goal-config"]').click()
  await page.locator('[data-action="prompt-goal-long-task"]').click()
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

  // The connected model fixture is active before entering a prompt.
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

  expect(payload.title).toBe("实现并验证示例长期目标")
  expect(payload.description).toBe("实现并验证示例长期目标")
  expect(payload.text).toBe("实现并验证示例长期目标")
  expect(payload.successCriteria).toEqual(["测试必须通过", "结果包含可复核证据"])
  expect(payload.budget).toEqual({ toolCalls: 50 })
  expect(payload.executionConfig.mode).toBe("durable")
  expect(payload.idempotencyKey).toBeTruthy()
  expect(request.url()).toContain("/session/")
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
        body: JSON.stringify({ id: "goal-recovery-fixture", status: runStatus }),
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
  await expect(page.locator('[data-component="prompt-goal-running"]')).toContainText(/长期任务|running in background/i)
  const goalBanner = page.locator('[data-component="prompt-goal-running"]')
  await goalBanner.getByRole("button", { name: /暂停目标|Pause goal/ }).click()
  await expect.poll(() => runTransitions).toEqual(["pause"])
  await expect.poll(() => goalTransitions).toEqual(["paused"])
  await goalBanner.getByRole("button", { name: /继续目标|Resume goal/ }).click()
  await expect.poll(() => runTransitions).toEqual(["pause", "resume"])
  await expect.poll(() => goalTransitions).toEqual(["paused", "in_progress"])
  const cancelledGoal = await fetch(`${serverURL}/session/${sessionID}/goals/${goalID}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ status: "cancelled" }),
  })
  expect(cancelledGoal.ok).toBe(true)
  const cancelledState = await fetch(`${serverURL}/session/${sessionID}/goals/${goalID}`, { headers })
  expect(cancelledState.ok).toBe(true)
  expect(Reflect.get(await cancelledState.json(), "status")).toBe("cancelled")
  await expect
    .poll(() => goalReads, { timeout: 30_000 })
    .toEqual(expect.arrayContaining([expect.objectContaining({ status: "cancelled", responseStatus: 200 })]))
  await expect(page.locator(`[data-component="prompt-goal-running"]:has-text("恢复的长期目标")`)).toHaveCount(0, {
    timeout: 30_000,
  })
  await page.reload()
  await expect(page.locator('[data-component="prompt-goal-running"]')).toHaveCount(0)
})
