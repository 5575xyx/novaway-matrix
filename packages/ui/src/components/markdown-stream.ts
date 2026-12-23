import { marked, type Tokens } from "marked"
import remend from "remend"

export type Block = {
  raw: string
  src: string
  mode: "full" | "live"
  preview?: string
}

function refs(text: string) {
  return /^\[[^\]]+\]:\s+\S+/m.test(text) || /^\[\^[^\]]+\]:\s+/m.test(text)
}

function open(raw: string) {
  const match = raw.match(/^[ \t]{0,3}(`{3,}|~{3,})/)
  if (!match) return false
  const mark = match[1]
  if (!mark) return false
  const char = mark[0]
  const size = mark.length
  const trimmed = raw.trimEnd()
  const last = trimmed.slice(trimmed.lastIndexOf("\n") + 1).trim()
  return !new RegExp(`^[\\t ]{0,3}${char}{${size},}[\\t ]*$`).test(last)
}

function heal(text: string) {
  return remend(text, { linkMode: "text-only" })
}

const markdownSyntax = /[`*_~\[\]!<>|#]|(?:^|\n)[ \t]{0,3}(?:>|[-+*][ \t]|\d+[.)][ \t]|[-=*_]{3,}[ \t]*$)/m
const automaticLink = /\b(?:[a-z][\w+.-]*:\/\/|www\.)\S+|\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/i

export function plainParagraphText(text: string): string | undefined {
  const content = text.replace(/\r?\n[ \t]*\r?\n+$/, "")
  if (
    !content ||
    content !== content.trim() ||
    markdownSyntax.test(content) ||
    /\\/.test(content) ||
    / {2,}\r?\n/.test(content) ||
    /&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]+);/i.test(content) ||
    automaticLink.test(content)
  )
    return undefined
  return content
}

function plainParagraphs(text: string): Block[] | undefined {
  const separators = [...text.matchAll(/\r?\n[ \t]*\r?\n+/g)]
  if (separators.length === 0) return undefined

  const blocks: Block[] = []
  let start = 0
  for (const separator of separators) {
    const end = separator.index! + separator[0].length
    const raw = text.slice(start, end)
    if (!plainParagraphText(raw)) return undefined
    blocks.push({ raw, src: raw, mode: "full" })
    start = end
  }

  const tail = text.slice(start)
  if (tail && !plainParagraphText(tail)) return undefined
  blocks.push({ raw: tail, src: heal(tail), mode: "live" })
  return blocks
}

export function stream(text: string, live: boolean): Block[] {
  if (!live) return [{ raw: text, src: text, mode: "full" }] satisfies Block[]
  if (refs(text)) return [{ raw: text, src: heal(text), mode: "live" }] satisfies Block[]
  // Ordinary prose cannot contain fenced code without a backtick or tilde. Skip
  // allocating a line array and scanning every line on the common streaming path.
  if (!/[`~]/.test(text)) {
    const paragraphs = plainParagraphs(text)
    if (paragraphs) return paragraphs
    if (plainParagraphText(text) !== undefined) return [{ raw: text, src: text, mode: "live" }] satisfies Block[]
    return [{ raw: text, src: heal(text), mode: "live" }] satisfies Block[]
  }
  // Check fenced code by line boundaries, matching Markdown's optional indentation
  // and closing marker before using the specialized code-block path.
  let closing: RegExp | undefined
  let closed = 0
  for (const match of text.matchAll(/^[ \t]{0,3}(`{3,}|~{3,})[^\r\n]*/gm)) {
    if (closing) {
      if (closing.test(match[0])) {
        closing = undefined
        closed = match.index + match[0].length
      }
      continue
    }
    const marker = match[1]!
    closing = new RegExp(`^[\\t ]{0,3}${marker[0]}{${marker.length},}[\\t ]*$`)
  }
  if (!closing) {
    // Reuse the completed fence while the explanation below it grows. Verify
    // a top-level boundary so nested fences don't break a list or HTML block.
    if (closed && text.slice(closed).trim()) {
      const head = text.slice(0, closed)
      const last = marked.lexer(head).at(-1)
      if (last?.type === "code" && !open(last.raw) && /^[ \t]{0,3}(`{3,}|~{3,})/.test(last.raw)) {
        const rest = text.slice(closed)
        return [
          { raw: head, src: head, mode: "full" },
          { raw: rest, src: heal(rest), mode: "live" },
        ]
      }
    }
    const paragraphs = plainParagraphs(text)
    if (paragraphs) return paragraphs
    return [{ raw: text, src: heal(text), mode: "live" }] satisfies Block[]
  }
  const tokens = marked.lexer(text)
  const tail = tokens.findLastIndex((token) => token.type !== "space")
  if (tail < 0) return [{ raw: text, src: heal(text), mode: "live" }] satisfies Block[]
  const last = tokens[tail]
  if (!last || last.type !== "code") return [{ raw: text, src: heal(text), mode: "live" }] satisfies Block[]
  const code = last as Tokens.Code
  if (!open(code.raw)) return [{ raw: text, src: heal(text), mode: "live" }] satisfies Block[]
  const head = tokens
    .slice(0, tail)
    .map((token) => token.raw)
    .join("")
  const block: Block = { raw: code.raw, src: code.raw, mode: "live" }
  // Highlighting every token again on each delta stalls Chromium on long fences.
  // Only preview an open fence. Closing it or finishing the turn restores normal rendering.
  if (code.text.length >= 2048 || /(?:[^\n]*\n){48}/y.test(code.text)) {
    const language = code.lang?.match(/^[\w.+-]+/)?.[0] ?? "text"
    block.preview = `<pre class="shiki" data-language="${language}"><code>${escapeHTML(code.text)}</code></pre>`
  }
  return head ? [{ raw: head, src: heal(head), mode: "live" }, block] : [block]
}

function escapeHTML(text: string) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

/** Render only text that is proven to have no Markdown or autolink syntax. */
export type PlainStreamingRender = {
  html: string
  paragraphCount: number
  tailText: string
  tailHtml: string
  tailAppendSafe: boolean
  sourceText: string
  stableHtml: string
}

const paragraphMarkup = (text: string) => (text ? `<p>${escapeHTML(text)}</p>\n` : "")

// Limit the synchronous history path to unambiguous, single-line paragraphs.
// Indentation, hard breaks, math, GFM links and block markers need the full parser.
export function plainHistoryHTML(text: string) {
  if (!text || text.length > 8192 || /[\r\t$@]|www\.|:\/\//i.test(text)) return
  const paragraphs = text.split("\n\n")
  if (!paragraphs.every((p) => /^\p{L}/u.test(p) && !p.includes("\n") && plainParagraphText(p) !== undefined)) return
  return paragraphs.map(paragraphMarkup).join("")
}

const plainAppendHazard = /[`*_~\[\]!<>|#\\&@.:\/]/

export function canAppendPlainTail(text: string) {
  return !plainAppendHazard.test(text) && !/[\r\n]/.test(text) && !/\s$/.test(text) && !/^[-+]/.test(text)
}

export function plainStreamingRender(text: string, previous?: PlainStreamingRender): PlainStreamingRender | undefined {
  if (
    previous &&
    text.length >= previous.sourceText.length &&
    text.startsWith(previous.sourceText) &&
    !/(?:\r?\n[ \t]*\r?\n+)$/.test(previous.sourceText)
  ) {
    const addition = text.slice(previous.sourceText.length)
    if (!/(?:\r?\n[ \t]*\r?\n+)/.test(addition)) {
      const tailText = previous.tailText + addition
      if (previous.tailAppendSafe && canAppendPlainTail(addition) && !markdownSyntax.test(addition)) {
        const tailHtml = previous.tailHtml + escapeHTML(addition)
        return {
          html: previous.stableHtml + (tailText ? `<p>${tailHtml}</p>\n` : ""),
          paragraphCount: previous.paragraphCount,
          tailText,
          tailHtml,
          tailAppendSafe: true,
          sourceText: text,
          stableHtml: previous.stableHtml,
        }
      }
      if (plainParagraphText(tailText) !== undefined) {
        return {
          html: previous.stableHtml + paragraphMarkup(tailText),
          paragraphCount: previous.paragraphCount,
          tailText,
          tailHtml: escapeHTML(tailText),
          tailAppendSafe: canAppendPlainTail(tailText),
          sourceText: text,
          stableHtml: previous.stableHtml,
        }
      }
      return undefined
    }
  }

  const blocks = plainParagraphs(text)
  const paragraphs: string[] = []
  if (blocks) {
    for (const block of blocks) {
      const plain = block.raw.replace(/\r?\n[ \t]*\r?\n+$/, "")
      if (plain) paragraphs.push(plain)
    }
  } else {
    const plain = plainParagraphText(text)
    if (plain === undefined) return undefined
    paragraphs.push(plain)
  }
  const stableParagraphs = paragraphs.slice(0, -1)
  const stableHtml = stableParagraphs.map(paragraphMarkup).join("")
  const tailText = paragraphs.at(-1) ?? ""
  const tailHtml = escapeHTML(tailText)
  return {
    html: stableHtml + paragraphMarkup(tailText),
    paragraphCount: paragraphs.length,
    tailText,
    tailHtml,
    tailAppendSafe: canAppendPlainTail(tailText),
    sourceText: text,
    stableHtml,
  }
}
