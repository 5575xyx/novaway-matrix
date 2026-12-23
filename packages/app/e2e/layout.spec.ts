import { expect, test } from "@playwright/test"
import { resolve } from "node:path"

// e2e 环境为无持久 locale 的干净浏览器，navigator.languages 为空 → detectLocale 回退 "en"。
// 选择器按 en 字典文案为主，必要时保留 zh 兼容（见注释）。

function workspaceRootSlug() {
  const workspaceRoot = resolve(process.cwd(), "..", "..")
  return Buffer.from(workspaceRoot, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}

async function openSettings(page: import("@playwright/test").Page) {
  const sidebar = page.locator('[data-component="sidebar-nav-desktop"]')
  await sidebar.locator('[data-action="rail-menu-trigger"]').click({ force: true })
  const trigger = page.locator('[data-action="rail-menu-open-settings"]')
  await expect(trigger).toBeVisible()
  await trigger.click({ force: true })
}

async function toggleTheme(page: import("@playwright/test").Page) {
  const sidebar = page.locator('[data-component="sidebar-nav-desktop"]')
  await sidebar.locator('[data-action="rail-menu-trigger"]').click({ force: true })
  const appearance = page.locator('[data-action="rail-appearance-trigger"]')
  await expect(appearance).toBeVisible()
  await appearance.click({ force: true })
  const current = await page.locator("html").getAttribute("data-color-scheme")
  const target = current === "dark" ? "light" : "dark"
  await page.locator(`[data-quick-scheme="${target}"]`).click({ force: true })
  await expect(page.locator("html")).toHaveAttribute("data-color-scheme", target)
  await page.keyboard.press("Escape")
}

test("侧栏规格：48px 图标条 + 264px 面板 + 整宽入口 + 文件树 slide-over", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/")
  const sidebar = page.locator('[data-component="sidebar-nav-desktop"]')
  await expect(sidebar).toBeVisible({ timeout: 15_000 })

  // A7：默认侧栏总宽 = 常驻 48px 图标条 + 最小 264px 会话面板。
  const box = await sidebar.boundingBox()
  expect(box, "sidebar no bbox").not.toBeNull()
  expect(Math.round(box.width)).toBe(48 + 264)

  // A8：两个整宽入口 + 视图分段（侧栏那排胶囊分段，用户反馈缺「文件树切换」）
  await expect(sidebar.getByRole("button", { name: /New task|新建任务/ }).first()).toBeVisible()
  await expect(sidebar.getByRole("button", { name: /Search|搜索/ }).first()).toBeVisible()
  await expect(sidebar.getByRole("button", { name: /^(Tasks|任务)$/ }).first()).toBeVisible()
  await expect(sidebar.getByRole("button", { name: /^(Files|文件)$/ }).first()).toBeVisible()

  // A9：文件树是侧栏内整层 slide-over（translate-x 切换），不是同一列替换
  const treeLayer = sidebar.locator("div.absolute.transition-transform").nth(1)
  await expect(treeLayer).toHaveAttribute("aria-hidden", "true")

  const projectFolder = sidebar.locator('button[aria-label="Files"]').first()
  if ((await projectFolder.count()) === 0) {
    // e2e 是干净环境：没有已打开的项目，没有可打开的文件树目标。断言静态部分后跳过交互部分。
    return
  }
  const hiddenX = (await treeLayer.boundingBox()).x
  await projectFolder.click()
  await expect(treeLayer).toHaveAttribute("aria-hidden", "false")
  const shownX = (await treeLayer.boundingBox()).x
  expect(shownX, "slide-over did not move into view").toBeLessThan(hiddenX)

  // 返回条切回任务列表
  await sidebar
    .getByRole("button", { name: /Back to tasks|返回任务/ })
    .first()
    .click()
  await expect(treeLayer).toHaveAttribute("aria-hidden", "true")
})

