import { describe, expect, test } from "bun:test"
import { BUILTIN_EXTENSIONS } from "./builtin-extensions-data"
import { extensionConfigPatch, extensionEnabled, type ExtensionConfigView } from "./extension-config"

const skill = BUILTIN_EXTENSIONS.find((item) => item.id === "skill-tools")!
const browser = BUILTIN_EXTENSIONS.find((item) => item.id === "browser-use")!
const computer = BUILTIN_EXTENSIONS.find((item) => item.id === "computer-use")!
const androidEmulator = BUILTIN_EXTENSIONS.find((item) => item.id === "android-emulator-agent-skill")!

describe("extensionEnabled", () => {
  test("技能型扩展默认开，出现在 skills.disabled 里才算关", () => {
    expect(extensionEnabled({}, skill)).toBe(true)
    expect(extensionEnabled({ skills: { disabled: ["find-skills"] } }, skill)).toBe(false)
    // 别的技能被关掉不影响这个扩展
    expect(extensionEnabled({ skills: { disabled: ["office-ppt"] } }, skill)).toBe(true)
  })

  test("Android emulator Agent skill is bundled and enabled by default", () => {
    expect(androidEmulator.skills).toEqual(["android-emulator_android-testing"])
    expect(extensionEnabled({}, androidEmulator)).toBe(true)
    expect(extensionEnabled({ skills: { disabled: ["android-emulator_android-testing"] } }, androidEmulator)).toBe(
      false,
    )
  })

  test("浏览器默认开，只有显式 enabled:false 才关", () => {
    expect(extensionEnabled({}, browser)).toBe(true)
    expect(extensionEnabled({ browser: { enabled: false } }, browser)).toBe(false)
    expect(extensionEnabled({ browser: { enabled: true } }, browser)).toBe(true)
  })

  test("电脑控制默认关，必须显式打开", () => {
    expect(extensionEnabled({}, computer)).toBe(false)
    expect(extensionEnabled({ experimental: { computer_control: true } }, computer)).toBe(true)
  })
})

describe("extensionConfigPatch", () => {
  test("开关技能只改对应的技能名，保留其它已关闭项", () => {
    const config: ExtensionConfigView = { skills: { disabled: ["office-ppt", "wxgzh-ops"] } }
    const off = extensionConfigPatch(config, skill, false) as { skills: { disabled: string[] } }
    expect(new Set(off.skills.disabled)).toEqual(new Set(["office-ppt", "wxgzh-ops", "find-skills", "skill-creator"]))
    const on = extensionConfigPatch(off as ExtensionConfigView, skill, true) as { skills: { disabled: string[] } }
    expect(new Set(on.skills.disabled)).toEqual(new Set(["office-ppt", "wxgzh-ops"]))
  })

  test("补丁能把自己读回来", () => {
    const off = extensionConfigPatch({}, browser, false) as ExtensionConfigView
    expect(extensionEnabled(off, browser)).toBe(false)
    const on = extensionConfigPatch(off, browser, true) as ExtensionConfigView
    expect(extensionEnabled(on, browser)).toBe(true)
  })
})

describe("内置扩展目录", () => {
  test("id 唯一，技能型扩展都写了要关闭的技能名", () => {
    const ids = BUILTIN_EXTENSIONS.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const item of BUILTIN_EXTENSIONS) {
      if (item.toggle !== "skills") continue
      expect(item.skills?.length ?? 0).toBeGreaterThan(0)
    }
  })

  test("内置技能扩展绑定自身技能，关掉不会影响其它配置", () => {
    const tools = BUILTIN_EXTENSIONS.find((item) => item.id === "skill-tools")!
    const browserItem = BUILTIN_EXTENSIONS.find((item) => item.id === "browser-use")!
    const off = extensionConfigPatch({}, tools, false) as ExtensionConfigView
    expect(extensionEnabled(off, tools)).toBe(false)
    expect(extensionEnabled(off, browserItem)).toBe(true)
  })
})
