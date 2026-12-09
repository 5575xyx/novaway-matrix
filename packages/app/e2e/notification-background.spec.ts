import { expect, test } from "@playwright/test"
import { resolve } from "node:path"

test.use({ video: "off", trace: "off" })
test.describe.configure({ timeout: 120_000 })

function workspaceRootSlug() {
  return Buffer.from(resolve(process.cwd(), "..", ".."), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}

const states = ["done", "partial", "failed", "awaiting_approval", "needs_review", "blocked"] as const

function runView(id: string, state: string, directory: string) {
  const now = Date.now()
  return {
    id,
    sessionID: `session-${id}`,
    directory,
    mode: "auto",
    goal: `后台任务 ${state}`,
    state,
    phase: null,
    planVersion: 0,
    roundMain: 0,
    attempts: { business: 0, formatRetry: 0 },
    createdAt: now - 10_000,
    updatedAt: now,
    readOnly: true,
    mergeState: "unmerged",
  }
}

test("后台任务状态变化在离开任务页面后持久化通知并按状态去重", async ({ page }) => {
  const directory = resolve(process.cwd(), "..", "..")
  let listCalls = 0
  let terminal = false
  await page.route("**/*", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === "/run" && request.method() === "GET") {
      listCalls += 1
      const runs = states.map((item) =>
        runView(`run-notification-${item}`, terminal ? item : "running", directory),
      )
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(runs) })
    }
    return route.continue()
  })

  await page.addInitScript(() => localStorage.clear())
  await page.goto(`/${workspaceRootSlug()}/session`, { waitUntil: "domcontentloaded", timeout: 60_000 })

  await expect.poll(() => listCalls, { timeout: 30_000 }).toBeGreaterThan(0)
  // Leave the session before the background state changes; keep the layout-level provider alive.
  await page.evaluate(() => {
    history.pushState({}, "", "/")
    window.dispatchEvent(new PopStateEvent("popstate"))
  })
  const previousCalls = listCalls
  terminal = true
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await expect.poll(() => listCalls, { timeout: 30_000 }).toBeGreaterThan(previousCalls)
  await expect
    .poll(
      async () => {
        const values = await page.evaluate(() => Object.values(localStorage))
        return values.some((value) => value.includes("run-notification-done"))
      },
      { timeout: 30_000, intervals: [250, 500, 1_000] },
    )
    .toBe(true)

  const persisted = await page.evaluate(() => Object.values(localStorage).join("\n"))
  for (const state of states) expect(persisted).toContain(`run-notification-${state}`)

  // Reconcile the exact same terminal states again; each run must remain represented once.
  const firstTerminalPoll = listCalls
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await expect.poll(() => listCalls, { timeout: 30_000 }).toBeGreaterThan(firstTerminalPoll)
  const notificationStore = await page.evaluate(
    () => Object.values(localStorage).find((value) => value.includes("run-notification-done")) ?? "",
  )
  const parsedStore = JSON.parse(notificationStore) as { list?: Array<{ runID?: string }> }
  for (const state of states) {
    const matches = parsedStore.list?.filter((item) => item.runID === `run-notification-${state}`) ?? []
    expect(matches.length).toBe(1)
  }
})