test("侧栏分组结构与项目菜单可达", async ({ page }) => {
  const slug = workspaceRootSlug()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/${slug}/session`)
  await expect(page.locator('[data-component="sidebar-nav-desktop"]')).toBeVisible({ timeout: 15_000 })
  const sidebar = page.locator('[data-component="sidebar-nav-desktop"]')

  // 旧的 workspace 头部折叠按钮应消失（en 文案 "Collapse workspace panel"，由 sidebar.workspacePanel.collapse 提供；
  // 该 aria-label 只出现在被删除的旧头部里，是稳定且不可复现于新结构的标记）
  expect(await sidebar.locator('[aria-label="Collapse workspace panel"]').count()).toBe(0)

  // 顶带：窗口拖拽区 + 品牌标记（回首页）
  expect(await sidebar.locator("[data-window-drag]").count()).toBe(1)
  await expect(sidebar.locator('[aria-label="Open home"], [aria-label="打开首页"]').first()).toBeVisible()

  // 两个整宽入口
  await expect(sidebar.getByRole("button", { name: /New task|新建任务/ }).first()).toBeVisible()
  await expect(sidebar.getByRole("button", { name: /Search|搜索/ }).first()).toBeVisible()

  // 空态：无项目时显示 title / description / 打开项目 按钮
  await expect(sidebar.getByText("No projects open")).toBeVisible()
  await expect(sidebar.getByText("Open a project to get started")).toBeVisible()
  await expect(sidebar.getByRole("button", { name: /Open project|打开项目/ }).first()).toBeVisible()

  // footer：模式与主题入口沉底（原来挤在顶部那圈竖排菜单里）
  await expect(page.getByRole("combobox", { name: /Switch work mode|切换工作台|切换模式/ }).first()).toBeVisible()
  await expect(page.locator('[data-action="rail-menu-trigger"]')).toBeVisible()
})

test("WorkspaceHeader 与 Side Pane 开关", async ({ page }) => {
  const slug = workspaceRootSlug()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/${slug}/session`)
  // 会话页打开后，WorkspaceHeader 单行渲染：未命名任务 fallback 为 workspace.header.untitled（en "Untitled task"）
  const workspaceHeaderTitle = page.locator("text=未命名任务").first().or(page.locator("text=Untitled task").first())
  await expect(workspaceHeaderTitle).toBeVisible({ timeout: 15_000 })

  // 顶栏右侧面板开关
  const sidePaneToggle = page.locator('[data-action="toggle-right-panel"]').first()
  await expect(sidePaneToggle).toBeVisible()

  // 当前为展开状态（默认 sidePane.opened = true），点击后收起
  const expandedBefore = await sidePaneToggle.getAttribute("aria-expanded")
  await sidePaneToggle.click()
  await page.waitForTimeout(300)
  const expandedAfter = await sidePaneToggle.getAttribute("aria-expanded")
  expect(expandedBefore).not.toBe(expandedAfter)
})

test("侧栏渐变随浅／深主题语义表面色切换", async ({ page }) => {
  const slug = workspaceRootSlug()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/${slug}/session`)
  const sidebar = page.locator('[data-component="sidebar-nav-desktop"]')
  await expect(sidebar).toBeVisible({ timeout: 15_000 })

  const readGradient = () => sidebar.evaluate((el) => getComputedStyle(el).backgroundImage)
  const light = await readGradient()
  expect(light).not.toBe("none")

  await toggleTheme(page)
  await expect(page.locator("html")).toHaveAttribute("data-color-scheme", "dark")
  const dark = await readGradient()
  expect(dark).not.toBe("none")
  expect(dark).not.toBe(light)
})

test("四 frame：4px 间隙 + 平台圆角 + 窗口根分层", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const slug = workspaceRootSlug()
  await page.goto(`/${slug}/session`)
  // 等待侧栏 nav 出现
  await expect(page.locator('[data-component="sidebar-nav-desktop"]')).toBeVisible({ timeout: 15_000 })
  // 测量两个元素之间的横向间隙（返回原始浮点值，不做四舍五入）
  const gapX = async (a: string, b: string) =>
    page.evaluate(
      ([x, y]) => {
        const els = (s: string) => document.querySelectorAll(s)
        if (els(x).length !== 1 || els(y).length !== 1) return null
        const r = els(x)[0]!.getBoundingClientRect()
        const s = els(y)[0]!.getBoundingClientRect()
        return s.x - r.right
      },
      [a, b] as const,
    )
  // 侧栏 frame 与 会话 frame 横向间隙 = 4
  expect(await gapX('[data-component="sidebar-nav-desktop"]', '[data-component="conv-frame"]')).toBeCloseTo(4, 1)
  // 会话 frame 与 侧栏 pane 横向间隙 = 4
  expect(await gapX('[data-component="conv-frame"]', '[data-component="side-pane-frame"]')).toBeCloseTo(4, 1)
  // 终端 frame 上边距 = 4（先打开终端：Ctrl+`）
  await page.keyboard.press("Control+`")
  await expect(page.locator('[data-component="terminal-frame"]')).toBeVisible()
  const vertical = await page.evaluate(() => {
    const c = document.querySelectorAll('[data-component="conv-frame"]')
    const t = document.querySelectorAll('[data-component="terminal-frame"]')
    if (c.length !== 1 || t.length !== 1) return null
    return t[0]!.getBoundingClientRect().top - c[0]!.getBoundingClientRect().bottom
  })
  expect(vertical).toBeCloseTo(4, 1)
  // A2/A3：三个「帧」按平台圆角（e2e 跑在 Web → 12px = xl）+ 1px solid 边框。
  // 侧栏不在其中：它是 flush 的（左侧/上下贴窗口边，无边框无圆角），
  // 只有右侧主工作区的那三块才是独立帧。
  for (const sel of [
    '[data-component="conv-frame"]',
    '[data-component="side-pane-frame"]',
    '[data-component="terminal-frame"]',
  ]) {
    const r = await page.evaluate((s) => {
      const els = document.querySelectorAll(s)
      if (els.length !== 1) return null
      const cs = getComputedStyle(els[0]!)
      return { radius: cs.borderRadius, border: cs.borderStyle, width: cs.borderTopWidth }
    }, sel)
    expect(r.radius).toBe("12px")
    expect(r.border).toBe("solid")
    expect(r.width).toBe("1px")
  }

  // 侧栏：flush —— 圆角 0、无边框，底色由语义表面色构成主题渐变。
  const sidebar = await page.evaluate(() => {
    const el = document.querySelector('[data-component="sidebar-nav-desktop"]')
    if (!el) return null
    const cs = getComputedStyle(el)
    return { radius: cs.borderRadius, width: cs.borderTopWidth, bg: cs.backgroundColor, image: cs.backgroundImage }
  })
  expect(sidebar).not.toBeNull()
  expect(sidebar.radius).toBe("0px")
  expect(sidebar.width).toBe("0px")
  // 渐变图层上方的 background-color 可以透明；检查实际绘制层而非颜色通道。
  expect(sidebar.image).not.toBe("none")

  // A5：窗口根底色与帧底色分层（4px 留白/间隙才看得见）
  const surfaces = await page.evaluate(() => {
    const root = document.querySelector("[data-workspace-panel-radius]")
    const conv = document.querySelector('[data-component="conv-frame"]')
    if (!root || !conv) return null
    return {
      rootBg: getComputedStyle(root).backgroundColor,
      convBg: getComputedStyle(conv).backgroundColor,
      radiusVar: root.style.getPropertyValue("--workspace-panel-radius").trim(),
    }
  })
  expect(surfaces).not.toBeNull()
  expect(surfaces.rootBg).not.toBe(surfaces.convBg)
  expect(surfaces.radiusVar).toBe("12px")
  // 关闭终端后，border-top-width 和 border-bottom-width 应为 0px
  await page.keyboard.press("Control+`")
  await expect(page.locator('[data-component="terminal-frame"]')).not.toBeVisible()
  const closedBorder = await page.evaluate(() => {
    const els = document.querySelectorAll('[data-component="terminal-frame"]')
    if (els.length !== 1) return null
    const cs = getComputedStyle(els[0])
    return { top: cs.borderTopWidth, bottom: cs.borderBottomWidth }
  })
  expect(closedBorder.top).toBe("0px")
  expect(closedBorder.bottom).toBe("0px")
})

