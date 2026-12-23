import { expect, test } from "./office-test"

test.use({ channel: "chrome", video: "off" })

test("设置页可以打开 Provider 配置界面", async ({ page }) => {
  const openProviderDialog = async () => {
    await page.goto("/")
    await page.setViewportSize({ width: 1440, height: 900 })
    await page
      .getByRole("button", { name: /^(Open settings|Settings|设置)$/ })
      .first()
      .click()
    await page.getByRole("tab", { name: "Providers" }).click()
    await expect(page.getByText("Connected providers", { exact: true })).toBeVisible()
    const addProvider = page.getByRole("button", { name: "Add Provider" }).first()
    await expect(addProvider).toBeVisible()
    await addProvider.click()
    const dialog = page.getByRole("dialog").last()
    await expect(dialog).toBeVisible()
    return dialog
  }

  const lightDialog = await openProviderDialog()
  const readDialogPaint = (dialog: ReturnType<typeof page.getByRole>) =>
    dialog.evaluate((element) => {
      const style = getComputedStyle(element)
      return { background: style.backgroundColor, foreground: style.color, border: style.borderColor }
    })
  const light = await readDialogPaint(lightDialog)
  expect(light.background).not.toBe("rgba(0, 0, 0, 0)")

  await page.evaluate(() => localStorage.setItem("novaway-color-scheme", "dark"))
  await page.reload()
  await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "dark")
  const darkDialog = await openProviderDialog()
  const dark = await readDialogPaint(darkDialog)
  expect(dark.background).not.toBe(light.background)
  expect(dark.foreground).not.toBe(light.foreground)
  expect(dark.border).not.toBe(light.border)

  // provider tag "custom"：settings.providers.tag.custom（en "Custom"）
  await darkDialog.getByRole("button", { name: /Custom/ }).click()
  // 自定义供应商对话框：provider.custom.field.provider.customOption（en "Custom Provider"）
  await expect(page.getByRole("dialog").last()).toContainText("Custom Provider")
})

test("项目选择弹窗支持浅色和深色主题", async ({ page }) => {
  const openProjectDialog = async () => {
    await page.goto("/")
    await page
      .getByRole("button", { name: /Open project|打开项目/ })
      .last()
      .click()
    const dialog = page.getByRole("dialog").last()
    await expect(dialog).toBeVisible()
    return dialog
  }
  const readDialogPaint = (dialog: ReturnType<typeof page.getByRole>) =>
    dialog.evaluate((element) => {
      const style = getComputedStyle(element)
      return { background: style.backgroundColor, foreground: style.color, border: style.borderColor }
    })

  const lightDialog = await openProjectDialog()
  const light = await readDialogPaint(lightDialog)
  expect(light.background).not.toBe("rgba(0, 0, 0, 0)")

  await page.evaluate(() => localStorage.setItem("novaway-color-scheme", "dark"))
  await page.reload()
  await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "dark")
  const darkDialog = await openProjectDialog()
  const dark = await readDialogPaint(darkDialog)
  expect(dark.background).not.toBe(light.background)
  expect(dark.foreground).not.toBe(light.foreground)
  expect(dark.border).not.toBe(light.border)
})
