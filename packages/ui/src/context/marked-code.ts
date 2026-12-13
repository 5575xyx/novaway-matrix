// Bound both total tokenization work and individual line complexity (minified
// data). Keep the full escaped text and the usual pre/code copy controls.
function longLine(code: string) {
  if (code.length <= 8192) return false
  let start = 0
  for (let i = 0; i < code.length; i++) {
    if (code[i] === "\n" || code[i] === "\r") start = i + 1
    if (i - start >= 8192) return true
  }
  return false
}

export async function renderCode(code: string, lang?: string) {
  if (code.length <= 65_536 && !longLine(code)) {
    const html = await import("./marked-highlighter")
      .then((module) => module.highlightCode(code, lang))
      .catch(() => undefined)
    if (html) return html
  }
  const plain = code.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  return `<pre><code>${plain}</code></pre>`
}
