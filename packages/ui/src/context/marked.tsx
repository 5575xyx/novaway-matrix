import { renderCode } from "./marked-code"
import { createSimpleContext } from "./helper"

type KatexRenderer = typeof import("katex")

let katexModule: Promise<KatexRenderer> | undefined
const loadKatex = () => (katexModule ??= import("katex"))
function renderMathInText(text: string, katex: KatexRenderer): string {
  let result = text

  // Display math: $$...$$
  const displayMathRegex = /\$\$([\s\S]*?)\$\$/g
  result = result.replace(displayMathRegex, (_, math) => {
    try {
      return katex.renderToString(math, {
        displayMode: true,
        throwOnError: false,
      })
    } catch {
      return `$$${math}$$`
    }
  })

  // Inline math: $...$
  const inlineMathRegex = /(?<!\$)\$(?!\$)((?:[^$\\]|\\.)+?)\$(?!\$)/g
  result = result.replace(inlineMathRegex, (_, math) => {
    try {
      return katex.renderToString(math, {
        displayMode: false,
        throwOnError: false,
      })
    } catch {
      return `$${math}$`
    }
  })

  return result
}

function renderMathExpressions(html: string, katex: KatexRenderer): string {
  // Split on code/pre/kbd tags to avoid processing their contents
  const codeBlockPattern = /(<(?:pre|code|kbd)[^>]*>[\s\S]*?<\/(?:pre|code|kbd)>)/gi
  const parts = html.split(codeBlockPattern)

  return parts
    .map((part, i) => {
      // Odd indices are the captured code blocks - leave them alone
      if (i % 2 === 1) return part
      // Process math only in non-code parts
      return renderMathInText(part, katex)
    })
    .join("")
}

async function highlightCodeBlocks(html: string): Promise<string> {
  const codeBlockRegex = /<pre><code(?:\s+class="language-([^"]*)")?>([\s\S]*?)<\/code><\/pre>/g
  const parts: string[] = []
  let offset = 0
  for (const match of html.matchAll(codeBlockRegex)) {
    parts.push(html.slice(offset, match.index))
    offset = match.index + match[0].length
    const escapedCode = match[2]!
    const code = escapedCode
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&")
    parts.push(await renderCode(code, match[1]))
  }
  if (!offset) return html
  parts.push(html.slice(offset))
  return parts.join("")
}

export type NativeMarkdownParser = (markdown: string) => Promise<string>

export const { use: useMarked, provider: MarkedProvider } = createSimpleContext({
  name: "Marked",
  init: (props: { nativeParser?: NativeMarkdownParser }) => {
    let jsParser: Promise<ReturnType<typeof import("./marked-parser").createMarkedParser>> | undefined
    const loadJSParser = () => (jsParser ??= import("./marked-parser").then((module) => module.createMarkedParser()))

    if (props.nativeParser) {
      const nativeParser = props.nativeParser
      return {
        custom: true,
        async parse(markdown: string): Promise<string> {
          const html = await nativeParser(markdown)
          const withMath = html.includes("$") ? renderMathExpressions(html, await loadKatex()) : html
          return highlightCodeBlocks(withMath)
        },
      }
    }

    return {
      custom: false,
      async parse(markdown: string) {
        const parser = await loadJSParser()
        if (markdown.includes("$")) await parser.enableMath()
        return parser.parse(markdown)
      },
    }
  },
})
