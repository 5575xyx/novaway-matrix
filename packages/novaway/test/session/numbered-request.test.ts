import { expect, test } from "bun:test"
import { checklistLinks, criterionIssues, requestContract, requestCriteria, requestedTests } from "../../src/session/goal-criteria"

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
