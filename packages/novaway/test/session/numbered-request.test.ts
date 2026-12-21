import { expect, test } from "bun:test"
import { checklistLinks, criterionIssues, requestContract, requestCriteria, requestIdentity, requestedTests } from "../../src/session/goal-criteria"
import { refinesTaskScope } from "../../src/workflow/guard"

test("Chinese ordinal edits preserve sibling tasks and reject ambiguous changes", () => {
  const initial = "1. 实现导出。2. 保留排序。3. 运行 bun test"
  const change = "取消第一点；请把第二条改成保留第十条记录，第三项改为运行 npm test"
  expect(refinesTaskScope(change)).toBe(true)
  const revised = requestContract("r", [initial, change, "继续"])
  expect(revised.criteria.map((item) => item.text)).toEqual(["保留第十条记录", "运行 npm test"])
  expect(requestedTests(revised.activeText).map((entry) => entry.runner)).toEqual(["npm test"])
  const conflict = [initial, "第二点改为保留排序；第2项改为取消排序", "第十二条改为搜索"]
  expect(requestContract("r", conflict).unresolved).toEqual([2, 12])
  expect(requestContract("r", [...conflict, "撤回第十二点待确认修改", "第二条改为保留排序"]).unresolved).toEqual([])
  for (const text of ["第零点改为搜索", "第二点改为搜索吗？", "示例：第二点改为搜索", "删除第二条记录", "取消第一点；第二点改为登录吗"]) {
    expect(refinesTaskScope(text)).toBe(false)
  }
})

test("inline lists retain all six outcomes and allow targeted corrections", () => {
  const text = "1. 理解需求。2. 拆解任务。3. 持续推进。4. 切换方案。5. 运行 bun test。6. 学习偏好。按照这6点继续进行改进"
  const lines = text.replaceAll(/。(?!按照)/g, "。\n")
  expect(requestCriteria("r", text)).toHaveLength(6)
  expect(requestIdentity(text)).toBe(requestIdentity(lines))
  expect(requestIdentity(text)).not.toBe(requestIdentity(lines.replace("学习", "忘记")))
  const revised = requestContract("v2", [text, "第5项改为运行 npm test", "继续"])
  expect(revised.criteria[4].text).toBe("运行 npm test")
  expect(revised.activeText).not.toContain("bun test")
  expect(requestCriteria("r", text.replace("3.", "4."))).toEqual([])
  expect(requestCriteria("r", "1. 更新版本。2.3.1。2. 保留配置")).toHaveLength(2)
  expect(requestCriteria("r", "1. 修改“示例。2. 删除配置”")).toEqual([])
})

test("only unique unchanged checklist links survive renumbering and old results never pass", () => {
  const initial = "验收标准：\n1. 导出\n2. 搜索\n3. 排序\n4. 排序\n5. 运行 bun test"
  const before = requestCriteria("r1", initial)
  const after = requestContract("r2", [initial, "取消第1项要求；第5项改为运行 npm test"]).criteria
  expect([...checklistLinks(before, after)]).toEqual([[before[1].id, after[0].id]])
  expect(criterionIssues(after, [{ criterion: before[1].id, quote: "search passed" }])).toContain("unknown or outdated criterion")
})

test("binds outcome lists with a trailing instruction and applies corrections in original order", () => {
  const items = ["听得懂：理解需求。", "会规划：拆解任务。", "能坚持：持续推进。", "会纠错：切换方案。", "交得好：运行 bun test。", "会成长：学习偏好。"]
  const list = items.map((item, i) => (i + 1) + ". " + item).join("\r\n")
  const initial = list + "按照这6点继续进行改进"
  expect(requestCriteria("r", initial)).toHaveLength(6)
  expect(requestCriteria("r", list + "\n按以上六项要求执行")).toHaveLength(6)
  const revised = requestContract("v2", [initial, "第5项改为运行 npm test", "按照前面的改进建议继续改进吧"])
  expect(revised.criteria[4].text).toBe("运行 npm test")
  expect(requestedTests(revised.activeText).map((entry) => entry.runner)).toEqual(["npm test"])
  expect(revised.activeText).not.toContain("改进建议")
  expect(requestCriteria("r", list + "按照这5点继续进行改进")).toEqual([])
})

test("recognizes direct numbered tasks without promoting questions, examples or broken numbering", () => {
  for (const text of ["1、实现导出\n2、保留排序", "1. Add export\n2. Keep filters", "1) 修复登录\n2) 运行 bun test"])
    expect(requestCriteria("r", text)).toHaveLength(2)
  for (const text of [
    "1. 修改登录\n3. 运行 bun test", "1. 修改登录\n2. 删除账号吗？", "1. 导出\n2. 登录",
    "示例：\n1. 修改登录\n2. 运行 bun test", "> 1. 修改登录\n> 2. 删除账户", "1. 修改登录\n2. 如果失败就删除",
  ]) expect(requestCriteria("r", text)).toEqual([])
})
