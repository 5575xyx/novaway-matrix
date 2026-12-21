import { expect, test } from "bun:test"
import {
  isExcludedPath,
  isHtmlPath,
  relativeToWorkspace,
  resolveWorkspacePath,
  shouldAutoOpenHtml,
} from "./preview-sources"

test("识别 HTML 扩展名，大小写不敏感", () => {
  expect(isHtmlPath("index.html")).toBe(true)
  expect(isHtmlPath("Index.HTML")).toBe(true)
  expect(isHtmlPath("C:/work/demo.htm")).toBe(true)
  expect(isHtmlPath("page.xhtml")).toBe(true)
  expect(isHtmlPath("page.html/")).toBe(true)
  expect(isHtmlPath("app.js")).toBe(false)
  expect(isHtmlPath("html")).toBe(false)
  expect(isHtmlPath(".html")).toBe(false)
  expect(isHtmlPath("")).toBe(false)
})

test("构建产物与依赖目录被排除", () => {
  expect(isExcludedPath(".novaway/skill-usage.json")).toBe(true)
  expect(isExcludedPath(".novaway\\skill-usage.json.74682a29-0871-4c2e-925b-d0ee90ca5bc5.tmp")).toBe(true)
  expect(isExcludedPath("reports/skill-usage.json")).toBe(false)
  expect(isExcludedPath("node_modules/lib/index.html")).toBe(true)
  expect(isExcludedPath("src/pages/node_modules/index.html")).toBe(true)
  expect(isExcludedPath(".git/hooks/index.html")).toBe(true)
  expect(isExcludedPath(".\\git\\hooks\\index.html")).toBe(true)
  expect(isExcludedPath("src/.git/index.html")).toBe(true)
  expect(isExcludedPath("src/./git/index.html")).toBe(true)
  expect(isExcludedPath("dist/index.html")).toBe(true)
  expect(isExcludedPath(".next/static/index.html")).toBe(true)
  expect(isExcludedPath("src/index.html")).toBe(false)
  expect(isExcludedPath("distribution/index.html")).toBe(false)
})

test(".novaway 内部状态被排除，用户可见产物保留", () => {
  expect(isExcludedPath(".novaway/da2781438eac90e82a5f2171b4d5925689e")).toBe(true)
  expect(isExcludedPath(".novaway\\da2781438eac90e82a5f2171b4d5925689e")).toBe(true)
  expect(isExcludedPath("E:/work/demo/.novaway/da2781438eac90e82a5f2171b4d5925689e")).toBe(true)
  expect(isExcludedPath(".novaway/curator-state.json")).toBe(true)
  expect(isExcludedPath(".novaway/.gitignore")).toBe(true)
  expect(isExcludedPath(".novaway/channels/state.json")).toBe(true)
  expect(isExcludedPath(".novaway/workflows/saved.dwf.ts")).toBe(true)
  expect(isExcludedPath(".novaway/office/platform.json")).toBe(true)
  expect(isExcludedPath(".novaway/office/artifacts/abc/v1/report.docx")).toBe(true)
  expect(isExcludedPath(".novaway/office/ppt-work/deck/slide.json")).toBe(true)
  expect(isExcludedPath(".novaway/browser/profile/Cookies")).toBe(true)
  expect(isExcludedPath(".novaway/browser/evidence")).toBe(true)
  expect(isExcludedPath(".novaway/plans/notes.txt")).toBe(true)

  expect(isExcludedPath(".novaway/office/documents/report.docx")).toBe(false)
  expect(isExcludedPath("E:/work/demo/.novaway/office/ppt/deck.pptx")).toBe(false)
  expect(isExcludedPath(".novaway/office/data/table.xlsx")).toBe(false)
  expect(isExcludedPath(".novaway/plans/2026-12-21-plan.md")).toBe(false)
  expect(isExcludedPath(".novaway/browser/evidence/shot.png")).toBe(false)
  expect(isExcludedPath("src/.novaway-like/config.ts")).toBe(false)
})

test("相对路径按工作区拼接，绝对路径原样保留", () => {
  expect(resolveWorkspacePath("src/index.html", "E:/work/demo")).toBe("E:/work/demo/src/index.html")
  expect(resolveWorkspacePath("src/index.html", "E:/work/demo/")).toBe("E:/work/demo/src/index.html")
  expect(resolveWorkspacePath("index.html", "E:\\work\\demo")).toBe("E:\\work\\demo/index.html")
  expect(resolveWorkspacePath("C:/abs/index.html", "E:/work/demo")).toBe("C:/abs/index.html")
  expect(resolveWorkspacePath("/Users/foo/index.html", "E:/work/demo")).toBe("/Users/foo/index.html")
  expect(resolveWorkspacePath("\\\\server\\share\\index.html", "E:/work/demo")).toBe("\\\\server\\share\\index.html")
  expect(resolveWorkspacePath("   src/a.html  ", "E:/work/demo")).toBe("E:/work/demo/src/a.html")
  expect(resolveWorkspacePath("  ", "E:/work/demo")).toBe("")
})

test("绝对路径转工作区相对路径", () => {
  expect(relativeToWorkspace("E:/work/demo/src/index.html", "E:/work/demo")).toBe("src/index.html")
  expect(relativeToWorkspace("E:\\work\\demo\\src\\index.html", "E:/work/demo")).toBe("src/index.html")
  expect(relativeToWorkspace("E:/work/demo/src/index.html", "E:\\work\\demo\\")).toBe("src/index.html")
  // 不在工作区内：原样返回，交给上层展示
  expect(relativeToWorkspace("C:/other/index.html", "E:/work/demo")).toBe("C:/other/index.html")
  expect(relativeToWorkspace("/Users/foo/x.html", "E:/work/demo")).toBe("/Users/foo/x.html")
})

test("综合判定：新增 HTML 自动打开，被排除的不动", () => {
  expect(shouldAutoOpenHtml("src/pages/index.html")).toBe(true)
  expect(shouldAutoOpenHtml("dist/index.html")).toBe(false)
  expect(shouldAutoOpenHtml("src/app.js")).toBe(false)
  expect(shouldAutoOpenHtml("node_modules/vue/dist/index.html")).toBe(false)
})
