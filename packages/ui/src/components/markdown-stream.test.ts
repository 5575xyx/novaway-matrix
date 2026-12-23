import { describe, expect, spyOn, test } from "bun:test"
import { marked } from "marked"
import { plainHistoryHTML, plainParagraphText, plainStreamingRender, stream } from "./markdown-stream"

describe("markdown stream", () => {
  test("first-paint history paragraphs match the parser and defer ambiguous syntax", async () => {
    for (const text of ["历史记录第一段。\n\n第二段。", "Alice's text & Bob's text.", 'Reply with "quotes".']) {
      expect(plainHistoryHTML(text)).toBe(await marked.parse(text))
    }
    for (const text of [
      "Title\n===",
      "One\n\n    code",
      "Paragraph\n\n1. list",
      "Text\n\n- bullet",
      "Use $x$",
      "Text &amp; more",
      "See www.example.com",
      "See https://example.com",
      "Mail hello@example.org",
      "Read [[wiki]]",
      "Example **bold**",
      "Example <img src=x>",
      "Hard  \nbreak",
      "x".repeat(8193),
    ])
      expect(plainHistoryHTML(text)).toBeUndefined()
  })

  test("keeps a completed top-level fence stable as the following paragraph grows", () => {
    const head = "Intro\n\n~~~ts\nlet x\n~~~"
    for (const tail of ["\nSummary", "\r\n\r\nSummary **more"]) {
      const blocks = stream(head + tail, true)
      expect(blocks[0]).toEqual({ raw: head, src: head, mode: "full" })
      expect(blocks[1]?.raw).toBe(tail)
      expect(blocks[1]?.src).toBe(tail.includes("*") ? tail + "**" : tail)
    }
    expect(stream("- item\n\n  ~~~ts\n  let x\n  ~~~\n\n  summary", true)).toHaveLength(1)
    expect(stream(head + "\n\n[ref]: https://example.org\n\n[ref]", true)).toHaveLength(1)
    expect(stream(head + "\n\nSummary", false)).toHaveLength(1)
  })

  test("previews only long open fences and escapes code and untrusted language metadata", () => {
    const body = "a\n".repeat(50) + "</code><img src=x>&"
    const open = 'before\n\n~~~js" onclick="alert(1)\n' + body
    const blocks = stream(open, true)
    expect(blocks[0]?.preview).toBeUndefined()
    expect(blocks[1]?.preview).toBe(
      '<pre class="shiki" data-language="js"><code>' + "a\n".repeat(50) + "&lt;/code&gt;&lt;img src=x&gt;&amp;</code></pre>",
    )
    expect(stream(open + "\n~~~", true).at(-1)?.preview).toBeUndefined()
    expect(stream(open, false)[0]?.preview).toBeUndefined()
    expect(stream("~~~ts\n" + "x".repeat(2048), true)[0]?.preview).toContain("data-language=\"ts\"")
  })

  test("splits stable plain paragraphs so later deltas only reparse the live tail", async () => {
    const text = "First completed paragraph.\n\nSecond paragraph still streaming"
    const blocks = stream(text, true)
    expect(blocks).toEqual([
      { raw: "First completed paragraph.\n\n", src: "First completed paragraph.\n\n", mode: "full" },
      { raw: "Second paragraph still streaming", src: "Second paragraph still streaming", mode: "live" },
    ])
    const rendered = await Promise.all(blocks.map((block) => Promise.resolve(marked.parse(block.src))))
    expect(rendered.join("")).toBe(await Promise.resolve(marked.parse(text)))
  })

  test("returns a single safe prose paragraph without running Markdown healing", () => {
    const text = "A single plain streaming paragraph with no Markdown syntax."
    expect(stream(text, true)).toEqual([{ raw: text, src: text, mode: "live" }])
  })

  test("recognizes plain streaming paragraphs that can bypass tokenization and sanitization", async () => {
    const text = "A & useful paragraph\nwith a second line."
    const plain = plainParagraphText(text)
    expect(plain).toBe("A & useful paragraph\nwith a second line.")
    const escaped = plain!
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;")
    expect(`<p>${escaped}</p>\n`).toBe(await Promise.resolve(marked.parse(plain!)))
    expect(plainStreamingRender(text)?.html).toBe(await Promise.resolve(marked.parse(text)))
    const paragraphs = "First paragraph.\n\nSecond paragraph with & safely escaped."
    const render = plainStreamingRender(paragraphs)
    expect(render?.html).toBe(await Promise.resolve(marked.parse(paragraphs)))
    expect(render?.paragraphCount).toBe(2)
    expect(render?.tailText).toBe("Second paragraph with & safely escaped.")
    const extended = plainStreamingRender(`${paragraphs} More text`, render)
    expect(extended?.stableHtml).toBe(render?.stableHtml)
    expect(extended?.tailText).toBe("Second paragraph with & safely escaped. More text")
    expect(extended?.html).toBe(await Promise.resolve(marked.parse(`${paragraphs} More text`)))
    expect(plainParagraphText("Read https://example.com for details.")).toBeUndefined()
    expect(plainParagraphText("Mail hello@example.com for details.")).toBeUndefined()
    expect(plainParagraphText("Use **emphasis** here.")).toBeUndefined()
    expect(plainStreamingRender("Use &copy; entities.")).toBeUndefined()
    expect(plainStreamingRender(" leading whitespace")).toBeUndefined()
    expect(plainStreamingRender("Hard  \nbreak")).toBeUndefined()
    expect(plainStreamingRender("Escaped \\*markdown\\*.")).toBeUndefined()
  })

  test("appends safe streamed prose without rescanning or re-escaping the existing tail", async () => {
    const initial = "Long session streaming answer"
    const first = plainStreamingRender(initial)
    expect(first?.tailAppendSafe).toBe(true)

    const extendedText = `${initial} streamed-0;`
    const extended = plainStreamingRender(extendedText, first)
    expect(extended?.tailText).toBe(extendedText)
    expect(extended?.tailHtml).toBe(extendedText)
    expect(extended?.html).toBe(await Promise.resolve(marked.parse(extendedText)))

    const withPunctuation = `${extendedText}.`
    const punctuated = plainStreamingRender(withPunctuation, extended)
    expect(punctuated?.tailAppendSafe).toBe(false)
    expect(punctuated?.html).toBe(await Promise.resolve(marked.parse(withPunctuation)))
  })

  test("does not split paragraphs containing markdown syntax", () => {
    const text = "First paragraph with **emphasis**.\n\nSecond paragraph"
    expect(stream(text, true)).toEqual([{ raw: text, src: text, mode: "live" }])
  })

  test("heals incomplete emphasis while streaming", () => {
    expect(stream("hello **world", true)).toEqual([{ raw: "hello **world", src: "hello **world**", mode: "live" }])
    expect(stream("say `code", true)).toEqual([{ raw: "say `code", src: "say `code`", mode: "live" }])
  })

  test("keeps incomplete links non-clickable until they finish", () => {
    expect(stream("see [docs](https://example.com/gu", true)).toEqual([
      { raw: "see [docs](https://example.com/gu", src: "see docs", mode: "live" },
    ])
  })

  test("splits an unfinished trailing code fence from stable content", () => {
    expect(stream("before\n\n```ts\nconst x = 1", true)).toEqual([
      { raw: "before\n\n", src: "before\n\n", mode: "live" },
      { raw: "```ts\nconst x = 1", src: "```ts\nconst x = 1", mode: "live" },
    ])
  })

  test("skips the preliminary lexer for prose and still splits an indented tilde fence", () => {
    const lexer = spyOn(marked, "lexer")
    try {
      const plain = "Use `helper()` in a paragraph."
      expect(stream(plain, true)).toEqual([{ raw: plain, src: plain, mode: "live" }])
      expect(lexer).not.toHaveBeenCalled()
      const code = ["before", "", "  ~~~sh", "printf hello"].join(String.fromCharCode(10))
      const blocks = stream(code, true)
      expect(blocks).toHaveLength(2)
      expect(blocks[0]?.raw).toBe("before\n\n")
      expect(blocks[1]?.raw.startsWith("  ~~~sh\n")).toBe(true)
      expect(lexer).toHaveBeenCalledTimes(1)
    } finally {
      lexer.mockRestore()
    }
  })

  test("keeps reference-style markdown as one block", () => {
    expect(stream("[docs][1]\n\n[1]: https://example.com", true)).toEqual([
      {
        raw: "[docs][1]\n\n[1]: https://example.com",
        src: "[docs][1]\n\n[1]: https://example.com",
        mode: "live",
      },
    ])
  })
})

test("streaming fences respect longer markers, mismatched closers and CRLF", () => {
  const head = "```ts\r\nlet x\r\n```\r\n\r\n"
  const blocks = stream(head + "~~~~sh\r\n~~~\r\n```\r\necho ok", true)
  expect(blocks).toHaveLength(2)
  expect(blocks[1]?.src).toContain("echo ok")
  expect(stream(head + "~~~~sh\r\necho ok\r\n~~~~~", true)).toHaveLength(1)
})
