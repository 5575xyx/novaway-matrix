import { describe, expect, test } from "bun:test"
import { buildWindowsToastXml } from "./windows-toast"

describe("buildWindowsToastXml", () => {
  test("renders a question with context, app logo, and an action", () => {
    const xml = buildWindowsToastXml({
      title: "需要你回复",
      body: "简短问候（global-chat）正在等待你的答复\n旧版整段正文",
      presentation: {
        context: "简短问候（global-chat）正在等待你的答复",
        detail: '测试 question 工具：这是 question 工具的测试提问：你觉得这个交互界面 <方案 A> & "方案 B"？',
        actionLabel: "前往任务",
      },
      iconUrl: "file:///C:/Users/Test/App%20Data/icon.png?a=1&b=2",
    })

    expect(xml).toContain('<binding template="ToastGeneric">')
    expect(xml).toContain('<image placement="appLogoOverride" hint-crop="circle"')
    expect(xml).toContain('src="file:///C:/Users/Test/App%20Data/icon.png?a=1&amp;b=2"')
    expect(xml).toContain('<text hint-maxLines="1">需要你回复</text>')
    expect(xml).toContain(
      "测试 question 工具：这是 question 工具的测试提问：你觉得这个交互界面 &lt;方案 A&gt; &amp; &quot;方案 B&quot;？",
    )
    expect(xml).toContain(
      '<text placement="attribution" hint-maxLines="1">简短问候（global-chat）正在等待你的答复</text>',
    )
    expect(xml).toContain('<action content="前往任务" arguments="open" activationType="foreground"/>')
    expect(xml).not.toContain("旧版整段正文")
  })

  test("keeps simple notifications compact and escapes all user text", () => {
    const xml = buildWindowsToastXml({
      title: 'Permission <required> & "review"',
      body: "A & B\n\n  C\u0007 D  ",
    })

    expect(xml).toContain("Permission &lt;required&gt; &amp; &quot;review&quot;")
    expect(xml).toContain("A &amp; B\nC D")
    expect(xml).not.toContain("appLogoOverride")
    expect(xml).not.toContain("attribution")
    expect(xml).not.toContain("<actions>")
  })

  test("bounds long text before handing it to Windows", () => {
    const xml = buildWindowsToastXml({
      title: "x".repeat(100),
      body: "长".repeat(300),
      presentation: { context: "a".repeat(200), actionLabel: "label".repeat(10) },
    })
    const textNodes = [...xml.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1])

    expect(Array.from(textNodes[0]).length).toBe(80)
    expect(Array.from(textNodes[1]).length).toBe(220)
    expect(Array.from(textNodes[2]).length).toBe(120)
    expect(textNodes[1].endsWith("…")).toBe(true)
    expect(xml).toContain('content="labellabellabellabellab…"')
  })
})
