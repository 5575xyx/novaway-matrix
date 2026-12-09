import { describe, expect, it } from "bun:test"
import { createMarkedParser } from "./marked-parser"

describe("deferred Markdown parser", () => {
  const parser = createMarkedParser()

  it("preserves application link and note rendering", async () => {
    const html = await parser.parse("[link](https://example.com)\n\n[^a]: note\n\nref[^a]")

    expect(html).toContain('class="external-link"')
    expect(html).toContain('class="md-footnote-ref"')
    expect(html).toContain("note")
  })

  it("enables math rendering on demand", async () => {
    await parser.enableMath()
    const html = await parser.parse("$x^2$")

    expect(html).toContain("katex")
  })
})
