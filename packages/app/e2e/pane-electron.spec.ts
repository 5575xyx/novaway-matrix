import JSZip from "jszip"
import { _electron, expect, test } from "@playwright/test"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const require = createRequire(import.meta.url)

test("Electron isolates account cookies and arbitrates claims across windows", async ({}, info) => {
  test.skip(info.config.metadata.paneElectron !== true, "Run with playwright.pane-electron.config.ts")
  const { execFileSync } = await import("node:child_process")
  const profile = await mkdtemp(join(tmpdir(), "novaway-account-electron-"))
  const bundle = join(profile, "webview-cookies.cjs")
  const claims = join(profile, "webview-claims.cjs")
  const renderer = resolve(process.env.PLAYWRIGHT_DESKTOP_RENDERER ?? "../desktop/.artifacts/pane-electron-renderer")
  try {
    execFileSync("bun", [
      "build",
      "../desktop/src/main/platform/webview-cookies.ts",
      "--target=node",
      "--format=cjs",
      "--external=electron",
      "--outfile",
      bundle,
    ])
    execFileSync("bun", ["build", "../desktop/src/main/platform/webview-claims.ts", "--target=node", "--format=cjs", "--outfile", claims])
    const app = await _electron.launch({
      executablePath: require("../../desktop/node_modules/electron"),
      args: [resolve("e2e/fixtures/pane-electron/main.cjs")],
      env: {
        ...process.env,
        PANE_ELECTRON_PROFILE: profile,
        PANE_ELECTRON_RENDERER: renderer,
        PANE_ELECTRON_COOKIE_HANDLER: bundle,
        PANE_ELECTRON_CLAIM_HANDLER: claims,
      },
    })
    try {
      const page = await app.firstWindow()
      const [a, b, preview] = await page.evaluate(() =>
        Promise.all(
          ["novaway-platform:test:a", "novaway-platform:test:b", "persist:novaway-browser"].map((partition) => {
            const guest = document.createElement("webview") as HTMLElement & { getWebContentsId(): number }
            const ready = new Promise<number>((resolve) =>
              guest.addEventListener("dom-ready", () => resolve(guest.getWebContentsId()), { once: true }),
            )
            guest.setAttribute("partition", partition)
            guest.setAttribute("src", "about:blank")
            document.body.append(guest)
            return ready
          }),
        ),
      )
      const seed = (owner: typeof page, id: number, value: string) =>
        owner.evaluate(
          ({ id, value }) =>
            window.api!.platform!.createWebview(id, [
              { domain: "pane-fixture.invalid", hostOnly: true, secure: true, name: "account", value },
            ]),
          { id, value },
        )
      expect(await seed(page, a, "account-a")).toMatchObject({ success: true })
      expect(await seed(page, b, "account-b")).toMatchObject({ success: true })
      expect(await seed(page, preview, "must-not-write")).toMatchObject({ success: false })
      const foreign = app.waitForEvent("window")
      await app.evaluate(
        async ({ BrowserWindow }, preload) => {
          const first = BrowserWindow.getAllWindows()[0]
          const second = new BrowserWindow({ show: false, webPreferences: { preload, contextIsolation: true } })
          await second.loadURL(first.webContents.getURL())
        },
        join(renderer, "preload.cjs"),
      )
      const other = await foreign
      expect(await seed(other, a, "must-not-overwrite")).toMatchObject({ success: false })
      const contents = await app.evaluate(
        ({ webContents }, ids) =>
          Promise.all(
            ids.map(async (id) =>
              (await webContents.fromId(id)!.session.cookies.get({ name: "account" })).map((cookie) => cookie.value),
            ),
          ),
        [a, b, preview],
      )
      expect(contents).toEqual([["account-a"], ["account-b"], []])
      const claim = (caller: typeof page) => caller.evaluate(() =>
        window.api!.platform!.claimWebviewRequest!("wv_00000000000000000000000001", 30_000),
      )
      const results = await Promise.all([claim(page), claim(other)])
      expect(results.filter(Boolean)).toHaveLength(1)
      const winner = results[0] ? page : other
      const remaining = results[0] ? other : page
      await app.browserWindow(winner).then((window) => window.evaluate((handle) => handle.close()))
      expect(await claim(remaining)).toBe(false)
    } finally {
      await app.close()
    }
  } finally {
    await rm(profile, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 })
  }
})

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
      PANE_ELECTRON_RENDERER: resolve(process.env.PLAYWRIGHT_DESKTOP_RENDERER ?? "../desktop/.artifacts/pane-electron-renderer"),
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
    // Interrupt the real SSE transport and observe the workspace provider's recovery read.
    const webviewLists = () => page.evaluate(async () => Number(await (await fetch("/__fixture/webview-lists")).json()))
    await expect.poll(webviewLists).toBeGreaterThan(0)
    const beforeDisconnect = await webviewLists()
    await page.evaluate(() => fetch("/__fixture/disconnect", { method: "POST" }).then((response) => response.status))
    await expect.poll(webviewLists, { timeout: 12_000 }).toBeGreaterThan(beforeDisconnect)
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
    // Clearing the address must release the guest, not just hide a live WebContents.
    await address.fill("")
    await address.press("Enter")
    await expect(guest).toHaveCount(0)
    await expect.poll(() => app.evaluate(({ webContents }, id) => !webContents.fromId(id), original.id)).toBe(true)
    await address.fill("https://pane-fixture.invalid/")
    await address.press("Enter")
    await expect.poll(() => readGuest().then((result) => result.state).catch(() => undefined)).toMatchObject({ value: "" })
    expect((await readGuest()).id).not.toBe(original.id)
    await expect(frame.locator('[data-slot="preview-loading"]')).toHaveCount(0)
    const { execFileSync } = await import("node:child_process")
    const bundle = execFileSync("bun", ["build", "src/pages/pulse/guest-navigation.ts", "--target=browser"])
    const destination = await guest.evaluate(async (element, source) => {
      const module: typeof import("../src/pages/pulse/guest-navigation") = await import(source)
      const navigation = module.createGuestNavigation(element as unknown as Parameters<typeof module.createGuestNavigation>[0])
      try {
        return await navigation.navigate("https://pane-fixture.invalid/next", 5_000)
      } finally {
        navigation.dispose()
      }
    }, `data:text/javascript;base64,${bundle.toString("base64")}`)
    expect(destination.url).toBe("https://pane-fixture.invalid/next")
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


