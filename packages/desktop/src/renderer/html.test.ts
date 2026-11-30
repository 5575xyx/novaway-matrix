import { describe, expect, test } from "bun:test"
import { join, dirname, resolve } from "node:path"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"

const dir = dirname(fileURLToPath(import.meta.url))
const root = resolve(dir, "../..")

const html = async (name: string) => Bun.file(join(dir, name)).text()

/**
 * Packaged Electron windows load renderer HTML via the privileged `oc://`
 * protocol. Root-relative asset paths like `src="/foo.js"` would resolve from
 * the protocol origin root instead of relative to the current HTML entrypoint.
 *
 * All local resource references must use relative paths (`./`).
 */
describe("electron renderer html", () => {
  for (const name of ["index.html", "loading.html"]) {
    describe(name, () => {
      test("script src attributes use relative paths", async () => {
        const content = await html(name)
        const srcs = [...content.matchAll(/\bsrc=["']([^"']+)["']/g)].map((m) => m[1])
        for (const src of srcs) {
          expect(src).not.toMatch(/^\/[^/]/)
        }
      })

      test("link href attributes use relative paths", async () => {
        const content = await html(name)
        const hrefs = [...content.matchAll(/<link[^>]+href=["']([^"']+)["']/g)].map((m) => m[1])
        for (const href of hrefs) {
          expect(href).not.toMatch(/^\/[^/]/)
        }
      })

      test("no web manifest link (not applicable in Electron)", async () => {
        const content = await html(name)
        expect(content).not.toContain('rel="manifest"')
      })
    })
  }
})

describe("main window startup", () => {
  test("shows a real determinate workspace-history progress bar when totals are known", async () => {
    const content = await html("index.html")
    const startup = await Bun.file(join(dir, "startup.ts")).text()
    expect(content).toContain('id="startup-track" role="progressbar"')
    expect(content).toContain('id="startup-fill"')
    expect(content).toContain('id="startup-percent">0%</span>')
    expect(content).toContain("transition: width 180ms ease-out")
    expect(startup).toContain('document.addEventListener("novaway-startup-progress"')
    expect(startup).toContain('document.addEventListener("novaway-desktop-init"')
    expect(startup).toContain("step.progress ?? 0")
    expect(startup).toContain("progress.completed / progress.total")
    expect(startup).toContain("setProgress(5 + phaseProgress * 10)")
    expect(startup).toContain("setProgress(15 + historyProgress * 85)")
    expect(startup).toContain("Math.max(overallProgress")
    expect(startup).toContain("percentLabel.textContent = `${overallProgress}%`")
  })

  test("ships a static animated splash outside the application mount", async () => {
    const content = await html("index.html")
    expect(content).toMatch(/<div id="root"[^>]*><\/div>\s*<div id="startup-splash"[^>]*role="status"/)
    expect(content).toMatch(/@keyframes startup-spin/)
    expect(content).toContain("prefers-reduced-motion: reduce")
    expect(content).toContain('src="./startup.ts" type="module"')
    expect(content).not.toContain('src="./index.tsx"')
  })
})

/**
 * Vite resolves `publicDir` relative to `root`, not the config file.
 * This test reads the actual values from electron.vite.config.ts to catch
 * regressions where the publicDir path no longer resolves correctly
 * after the renderer root is accounted for.
 */
describe("electron vite publicDir", () => {
  test("configured publicDir resolves to a directory with novaway-theme-preload.js", async () => {
    const config = await Bun.file(join(root, "electron.vite.config.ts")).text()
    const pub = config.match(/publicDir:\s*["']([^"']+)["']/)
    const rendererRoot = config.match(/root:\s*["']([^"']+)["']/)
    expect(pub).not.toBeNull()
    expect(rendererRoot).not.toBeNull()
    const resolved = resolve(root, rendererRoot![1], pub![1])
    expect(existsSync(resolved)).toBe(true)
    expect(existsSync(join(resolved, "novaway-theme-preload.js"))).toBe(true)
  })
})
