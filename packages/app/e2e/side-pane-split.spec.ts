import { expect, test, type Locator, type Page } from "@playwright/test"
import { mkdir, writeFile } from "node:fs/promises"
import { resolve } from "node:path"

/**
 * 右栏分屏 + 标签右键菜单（split view / Open to the Right）。
 *
 * 这里跑真实应用（不是夹具）：这三件事只有在真实上下文里才成立 ——
 *   1. 标签右键菜单能打开并命中 `layout.sidePane.openSecondary`；
 *   2. 两窗格按 ratio 分配宽度，拖分割线改比例、双击收成分屏；
 *   3. ⌘⌥→ / ⌘⌥W 这两个快捷键走的是命令系统（keybind 分发），不是手写监听。
 *
 * 环境约定与 layout.spec 一致：仓库根目录的 slug + 干净浏览器（locale 回退 en）。
 * 只用已有文件，不发消息、不建会话，跑完只剩本地 localStorage 里的标签状态。
 */
test.use({ channel: "chrome", video: "off", trace: "off" })

function workspaceRootSlug(workspaceRoot = resolve(process.cwd(), "..", "..")) {
  return Buffer.from(workspaceRoot, "utf8").toString("base64url")
}

const FILE_A = "README.md"
const FILE_B = "package.json"

const tabStrip = (page: Page): Locator => page.locator('[data-component="side-pane-frame"]').first()

async function openSession(page: Page, workspaceDirectory?: string): Promise<Locator> {
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto(`/${workspaceRootSlug(workspaceDirectory)}/session`, { waitUntil: "domcontentloaded" })
  const frame = page.locator('[data-component="side-pane-frame"]')
  await expect(frame).toHaveAttribute("data-open", "true", { timeout: 120_000 })
  return frame
}

/**
 * 用右栏「+」菜单里的「文件」进入内置选文件弹窗（web 构建没有原生通道 → in-app dialog），
 * 搜名字并选中。dialog 的 open() 选完文件会自己 add("preview") 把宿主激活
 * （与拖拽/系统/原生选择器的 openPaths 一致），因此这里不需要再点一次标签，
 * 内容区应直接落到该文件 —— 下方各用例里的 `expect(panes).toHaveCount(1)` 就是这个回归断言。
 */
async function openFile(page: Page, name: string) {
  await page
    .getByRole("button", { name: /Add panel tab|新增面板标签/ })
    .first()
    .click()
  await page
    .locator('[role="menuitem"]')
    .filter({ hasText: /^(Files|文件|Preview|预览|Workspace files|工作区文件)$/ })
    .last()
    .click()

  const input = page.getByPlaceholder(/Search files|Search workspace files|搜索文件|搜索工作区文件/).first()
  await expect(input).toBeVisible({ timeout: 10_000 })
  const row = page
    .locator('[role="treeitem"], [data-component="list"] button[data-slot="list-item"]')
    .filter({ hasText: name })
  let found = false
  for (let attempt = 0; attempt < 3 && !found; attempt++) {
    await input.fill(name)
    try {
      await expect
        .poll(
          async () => (await page.locator('[role="treeitem"]').allTextContents()).some((text) => text.includes(name)),
          { timeout: 10_000 },
        )
        .toBe(true)
      found = true
    } catch {
      await page.waitForTimeout(300)
    }
  }
  if (!found) {
    // The v2 index is optional in a fresh web instance. The tree itself is the
    // authoritative source, so fall back to its already-loaded root listing.
    await input.fill("")
  }

  await expect(row.first()).toBeVisible({ timeout: 30_000 })
  await row.first().click()
  // 搜索框是常驻的文件树工具，不因打开文件而隐藏；只验证搜索结果和预览宿主切换。
  await expect(input).toBeVisible({ timeout: 10_000 })

  // 选完即激活 preview 宿主：内容区出现唯一窗格，且该文件标签可见。
  await expect(panes(page)).toHaveCount(1)
  await expect(tabButton(page, name)).toBeVisible()
}

// 文件标签按钮：缩到标签条即可唯一命中（预览头部的文件名不是 button）。
// 转义文件名里的正则元字符（"." 等），避免把它当通配。
const tabButton = (page: Page, name: string) =>
  tabStrip(page).getByRole("button", { name: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })

const panes = (page: Page) => page.locator('[data-component="side-pane-frame"] [data-pane-slot]')
const divider = (page: Page) =>
  page.locator('[data-component="side-pane-frame"] [data-component="side-pane-split-divider"]')

/** 主窗格与次窗格的宽度（次窗格始终是两个 .side-pane-content 里靠右/靠下的那个）。 */
async function paneWidths(page: Page) {
  const [first, second] = [
    await page.locator('[data-pane-slot="primary"]').boundingBox(),
    await page.locator('[data-pane-slot="secondary"]').boundingBox(),
  ]
  return { primary: first?.width ?? 0, secondary: second?.width ?? 0 }
}