test("desktop renderer loads the bundled spreadsheet worker and returns an intact workbook", async ({}, info) => {
  test.skip(info.config.metadata.paneElectron !== true, "Run with playwright.pane-electron.config.ts")
  const renderer = resolve(process.env.PLAYWRIGHT_DESKTOP_RENDERER ?? "../desktop/.artifacts/pane-electron-renderer")
  const assets = await readdir(join(renderer, "assets"))
  const script = assets.find((file) => file.startsWith("office-sheet.worker-") && file.endsWith(".js"))
  if (!script) throw new Error("Spreadsheet worker missing from desktop build")
  const profile = await mkdtemp(join(tmpdir(), "novaway-sheet-electron-"))
  const app = await _electron.launch({
    executablePath: require("../../desktop/node_modules/electron"),
    args: [resolve("e2e/fixtures/pane-electron/main.cjs")],
    env: { ...process.env, PANE_ELECTRON_PROFILE: profile, PANE_ELECTRON_RENDERER: renderer },
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState("domcontentloaded")
    const content = await page.evaluate(async (file) => {
      const worker = new Worker(`/assets/${file}`, { type: "module" })
      try {
        return await new Promise<string>((resolve, reject) => {
          worker.onerror = (event) => reject(new Error(event.message))
          worker.onmessage = ({ data }) => {
            if (data.kind === "export") return resolve(data.content)
            if (data.kind !== "import" || data.rows?.length !== 10000) return reject(new Error("CSV import failed"))
            worker.postMessage({ kind: "xlsx", rows: data.rows })
          }
          worker.postMessage({ kind: "import", text: "杭州,42\n".repeat(10000) })
        })
      } finally {
        worker.terminate()
      }
    }, script)
    const zip = await JSZip.loadAsync(Buffer.from(content, "base64"))
    const sheet = await zip.file("xl/worksheets/sheet1.xml")?.async("string")
    expect(sheet).toContain("杭州")
    expect(sheet).toContain('r="B10000"')
  } finally {
    await app.close()
    if (profile.startsWith(join(tmpdir(), "novaway-sheet-electron-")))
      await rm(profile, { recursive: true, force: true })
  }
})

test("Electron recovers overflow drafts after reload and clears stale snapshots", async ({}, info) => {
  test.skip(info.config.metadata.paneElectron !== true, "Run with playwright.pane-electron.config.ts")
  const { execFileSync } = await import("node:child_process")
  const bundle = execFileSync("bun", ["build", "src/pages/session/editor-memory.ts", "--target=browser"])
  const moduleUrl = `data:text/javascript;base64,${bundle.toString("base64")}`
  const profile = await mkdtemp(join(tmpdir(), "novaway-recovery-"))
  const app = await _electron.launch({
    executablePath: require("../../desktop/node_modules/electron"),
    args: [resolve("e2e/fixtures/pane-electron/main.cjs")],
    env: {
      ...process.env,
      PANE_ELECTRON_PROFILE: profile,
      PANE_ELECTRON_RENDERER: resolve(process.env.PLAYWRIGHT_DESKTOP_RENDERER ?? "../desktop/.artifacts/pane-electron-renderer"),
    },
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState()
    const restart = await page.evaluate(async (url) => {
      const memory: typeof import("../src/pages/session/editor-memory") = await import(url)
      const scope = memory.createDraftScope("/recovery")
      scope.remember("large", "old")
      memory.flushDrafts()
      scope.remember("large", "字".repeat(1_000_001))
      const original = Storage.prototype.setItem
      Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError") }
      try {
        scope.remember("small", "quota")
        memory.flushDrafts()
      } finally {
        Storage.prototype.setItem = original
      }
      const ready = () => window.dispatchEvent(new Event("novaway:check-office-dirty", { cancelable: true }))
      const pending = ready()
      await Promise.all([scope.recover("large"), scope.recover("small")])
      return [pending, ready()]
    }, moduleUrl)
    expect(restart).toEqual([false, true])
    await page.reload()
    const result = await page.evaluate(async (url) => {
      const memory: typeof import("../src/pages/session/editor-memory") = await import(url)
      const scope = memory.createDraftScope("/recovery")
      const large = scope.persisted("large") ?? await scope.recover("large")
      const small = await scope.recover("small")
      scope.restore("small", small!)
      scope.clear("small", "quota")
      scope.remember("large", "x".repeat(1_000_002))
      memory.flushDrafts()
      scope.remember("large", "latest")
      memory.flushDrafts()
      return [large?.length, small, await scope.recover("small"), await scope.recover("large"), scope.persisted("large")]
    }, moduleUrl)
    expect(result).toEqual([1_000_001, "quota", undefined, undefined, "latest"])

    // Two independent renderer heaps share the same origin and IndexedDB profile.
    const secondWindow = app.waitForEvent("window")
    await app.evaluate(async ({ BrowserWindow }, origin) => {
      const peer = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
      await peer.loadURL(`${origin}/path`)
    }, new URL(page.url()).origin)
    const peer = await secondWindow
    await peer.waitForLoadState()
    const write = async (input: { url: string; label: string }) => {
      const memory: typeof import("../src/pages/session/editor-memory") = await import(input.url)
      const scope = memory.createDraftScope("/shared")
      scope.remember("small", input.label)
      scope.remember("large", input.label.repeat(1_000_001))
      memory.flushDrafts()
      await scope.recover("large")
    }
    await page.evaluate(write, { url: moduleUrl, label: "A" })
    await peer.evaluate(write, { url: moduleUrl, label: "B" })
    const kept = await page.evaluate(async (url) => {
      const memory: typeof import("../src/pages/session/editor-memory") = await import(url)
      const scope = memory.createDraftScope("/shared")
      scope.clear("small", "A")
      scope.clear("large", "A".repeat(1_000_001))
      return [scope.persisted("small"), (await scope.recover("large")) === "B".repeat(1_000_001)]
    }, moduleUrl)
    expect(kept).toEqual(["B", true])
    await peer.close()
  } finally {
    await app.close()
    await rm(profile, { recursive: true, force: true, maxRetries: 5 })
  }
})
