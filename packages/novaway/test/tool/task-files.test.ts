import { expect, test } from "bun:test"
import { symlink } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { taskInputFiles } from "../../src/tool/task-files"
import { tmpdir } from "../fixture/fixture"

test("business handoff resolves Chinese punctuation and quoted paths only once", async () => {
  await using tmp = await tmpdir()
  const report = path.join(tmp.path, "季度 报告.docx")
  const notes = path.join(tmp.path, "纪要.md")
  await Bun.write(report, "report")
  await Bun.write(notes, "minutes")
  await Bun.write(path.join(tmp.path, "example.com"), "ignored")
  const parts = await taskInputFiles(
    '阅读@“季度 报告.docx”、@纪要.md，核对 @"./季度 报告.docx" 和 @./纪要.md。联系地址 name@example.com',
    tmp.path,
    () => true,
  )
  expect(parts).toEqual([
    { type: "file", url: pathToFileURL(report).href, filename: "季度 报告.docx", mime: "text/plain" },
    { type: "file", url: pathToFileURL(notes).href, filename: "纪要.md", mime: "text/plain" },
  ])
})

test("business handoff checks the project boundary and read permission on both sides of a directory link", async () => {
  await using tmp = await tmpdir()
  const project = path.join(tmp.path, "project")
  const sibling = path.join(tmp.path, "sibling")
  const privateDir = path.join(project, "private")
  await Bun.write(path.join(sibling, "other.txt"), "other project")
  await Bun.write(path.join(privateDir, "internal.txt"), "restricted")
  const link = process.platform === "win32" ? "junction" : "dir"
  await symlink(sibling, path.join(project, "outside"), link)
  await symlink(privateDir, path.join(project, "alias"), link)
  const parts = await taskInputFiles(
    "@../sibling/other.txt @outside/other.txt @private/internal.txt @alias/internal.txt @missing.docx",
    project,
    (file) => !file.startsWith("private" + path.sep),
  )
  expect(parts).toHaveLength(5)
  expect(parts.every((part) => part.type === "text" && part.synthetic && part.text.includes("未附加项目文件"))).toBe(
    true,
  )
  expect(JSON.stringify(parts)).not.toContain(tmp.path)
})