test("Side Pane 空态按需创建 + tab 标签不折行 + 折叠按钮", async ({ page }) => {
  const slug = workspaceRootSlug()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/${slug}/session`)
  // 侧栏 nav 出现即视为页面就绪；side pane 默认展开（DEFAULT_SIDE_PANE_STATE.opened = true），
  // 默认零 tab → 右栏显示空态，不隐式创建任何 tab。
  await expect(page.locator('[data-component="sidebar-nav-desktop"]')).toBeVisible({ timeout: 15_000 })
  const frame = page.locator('[data-component="side-pane-frame"]')
  await expect(frame).toBeVisible()
  // 标签条在全局顶栏，折叠按钮不随标签滚动。
  const tabRow = page.locator('[data-component="side-pane-titlebar"]')
  await expect(tabRow).toBeVisible()

  // 空态：标题 + 工作区树 + 外部文件入口 + 三个面板入口（Browser / Terminal / Review）+ 一个「侧边对话」。
  // Files 是独立打开入口，不是历史上常驻的 Side Pane tab；Round 3 已废除六个常驻 tab。
  const empty = frame.locator('[data-component="side-pane-empty"]')
  await expect(empty).toBeVisible()
  await expect(empty).toContainText(/Open tab|打开标签页/)
  const options = empty.locator("button")
  const workspaceTree = empty.locator('[data-component="side-pane-launcher-workspace-tree"]')
  await expect(workspaceTree).toBeVisible()
  const externalFiles = empty.locator('[data-component="side-pane-launcher-external-files"]')
  await expect(externalFiles).toBeVisible()
  const panelOptions = empty.locator(
    "button:not([data-component='side-pane-launcher-side-chat']):not([data-component='side-pane-launcher-workspace-tree']):not([data-component='side-pane-launcher-external-files'])",
  )
  expect(await panelOptions.count(), "expected exactly 3 on-demand panel options").toBe(3)
  for (const label of ["Browser", "Terminal", "Review"]) {
    await expect(panelOptions.filter({ hasText: label }).first(), `on-demand option "${label}" missing`).toBeVisible()
  }
  await expect(
    empty.locator("[data-component='side-pane-launcher-side-chat']"),
    "side chat entry missing",
  ).toBeVisible()
  expect(await options.count(), "workspace tree, external files, three panels and side chat expected").toBe(6)
  for (const legacy of ["Git", "Context"]) {
    expect(await options.filter({ hasText: legacy }).count(), `legacy tab "${legacy}" present`).toBe(0)
  }
  // 空态下 tab 条内没有任何 tab 标签按钮
  expect(
    await tabRow
      .locator("button")
      .filter({ hasText: /Browser|Terminal|Review|浏览器|终端|审查/ })
      .count(),
    "tabs created implicitly",
  ).toBe(0)

  await workspaceTree.click()
  await expect(frame.locator('[data-component="side-pane-file-tree"]')).toBeVisible()
  await expect(workspaceTree).not.toBeVisible()
  await page.locator('[data-component="side-pane-file-tree"] [data-action="side-pane-file-tree-close"]').click()
  await expect(frame.locator('[data-component="side-pane-file-tree"]')).not.toBeVisible()
  await expect(workspaceTree).toBeVisible()

  // 点击按需入口创建 tab：空态消失，tab 标签出现在 tab 条内
  await options.filter({ hasText: "Browser" }).first().click()
  await expect(empty).not.toBeVisible()
  const tab = tabRow.locator("button").filter({ hasText: "Browser" }).first()
  await expect(tab).toBeVisible()

  // tab 按钮的 white-space 应为 nowrap，禁止标签被强制折行
  const whiteSpace = await tab.evaluate((el) => getComputedStyle(el).whiteSpace)
  expect(whiteSpace, 'tab "Browser" wraps').toBe("nowrap")
  // 按钮高 h-7 = 28px；label 若折行会顶高按钮 >30
  const box = await tab.boundingBox()
  expect(box, 'tab "Browser" no bbox').not.toBeNull()
  expect(box!.height, `tab "Preview" height ${box!.height}`).toBeLessThanOrEqual(30)
  // 图标 shrink-0，不能挤压
  const iconShrink = await tab
    .locator("svg")
    .first()
    .evaluate((el) => getComputedStyle(el).flexShrink)
  expect(iconShrink, 'tab "Preview" icon shrinks').toBe("0")

  // tab 行整体不超过 37px（h-9 = 36 + border）
  const rowBoxBefore = await tabRow.boundingBox()
  expect(rowBoxBefore, "tabRow no bbox").not.toBeNull()
  expect(rowBoxBefore!.height).toBeLessThanOrEqual(37)

  const collapse = page.locator('[data-component="workspace-titlebar"]').locator('[data-action="toggle-right-panel"]')
  await expect(collapse).toBeVisible()

  // 缩小视口至 900（pane width 仍 clamp 到默认 360）——tab 行仍不折行，折叠按钮仍可见
  const originalViewport = page.viewportSize() ?? { width: 1280, height: 800 }
  try {
    await page.setViewportSize({ width: 900, height: 900 })
    await expect(tabRow).toBeVisible()
    const rowBoxAfter = await tabRow.boundingBox()
    expect(rowBoxAfter, "tabRow no bbox").not.toBeNull()
    expect(rowBoxAfter!.height).toBeLessThanOrEqual(37)
    const tabBox = await tab.boundingBox()
    expect(tabBox, 'tab "Preview" no bbox').not.toBeNull()
    expect(tabBox!.height).toBeLessThanOrEqual(30)
    await expect(collapse).toBeVisible()
  } finally {
    await page.setViewportSize(originalViewport)
  }
  await expect(tabRow).toBeVisible()

  // 收起时标签移除，面板内容仍保持挂载。
  await collapse.click()
  await expect(frame).toHaveAttribute("data-open", "false")
  // 超时要覆盖 1s 的宽度过渡，并留出并行跑 18 条用例时的调度余量。
  // 原来 5s：单跑够用，全量并行时偶尔会卡在过渡中途（实测宽 5.875px）而假红。
  await expect.poll(async () => (await frame.boundingBox())?.width ?? -1, { timeout: 15_000 }).toBe(0)
})

test("首页进入全局会话，而不是已退役的任务中心", async ({ page }) => {
  await page.goto("/")
  await expect(page).toHaveURL(/\/global-chat\/session$/)
})

test("不选工作区发消息后，可以刷新并从最近任务重新打开会话", async ({ page }) => {
  test.setTimeout(150_000)
  const model = {
    id: "test",
    providerID: "test",
    name: "Test model",
    api: { id: "test", url: "", npm: "" },
    capabilities: { input: { text: true }, output: { text: true }, toolcall: true },
    limit: { context: 100000, output: 8000 },
  }
  await page.route(/\/provider(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        all: [{ id: "test", name: "Test provider", source: "config", env: [], options: {}, models: { test: model } }],
        connected: ["test"],
        default: { test: "test" },
      },
    }),
  )
  await page.route(/\/(?:agent|app\/agents)(?:\?|$)/, (route) =>
    route.fulfill({
      json: [
        { name: "build", mode: "primary", model: { providerID: "test", modelID: "test" }, permission: [], options: {} },
      ],
    }),
  )
  // Exercise the server's normal send and persistence path without calling a paid provider.
  await page.route(/\/session\/[^/]+\/prompt_async(?:\?|$)/, (route) =>
    route.continue({ postData: JSON.stringify({ ...route.request().postDataJSON(), noReply: true }) }),
  )

  await page.goto("/global-chat/session", { waitUntil: "commit" })
  const draft = page.locator('[data-component="prompt-input"]').first()
  await expect(page.getByRole("button", { name: "Test model" })).toBeVisible({ timeout: 60_000 })
  const message = "验证未选择工作区时消息和会话仍能找回"
  await draft.fill(message)
  await expect(draft).toHaveText(message)
  const sent = page.waitForResponse(
    (response) => new URL(response.url()).pathname.endsWith("/prompt_async") && response.request().method() === "POST",
    { timeout: 20_000 },
  )
  await page.locator('[data-action="prompt-submit"]').first().click()
  const response = await sent
  expect(response.status()).toBe(204)
  await expect(page).toHaveURL(/\/global-chat\/session\/ses_/)
  const activeURL = page.url()
  const id = new URL(activeURL).pathname.split("/").at(-1)
  const task = page.locator(`[data-global-chat-section]:visible [data-session-id="${id}"]`)
  await expect(task).toBeVisible()
  const history = new URL(`/session/${id}/message?directory=global-chat`, response.url()).href
  await expect.poll(async () => (await (await page.request.get(history)).text())).toContain(message)
  await page.unrouteAll({ behavior: "wait" })
  await page.reload({ waitUntil: "commit" })
  await expect(task).toBeVisible()
  await expect(page.getByText(message, { exact: true })).toBeVisible({ timeout: 45_000 })
  await page.locator("[data-global-chat-section]:visible").getByRole("button", { name: /New task|新建任务/ }).click()
  await expect(page).toHaveURL(/\/global-chat\/session$/)
  await task.click()
  await expect(page).toHaveURL(activeURL)
  await expect(page.getByText(message, { exact: true })).toBeVisible()
})

test("WorkspaceHeader 单行且不溢出", async ({ page }) => {
  const slug = workspaceRootSlug()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/${slug}/session`)
  const header = page.locator('[data-component="workspace-header"]').first()
  await expect(header).toBeVisible({ timeout: 15_000 })
  const headerBox = await header.boundingBox()
  expect(headerBox, "header no bbox").not.toBeNull()
  // A10：h-12（h-12 = 48px 内容盒 + 1px 下边框；设备像素比下会有小数抖动，
  // 因此用「约等于 48~49」而不是精确相等）
  expect(headerBox!.height, `header height ${headerBox!.height}`).toBeGreaterThanOrEqual(47.5)
  expect(headerBox!.height, `header height ${headerBox!.height}`).toBeLessThanOrEqual(49.5)
  // Current clean fixture has no model provider: the composer remains visible but exposes no picker.
  await expect(header.locator('[data-component="workspace-model"]')).toHaveCount(0)
  await expect(page.locator('[data-component="prompt-input"]').first()).toBeVisible()
  await expect(page.locator('[data-component="prompt-agent-control"]')).toHaveCount(0)
  await expect(page.locator('[data-component="prompt-model-control"]')).toHaveCount(0)
  const overflow = await header.evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(overflow, `header overflows by ${overflow}px`).toBeLessThanOrEqual(1)
})

