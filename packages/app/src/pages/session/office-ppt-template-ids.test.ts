import { describe, expect, test } from "bun:test"
import { officePptTemplates } from "./office-export"
import { officePptDefaultAccent, officePptTemplateAccent, officePptTemplateAccents } from "./office-ppt-template-colors"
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
    expect(officePptTemplateName("auto")).toBe("PPT制作")
    expect(officePptTemplateName({ name: "自定义模板" })).toBe("自定义模板")
    expect(officePptTemplateName("tech")).toBe(officePptTemplateNames.tech)
  })

  test("uses the PowerPoint accent by default and follows the selected template", () => {
    expect(officePptTemplateAccent("auto")).toBe(officePptDefaultAccent)
    expect(
      officePptTemplateAccent({
        id: "custom",
        name: "自定义模板",
        description: "自定义配色",
        visual: {
          coverBg: "111111",
          coverBand: "242424",
          coverTitle: "FFFFFF",
          coverText: "E6E6E6",
          pageBg: "FFFFFF",
          side: "111111",
          card: "F7F7F7",
          cardLine: "D9D9D9",
          title: "111111",
          text: "242424",
          muted: "666666",
          accent: "FD7536",
          accent2: "FFB38A",
          accentLight: "FFF0E8",
        },
      }),
    ).toBe("#FD7536")
    expect(officePptTemplateAccent("pptx-swiss-grid")).toBe("#E44226")
    expect(Object.keys(officePptTemplateAccents).sort()).toEqual([...officePptTemplateIDs].sort())
    expect(new Set(Object.values(officePptTemplateAccents)).size).toBeGreaterThan(20)
  })
})
