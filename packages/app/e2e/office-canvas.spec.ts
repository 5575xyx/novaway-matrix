import { expect, test } from "./office-test"
import { readFile, unlink, writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import { randomUUID } from "node:crypto"
import JSZip from "jszip"
import { pdfEngine, readPdfText } from "../../core/src/office/pdf/engine"
import { readXlsxDocument } from "../../core/src/office/engine/xlsx"

test.use({ channel: "chrome", video: "off", trace: "off" })
const root = resolve(process.cwd(), "e2e", "fixtures")
const slug = Buffer.from(root).toString("base64url")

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

test("Office draft follows only this session and opens the committed document", async ({ page, officeApi }) => {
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
  const sessionID = (await post("session", {})).id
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
  const base = { sessionID, messageID: "msg_office", partID: "prt_office", field: "officeDraft" }
  const panel = page.locator('[data-pane-tab="office"]:visible')
  await send("session.status", { sessionID, status: { type: "busy" } })
  await send("message.part.delta", { ...base, sessionID: "ses_other", delta: '{"title":"另一任务"}' })
  await send("message.part.delta", { ...base, delta: '{"title":"经营情况","sections":[{"text":"季度营收' })
  await expect(panel).toContainText("季度营收")
  await expect(panel).not.toContainText("另一任务")
  await send("message.part.delta", { ...base, delta: '增长"}]}' })
  await expect(panel).toContainText("季度营收增长")
  try {
    await post("office/document-create", { path: filePath, title: "经营情况", body: "季度营收增长" })
    await send("message.part.updated", {
      part: {
        type: "tool",
        tool: "office_document_create",
        sessionID,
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
