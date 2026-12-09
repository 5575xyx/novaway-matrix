import { describe, expect, test } from "bun:test"
import { officePptTemplates } from "./office-export"
import { officePptTemplateIDs } from "./office-ppt-template-ids"
import { officePptTemplateName, officePptTemplateNames } from "./office-ppt-template-names"

describe("officePptTemplateIDs", () => {
  test("stays aligned with the full Office template catalog", () => {
    expect([...officePptTemplateIDs].sort()).toEqual(officePptTemplates.map((template) => template.id).sort())
    expect(JSON.stringify(Object.entries(officePptTemplateNames).sort())).toBe(
      JSON.stringify(officePptTemplates.map((template) => [template.id, template.name]).sort()),
    )
  })

  test("resolves default, custom, and built-in template labels", () => {
    expect(officePptTemplateName("auto")).toBe("自动匹配")
    expect(officePptTemplateName({ name: "自定义模板" })).toBe("自定义模板")
    expect(officePptTemplateName("tech")).toBe(officePptTemplateNames.tech)
  })
})
