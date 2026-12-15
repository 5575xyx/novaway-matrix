import { describe, expect, it } from "bun:test"
import { getHighlighter, highlightCode } from "./marked-highlighter"

describe("markdown highlighter", () => {
  it("shares a themed highlighter and highlights a supported language", async () => {
    expect(getHighlighter()).toBe(getHighlighter())

    const html = await highlightCode("const answer = 42", "typescript")

    expect(html).toContain("<pre")
    expect(html).toContain("shiki")
    expect(html).toContain('data-language="typescript"')
    expect(html).toContain("const")
    expect(html).not.toContain("tabindex")
  })

  it("falls back to plain text for unsupported languages", async () => {
    const html = await highlightCode("<plain text>", "not-a-real-language")

    expect(html).toContain("plain text")
    expect(html).toContain('data-language="text"')
  })
})
