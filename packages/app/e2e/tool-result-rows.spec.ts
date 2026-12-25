import { expect, test, type Locator } from "@playwright/test"

const statusIcon = '[data-slot="tool-status-icon"]'
const trigger = '[data-slot="collapsible-trigger"]'
const actionTitle =
  '[data-slot="message-part-title-text"], [data-slot="basic-tool-tool-title"], [data-slot="context-tool-group-label"]'

const states = {
  success: { tone: "done", href: /-lu-check$/ },
  critical: { tone: "error", href: /-lu-x$/ },
  interactive: { tone: "active", href: /-lu-loader$/ },
  mixed: { tone: "mixed", href: /-lu-circle$/, color: "warning" },
}

async function expectStatus(row: Locator, tone: keyof typeof states) {
  const icon = row.locator(statusIcon)
  const state = states[tone]
  const layer = icon.locator(`[data-slot="tool-status-${state.tone}-layer"]`)
  const themedColor = await row.evaluate((element, color) => {
    const sample = document.createElement("span")
    sample.style.color = `var(--icon-${color}-base)`
    element.append(sample)
    const resolvedColor = getComputedStyle(sample).color
    sample.remove()
    return resolvedColor
  }, state.color ?? tone)
  await expect(icon).toBeVisible()
  await expect(icon).toHaveAttribute("data-tone", state.tone)
  await expect(layer.locator("use")).toHaveAttribute("href", state.href)
  await expect(layer.locator("use")).toHaveCSS("color", themedColor)
  await expect(layer).toHaveCSS("opacity", "1")
  for (const other of Object.values(states)) {
    if (other === state) continue
    await expect(icon.locator(`[data-slot="tool-status-${other.tone}-layer"]`)).toHaveCSS("opacity", "0")
  }
  const spinner = icon.locator('[data-slot="tool-status-active-layer"] svg')
  await expect(spinner).toHaveCSS("animation-name", "tool-status-spin")
  await expect(spinner).toHaveCSS("animation-play-state", tone === "interactive" ? "running" : "paused")
  await expect(row.locator('[data-component="breathing-indicator"]')).toBeHidden()
  await expect(row.locator('[data-slot="tool-badge-icon"]').first()).toBeHidden()
}

async function readActionStyle(row: Locator) {
  return row
    .locator(actionTitle)
    .first()
    .evaluate((element) => {
      const style = getComputedStyle(element)
      return {
        color: style.color,
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        fontStyle: style.fontStyle,
        fontWeight: style.fontWeight,
        letterSpacing: style.letterSpacing,
        lineHeight: style.lineHeight,
        opacity: style.opacity,
      }
    })
}

for (const scheme of ["light", "dark"] as const) {
  test(`tool result rows share neutral typography and colored status icons in ${scheme}`, async ({ page }) => {
    await page.goto("/e2e/fixtures/tool-result-rows.html")
    await page.getByRole("button", { name: new RegExp(`^${scheme}$`, "i") }).click()
    await expect(page.locator("html")).toHaveAttribute("data-color-scheme", scheme)
    const baseline = await readActionStyle(page.getByTestId("edit"))
    const foreground = await page.getByTestId("edit").evaluate((element) => {
      const sample = document.createElement("span")
      sample.style.color = "var(--foreground)"
      element.append(sample)
      const color = getComputedStyle(sample).color
      sample.remove()
      return color
    })
    expect(baseline.color).toBe(foreground)
    expect(baseline.opacity).toBe("0.72")

    for (const [id, tone] of [
      ["edit", "success"],
      ["bash", "success"],
      ["write", "critical"],
      ["apply_patch", "critical"],
      ["history", "success"],
      ["write-history", "success"],
      ["generic", "success"],
      ["fixture_running", "interactive"],
      ["pending", "interactive"],
      ["context", "success"],
    ] as const) {
      const row = page.getByTestId(id)
      await expectStatus(row, tone)
      expect(await readActionStyle(row)).toEqual(baseline)
      await row.locator(trigger).hover()
      await expectStatus(row, tone)
      expect(await readActionStyle(row)).toEqual(baseline)
    }
  })
}

test("file results keep the name beside the action and show the diff only after expansion", async ({ page }) => {
  await page.goto("/e2e/fixtures/tool-result-rows.html")
  for (const [id, name] of [
    ["edit", "renamed.ts"],
    ["write", "blocked.ts"],
    ["apply_patch", "main.ts"],
    ["history", "history.ts"],
    ["write-history", "new.ts"],
  ]) {
    const summary = page.getByTestId(id).locator(trigger)
    await expect(summary.getByText(name, { exact: true })).toBeVisible()
    await expect(summary).toHaveAttribute("aria-expanded", "false")
  }
  const edit = page.getByTestId("edit")
  const diff = edit.locator('[data-component="file"][data-mode="diff"]')
  await expect(diff).toBeHidden()
  await edit.locator(trigger).click()
  const deletion = diff.locator('[data-line][data-line-type="change-deletion"]')
  const addition = diff.locator('[data-line][data-line-type="change-addition"]')
  // 首次展开时，Vite 还要为差异视图加载 Shiki Worker 和 WASM。
  await expect(deletion).toBeVisible({ timeout: 60_000 })
  await expect(deletion).toContainText("before")
  await expect(addition).toBeVisible()
  await expect(addition).toContainText("after")

  const write = page.getByTestId("write-history")
  await write.locator(trigger).click()
  await expect(write.locator('[data-line][data-line-type="change-addition"]')).toContainText("new file content")
})