test("顶栏移除后的入口归属（A1）", async ({ page }) => {
  const slug = workspaceRootSlug()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/${slug}/session`)

  // A1：全局没有独立标题栏；会话帧内 Header 承担顶行
  expect(await page.locator("body > div > header, #root header").count()).toBe(0)
  const header = page.locator('[data-component="workspace-header"]')
  await expect(header).toBeVisible({ timeout: 15_000 })
  expect(
    await page.evaluate(() => {
      const conv = document.querySelector('[data-component="conv-frame"]')
      const head = document.querySelector('[data-component="workspace-header"]')
      return !!(conv && head && conv.contains(head))
    }),
    "workspace header must live inside the conversation frame",
  ).toBe(true)

  // 拖拽属性（Electron 下 app-region 生效；Web 构建里 Chromium 同样解析该属性）
  const drag = await page.evaluate(() => {
    const el = document.querySelector("[data-window-drag]")
    if (!el) return null
    const cs = getComputedStyle(el)
    return cs.getPropertyValue("app-region") || cs.getPropertyValue("-webkit-app-region")
  })
  expect(drag).toBe("drag")

  // 原标题栏承载的入口现在各自可达：首页 / 模式 / 主题 / 设置 / Side Pane 开关 / 移动端菜单
  await expect(page.getByLabel(/Open home|打开首页/).first()).toBeVisible()
  await expect(page.getByLabel(/Switch work mode|切换模式/).first()).toBeVisible()
  await expect(page.locator('[data-action="rail-menu-trigger"]')).toBeVisible()
  await expect(page.locator('[data-action="toggle-right-panel"]')).toBeVisible()
})

test("设置/数据库面板：主帧内覆盖 + 进出场过渡 + 返回按钮可点", async ({ page }) => {
  const slug = workspaceRootSlug()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/${slug}/session`)
  await expect(page.locator('[data-component="workspace-header"]')).toBeVisible({ timeout: 15_000 })

  // —— 设置 ——
  await openSettings(page)
  const settings = page
    .locator("section[aria-label]")
    .filter({ hasText: /General|通用/ })
    .first()
  const panel = page.locator("section[data-panel-transition]").first()
  await expect(panel).toHaveAttribute("data-state", "open")
  // 之后的位置断言针对最终布局，不读取 320ms scale-in 动画过程中的中间帧。
  await panel.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)))

  // 1) 面板不是「接管整窗」：左侧栏仍然可见、仍在主帧起点之后
  const sidebar = page.locator('[data-component="sidebar-nav-desktop"]')
  await expect(sidebar).toBeVisible()
  const panelBox = (await panel.boundingBox())!
  const sidebarBox = (await sidebar.boundingBox())!
  expect(panelBox.x, "设置是主帧内的覆盖面板，不能盖住左侧栏").toBeGreaterThanOrEqual(
    Math.round(sidebarBox.x + sidebarBox.width) - 2,
  )
  // 面板要与会话帧对齐：左边贴侧栏留 4px，右边留出与 conv-frame 相同的外留白
  const convBox = (await page.locator('[data-component="conv-frame"]').boundingBox())!
  expect(Math.abs(panelBox.x - convBox.x), "面板左边要与会话帧对齐").toBeLessThanOrEqual(2)
  // 面板覆盖的是整个「工作区帧」区域（含 Side Pane 的位置），右/下仍要留出窗口根色的外留白。
  const viewport = page.viewportSize()!
  expect(panelBox.x + panelBox.width, "面板要盖住 Side Pane 所在的工作区").toBeGreaterThanOrEqual(
    convBox.x + convBox.width,
  )
  const rightGutter = viewport.width - (panelBox.x + panelBox.width)
  // 侧栏与 Side Pane 是独立工作区：覆盖页不能盖住右侧工具面板，保留与会话帧一致的可视间隔。
  expect(rightGutter, "右侧要为 Side Pane 保留空间").toBeGreaterThan(20)
  const bottomGutter = viewport.height - (panelBox.y + panelBox.height)
  expect(bottomGutter, "底部要留窗口根色外留白").toBeGreaterThan(2)
  expect(bottomGutter, "底部外留白不能比帧间距大太多").toBeLessThan(20)
  // 面板自身是带圆角的帧
  const radius = await panel.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)
  expect(parseFloat(radius)).toBeGreaterThan(0)

  // 2) 进场是动画（不是瞬间出现）
  const anim = await panel.evaluate((el) => {
    const cs = getComputedStyle(el)
    return { name: cs.animationName, dur: cs.animationDuration }
  })
  expect(anim.name).toBe("panel-overlay-in")
  expect(parseFloat(anim.dur)).toBeCloseTo(0.32, 2)

  // 3) 「返回」按钮在切换 tab 的遮挡层期间依然可点（此前被 z-30 遮挡层吃掉点击）
  await page
    .getByRole("tab", { name: /^(Providers|提供商)$/ })
    .first()
    .click()
  const back = page
    .getByRole("region", { name: /Open settings/ })
    .getByRole("button", { name: /^(Back|Navigate back|返回)$/ })
    .first()
  const backBox = (await back.boundingBox())!
  const topmost = await page.evaluate(
    ([x, y]) => {
      const el = document.elementFromPoint(x, y)
      return !!el?.closest("button")
    },
    [backBox.x + backBox.width / 2, backBox.y + backBox.height / 2],
  )
  expect(topmost, "返回按钮及其图标不能被遮挡层覆盖").toBe(true)

  // 4) 关闭是动画：先进入 closed 态跑退场，动画结束才从 DOM 移除。
  // 用一次 evaluate 同时取状态与动画名 —— 分两步取会在慢机器上撞见"断言通过、
  // 再读时元素已经卸载"的竞态（computed style 对已卸载节点返回空串）。
  await back.click()
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const el = document.querySelector("section[data-panel-transition]")
          if (!el) return "unmounted"
          return `${el.getAttribute("data-state")}:${getComputedStyle(el).animationName}`
        }),
      { timeout: 5_000 },
    )
    .toMatch(/^closed:panel-overlay-out$|^unmounted$/)
  await expect(page.locator("section[data-panel-transition]")).toHaveCount(0, { timeout: 5_000 })

  // —— 数据库 ——
  await page
    .getByRole("button", { name: /^(Database|数据库)$/ })
    .first()
    .click()
  const dbPanel = page.locator("section[data-panel-transition]").first()
  await expect(dbPanel).toHaveAttribute("data-state", "open")
  await expect(sidebar).toBeVisible()
  await dbPanel
    .getByRole("button", { name: /^(Back|Navigate back|返回)$/ })
    .first()
    .click()
  await expect(page.locator("section[data-panel-transition]")).toHaveCount(0, { timeout: 5_000 })
})

