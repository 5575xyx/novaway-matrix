import { _electron, test, expect } from "@playwright/test"
import { createRequire } from "node:module"
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"

const require = createRequire(import.meta.url)

test("desktop sidecar runs shell commands and keeps workspace files open", async () => {
  test.skip(test.info().config.metadata.paneElectron !== true, "Run with playwright.pane-electron.config.ts")
  test.setTimeout(120_000)
  const packaged = process.env.NOVAWAY_TEST_PACKAGED_EXE
  const directory = await mkdtemp(resolve(tmpdir(), "novaway-desktop-files-"))
  const files = ["one.txt", "two.txt", "three.txt"]
  await Promise.all([...files, "four.txt"].map((name) => writeFile(resolve(directory, name), "Contents of " + name)))
  const app = await _electron.launch({
    executablePath: packaged ?? require("../../desktop/node_modules/electron"),
    args: packaged ? [] : [resolve("../desktop")],
    env: { ...process.env, NOVAWAY_TEST_ONBOARDING: "1", NOVAWAY_TEST_HOME: directory },
    timeout: 45000,
  })
  try {
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, directory)
    await expect
      .poll(() => app.windows().map((w) => w.url()), { timeout: 45000 })
      .toContainEqual(expect.stringMatching(/index.html/))
    const page = app.windows().find((w) => w.url().includes("index.html"))!
    const errors: string[] = []
    page.on("pageerror", (err) => errors.push(err.message))
    await page.setViewportSize({ width: 1600, height: 960 })
    // A CPU trace can itself pause the renderer for hundreds of milliseconds.
    // Keep normal timing runs independent of diagnostic recording.
    const cdp = process.env.NOVAWAY_NATIVE_TRACE === "1" ? await page.context().newCDPSession(page) : undefined
    const events: unknown[] = []
    cdp?.on("Tracing.dataCollected", (event) => events.push(...event.value))
    await cdp?.send("Tracing.start", {
      categories: "devtools.timeline,blink.user_timing,v8,disabled-by-default-v8.cpu_profiler,toplevel",
    })
    await page.waitForLoadState("domcontentloaded")
    const frames = await page.evaluateHandle(() => {
      const gaps = { startup: [] as number[], opening: [] as number[], cached: [] as number[] }
      let phase: keyof typeof gaps = "startup"
      const slow: PerformanceEntry[] = []
      const observer = new PerformanceObserver((list) => slow.push(...list.getEntries()))
      observer.observe({ type: "long-animation-frame", buffered: true })
      const start = performance.now()
      const marks: Record<string, number> = { probeStart: start }
      const stalls: number[][] = []
      let last = start
      let hidden = 0
      let frame = 0
      const tick = () => {
        const now = performance.now()
        if (now - last > 50) stalls.push([Math.round(last - start), Math.round(now - last)])
        gaps[phase].push(now - last)
        last = now
        if (phase !== "startup") {
          const pane = document.querySelector("#side-pane")
          // Avoid forcing layout from the frame sampler. Panel visibility is
          // asserted through its open state here and through Playwright's
          // visibility checks during the file-open flow below.
          if (pane?.getAttribute("data-open") !== "true") hidden++
        }
        frame = requestAnimationFrame(tick)
      }
      frame = requestAnimationFrame(tick)
      const stats = (times: number[]) => {
        const sorted = times.toSorted((a, b) => a - b)
        return {
          frames: times.length,
          p95: sorted[Math.ceil(times.length * 0.95) - 1],
          max: sorted.at(-1),
          over50: times.filter((ms) => ms > 50).length,
        }
      }
      return {
        mark(name: string) {
          marks[name] = performance.now() - start
          performance.mark("files-" + name)
        },
        enter(next: keyof typeof gaps) {
          phase = next
          this.mark(phase)
        },
        stop() {
          cancelAnimationFrame(frame)
          slow.push(...observer.takeRecords())
          observer.disconnect()
          return {
            slow: slow.map((entry) => entry.toJSON()),
            stalls,
            start,
            marks,
            hidden,
            startup: stats(gaps.startup),
            opening: stats(gaps.opening),
            cached: stats(gaps.cached),
          }
        },
      }
    })
    await page.locator('[data-component="prompt-input"]').first().waitFor({ timeout: 30000 })
    await frames.evaluate((probe) => probe.mark("project-open-click"))
    await page
      .getByText(/^(打开项目|Open project)$/i)
      .first()
      .click()
    await frames.evaluate((probe) => probe.mark("project-dialog-returned"))
    const panel = page.locator("#side-pane")
    await frames.evaluate((probe) => probe.mark("workspace-tree-click"))
    await panel.locator('[data-component="side-pane-launcher-workspace-tree"]').click({ timeout: 15000 })
    await expect(panel.getByRole("treeitem", { name: files[0], exact: true })).toBeVisible()
    await frames.evaluate((probe) => probe.mark("workspace-tree-ready"))
    await frames.evaluate((probe) => probe.enter("opening"))
    const editor = panel.locator(".cm-content:visible").first()
    const openFile = async (name: string) => {
      await panel.getByRole("treeitem", { name, exact: true }).click({ timeout: 10000 })
      await expect(editor).toHaveText("Contents of " + name)
    }
    await openFile(files[0])
    const first = await editor.elementHandle()
    for (let i = 1; i < 15; i++) {
      if (i === files.length) await frames.evaluate((probe) => probe.enter("cached"))
      await openFile(files[i % files.length])
      if (i % files.length === 0) expect(await editor.evaluate((node, old) => node === old, first)).toBe(true)
    }
    const stats = await frames.evaluate((probe) => probe.stop())
    if (cdp) {
      const done = new Promise((resolve) => cdp.once("Tracing.tracingComplete", resolve))
      await cdp.send("Tracing.end")
      await done
      await cdp.detach()
      await writeFile(test.info().outputPath("native-trace.json"), JSON.stringify(events))
    }
    await test.info().attach("file-switch-frames", { body: JSON.stringify(stats), contentType: "application/json" })
    await writeFile(test.info().outputPath("switches.json"), JSON.stringify(stats))
    console.info("file switches", JSON.stringify({ ...stats, slow: stats.slow.length }))
    expect(stats.hidden).toBe(0)
    expect(stats.cached.frames).toBeGreaterThan(10)
    // The fourth file evicts the least recently visited editor. An edit must
    // survive both detachment and eviction, including the write to disk.
    await editor.click()
    await page.keyboard.press("Control+End")
    await page.keyboard.type(" updated")
    await openFile("four.txt")
    await openFile(files[0])
    expect(await editor.evaluate((node, old) => node === old, first)).toBe(false)
    await openFile(files[1])
    await expect.poll(() => readFile(resolve(directory, files[2]), "utf8")).toBe("Contents of three.txt updated")
    await panel.getByRole("treeitem", { name: files[2], exact: true }).click()
    await expect(editor).toHaveText("Contents of three.txt updated")
    await panel
      .getByRole("button", { name: /Add panel tab|新增面板标签/ })
      .first()
      .click()
    const output: string[] = []
    page.on("websocket", (ws) => {
      if (!new URL(ws.url()).pathname.startsWith("/pty/")) return
      ws.on("framereceived", (frame) => {
        if (typeof frame.payload === "string") output.push(frame.payload)
      })
    })
    await page.getByRole("menuitem", { name: /^(Terminal|终端)$/ }).click()
    await expect.poll(() => output.length, { timeout: 20000 }).toBeGreaterThan(0)
    await panel.locator('[data-component="terminal"]').click()
    await page.keyboard.type("echo NOVAWAY_OK > verified.txt")
    await page.keyboard.press("Enter")
    await expect
      .poll(async () => {
        const bytes = await readFile(resolve(directory, "verified.txt")).catch(() => undefined)
        return bytes?.toString(bytes[0] === 255 && bytes[1] === 254 ? "utf16le" : "utf8").trim()
      })
      .toBe("NOVAWAY_OK")
    expect(errors).toEqual([])
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
})