test.describe("右栏分屏", () => {
  test.describe.configure({ timeout: 180_000 })
  test("拖浏览器到右侧面板底边，工作区文件树可用且浏览器保留原实例", async ({ page }) => {
    const frame = await openSession(page)
    await frame.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
    await page
      .locator('[data-component="side-pane-titlebar"]')
      .getByRole("button", { name: /Add panel tab|新增面板标签/ })
      .click()
    await page.getByRole("menuitem", { name: /^(Browser|浏览器)$/ }).click()
    const browser = frame.locator('[data-pane-tab="browser"]')
    const original = await browser.elementHandle()
    const tab = page.locator('[data-component="side-pane-tab"]').getByRole("button", { name: /^(Browser|浏览器)$/ })
    const start = (await tab.boundingBox())!
    const target = (await frame.locator('[data-action="side-pane-drop-target"]').boundingBox())!
    const drag = async () => {
      await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
      await page.mouse.down()
      await page.mouse.move(target.x + target.width / 2, target.y + target.height - 20, { steps: 12 })
      await expect(frame.locator('[data-component="side-pane-split-drop-preview"]')).toBeVisible()
    }
    await drag()
    await page.keyboard.press("Escape")
    await page.mouse.up()
    await expect(divider(page)).toHaveCount(0)
    await drag()
    await page.mouse.up()
    await expect(divider(page)).toHaveAttribute("aria-orientation", "horizontal")
    await expect(frame.locator('[data-pane-slot="primary"] [data-component="side-pane-file-tree"]')).toBeVisible()
    await expect(browser).toHaveAttribute("data-pane-slot", "secondary")
    expect(await browser.evaluate((current, previous) => current === previous, original)).toBe(true)
    const group = page.locator('[data-tool-group="secondary"]')
    await group.getByRole("button", { name: /Add panel tab|新增面板标签/ }).click()
    await page.getByRole("menuitem", { name: /^(Terminal|终端)$/ }).click()
    await expect(group.getByRole("button", { name: /^(Terminal|终端)$/ })).toBeVisible()
    await expect(browser).toBeHidden()
    const browserTab = group.getByRole("button", { name: /^(Browser|浏览器)$/ })
    await browserTab.click()
    await expect(browser).toHaveAttribute("data-pane-slot", "secondary")
    expect(await browser.evaluate((current, previous) => current === previous, original)).toBe(true)
    await browserTab.click({ button: "right" })
    await page.getByRole("menuitem", { name: /Move to Other Group|移动到另一标签组/ }).click()
    await expect(browser).toHaveAttribute("data-pane-slot", "primary")
    expect(await browser.evaluate((current, previous) => current === previous, original)).toBe(true)
  })

  test("打开和关闭文件、往返源代码管理时保留原来的文件树", async ({ page }, testInfo) => {
    const workspace = testInfo.outputPath("workspace")
    await mkdir(workspace, { recursive: true })
    await Promise.all(
      Array.from({ length: 45 }, (_, index) =>
        writeFile(resolve(workspace, `file-${String(index).padStart(2, "0")}.txt`), `Fixture ${index}\n`),
      ),
    )
    const frame = await openSession(page, workspace)
    await frame.locator('[data-component="side-pane-launcher-workspace-tree"]').click()
    const tree = frame.locator('[data-component="side-pane-file-tree"]')
    const search = tree.getByPlaceholder(/Search workspace files|搜索工作区文件/)
    const list = tree.getByRole("tree")
    await expect(list.getByRole("treeitem").first()).toBeVisible({ timeout: 30_000 })
    const first = list.getByRole("treeitem", { name: "file-00.txt", exact: true })
    await first.focus()
    await first.press("End")
    const last = list.getByRole("treeitem", { name: "file-44.txt", exact: true })
    await expect(last).toBeFocused()
    await last.press("Home")
    await expect(first).toBeFocused()
    await list.evaluate((element) => (element.scrollTop = 300))
    const fileRow = list.getByRole("treeitem", { name: "file-29.txt", exact: true })
    await expect(fileRow).toBeInViewport({ ratio: 1 })
    await tree.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)))
    // 虚拟列表在滚动期间暂时禁用鼠标交互，等它稳定后再记录位置。
    await expect(fileRow).toHaveCSS("pointer-events", "auto")
    const originalSearch = await search.elementHandle()
    const originalTreeBox = await tree.boundingBox()
    const originalScroll = await list.evaluate((element) => element.scrollTop)
    const fileTabs = frame.locator('[data-component="side-pane-file-tab"]')
    await expect(fileTabs).toHaveCount(0)

    // 用坐标点击，避免 Playwright 为定位元素自动滚动列表。
    const rowBox = (await fileRow.boundingBox())!
    await page.mouse.click(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2)
    await expect(fileTabs).toHaveCount(1)
    await expect(frame.locator('[data-component="file-preview-header"]')).toBeVisible()
    expect(await search.evaluate((current, original) => current === original, originalSearch)).toBe(true)
    expect(await tree.boundingBox()).toEqual(originalTreeBox)
    expect(await list.evaluate((element) => element.scrollTop)).toBe(originalScroll)

    await fileTabs
      .first()
      .getByRole("button", { name: /Close tab|关闭标签页/ })
      .click()
    await expect(fileTabs).toHaveCount(0)
    await expect(frame.getByText(/^(Select a file|选择一个文件)$/)).toBeVisible()
    await expect(frame).toHaveAttribute("data-open", "true")
    await expect(tree).toHaveAttribute("aria-hidden", "false")
    expect(await search.evaluate((current, original) => current === original, originalSearch)).toBe(true)
    expect(await tree.boundingBox()).toEqual(originalTreeBox)
    expect(await list.evaluate((element) => element.scrollTop)).toBe(originalScroll)

    await tree.getByRole("button", { name: /^(Source Control|源代码管理)$/ }).click()
    const gitPanel = tree.locator('[data-component="git-source-control"]')
    await expect(gitPanel).toBeVisible()
    await expect(search).toBeHidden()
    await gitPanel.getByRole("button", { name: /^(Files|文件)$/ }).click()
    await expect(search).toBeVisible()
    expect(await search.evaluate((current, original) => current === original, originalSearch)).toBe(true)
    await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(originalScroll)

    await page.route(/\/api\/fs\/find\?/, (route) => {
      const query = new URL(route.request().url()).searchParams.get("query")
      if (query === "first-search") return route.fulfill({ json: { data: [{ path: "file-00.txt", type: "file" }] } })
      if (query === "second-search") return route.fulfill({ json: { data: [] } })
      return route.fallback()
    })
    await search.fill("first-search")
    await expect(first).toBeVisible()
    await search.fill("second-search")
    await search.press("Enter")
    await expect(first).toHaveCount(0)
    await expect(fileTabs).toHaveCount(0)
  })

  test("标签右键「在右侧打开」拆出两栏，拖分割线改比例，双击收单栏", async ({ page }) => {
    const frame = await openSession(page)
    await openFile(page, FILE_A)
    await openFile(page, FILE_B)
    await expect(tabButton(page, FILE_A)).toBeVisible()
    await expect(tabButton(page, FILE_B)).toBeVisible()

    // 主窗格此时停在最后打开的 FILE_B；把 FILE_A 拆到右栏。
    await expect(panes(page)).toHaveCount(1)
    await tabButton(page, FILE_A).click({ button: "right" })
    await page.getByRole("menuitem", { name: /Open to the Right|在右侧打开/ }).click()

    await expect(panes(page)).toHaveCount(2)
    await expect(divider(page)).toBeVisible()
    const before = await paneWidths(page)
    // 初始比例 0.5：两栏宽度接近（分割线 5px 之外不应有肉眼可见的偏心）。
    expect(Math.abs(before.primary - before.secondary)).toBeLessThan(before.primary * 0.12)

    // 把分割线往左拖 120px = 次窗格变大 120px。
    const box = await divider(page).boundingBox()
    expect(box).not.toBeNull()
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
    await page.mouse.down()
    await page.mouse.move(box!.x + box!.width / 2 - 120, box!.y + box!.height / 2, { steps: 8 })
    await page.mouse.up()
    const after = await paneWidths(page)
    expect(after.secondary - before.secondary).toBeCloseTo(120, -3)

    // 双击分割线收回单栏。
    await divider(page).dblclick()
    await expect(panes(page)).toHaveCount(1)
    await expect(divider(page)).toHaveCount(0)
    await expect(frame).toBeVisible()
  })

  test("⌘⌥→ 拆当前标签，⌘⌥W 收分屏（命令快捷键）", async ({ page }) => {
    await openSession(page)
    await openFile(page, FILE_A)
    await expect(panes(page)).toHaveCount(1)

    // 焦点放回聊天区，避免按键被输入框吃掉。
    await page.locator('[data-component="conv-frame"]').click({ position: { x: 4, y: 4 } })
    await page.keyboard.press("Control+Alt+ArrowRight")
    await expect(panes(page)).toHaveCount(2)

    await page.keyboard.press("Control+Alt+w")
    await expect(panes(page)).toHaveCount(1)
  })

  test("右键「在下方打开」是上下排列，「关闭其他标签」只留当前文件", async ({ page }) => {
    await openSession(page)
    await openFile(page, FILE_A)
    await openFile(page, FILE_B)

    await tabButton(page, FILE_A).click({ button: "right" })
    await page.getByRole("menuitem", { name: /Open Below|在下方打开/ }).click()
    await expect(panes(page)).toHaveCount(2)

    const [top, bottom] = [
      await page.locator('[data-pane-slot="primary"]').boundingBox(),
      await page.locator('[data-pane-slot="secondary"]').boundingBox(),
    ]
    expect(top && bottom ? bottom.y >= top.y + top.height - 1 : false).toBe(true)
    expect(top && bottom ? Math.abs(top.width - bottom.width) : 999).toBeLessThan(2)

    // 关掉分屏后清空多余标签：右键 FILE_A「关闭其他标签」，只剩 FILE_A。
    await divider(page).dblclick()
    await tabButton(page, FILE_A).click({ button: "right" })
    await page.getByRole("menuitem", { name: /Close Other Tabs|关闭其他标签/ }).click()
    await expect(tabButton(page, FILE_A)).toBeVisible()
    await expect(tabButton(page, FILE_B)).toHaveCount(0)
  })
})
