import { _electron } from "@playwright/test"
import { mkdtemp, mkdir, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test, expect } from "./office-test"

const require = createRequire(import.meta.url)

test("Creova keeps legacy projects and conversations across marketplace changes in Electron", async ({
  officeApi,
}, info) => {
  test.skip(!info.config.metadata.paneElectron || !officeApi?.origin || !process.env.NOVAWAY_OFFICE_ARCHIVE)
  const prefix = resolve(tmpdir(), "novaway-creova-electron-")
  const root = resolve(await mkdtemp(prefix))
  if (!root.startsWith(prefix)) throw new Error("Unexpected profile path")
  const active = join(root, "creova-project")
  const other = join(root, "other-project")
  const request = async (directory: string, path: string, method: string, body: object) => {
    const result = await officeApi!.request({
      url: officeApi!.origin + path + "?directory=" + encodeURIComponent(directory),
      method,
      headers: { "content-type": "application/json" },
      body: Buffer.from(JSON.stringify(body)).toString("base64"),
    })
    const data = Buffer.from(result.body, "base64").toString()
    expect(result.status, data).toBe(200)
    return JSON.parse(data)
  }
  const toggle = (enabled: boolean) => request(other, "/plugin/office-suite", "PATCH", { enabled, scope: "global" })
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  try {
    await Promise.all([mkdir(active), mkdir(other)])
    const first = await request(active, "/session", "POST", { title: "Meeting notes" })
    const second = await request(other, "/session", "POST", { title: "Code review" })
    await toggle(true)
    app = await _electron.launch({
      executablePath: require("../../desktop/node_modules/electron"),
      args: [resolve("e2e/fixtures/pane-electron/main.cjs")],
      env: {
        ...process.env,
        PANE_ELECTRON_PROFILE: join(root, "profile"),
        PANE_ELECTRON_RENDERER: resolve(
          process.env.PLAYWRIGHT_DESKTOP_RENDERER ?? "../desktop/.artifacts/pane-electron-renderer",
        ),
        PANE_ELECTRON_STARTUP: JSON.stringify({
          server: officeApi!.origin,
          links: ["NovaWay://open-project?directory=" + encodeURIComponent(active)],
          storage: {
            "novaway.global.dat:server": {
              projects: { local: [active, other].map((worktree) => ({ worktree, expanded: true })) },
            },
            "novaway.global.dat:layout": {
              mode: { current: "zen", hasSelected: true, projects: { [active]: "zen", [other]: "forge" } },
            },
            "novaway.global.dat:layout.page": {
              lastProjectSession: { [active]: { directory: active, id: first.id, at: Date.now() } },
            },
          },
        }),
      },
    })
    const page = await app.firstWindow()
    const sidebar = page.locator('[data-component="sidebar-nav-desktop"]')
    const template = page.locator('[data-action="prompt-office-ppt-template"]')
    const projects = sidebar.locator('[data-component="sidebar-project-group"]')
    const current = projects.getByText(first.title, { exact: true })
    const sibling = projects.getByText(second.title, { exact: true })
    const row = (id: string) => projects.locator('[data-session-id="' + id + '"]')
    await expect(current).toBeVisible({ timeout: 20_000 })
    await expect(sibling).toBeVisible({ timeout: 15_000 })
    const recent = sidebar.locator('[data-component="sidebar-recent-tasks"]')
    await expect(recent.getByText(first.title, { exact: true })).toBeVisible()
    await expect(recent.getByText(second.title, { exact: true })).toBeVisible()
    await current.click()
    await expect(row(first.id)).toHaveAttribute("aria-current", "true")
    const label = sidebar.locator('[data-component="active-workbench"]')
    await expect(label).toHaveText("Creova")
    await expect(label.locator("svg, img")).toHaveCount(0)
    const uiSize = await label.evaluate((el) => parseFloat(getComputedStyle(el).getPropertyValue("--ui-font-size")))
    await expect(label).toHaveCSS("font-size", `${uiSize + 4}px`)
    await expect(sidebar.getByRole("combobox", { name: /切换工作模式|Switch work mode/ })).toHaveCount(0)
    const editor = page.locator('[data-component="prompt-input"]').first()
    await expect(page.locator('[data-action="prompt-office-plugins"]')).toHaveCount(0)
    await expect(template).toHaveCount(0)
    await editor.click()
    await editor.pressSequentially("/")
    const slashMenu = page.locator('[data-component="slash-menu"]')
    await expect(slashMenu.locator('[data-slash-id="prompt.goal"]')).toBeVisible()
    await expect(slashMenu.locator('[data-slash-id="custom.review"]')).toBeVisible()
    await page.screenshot({ path: info.outputPath("creova-slash.png"), animations: "disabled" })
    await editor.press("Escape")
    await expect(slashMenu).toHaveCount(0)
    await editor.fill("Draft for Creova")
    await page.locator('[data-action="prompt-add"]').click()
    await expect(template).toBeVisible({ timeout: 15_000 })
    for (const enabled of [false, true]) {
      await toggle(enabled)
      await expect(template).toHaveCount(enabled ? 1 : 0, { timeout: 15_000 })
      await expect(current).toBeVisible()
      await expect(sibling).toBeVisible()
      await expect(editor).toHaveText("Draft for Creova")
      await expect(row(first.id)).toHaveAttribute("aria-current", "true")
    }
    await page.keyboard.press("Escape")
    await sibling.click()
    await expect(row(second.id)).toHaveAttribute("aria-current", "true")
    await expect(recent.locator('[data-component="task-row"]').first()).toHaveAttribute("data-session-id", second.id)
    await recent.getByText(first.title, { exact: true }).click()
    await expect(row(first.id)).toHaveAttribute("aria-current", "true")
    await expect(recent.locator('[data-component="task-row"]').first()).toHaveAttribute("data-session-id", first.id)
    await expect(editor).toHaveText("Draft for Creova")
    if (process.env.NOVAWAY_OPERATIONS_ARCHIVE) {
      const operations = (enabled: boolean) => request(other, "/plugin/operations-suite", "PATCH", { enabled, scope: "global" })
      await operations(true)
      const launch = page.getByRole("button", { name: "运营工作台", exact: true })
      await launch.click()
      const view = page.locator('[data-component="plugin-surface-view"]')
      await expect(view.locator('[data-component="pulse-chat"]')).toHaveAttribute("data-session-id", first.id)
      await expect(view.locator('[data-component="prompt-input"]')).toHaveText("Draft for Creova")
      await expect(sibling).toBeVisible()
      await view.getByRole("button", { name: /^(返回|Back)$/ }).click()
      await expect(row(first.id)).toHaveAttribute("aria-current", "true")
      await operations(false)
      await expect(launch).toHaveCount(0)
      await expect(editor).toHaveText("Draft for Creova")
    }
    await page.screenshot({ path: info.outputPath("creova-projects.png"), animations: "disabled" })
    const header = sidebar.locator('[data-component="sidebar-top-band"]')
    for (const scheme of ["light", "dark"]) {
      await page.evaluate((newValue) => {
        window.dispatchEvent(new StorageEvent("storage", { key: "novaway-color-scheme", newValue }))
      }, scheme)
      await expect(page.locator("html")).toHaveAttribute("data-color-scheme", scheme)
      await expect(label).toHaveCSS("background-image", "none")
      await expect(label).not.toHaveCSS("color", "rgba(0, 0, 0, 0)")
      await header.screenshot({ path: info.outputPath(`creova-${scheme}.png`), animations: "disabled" })
    }
    await page.emulateMedia({ forcedColors: "active" })
    await expect(label).toHaveCSS("background-image", "none")
    await expect(label).not.toHaveCSS("color", "rgba(0, 0, 0, 0)")
  } finally {
    await app?.close()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
})