test("file result rows keep the action before the filename and preserve diff colors", async ({ page }) => {
  await page.goto("/e2e/fixtures/tool-result-rows.html")
  for (const [id, name] of [
    ["edit", "renamed.ts"],
    ["write", "blocked.ts"],
    ["history", "history.ts"],
    ["write-history", "new.ts"],
  ]) {
    const row = page.getByTestId(id)
    const actionBox = await row.locator(actionTitle).first().boundingBox()
    const fileBox = await row
      .locator('[data-slot="message-part-title-filename"]')
      .filter({ hasText: name })
      .boundingBox()
    expect(actionBox).not.toBeNull()
    expect(fileBox).not.toBeNull()
    expect(actionBox!.x).toBeLessThan(fileBox!.x)
  }

  const colors = await page.getByTestId("edit").evaluate((element) => {
    const sample = document.createElement("span")
    element.append(sample)
    const token = (name: string) => {
      sample.style.color = `var(${name})`
      return getComputedStyle(sample).color
    }
    const result = {
      added: token("--diff-added"),
      removed: token("--diff-removed"),
      actualAdded: getComputedStyle(element.querySelector('[data-slot="diff-changes-additions"]')!).color,
      actualRemoved: getComputedStyle(element.querySelector('[data-slot="diff-changes-deletions"]')!).color,
    }
    sample.remove()
    return result
  })
  expect(colors.actualAdded).toBe(colors.added)
  expect(colors.actualRemoved).toBe(colors.removed)
})

for (const [button, tone] of [["Succeed", "success"], ["Fail", "critical"]] as const) {
  test(`命令行由执行中原位过渡到 ${tone}`, async ({ page }) => {
    await page.goto("/e2e/fixtures/tool-result-rows.html")
    const live = page.getByTestId("live")
    await expectStatus(live, "interactive")
    const start = await live.locator(actionTitle).boundingBox()
    // Sample the actual CSS transitions synchronously, independent of the host frame rate.
    const midpoint = await page.getByRole("button", { name: button, exact: true }).evaluate((node, result) => {
      const icon = document.querySelector('[data-testid="live"] [data-slot="tool-status-icon"]')!
      const loader = icon.querySelector('[data-slot="tool-status-active-layer"]')!
      const target = icon.querySelector(`[data-slot="tool-status-${result}-layer"]`)!
      node.click()
      const transitions = icon.getAnimations({ subtree: true }).filter((item) => item instanceof CSSTransition)
      for (const item of transitions) item.currentTime = Number(item.effect!.getTiming().duration) / 2
      return [loader, target].map((element) => Number(getComputedStyle(element).opacity))
    }, states[tone].tone)
    for (const opacity of midpoint) {
      expect(opacity).toBeGreaterThan(0)
      expect(opacity).toBeLessThan(1)
    }
    await expectStatus(live, tone)
    expect((await live.locator(actionTitle).boundingBox())!.x).toBeCloseTo(start!.x, 0)
  })
}

test("上下文组保留正在运行的状态，结束后汇总明细中的失败", async ({ page }) => {
  await page.goto("/e2e/fixtures/tool-result-rows.html")
  const group = page.getByTestId("live-group")
  const summary = group.locator(trigger)
  await summary.click()
  const items = group.locator('[data-slot="context-tool-group-item"]')
  await page.getByRole("button", { name: "Fail search" }).click()
  await expectStatus(items.last(), "critical")
  await expectStatus(summary, "interactive")
  await page.getByRole("button", { name: "Finish group" }).click()
  await expectStatus(items.first(), "success")
  await expectStatus(summary, "mixed")
})

test("工具失败时的状态图层切换与减少动态效果", async ({ page }) => {
  await page.goto("/e2e/fixtures/tool-result-rows.html")
  const live = page.getByTestId("live")
  await expectStatus(live, "interactive")
  await page.getByRole("button", { name: "Fail", exact: true }).click()
  await expectStatus(live, "critical")
  await page.emulateMedia({ reducedMotion: "reduce" })
  const running = page.getByTestId("live-group").locator(statusIcon).first()
  await expect(running).toHaveAttribute("data-tone", "active")
  await expect(running).toHaveCSS("transition-property", "none")
  await expect(running).toHaveCSS("filter", "none")
  await expect(running.locator('[data-slot="tool-status-active-layer"] svg')).toHaveCSS("animation-name", "none")
  await page.getByRole("button", { name: "Finish group" }).click()
  await expect(running.locator('[data-slot="tool-status-done-layer"]')).toHaveCSS("opacity", "1")
  const reduced = await live.locator(statusIcon).evaluate((element) => {
    const style = getComputedStyle(element)
    const layer = getComputedStyle(element.querySelector('[data-slot="tool-status-error-layer"]')!)
    const svg = getComputedStyle(element.querySelector('[data-slot="tool-status-active-layer"] [data-slot="icon-svg"]')!)
    return {
      filter: style.filter,
      transition: layer.transitionDuration,
      animation: svg.animationName,
    }
  })
  expect(reduced.filter).toBe("none")
  expect(reduced.transition.split(",").every((value) => parseFloat(value) <= 0.01)).toBe(true)
  expect(reduced.animation).toBe("none")
})
