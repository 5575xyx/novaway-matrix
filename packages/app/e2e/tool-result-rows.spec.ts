import { expect, test, type Locator } from "@playwright/test"

const statusIcon = '[data-slot="tool-status-icon"] use'
const trigger = '[data-slot="collapsible-trigger"]'
const actionTitle =
  '[data-slot="message-part-title-text"], [data-slot="basic-tool-tool-title"], [data-slot="context-tool-group-label"]'

async function expectStatus(row: Locator, tone: "success" | "critical" | "interactive", expected?: RegExp) {
  const icon = row.locator(statusIcon)
  const href = expected ?? (tone === "success" ? /-lu-check$/ : tone === "critical" ? /-lu-x$/ : /-lu-loader$/)
  const themedColor = await row.evaluate((element, tone) => {
    const sample = document.createElement("span")
    sample.style.color = `var(--icon-${tone}-base)`
    element.append(sample)
    const color = getComputedStyle(sample).color
    sample.remove()
    return color
  }, tone)
  await expect(icon).toHaveAttribute("href", href)
  await expect(icon).toHaveCSS("color", themedColor)
  await expect(row.locator('[data-slot="tool-status-icon"]').first()).toBeVisible()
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

    for (const [id, tone, icon] of [
      ["edit", "success"],
      // bash 行用终端字形代替对勾，语义颜色（成功绿）仍然保留。
      ["bash", "success", /-terminal$/],
      ["write", "critical"],
      ["apply_patch", "critical"],
      ["history", "success"],
      ["write-history", "success"],
      ["generic", "success"],
      ["fixture_running", "interactive"],
      ["context", "success"],
    ] as const) {
      const row = page.getByTestId(id)
      await expectStatus(row, tone, icon)
      expect(await readActionStyle(row)).toEqual(baseline)
      await row.locator(trigger).hover()
      await expectStatus(row, tone, icon)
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
  await expect(deletion).toBeVisible()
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
