export function conversationPattern(query: string) {
  return new RegExp(query.replace(/[.*+?^$()|[\]\\]/g, "\\$&"), "giu")
}

// Highlight the rendered text without changing the Markdown DOM or the user's selection.
export function revealConversationMatch(root: HTMLElement, id: string, query: string, occurrence = 0) {
  let frame = 0
  let timer = 0
  let tries = 0
  const key = "conversation-match"
  const needle = conversationPattern(query)
  let highlight: Highlight | undefined
  const clear = () => {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
    if (highlight && CSS.highlights.get(key) === highlight) CSS.highlights.delete(key)
    root.removeEventListener("wheel", clear)
    root.removeEventListener("pointerdown", clear)
  }
  const seek = () => {
    if (!root.isConnected) return clear()
    let remaining = occurrence
    const rows = root.querySelectorAll('[data-message-id="' + CSS.escape(id) + '"]')
    for (const row of rows) {
      for (const part of row.querySelectorAll('[data-component="user-message"], [data-component="text-part"]')) {
        const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT)
        const nodes: Text[] = []
        const offsets: number[] = []
        let text = ""
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (
            !(node instanceof Text) ||
            !node.length ||
            node.parentElement?.closest('button, [data-slot="reply-outline"]')
          )
            continue
          offsets.push(text.length)
          nodes.push(node)
          text += node.data
        }
        // Syntax highlighting can split a single match over multiple inline tokens.
        needle.lastIndex = 0
        let match = needle.exec(text)
        while (match && remaining > 0) {
          remaining--
          match = needle.exec(text)
        }
        if (match?.[0]) {
          const end = match.index + match[0].length
          const first = offsets.findLastIndex((offset) => offset <= match.index)
          const last = offsets.findLastIndex((offset) => offset < end)
          const node = nodes[first]
          const range = new Range()
          range.setStart(node, match.index - offsets[first])
          range.setEnd(nodes[last], end - offsets[last])
          node.parentElement
            ?.closest('[data-component="markdown-code"]')
            ?.querySelector<HTMLButtonElement>('[data-slot="markdown-fold-button"][aria-expanded="false"]')
            ?.click()
          const rect = range.getBoundingClientRect()
          if (!rect.height) continue
          const box = root.getBoundingClientRect()
          root.scrollTop += rect.top - box.top - box.height * 0.35
          if (CSS.highlights && typeof Highlight !== "undefined") {
            highlight = new Highlight(range)
            CSS.highlights.set(key, highlight)
          }
          timer = window.setTimeout(clear, 4500)
          return
        }
      }
    }
    if (++tries < 30) frame = requestAnimationFrame(seek)
    else clear()
  }
  root.addEventListener("wheel", clear, { passive: true })
  root.addEventListener("pointerdown", clear)
  frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(seek)
  })
  return clear
}