// e2e 是干净环境：没有历史会话，所以先自己造一个再验任务行。
// 「造会话」与「验过渡」是同一段流程，合成一个用例，互不依赖别人的状态。
test("新建任务 → 提交：内容区淡入 + 输入框滑到底部 + 任务行 3 点菜单", async ({ page }) => {
  const slug = workspaceRootSlug()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/${slug}/session`)

  // —— 空态（新建任务）的输入框居中 ——
  const editor = page.locator('[contenteditable="true"]').first()
  await expect(editor).toBeVisible({ timeout: 15_000 })
  await editor.click()
  await page.keyboard.insertText("transition e2e")

  // This browser fixture has no configured model by default. Do not wait 60s on an intentionally disabled send.
  const submit = page.getByRole("button", { name: /Send|发送/ }).first()
  test.skip(await submit.isDisabled(), "submission animation requires a configured model/provider")
  await submit.click()

  const staged = page.locator(".session-stage-enter").first()
  await expect(staged).toHaveCount(1, { timeout: 5_000 })
  expect(await staged.evaluate((el) => getComputedStyle(el).animationName)).toBe("session-stage-in")

  const dropping = page.locator('[data-composer-drop="run"]').first()
  await expect(dropping).toHaveCount(1, { timeout: 5_000 })
  // 落位由 WAAPI 驱动（见 session.tsx 的 playComposerDrop）：
  // 同一段动效曾经因为 CSS 动画被框架重排重启而跑两遍，所以改成动画对象由自己掌握 +
  // "每个会话只播一次"的闸门。这里断言：有且仅有 1 个动画，且起点在输入框上方。
  const anim = await dropping.evaluate((el) => {
    const list = el.getAnimations()
    const first = list[0]
    const frames = first ? (first.effect as KeyframeEffect).getKeyframes() : []
    return {
      count: list.length,
      from: el.getAttribute("data-composer-drop-from"),
      firstTransform: frames.length > 0 ? String((frames[0] as Keyframe).transform ?? "") : "",
    }
  })
  expect(anim.count, "落位动画只能有一个").toBe(1)
  expect(parseFloat(anim.from ?? "0"), "起点必须在输入框上方（负位移）").toBeLessThan(0)
  expect(anim.firstTransform).toContain("translateY(-")

  // —— 任务行 3 点菜单 ——
  // e2e 是干净环境，没有登记任何项目（侧栏显示 "No projects open"），
  // 项目分组下的任务行因此不会渲染。有行才验菜单，没行就只断言到过渡为止
  // （与文件内其余用例对"干净环境"的处理口径一致）。
  await page
    .getByRole("button", { name: /^(Tasks|任务)$/ })
    .first()
    .click()
  const row = page.locator('[data-component="task-row"]').first()
  if ((await row.count()) === 0) return
  await expect(row).toBeVisible({ timeout: 10_000 })
  const more = row.getByRole("button", { name: /More options|更多选项/ }).first()
  // 3 点入口常驻（不是只有 hover 才出现），否则等于没有入口
  await expect(more).toBeVisible()
  await more.click()

  await expect(page.getByRole("menuitem", { name: /^(Rename|重命名)$/ })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /^(Archive|归档)$/ })).toBeVisible()
  await expect(page.getByRole("menuitem", { name: /^(Delete|删除)$/ })).toBeVisible()

  // 重命名：菜单项 → 行内输入框 → 回车写回
  await page.getByRole("menuitem", { name: /^(Rename|重命名)$/ }).click()
  const input = page.locator('input[aria-label="Rename"], input[aria-label="重命名"]').first()
  await expect(input).toBeVisible()
  await input.fill("e2e-renamed")
  await input.press("Enter")
  await expect(row).toContainText("e2e-renamed", { timeout: 10_000 })
})

test("侧栏项目分组可以收起再展开（状态可持久化）", async ({ page }) => {
  const slug = workspaceRootSlug()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/${slug}/session`)

  const sidebar = page.locator('[data-component="sidebar-nav-desktop"]')
  await expect(sidebar).toBeVisible({ timeout: 15_000 })
  await page
    .getByRole("button", { name: /^(Tasks|任务)$/ })
    .first()
    .click()

  // 干净环境没有项目：只验静态部分。
  const projectToggle = sidebar.getByRole("button", { name: /^(Expand|Collapse|展开|折叠)$/ }).first()
  if ((await projectToggle.count()) === 0) return

  const rows = page.locator('[data-component="task-row"]')
  const before = await rows.count()

  await projectToggle.click()
  await expect.poll(async () => rows.count(), { message: "收起后任务行应当消失" }).toBeLessThan(Math.max(before, 1))

  // 再展开必须能回到原样。
  // 这里曾经因为分组展开态复用了 worktree 分组的 `workspaceExpanded`（有另一个
  // effect 会把它改回 false），表现为"点开立刻又收起、永远展不开"。
  await sidebar
    .getByRole("button", { name: /^(Expand|展开)$/ })
    .first()
    .click()
  await expect.poll(async () => rows.count(), { message: "展开后任务行应当回来" }).toBe(before)
})

