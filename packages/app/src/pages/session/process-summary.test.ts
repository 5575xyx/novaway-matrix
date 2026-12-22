import { expect, test } from "bun:test"
import { processCount, processSummary } from "./process-summary"

const bash = (command: string, description = "") => ({ tool: "bash", state: { input: { command, description } } })

test("summarizes distinct actions instead of counting shell calls", () => {
  expect(processSummary([bash("python -c \"import importlib.util; print(importlib.util.find_spec('pptx'))\"")], "zh"))
    .toBe("检查 Python 依赖")
  const steps = [
    bash("pip install matplotlib -q 2>&1 | tail -2"),
    ...["pptx", "xlsx", "docx"].map((ext) => bash("python -c \"\nreport.save('report." + ext + "')\"")),
  ]
  expect(processCount(steps, "zh")).toBe("4 条命令")
  expect(processSummary(steps, "zh")).toBe("安装 matplotlib · 生成 PPT、Excel、Word")
})

test("uses task descriptions once and keeps the file name without its directory", () => {
  const check = bash("bun test", "验证目录检索")
  const edit = { tool: "edit", state: { input: { filePath: "C:\\workspace\\delivery.test.ts" } } }
  expect(processCount([check, check, edit], "zh")).toBe("3 项操作")
  expect(processCount([edit, edit], "zh", 1)).toBe("1 个文件")
  expect(processSummary([check, check, edit], "zh")).toBe("验证目录检索 · 编辑 delivery.test.ts")
  expect(processSummary([bash("bun run build", "Build desktop")], "en")).toBe("Build desktop")
})

test("does not promote raw commands, credentials or script output into titles", () => {
  const command = "python run.py --token secret"
  expect(processSummary([bash(command, command), bash(command, "token=private")], "zh")).toBe("")
  expect(processSummary([bash("bun test")], "zh")).toBe("运行测试")
})

test("Office summaries separate retries from delivery and omit paths and private fields", () => {
  const create = {
    tool: "office_document_create",
    state: { input: { filePath: "C:\\private\\试卷.docx", sections: [{ text: "题目" }], password: "secret" } },
  }
  const read = { tool: "office_document_read", state: create.state }
  expect(processSummary([create, create, read], "zh")).toBe("新建 试卷.docx · 读取 试卷.docx")
  expect(processCount([create, create, read], "zh")).toBe("3 项操作")
})
