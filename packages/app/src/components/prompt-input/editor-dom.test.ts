import { describe, expect, test } from "bun:test"
import { createTextFragment, getCursorPosition, getNodeLength, getTextLength, setCursorPosition } from "./editor-dom"

describe("prompt-input editor dom", () => {
  test("createTextFragment preserves newlines with consecutive br nodes", () => {
    const fragment = createTextFragment("foo\n\nbar")
    const container = document.createElement("div")
    container.appendChild(fragment)

    expect(container.childNodes.length).toBe(4)
    expect(container.childNodes[0]?.textContent).toBe("foo")
    expect((container.childNodes[1] as HTMLElement).tagName).toBe("BR")
    expect((container.childNodes[2] as HTMLElement).tagName).toBe("BR")
    expect(container.childNodes[3]?.textContent).toBe("bar")
  })

  test("createTextFragment keeps trailing newline as terminal break", () => {
    const fragment = createTextFragment("foo\n")
    const container = document.createElement("div")
    container.appendChild(fragment)

    expect(container.childNodes.length).toBe(2)
    expect(container.childNodes[0]?.textContent).toBe("foo")
    expect((container.childNodes[1] as HTMLElement).tagName).toBe("BR")
  })

  test("createTextFragment avoids break-node explosion for large multiline content", () => {
    const content = Array.from({ length: 20000 }, (_, i) => (i % 3 ? "行" + i : "")).join("\n")
    const fragment = createTextFragment(content)
    const container = document.createElement("div")
    container.appendChild(fragment)

    expect(container.childNodes.length).toBeGreaterThan(1)
    expect(container.childNodes.length).toBeLessThanOrEqual(401)
    expect(Array.from(container.childNodes, (node) => (node.nodeName === "BR" ? "\n" : node.textContent)).join("")).toBe(
      content,
    )
    document.body.appendChild(container)
    const boundary = container.firstChild!.textContent!.length
    for (const offset of [boundary - 1, boundary, boundary + 1, content.length]) {
      setCursorPosition(container, offset)
      expect(getCursorPosition(container)).toBe(offset)
    }
    container.remove()
  })

  test("createTextFragment keeps terminal break in large multiline fallback", () => {
    const content = `${Array.from({ length: 220 }, () => "line").join("\n")}\n`
    const fragment = createTextFragment(content)
    const container = document.createElement("div")
    container.appendChild(fragment)

    expect(container.lastChild?.nodeName).toBe("BR")
    expect(getTextLength(container)).toBe(content.length)
  })

  test("length helpers treat breaks as one char and ignore zero-width chars", () => {
    const container = document.createElement("div")
    container.appendChild(document.createTextNode("ab\u200B"))
    container.appendChild(document.createElement("br"))
    container.appendChild(document.createTextNode("cd"))

    expect(getNodeLength(container.childNodes[0]!)).toBe(2)
    expect(getNodeLength(container.childNodes[1]!)).toBe(1)
    expect(getTextLength(container)).toBe(5)
  })

  test("setCursorPosition and getCursorPosition round-trip with pills and breaks", () => {
    const container = document.createElement("div")
    const pill = document.createElement("span")
    pill.dataset.type = "file"
    pill.textContent = "@file"
    container.appendChild(document.createTextNode("ab"))
    container.appendChild(pill)
    container.appendChild(document.createElement("br"))
    container.appendChild(document.createTextNode("cd"))
    document.body.appendChild(container)

    setCursorPosition(container, 2)
    expect(getCursorPosition(container)).toBe(2)

    setCursorPosition(container, 7)
    expect(getCursorPosition(container)).toBe(7)

    setCursorPosition(container, 8)
    expect(getCursorPosition(container)).toBe(8)

    container.remove()
  })

  test("setCursorPosition and getCursorPosition round-trip across blank lines", () => {
    const container = document.createElement("div")
    container.appendChild(document.createTextNode("a"))
    container.appendChild(document.createElement("br"))
    container.appendChild(document.createElement("br"))
    container.appendChild(document.createTextNode("b"))
    document.body.appendChild(container)

    setCursorPosition(container, 2)
    expect(getCursorPosition(container)).toBe(2)

    setCursorPosition(container, 3)
    expect(getCursorPosition(container)).toBe(3)

    container.remove()
  })

  test("caret counts nested pasted content, element offsets, mentions and zero-width text", () => {
    const container = document.createElement("div")
    const block = document.createElement("div")
    const text = document.createTextNode("a" + String.fromCharCode(0x200b) + "bc")
    const pill = document.createElement("span")
    pill.dataset.type = "file"
    pill.textContent = "@file"
    block.append(text, document.createElement("br"), pill)
    container.append("prefix", block, "last")
    document.body.appendChild(container)
    const selection = window.getSelection()!
    const at = (node: Node, offset: number) => {
      selection.removeAllRanges()
      const range = document.createRange()
      range.setStart(node, offset)
      range.collapse(true)
      selection.addRange(range)
      return getCursorPosition(container)
    }
    try {
      expect(at(text, 2)).toBe(7)
      expect(at(block, 2)).toBe(10)
      expect(at(block, 3)).toBe(15)
      expect(at(container, 3)).toBe(19)
    } finally {
      selection.removeAllRanges()
      container.remove()
    }
  })
})