test("辅助对话：从空态入口创建并落在 Side Pane 标签里", async ({ page }) => {
  const slug = workspaceRootSlug()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/${slug}/session`, { waitUntil: "domcontentloaded" })
  await expect(page.locator('[data-component="sidebar-nav-desktop"]')).toBeVisible({ timeout: 15_000 })

  const frame = page.locator('[data-component="side-pane-frame"]')
  await expect(frame).toBeVisible()

  // 空态入口 → 创建侧边对话。它是一条真实会话，但以标签形式留在面板里，
  // **不**跳走主页面。
  const entry = frame.locator("[data-component='side-pane-launcher-side-chat']")
  if ((await entry.count()) === 0) return
  const before = page.url()
  await entry.click()

  // 标签出现且处于激活态。
  const trigger = page
    .locator('[data-component="side-pane-titlebar"] [data-component="side-pane-tab"] button')
    .filter({ hasText: /Side (chat|conversation)|侧边对话|辅助对话/ })
    .first()
  await expect(trigger).toBeVisible({ timeout: 10_000 })
  // 面板内出现会话面板本体。
  await expect(frame.locator("[data-component='side-pane-session']")).toBeVisible({ timeout: 10_000 })
  // 主页面没被导航走：侧边对话的意义就在于"不打断主线"。
  expect(page.url()).toBe(before)

  // 关闭标签 → 面板回到空态（会话同时被删除，不再残留）。
  await frame
    .getByRole("button", { name: /Close tab|关闭标签页/ })
    .first()
    .click()
  await expect(frame.locator("[data-component='side-pane-session']")).toHaveCount(0, { timeout: 10_000 })
  await expect(frame.locator("[data-component='side-pane-empty']")).toBeVisible()
})

test("设置侧栏滚动不会把菜单带到返回栏上方", async ({ page }) => {
  const slug = workspaceRootSlug()
  await page.setViewportSize({ width: 1200, height: 600 })
  await page.goto(`/${slug}/session`)
  await openSettings(page)

  const sidebar = page.locator('[data-slot="settings-sidebar"]')
  const header = sidebar.locator('[data-slot="settings-sidebar-header"]')
  const list = sidebar.getByRole("tablist")
  const back = header.getByRole("button", { name: /^(Back|Navigate back|返回)$/ })
  await expect(back).toBeVisible()
  await sidebar.evaluate((el) =>
    Promise.all(
      el
        .closest("[data-panel-transition]")!
        .getAnimations()
        .map((animation) => animation.finished),
    ),
  )

  const before = (await back.boundingBox())!
  const sidebarBox = (await sidebar.boundingBox())!
  expect(before.y - sidebarBox.y).toBeLessThanOrEqual(12)
  await expect(list.getByRole("tab", { name: /^(Back|Navigate back|返回)$/ })).toHaveCount(0)

  await list.hover()
  await page.mouse.wheel(0, 600)
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  expect((await back.boundingBox())!.y).toBeCloseTo(before.y, 0)
  const headerBox = (await header.boundingBox())!
  expect((await list.boundingBox())!.y).toBeCloseTo(headerBox.y + headerBox.height, 0)
  expect(
    await header.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(box.left + 24, box.top + 2))
    }),
  ).toBe(true)

  await back.click()
  await expect(sidebar).toBeHidden()
})

test("运行中的提交行为可以切成「排队」（设置持久化）", async ({ page }) => {
  const slug = workspaceRootSlug()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/${slug}/session`)
  await expect(page.locator('[data-component="sidebar-nav-desktop"]')).toBeVisible({ timeout: 15_000 })

  await openSettings(page)
  await page.getByRole("tab", { name: /^(General|通用)$/ }).click()

  // 当前默认值由用户设置决定；切换到另一模式，再重开设置确认偏好持久化。
  const row = page.locator('[data-action="settings-followup"]')
  await expect(row).toBeVisible()
  const initial = (await row.innerText()).trim()
  const next = /Queue|排队/.test(initial) ? "Steer" : "Queue"
  expect(initial).toMatch(/Steer|引导|Queue|排队/)

  await row.locator('[data-slot="select-select-trigger"]').click()
  await page.getByRole("option", { name: next === "Queue" ? /^(Queue|排队)$/ : /^(Steer|引导)$/ }).click()
  const expected = next === "Queue" ? /Queue|排队/ : /Steer|引导/
  await expect(row).toContainText(expected)

  // 关掉设置再打开：值必须还在（这条锁的是"设置真的写进了持久化 store"）。
  await page
    .getByRole("button", { name: /^(Back|Navigate back|返回)$/ })
    .first()
    .click()
  await openSettings(page)
  await page.getByRole("tab", { name: /^(General|通用)$/ }).click()
  await expect(page.locator('[data-action="settings-followup"]')).toContainText(expected)
})

test("Git 卡片对齐 Git tools：更改 / 分支 / 提交或推送三行", async ({ page }) => {
  const slug = workspaceRootSlug()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/${slug}/session`)
  await expect(page.locator('[data-component="sidebar-nav-desktop"]')).toBeVisible({ timeout: 15_000 })

  const section = page.locator('[data-component="status-section"][data-section="git"]')
  if ((await section.count()) === 0) return // 干净仓库不出这张卡，符合预期

  // 三行的存在性与顺序：更改 → 分支 → 提交或推送。
  await expect(section.locator('[data-action="status-panel-git-changes"]')).toBeVisible()
  await expect(section.locator('[data-action="status-panel-git-branch"]')).toBeVisible()
  await expect(section.locator('[data-action="status-panel-git-commit-or-push"]')).toBeVisible()

  // 「提交或推送」点开才是提交输入框（status-row 触发 + 弹窗）。
  await expect(page.locator('[data-component="status-panel-git-message"]')).toHaveCount(0)
  await section.locator('[data-action="status-panel-git-commit-or-push"]').click()
  await expect(page.locator('[data-component="status-panel-git-message"]')).toBeVisible()
})
