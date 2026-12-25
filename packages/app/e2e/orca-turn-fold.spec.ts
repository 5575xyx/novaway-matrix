import { expect, test } from "@playwright/test"

test.describe("Orca 风格聊天运行组", () => {
  test.beforeEach(async ({ page }) => {
    page.on("pageerror", (error) => console.error("orca-turn-fold pageerror:", error.message))
    page.on("console", (message) => {
      if (message.type() === "error") console.error("orca-turn-fold console:", message.text())
    })
    await page.goto("/e2e/fixtures/orca-turn-fold.html")
  })

  test("完成、中断、继续和错误详情保持统一的运行组结构", async ({ page }) => {
    const groups = page.locator('[data-component="turn-fold"]')
    await expect(groups).toHaveCount(8)
    await expect(page.locator('[data-testid="completed"] [data-component="turn-fold-trigger"]')).toContainText(
      "已运行 2 条命令 和 已编辑 1 个文件",
    )
    await expect(page.locator('[data-testid="interrupted"] [data-component="turn-fold-trigger"]')).toContainText(
      "已运行 1 条命令",
    )
    await expect(page.locator('[data-testid="continued"] [data-component="turn-fold-trigger"]')).toContainText(
      "已运行 1 条命令 和 已编辑 1 个文件",
    )
    await expect(page.locator('[data-component="turn-divider"]')).toHaveText("已中断")
    await expect(page.locator('[data-component="error-detail"]')).toBeVisible()
  })

  for (const [action, tone] of [
    ["finish-fold", "done"],
    ["fail-fold", "error"],
  ] as const) {
    test(`过程组在${tone}状态仍使用统一的中性图标`, async ({ page }) => {
      const trigger = page.locator('[data-testid="active"] [data-component="turn-fold-trigger"]')
      const icon = trigger.locator('[data-slot="turn-fold-icon"]')
      await expect(trigger).toHaveAttribute("data-working", "true")
      await expect(icon.locator("use")).toHaveAttribute("href", /-process-group$/)
      await expect(icon).toHaveCSS("color", /.+/)
      const box = await icon.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.width).toBeCloseTo(16, 0)
      expect(box!.height).toBeCloseTo(16, 0)
      expect(box!.x).toBeGreaterThanOrEqual(20)
      const triggerBox = await trigger.boundingBox()
      expect(box!.x - triggerBox!.x).toBeLessThan(12)

      await page.getByTestId(action).click()
      await expect(icon).toBeVisible()
      await expect(icon.locator("use")).toHaveAttribute("href", /-process-group$/)
      if (tone === "error") await expect(trigger).toHaveAttribute("data-failed", "true")
    })
  }

  test("无论组内结果如何，过程组都用统一图标和弱化失败数字", async ({ page }) => {
    for (const id of ["mixed", "all-failed", "all-succeeded", "active-with-failure"]) {
      const trigger = page.locator(`[data-testid="${id}"] [data-component="turn-fold-trigger"]`)
      const icon = trigger.locator('[data-slot="turn-fold-icon"]')
      await expect(icon.locator("use")).toHaveAttribute("href", /-process-group$/)
      const failure = trigger.locator('[data-slot="fold-failure"]')
      if (await failure.count()) {
        await expect(failure).toHaveCSS("color", await trigger.evaluate((element) => getComputedStyle(element).color))
        await expect(failure).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
        await expect(failure).toHaveCSS("border-width", "0px")
      }
    }
  })

  test("折叠默认收起，展开后显示紧凑明细和左侧引导线", async ({ page }) => {
    const group = page.locator('[data-testid="completed"]')
    const trigger = group.locator('[data-component="turn-fold-trigger"]')
    const detail = group.locator('[data-component="turn-fold-detail"]')
    await expect(trigger).toHaveAttribute("aria-expanded", "false")
    await expect(detail).toHaveAttribute("aria-hidden", "true")
    await expect(group.locator(".turn-fold-fixture-row")).toHaveCount(2)

    const triggerStyle = await trigger.evaluate((element) => {
      const style = getComputedStyle(element)
      return { border: style.borderWidth, background: style.backgroundColor }
    })
    expect(triggerStyle.border).toBe("0px")
    expect(triggerStyle.background).toBe("rgba(0, 0, 0, 0)")

    await trigger.click()
    await expect(trigger).toHaveAttribute("aria-expanded", "true")
    await expect(detail).toHaveAttribute("aria-hidden", "false")
    await expect(group.locator(".turn-fold-fixture-row")).toHaveCount(2)
    const rail = group.locator('[data-component="turn-fold-rows"]')
    const railImage = await rail.evaluate((element) => getComputedStyle(element).backgroundImage)
    expect(railImage).toContain("linear-gradient")
  })

  test("窄屏不产生横向溢出，运行组明细仍可展开", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const group = page.locator('[data-testid="continued"]')
    await group.locator('[data-component="turn-fold-trigger"]').click()
    await expect(group.locator(".turn-fold-fixture-row")).toHaveCount(2)
    expect(
      await page.locator("body").evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(1)
  })
})
