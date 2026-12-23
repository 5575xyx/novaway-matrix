import { expect, test } from "./office-test"
import { readFile, unlink, writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import { randomUUID } from "node:crypto"
import JSZip from "jszip"
import { pdfEngine, readPdfText } from "../../core/src/office/pdf/engine"
import { readXlsxDocument } from "../../core/src/office/engine/xlsx"
import { readSlideCharts } from "../../core/src/office/pptx-edit"

test.use({ channel: "chrome", video: "off", trace: "off" })
const root = resolve(process.cwd(), "e2e", "fixtures")
const slug = Buffer.from(root).toString("base64url")

test("右侧面板从 PPT 模板新建可编辑副本", async ({ page }) => {
  test.setTimeout(100_000)
  const name = "template-" + randomUUID().slice(0, 8)
  const path = resolve(root, name + ".pptx")
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto("/" + slug + "/session")
  await page
    .getByRole("button", { name: /Add panel tab|新增面板标签/ })
    .first()
    .click({ timeout: 30000 })
  await page.getByRole("menuitem", { name: /New file|新建文件/ }).click()
  const form = page.locator('[data-wb="new-file"]')
  await form.getByPlaceholder("输入文件名").fill(name + ".pptx")
  const outline = form.getByLabel("初始内容", { exact: true })
  await outline.fill("大纲草稿")
  await form.getByRole("button", { name: "从模板新建" }).click()
  const create = page.getByRole("button", { name: "创建并打开" })
  await expect(create).toBeDisabled()
  await form.getByLabel("搜索 PPT 模板").fill("财务")
  await form.getByRole("button", { name: /Finance 金融数据/ }).click()
  await form.getByRole("button", { name: "预览第 3 页" }).click()
  await expect(form.getByAltText(/第 3 页预览/)).toHaveJSProperty("complete", true)
  await form.getByRole("button", { name: "从大纲创建" }).click()
  await expect(outline).toHaveValue("大纲草稿")
  await form.getByRole("button", { name: "从模板新建" }).click()
  try {
    await create.click()
    const panel = page.locator('[data-pane-tab="office"]:visible')
    const notes = panel.locator(".notes-pane textarea").first()
    await expect(notes).toBeVisible({ timeout: 40000 })
    const source = await readFile(resolve("public/assets/office-ppt-templates/pptx/finance/template.pptx"))
    expect((await readFile(path)).equals(source)).toBe(true)
    await notes.fill("季度复盘")
    await notes.blur()
    await panel.getByRole("button", { name: "保存改动", exact: true }).click()
    await expect(panel.getByRole("button", { name: "已保存", exact: true })).toBeVisible()
    const zip = await JSZip.loadAsync(await readFile(path))
    expect(zip.file(/^ppt\/slides\/slide\d+\.xml$/)).toHaveLength(6)
    expect(await zip.file("ppt/notesSlides/notesSlide1.xml")!.async("string")).toContain("季度复盘")
  } finally {
    await unlink(path).catch(() => undefined)
  }
})

for (const [label, ext, selector] of [
  ["文字文档", "docx", "[contenteditable]"],
  ["电子表格", "xlsx", '[data-u-comp="formula-bar"]'],
  ["演示文稿", "pptx", ".notes-pane textarea"],
  ["PDF", "pdf", "canvas"],
]) {
  test("右侧 Office 面板创建并打开 " + ext, async ({ page }) => {
    test.setTimeout(100_000)
    const name = "office-" + randomUUID().slice(0, 8)
    const path = resolve(root, name + "." + ext)
    await page.setViewportSize({ width: 1600, height: 900 })
    await page.goto("/" + slug + "/session")
    await expect(page.locator('[data-component="side-pane-frame"]')).toHaveAttribute("data-open", "true", {
      timeout: 30000,
    })
    await expect(page.locator('[data-launcher="office"]')).toHaveCount(0)
    if (ext === "pdf") {
      await page.locator('[data-launcher="file"]:visible').first().click({ timeout: 10000 })
    } else {
      await page
        .getByRole("button", { name: /Add panel tab|新增面板标签/ })
        .first()
        .click()
      await expect(page.getByRole("menuitem", { name: "Office", exact: true })).toHaveCount(0)
      await page.getByRole("menuitem", { name: /New file|新建文件/ }).click()
    }
    const panel = page.locator('[data-pane-tab="office"]:visible')
    const form = page.locator('[data-wb="new-file"]')
    if (ext !== "pdf") await form.getByRole("button", { name: label, exact: true }).click()
    await form.getByPlaceholder("输入文件名").fill(ext === "pdf" ? name + ".pdf" : name)
    await expect(form.locator('[data-action="new-file-format-' + ext + '"]')).toHaveAttribute("aria-pressed", "true")
    const initial = form.getByLabel("初始内容", { exact: true })
    if (ext === "pdf") await expect(form.getByLabel("文件扩展名")).toHaveValue("pdf")
    await initial.fill(ext === "pdf" ? "初始内容\n" + "项目进展\n".repeat(48) + "末页核对" : "初始内容")
    if (ext === "pptx") {
      await initial.fill("# 业务回顾\n" + "新增客户\n".repeat(17) + "末条核对")
      await form.getByRole("button", { name: "内容较多，拆为 2 页" }).click()
      await expect(initial).toHaveValue(/业务回顾（续 1）[\s\S]*末条核对/)
      await form.getByRole("button", { name: "撤销调整" }).click()
      await initial.fill("# 下一步计划\n- 客户验收\n# 项目进展\n- 完成联调\n-12%")
      const slides = form.locator('[data-component="new-slide-preview"]')
      await expect(slides.getByRole("listitem")).toHaveCount(2)
      await slides.getByRole("button", { name: "上移第 2 页" }).click()
      await slides.getByRole("button", { name: "复制第 1 页" }).click()
      await expect(slides.getByRole("listitem")).toHaveCount(3)
      await slides.getByRole("button", { name: "删除第 2 页" }).click()
      await slides.getByRole("button", { name: "添加幻灯片" }).click()
      await slides.getByRole("button", { name: "撤销调整" }).click()
      await expect(initial).toHaveValue("# 项目进展\n- 完成联调\n-12%\n# 下一步计划\n- 客户验收")
      await slides.getByRole("button", { name: "项目进展", exact: true }).click()
      const thumbnail = slides.locator('[data-component="slide-thumbnail"]')
      await slides.getByRole("button", { name: "重点简报" }).click()
      await expect(thumbnail.locator("div")).toHaveCount(2)
      await slides.getByRole("button", { name: "左右对照" }).click()
      await expect(thumbnail.locator("div")).toHaveCount(3)
      await expect(thumbnail.locator("div").last()).toHaveText("-12%")
      await slides.getByRole("button", { name: "下一页", exact: true }).click()
      await expect(thumbnail.locator("div")).toHaveCount(2)
      await expect(thumbnail).toContainText("客户验收")
    }
    if (ext === "xlsx") {
      await initial.fill('客户,"金额')
      await expect(form.getByRole("alert")).toContainText("B2")
      await expect(page.getByRole("button", { name: "创建并打开" })).toBeDisabled()
      await initial.fill("编号\t金额\t客户\t工号\n0012\t120.50\t星河,上海\t8910\n0013\t-10.25\t新月\t8911")
      const preview = form.locator('[data-component="new-sheet-preview"]')
      await expect(preview).toContainText("3 行 × 4 列")
      await expect(preview.locator("tfoot")).toContainText("110.25")
      await preview.getByLabel("D 列保留文本").check()
      await expect(preview.locator("tfoot")).not.toContainText("17,821")
    }
    if (ext === "docx") {
      await form.getByRole("button", { name: "标题 1", exact: true }).click()
      await expect(initial).toHaveValue("# 初始内容")
      await initial.press("ControlOrMeta+End")
      await initial.press("ControlOrMeta+Enter")
      const second = form.getByLabel("分页后内容 1")
      await expect(second).toBeFocused()
      await second.fill("签署信息")
      await form.getByRole("button", { name: "移除第 1 个分页符" }).click()
      await expect(initial).toHaveValue("# 初始内容\n签署信息")
      await initial.press("ArrowRight")
      await form.getByRole("button", { name: "插入分页" }).click()
      await expect(second).toHaveValue("签署信息")
    }
    try {
      await page.getByRole("button", { name: "创建并打开" }).click()
      const editor = panel.locator("[data-office-editor-host]").locator(selector).first()
      await expect(editor).toBeVisible({ timeout: 40000 })
      if (ext === "pdf") {
        const bytes = new Uint8Array(await readFile(path))
        const pages = await readPdfText(bytes)
        expect(pages).toHaveLength(2)
        expect(pages[0]?.text).toContain("初始内容")
        expect(pages[1]?.text).toContain("末页核对")
        await panel.getByRole("button", { name: "更多 PDF 页面工具" }).click()
        const target = panel.locator('[data-action="pdf-page-input"]')
        await expect(target).toHaveAttribute("max", "2")
        await target.fill("2")
        await target.blur()
        await page.locator('[data-action="office-ribbon-tab-edit"]').click()
        await panel.locator('[data-action="pdf-find-text"]').fill("项目进展")
        await panel.locator('[data-action="pdf-replace-text"]').fill("项目完成")
        const preview = panel.locator('[data-action="pdf-preview-all"]')
        const dialog = page.getByRole("dialog", { name: "本页替换预览" })
        const count = pages[1].text.split("项目进展").length - 1
        expect(count).toBeGreaterThan(1)
        await preview.click()
        await expect(dialog).toContainText("将替换 " + count + " 处")
        await dialog.getByRole("button", { name: "取消" }).click()
        expect(new Uint8Array(await readFile(path))).toEqual(bytes)
        await preview.click()
        await dialog.getByRole("button", { name: "确认替换本页" }).click()
        const expected = [pages[0].text, pages[1].text.replaceAll("项目进展", "项目完成")]
        await expect
          .poll(async () => (await readPdfText(new Uint8Array(await readFile(path)))).map((item) => item.text))
          .toEqual(expected)
        await page.locator('[data-action="office-ribbon-tab-page"]').click()
        await expect(target).toHaveValue("2")
        await panel.locator('[data-action="pdf-page-rotate"]').click()
        await expect
          .poll(async () => {
            const pdf = await pdfEngine.open(new Uint8Array(await readFile(path)))
            return pdf.ok ? pdf.data.pages.map((item) => item.rotation ?? 0) : undefined
          })
          .toEqual([0, 90])
        const saved = await readPdfText(new Uint8Array(await readFile(path)))
        expect(saved.map((item) => item.text)).toEqual(expected)
        return
      }
      expect((await readFile(path)).subarray(0, 2).toString()).toBe("PK")
      if (ext === "docx") {
        const word = await JSZip.loadAsync(await readFile(path))
        const styles = await word.file("word/styles.xml")!.async("string")
        expect(styles).toContain('w:firstLine="480"')
        expect(styles).toContain("w:widowControl")
        expect(await word.file("word/document.xml")!.async("string")).toContain('w:val="BodyText"')
        await editor.click()
        await page.keyboard.press("ControlOrMeta+End")
        await page.keyboard.type(" edited")
      } else if (ext === "pptx") {
        await editor.fill("edited")
        await editor.blur()
      } else {
        const box = await panel
          .locator("canvas")
          .evaluateAll(
            (nodes) =>
              nodes
                .map((node) => node.getBoundingClientRect())
                .sort((a, b) => b.width * b.height - a.width * a.height)[0],
          )
        await page.mouse.dblclick(box.x + 70, box.y + 45)
        await expect(panel.locator('[data-u-comp="editor"]:focus')).toHaveCount(1)
        await page.keyboard.type("edited")
        await page.keyboard.press("Enter")
      }
      await expect(panel).toContainText("本地恢复副本已更新")
      const beforeQuote = await readFile(path)
      const select = async () => {
        if (ext === "xlsx") {
          const box = await panel
            .locator("canvas")
            .evaluateAll(
              (nodes) =>
                nodes
                  .map((node) => node.getBoundingClientRect())
                  .sort((a, b) => b.width * b.height - a.width * a.height)[0],
            )
          await page.mouse.move(box.x + 70, box.y + 45)
          await page.mouse.down()
          await page.mouse.move(box.x + 170, box.y + 70, { steps: 8 })
          await page.mouse.up()
        } else {
          await editor.click()
          await page.keyboard.press("ControlOrMeta+End")
          await page.keyboard.press("ControlOrMeta+Shift+ArrowLeft")
          await expect(editor).toBeFocused()
        }
        await panel.getByRole("button", { name: "引用选区" }).click()
      }
      const menu = page.getByRole("dialog", { name: "引用选区" })
      const chip = page.locator('[data-component="prompt-quote-item"]')
      await select()
      await expect(menu.locator("[data-office-quote-preview]")).toContainText("edited")
      if (ext === "xlsx") await expect(menu.getByRole("cell").filter({ hasText: "edited" })).toHaveCount(1)
      await expect(menu.getByRole("button", { name: "添加到对话" })).not.toHaveCSS(
        "background-color",
        "rgba(0, 0, 0, 0)",
      )
      await expect(menu.getByRole("checkbox")).toBeDisabled()
      await page.keyboard.press("Escape")
      await expect(menu).toBeHidden()
      await expect(chip).toHaveCount(0)
      if (ext === "xlsx") await panel.getByRole("button", { name: "引用选区" }).click()
      else await select()
      if (ext === "xlsx") await expect(menu).toContainText(/!A\d+:[A-Z]+\d+/)
      if (ext === "pptx") await expect(menu).toContainText("演讲者备注")
      await menu
        .getByRole("button", { name: ext === "xlsx" ? "生成公式" : ext === "pptx" ? "撰写讲稿" : "润色" })
        .click()
      const instruction = menu.getByRole("textbox")
      await expect(instruction).toHaveValue(/公式|讲稿|润色/)
      if (process.env.OFFICE_CAPTURE_SELECTION)
        await menu.screenshot({ path: process.env.OFFICE_CAPTURE_SELECTION + ext + ".png" })
      await instruction.press("End")
      await instruction.pressSequentially(" ABC")
      if (ext === "docx") await instruction.press("ControlOrMeta+Enter")
      else await menu.getByRole("button", { name: "添加到对话" }).click()
      await expect(chip).toHaveAttribute("title", /ABC.*未保存.*确认.*edited/s)
      await expect(page.locator('[data-component="prompt-input"]').first()).toBeFocused()
      expect((await readFile(path)).equals(beforeQuote)).toBe(true)
      await chip.getByRole("button").click()
      if (ext === "docx") {
        const original = await readFile(path)
        const other = await JSZip.loadAsync(original)
        const xml = await other.file("word/document.xml")!.async("string")
        expect(xml).not.toContain("edited")
        other.file("word/document.xml", xml.replace("初始内容", "外部改动"))
        await writeFile(path, await other.generateAsync({ type: "nodebuffer" }))
        await page.reload()
        await expect(panel).toContainText("原文件已变化", { timeout: 15000 })
        await expect(panel.getByRole("button", { name: "恢复到编辑器" })).toHaveCount(0)
        const download = page.waitForEvent("download")
        await panel.getByRole("button", { name: "下载草稿" }).click()
        const recovered = await JSZip.loadAsync(await readFile(await (await download).path()))
        expect(await recovered.file("word/document.xml")!.async("string")).toContain("edited")
        await writeFile(path, original)
      }
      await page.reload()
      await expect(panel.getByRole("button", { name: "恢复到编辑器" })).toBeVisible({ timeout: 15000 })
      await panel.getByRole("button", { name: "恢复到编辑器" }).click()
      await expect(editor).toBeVisible()
      if (ext === "docx") await expect(editor).toContainText("edited")
      await panel.getByRole("button", { name: "保存改动", exact: true }).click({ timeout: 10000 })
      await expect(panel.getByRole("button", { name: "已保存", exact: true })).toBeVisible()
      const zip = await JSZip.loadAsync(await readFile(path))
      const content = await Promise.all(
        zip
          .file(/^(word\/document|xl\/(sharedStrings|worksheets\/sheet\d+)|ppt\/notesSlides\/notesSlide\d+)\.xml$/)
          .map((entry) => entry.async("string")),
      )
      expect(content.join("")).toContain("edited")
      if (ext === "pptx") {
        expect(zip.file(/^ppt\/slides\/slide\d+\.xml$/)).toHaveLength(2)
        const first = await zip.file("ppt/slides/slide1.xml")!.async("string")
        expect(first.match(/<p:sp>/g)).toHaveLength(3)
        expect(first).toContain("Content 2")
        expect(first).toContain("项目进展")
        expect(first).toContain("-12%")
        expect(await zip.file("ppt/slides/slide2.xml")!.async("string")).toContain("客户验收")
        const host = panel.locator("[data-office-editor-host]")
        await host
          .getByText(/^(插入|Insert)$/)
          .first()
          .click({ timeout: 5000 })
        await host
          .getByText(/^(图表|Chart)$/)
          .first()
          .click({ timeout: 5000 })
        await page.getByRole("button", { name: /^(折线图|Line)$/ }).click({ timeout: 5000 })
        const design = host.getByRole("button", { name: /^(图表设计|Chart Design)$/ })
        await expect(design).toBeVisible()
        const editData = host.getByRole("button", { name: /^(编辑数据|Edit Data)$/ })
        if (!(await editData.isVisible())) await design.click()
        await editData.click({ timeout: 5000 })
        const chart = page.locator(".chart-data-modal")
        const amount = chart.locator('input[inputmode="decimal"]').first()
        await expect(amount).toHaveValue("4.3")
        await amount.fill("-17.25")
        await chart.locator(".btn-primary").click()
        await expect(chart).toBeHidden()
        await panel.getByRole("button", { name: "保存改动", exact: true }).click({ timeout: 10000 })
        await expect(panel.getByRole("button", { name: "已保存", exact: true })).toBeVisible()
        const savedDeck = new Uint8Array(await readFile(path))
        const charts = await readSlideCharts(savedDeck)
        expect(charts[0]?.kind).toBe("line")
        expect(charts[0]?.series[0]?.points).toHaveLength(4)
        expect(charts[0]?.series[0]?.points[0]?.value).toBe(-17.25)
        const files = await JSZip.loadAsync(savedDeck)
        const books = files.file(/^ppt\/embeddings\/[^/]+\.xlsx$/)
        expect(books).toHaveLength(1)
        const source = await readXlsxDocument(await books[0].async("uint8array"))
        expect(source.sheets[0].cells.find((cell) => cell.ref === "B2")?.value).toBe(-17.25)
      }
      if (ext === "xlsx") {
        const workbook = await readXlsxDocument(new Uint8Array(await readFile(path)))
        const values = Object.fromEntries(workbook.sheets[0].cells.map((cell) => [cell.ref, cell.value]))
        expect(values).toMatchObject({ A3: "0012", B3: 120.5, C3: "星河,上海", D3: "8910", B4: -10.25 })
        const grid = await panel
          .locator("canvas")
          .evaluateAll(
            (nodes) =>
              nodes
                .map((node) => node.getBoundingClientRect())
                .sort((a, b) => b.width * b.height - a.width * a.height)[0],
          )
        await page.mouse.click(grid.x + 70, grid.y + 45)
        await page.keyboard.press("ControlOrMeta+Home")
        for (let row = 0; row < 4; row++) await page.keyboard.press("ArrowDown")
        await page.keyboard.press("ArrowRight")
        await page.keyboard.type("=SUM(B3:B4)")
        await page.keyboard.press("Enter")
        await panel.getByRole("button", { name: "保存改动", exact: true }).click({ timeout: 10000 })
        await expect(panel.getByRole("button", { name: "已保存", exact: true })).toBeVisible()
        const saved = await readXlsxDocument(new Uint8Array(await readFile(path)))
        expect(saved.sheets[0].cells.find((cell) => cell.ref === "B5")).toMatchObject({
          formula: "SUM(B3:B4)",
          value: 110.25,
        })
      }
      await panel.getByRole("button", { name: "交给 AI", exact: true }).click()
      await expect(page.locator('[data-component="prompt-input"]').first()).toBeFocused()
      for (const [target, magic] of [
        ["PDF", "25504446"],
        ["PNG", "89504e47"],
      ]) {
        const wait = page.waitForEvent("download", { timeout: 20000 })
        await panel.getByRole("button", { name: "导出 " + target, exact: true }).click()
        const download = await wait
        const exported = await readFile(await download.path())
        expect(exported.subarray(0, 4).toString("hex")).toBe(magic)
        if (ext === "pptx" && target === "PDF") {
          const pages = await readPdfText(new Uint8Array(exported))
          expect(pages).toHaveLength(2)
          expect(pages[0].text).toContain("完成联调")
          expect(pages[0].text).toContain("-12%")
          expect(pages[0].text).not.toContain("请在演示文稿中查看原始图表")
          expect(pages[0].text).toContain("-17.25")
          expect(pages[0].text).toContain("2.8")
          expect(pages[1].text).toContain("客户验收")
        }
        if (ext === "xlsx" && target === "PDF") {
          const pages = await readPdfText(new Uint8Array(exported))
          expect(pages[0].text).toContain("110.25")
        }
        if (ext === "docx" && target === "PDF") {
          const pages = await readPdfText(new Uint8Array(exported))
          expect(pages).toHaveLength(2)
          expect(pages[0].text).toContain("初始内容")
          expect(pages[0].text).not.toContain("签署信息")
          expect(pages[1].text).toContain("签署信息")
          expect(pages[1].text).toContain("edited")
        }
      }
    } finally {
      await unlink(path).catch(() => undefined)
    }
  })
}

test("Office draft follows nested same-workspace tasks and opens the committed document", async ({ page, officeApi }) => {
  test.skip(!officeApi, "Requires the Office test backend")
  const post = async (path: string, data: object) => {
    const result = await officeApi!.request({
      url: "http://127.0.0.1:4096/" + path + "?directory=" + encodeURIComponent(root),
      method: "POST",
      headers: { "content-type": "application/json" },
      body: Buffer.from(JSON.stringify(data)).toString("base64"),
    })
    expect(result.status).toBe(200)
    return JSON.parse(Buffer.from(result.body, "base64").toString())
  }
  const currentSession = await post("session", {})
  const sessionID = currentSession.id
  const filePath = "draft-" + randomUUID().slice(0, 8) + ".docx"
  await page.addInitScript((directory) => {
    const original = window.fetch.bind(window)
    window.fetch = (input, init) => {
      if (!(input instanceof Request ? input.url : String(input)).endsWith("/global/event"))
        return original(input, init)
      return Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              window.addEventListener("office-fixture", (event) => {
                if (!(event instanceof CustomEvent)) return
                const payload = event.detail
                controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify({ directory, payload }) + "\n\n"))
              })
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        ),
      )
    }
  }, root)
  const send = (type: string, properties: object) =>
    page.evaluate(
      (detail) => {
        window.dispatchEvent(new CustomEvent("office-fixture", { detail }))
      },
      { type, properties },
    )
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto("/" + slug + "/session/" + sessionID)
  await expect(page.locator('[data-component="side-pane-frame"]')).toBeAttached({ timeout: 20000 })
  const base = { sessionID: "ses_worker", messageID: "msg_office", partID: "prt_office", field: "officeDraft" }
  const panel = page.locator('[data-pane-tab="office"]:visible')
  await send("session.status", { sessionID, status: { type: "busy" } })
  const dispatch = (child: string, parent: string, worktree?: string) => send("agent.started", {
    sessionID: child,
    parentSessionID: parent,
    agent: "office-suite_coordinator",
    description: "Office task",
    ...(worktree ? { worktree } : {}),
  })
  // A remounted panel can have the session record without the earlier agent.started event.
  await send("session.created", { info: { ...currentSession, id: "ses_coordinator", parentID: sessionID } })
  await send("session.created", { info: { ...currentSession, id: "ses_away", parentID: sessionID, directory: resolve(root, "other-project") } })
  await dispatch("ses_worker", "ses_coordinator")
  await dispatch("ses_isolated", sessionID, resolve(root, "isolated"))
  await send("message.part.delta", { ...base, sessionID: "ses_other", delta: '{"title":"另一任务"}' })
  await send("message.part.delta", { ...base, sessionID: "ses_away", delta: '{"title":"其他目录"}' })
  await send("message.part.delta", { ...base, sessionID: "ses_isolated", delta: '{"title":"隔离任务"}' })
  await send("message.part.delta", { ...base, delta: '{"title":"经营情况","sections":[{"text":"季度营收' })
  await expect(panel).toContainText("季度营收")
  await expect(panel).not.toContainText("另一任务")
  await expect(panel).not.toContainText("其他目录")
  await expect(panel).not.toContainText("隔离任务")
  await send("message.part.delta", { ...base, delta: '增长"}]}' })
  await expect(panel).toContainText("季度营收增长")
  try {
    await post("office/document-create", { path: filePath, title: "经营情况", body: "季度营收增长" })
    await send("message.part.updated", {
      part: {
        type: "tool",
        tool: "office_document_create",
        sessionID: base.sessionID,
        messageID: base.messageID,
        id: base.partID,
        callID: "create",
        state: {
          status: "completed",
          input: { filePath },
          output: "ok",
          metadata: {},
          title: filePath,
          time: { start: Date.now(), end: Date.now() },
        },
      },
    })
    await send("session.status", { sessionID, status: { type: "idle" } })
    const editor = panel
      .locator("[data-office-editor-host] [contenteditable]")
      .filter({ hasText: "季度营收增长" })
      .first()
    await expect(editor).toBeVisible({ timeout: 20000 })
    await editor.click()
    await page.keyboard.press("ControlOrMeta+End")
    await page.keyboard.type(" local change")
    await expect(panel.getByRole("button", { name: "保存改动", exact: true })).toBeVisible()
    const disk = resolve(root, filePath)
    const update = await JSZip.loadAsync(await readFile(disk))
    const body = await update.file("word/document.xml")!.async("string")
    update.file("word/document.xml", body.replace("季度营收增长", "外部版本"))
    const changed = await update.generateAsync({ type: "nodebuffer" })
    await writeFile(disk, changed)
    await send("file.watcher.updated", { file: disk, event: "change" })
    await expect(panel).toContainText("原文件已更新")
    await expect(editor).toContainText("local change")
    const download = page.waitForEvent("download")
    await panel.getByRole("button", { name: "下载磁盘版本" }).click()
    expect(await readFile(await (await download).path())).toEqual(changed)
  } finally {
    await unlink(resolve(root, filePath)).catch(() => undefined)
  }
})
