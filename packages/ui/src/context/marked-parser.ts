import { marked } from "marked"
import markedShiki from "marked-shiki"
import { markdownNotes, markdownWikiLinks } from "./marked-notes"

/** Keep the Markdown parser and syntax extensions out of the startup bundle until the first render. */
export function createMarkedParser() {
  const parser = marked.use(
    {
      renderer: {
        link({ href, title, text }) {
          const titleAttr = title ? ` title="${title}"` : ""
          return `<a href="${href}"${titleAttr} class="external-link" target="_blank" rel="noopener noreferrer">${text}</a>`
        },
      },
    },
    markdownNotes(),
    markdownWikiLinks(),
    markedShiki({
      async highlight(code, lang) {
        return import("./marked-highlighter").then((highlighter) => highlighter.highlightCode(code, lang))
      },
    }),
  )

  let katexPlugin: Promise<void> | undefined
  return {
    parse: (markdown: string) => parser.parse(markdown),
    enableMath: () =>
      (katexPlugin ??= import("marked-katex-extension").then(({ default: markedKatex }) => {
        parser.use(markedKatex({ throwOnError: false, nonStandard: true }))
      })),
  }
}
