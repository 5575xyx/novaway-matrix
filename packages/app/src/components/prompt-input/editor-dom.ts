const MAX_BREAKS = 200

export function createTextFragment(content: string): DocumentFragment {
  const fragment = document.createDocumentFragment()
  // Chromium editing slows down on a single text node containing thousands of
  // lines. Keep real breaks between chunks and bound the DOM for huge pastes.
  let breaks = 0
  for (let i = content.indexOf("\n"); i >= 0; i = content.indexOf("\n", i + 1)) breaks++
  const stride = breaks <= MAX_BREAKS ? 1 : Math.max(48, Math.ceil(breaks / MAX_BREAKS))
  let start = 0
  let lines = 0
  for (let i = content.indexOf("\n"); i >= 0; i = content.indexOf("\n", i + 1)) {
    if (++lines < stride && i !== content.length - 1) continue
    if (i > start) fragment.appendChild(document.createTextNode(content.slice(start, i)))
    fragment.appendChild(document.createElement("br"))
    start = i + 1
    lines = 0
  }
  if (start < content.length) fragment.appendChild(document.createTextNode(content.slice(start)))
  return fragment
}

export function getNodeLength(node: Node): number {
  if (node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName === "BR") return 1
  return (node.textContent ?? "").replace(/\u200B/g, "").length
}

export function getTextLength(node: Node): number {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? "").replace(/\u200B/g, "").length
  if (node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName === "BR") return 1
  let length = 0
  for (let child = node.firstChild; child; child = child.nextSibling) {
    length += getTextLength(child)
  }
  return length
}

export function getCursorPosition(parent: HTMLElement): number {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return 0
  const range = selection.getRangeAt(0)
  const { startContainer, startOffset } = range
  if (!parent.contains(startContainer)) return 0

  // Count the prefix in place. Cloning a Range copies every preceding paragraph,
  // line break and mention even though all we need is their logical length.
  let length = 0
  if (startContainer.nodeType === Node.TEXT_NODE) {
    length = (startContainer.textContent ?? "").slice(0, startOffset).replace(/\u200B/g, "").length
  } else if (startContainer.nodeType === Node.ELEMENT_NODE && (startContainer as Element).tagName === "BR") {
    // A range ending inside a break contains the partial BR node as well.
    length = 1
  } else {
    let child = startContainer.firstChild
    for (let index = 0; child && index < startOffset; index++, child = child.nextSibling) {
      length += getTextLength(child)
    }
  }
  for (let node: Node | null = startContainer; node && node !== parent; node = node.parentNode) {
    for (let previous = node.previousSibling; previous; previous = previous.previousSibling) {
      length += getTextLength(previous)
    }
  }
  return length
}

export function setCursorPosition(parent: HTMLElement, position: number) {
  let remaining = position
  let node = parent.firstChild
  while (node) {
    const length = getNodeLength(node)
    const isText = node.nodeType === Node.TEXT_NODE
    const isPill =
      node.nodeType === Node.ELEMENT_NODE &&
      ((node as HTMLElement).dataset.type === "file" || (node as HTMLElement).dataset.type === "agent")
    const isBreak = node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName === "BR"

    if (isText && remaining <= length) {
      const range = document.createRange()
      const selection = window.getSelection()
      range.setStart(node, remaining)
      range.collapse(true)
      selection?.removeAllRanges()
      selection?.addRange(range)
      return
    }

    if ((isPill || isBreak) && remaining <= length) {
      const range = document.createRange()
      const selection = window.getSelection()
      if (remaining === 0) {
        range.setStartBefore(node)
      }
      if (remaining > 0 && isPill) {
        range.setStartAfter(node)
      }
      if (remaining > 0 && isBreak) {
        const next = node.nextSibling
        if (next && next.nodeType === Node.TEXT_NODE) {
          range.setStart(next, 0)
        }
        if (!next || next.nodeType !== Node.TEXT_NODE) {
          range.setStartAfter(node)
        }
      }
      range.collapse(true)
      selection?.removeAllRanges()
      selection?.addRange(range)
      return
    }

    remaining -= length
    node = node.nextSibling
  }

  const fallbackRange = document.createRange()
  const fallbackSelection = window.getSelection()
  const last = parent.lastChild
  if (last && last.nodeType === Node.TEXT_NODE) {
    const len = last.textContent ? last.textContent.length : 0
    fallbackRange.setStart(last, len)
  }
  if (!last || last.nodeType !== Node.TEXT_NODE) {
    fallbackRange.selectNodeContents(parent)
  }
  fallbackRange.collapse(false)
  fallbackSelection?.removeAllRanges()
  fallbackSelection?.addRange(fallbackRange)
}

export function setRangeEdge(parent: HTMLElement, range: Range, edge: "start" | "end", offset: number) {
  let remaining = offset
  const nodes = Array.from(parent.childNodes)

  for (const node of nodes) {
    const length = getNodeLength(node)
    const isText = node.nodeType === Node.TEXT_NODE
    const isPill =
      node.nodeType === Node.ELEMENT_NODE &&
      ((node as HTMLElement).dataset.type === "file" || (node as HTMLElement).dataset.type === "agent")
    const isBreak = node.nodeType === Node.ELEMENT_NODE && (node as HTMLElement).tagName === "BR"

    if (isText && remaining <= length) {
      if (edge === "start") range.setStart(node, remaining)
      if (edge === "end") range.setEnd(node, remaining)
      return
    }

    if ((isPill || isBreak) && remaining <= length) {
      if (edge === "start" && remaining === 0) range.setStartBefore(node)
      if (edge === "start" && remaining > 0) range.setStartAfter(node)
      if (edge === "end" && remaining === 0) range.setEndBefore(node)
      if (edge === "end" && remaining > 0) range.setEndAfter(node)
      return
    }

    remaining -= length
  }
}
