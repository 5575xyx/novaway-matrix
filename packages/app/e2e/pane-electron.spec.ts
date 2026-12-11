import { _electron, expect, test } from "@playwright/test"
import { mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const require = createRequire(import.meta.url)

test("Electron guest and native window controls survive nested tool splits", async ({}, info) => {
  test.skip(info.config.metadata.paneElectron !== true, "Run with playwright.pane-electron.config.ts")
  test.skip(process.platform !== "win32", "Exercises the Windows frameless window controls")
  const profile = await mkdtemp(join(tmpdir(), "novaway-pane-electron-"))
  const app = await _electron.launch({
    executablePath: require("../../desktop/node_modules/electron"),
    args: [resolve("e2e/fixtures/pane-electron/main.cjs")],
    env: {
      ...process.env,
      PANE_ELECTRON_PROFILE: profile,
      PANE_ELECTRON_RENDERER: resolve("../desktop/.artifacts/pane-electron-renderer"),
    },
  })
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1600, height: 950 })
    const titlebar = page.locator('[data-component="workspace-titlebar"]')
    await expect.poll(async () => {
      if (await titlebar.count()) return true
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].webContents.send("deep-link", [
          "NovaWay://new-session?directory=%2Fpane-electron-workspace",
        ])
      })
      return false
    }, { timeout: 5_000 }).toBe(true)
    const frame = page.locator('[data-component="side-pane-frame"]')
    await expect(frame).toHaveAttribute("data-open", /true|false/)
    const controls = titlebar.locator('[data-component="window-controls"]')
    await expect(controls).toBeVisible()
    const topBefore = await controls.boundingBox()
    if ((await frame.getAttribute("data-open")) === "false")
      await page.locator('[data-action="toggle-right-panel"]').click()
    await frame.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
    await page
      .locator('[data-component="side-pane-titlebar"]')
      .getByRole("button", { name: /Add panel tab|新增面板标签/ })
      .click()
    await page.getByRole("menuitem", { name: /^(Browser|浏览器)$/ }).click()
    const address = frame.getByRole("textbox", { name: /Enter a URL|输入地址/i })
    await address.fill("https://pane-fixture.invalid/")
    await address.press("Enter")
    const guest = frame.locator("webview")
    const readGuest = () => guest.evaluate(async (element) => {
      const view = element as HTMLElement & {
        getWebContentsId(): number
        executeJavaScript<T>(script: string): Promise<T>
      }
      return {
        id: view.getWebContentsId(),
        state: await view.executeJavaScript(`({ value: document.querySelector("input")?.value,
          hash: location.hash, history: history.length, state: history.state })`),
      }
    })
    await expect.poll(() => readGuest().then((result) => result.state).catch(() => undefined)).toMatchObject({ value: "" })
    await guest.evaluate(async (element) => {
      const view = element as HTMLElement & { executeJavaScript(script: string): Promise<void> }
      await view.executeJavaScript(`document.querySelector("input").value = "unsaved guest form";
        history.pushState({ proof: true }, "", "#retained");`)
    })
    const original = await readGuest()
    expect(original.state).toMatchObject({ value: "unsaved guest form", hash: "#retained", state: { proof: true } })

    const browser = page.locator('[data-tool-tab="browser"]').getByRole("button", { name: /^(Browser|浏览器)$/ })
    await expect(titlebar.locator('[data-tool-tab="browser"]')).toBeVisible()
    const tabBox = (await browser.boundingBox())!
    expect(Math.abs(tabBox.y + tabBox.height / 2 - (topBefore!.y + topBefore!.height / 2))).toBeLessThan(1)
    await browser.click({ button: "right" })
    await page.getByRole("menuitem", { name: /Open Below|在下方打开/ }).click()
    await expect(frame.locator('[data-pane-tab="browser"]')).toHaveAttribute("data-pane-slot", "secondary")
    expect(await readGuest()).toEqual(original)

    await expect(page.locator('[data-component="window-controls"]')).toHaveCount(1)
    expect(await controls.boundingBox()).toEqual(topBefore)
    await controls.getByRole("button", { name: /^(Maximize|最大化)$/ }).click()
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized())).toBe(true)
    await controls.getByRole("button", { name: /^(Restore|(?:向下)?还原)$/ }).click()
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized())).toBe(false)

    const primary = page.locator('[data-tool-group="primary"]')
    await primary.getByRole("button", { name: /Add panel tab|新增面板标签/ }).click()
    await page.getByRole("menuitem", { name: /^(Review|审查|审阅|变更)$/ }).click()
    const review = primary.locator('[data-tool-tab="review"]')
    await review.getByRole("button").first().click({ button: "right" })
    await page.getByRole("menuitem", { name: /Open Below|在下方打开/ }).click()
    const dividers = frame.locator('[data-component="side-pane-split-divider"]')
    await expect(dividers).toHaveCount(2)
    expect(await readGuest()).toEqual(original)
    const outerRatio = await dividers.first().getAttribute("aria-valuenow")
    const inner = dividers.nth(1)
    const innerRatio = await inner.getAttribute("aria-valuenow")
    const handle = (await inner.boundingBox())!
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 1)
    await page.mouse.down()
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 1)
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(Math.abs((await inner.boundingBox())!.y - handle.y)).toBeLessThan(0.5)
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 41, { steps: 10 })
    await page.mouse.up()
    await expect(inner).not.toHaveAttribute("aria-valuenow", innerRatio!)
    await expect(dividers.first()).toHaveAttribute("aria-valuenow", outerRatio!)
    expect(await readGuest()).toEqual(original)
    const secondary = frame.locator('[data-tool-group="secondary"]')
    await secondary.getByRole("button", { name: /Add panel tab|新增面板标签/ }).click()
    await page.getByRole("menuitem", { name: /^(Terminal|终端)$/ }).click()
    const terminal = page.locator('[data-tool-tab="terminal"]')
    await terminal.getByRole("button").first().click({ button: "right" })
    await page.getByRole("menuitem", { name: /Open Below|在下方打开/ }).click()
    await expect(dividers).toHaveCount(3)
    await expect(frame.locator('[data-tool-group="fourth"]')).toBeVisible()
    expect(await readGuest()).toEqual(original)

    const from = (await browser.boundingBox())!
    const to = (await primary.boundingBox())!
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 16 })
    await page.mouse.up()
    await expect(frame.locator('[data-pane-tab="browser"]')).toHaveAttribute("data-pane-slot", "primary")
    await expect(dividers).toHaveCount(2)
    expect(await readGuest()).toEqual(original)
    await terminal.getByRole("button", { name: /Close tab|关闭标签/ }).click()
    await expect(dividers).toHaveCount(1)
    expect(await readGuest()).toEqual(original)
    await page.locator('[data-tool-tab="review"]').getByRole("button", { name: /Close tab|关闭标签/ }).click()
    await expect(dividers).toHaveCount(0)
    expect(await readGuest()).toEqual(original)
    await expect(controls).toHaveCount(1)
    expect(await controls.boundingBox()).toEqual(topBefore)
    await controls.getByRole("button", { name: /^(Minimize|最小化)$/ }).click()
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMinimized())).toBe(true)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore())
    const closed = page.waitForEvent("close")
    await controls.getByRole("button", { name: /^(Close|关闭)$/ }).click()
    await closed
  } catch (error) {
    const page = await app.firstWindow()
    if (!page.isClosed()) {
      const detail = await page.evaluate(() => document.querySelector("textarea[readonly]")?.value)
      if (detail) await info.attach("renderer-error", { body: detail, contentType: "text/plain" })
    }
    throw error
  } finally {
    await app.close()
    if (profile.startsWith(join(tmpdir(), "novaway-pane-electron-")))
      await rm(profile, { recursive: true, force: true })
  }
})
