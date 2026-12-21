export type Operand =
  | { kind: "string"; raw: string; hex: boolean; start: number }
  | { kind: "name"; value: string }
  | { kind: "number"; value: number }
  | { kind: "array"; items: Operand[] }
  | { kind: "operator"; value: string }

type Step = { operator: string; operands: Operand[] }

function isWhitespace(char: string): boolean {
  return char === " " || char === "\n" || char === "\r" || char === "\t" || char === "\f" || char === "\0"
}

function isDelimiter(char: string): boolean {
  return "()<>[]{}/%".includes(char)
}

/** 内容流扫描：字符串 / 数组 / 名字 / 数字原样留住，其它当操作符。 */
export function parse(content: string): Step[] {
  const steps: Step[] = []
  let operands: Operand[] = []
  let index = 0

  const literal = (): Operand => {
    const start = index
    index += 1
    let depth = 1
    while (index < content.length && depth > 0) {
      const char = content[index]!
      if (char === "\\") {
        index += 2
        continue
      }
      if (char === "(") depth += 1
      else if (char === ")") depth -= 1
      index += 1
    }
    return { kind: "string", start, raw: content.slice(start, index), hex: false }
  }

  const hexString = (): Operand => {
    const start = index
    const close = content.indexOf(">", index + 1)
    const end = close === -1 ? content.length : close + 1
    const raw = content.slice(index, end)
    index = end
    return { kind: "string", start, raw, hex: true }
  }

  const array = (): Operand => {
    const items: Operand[] = []
    index += 1
    while (index < content.length) {
      const char = content[index]!
      if (char === "]") {
        index += 1
        break
      }
      const item = operand()
      if (!item) continue
      if (item.kind !== "operator") items.push(item)
    }
    return { kind: "array", items }
  }

  const operand = (): Operand | undefined => {
    const char = content[index]
    if (char === undefined) return undefined
    if (isWhitespace(char)) {
      index += 1
      return undefined
    }
    if (char === "%") {
      while (index < content.length && content[index] !== "\n" && content[index] !== "\r") index += 1
      return undefined
    }
    if (char === "/") {
      const start = index
      index += 1
      while (index < content.length && !isWhitespace(content[index]!) && !isDelimiter(content[index]!)) index += 1
      return { kind: "name", value: content.slice(start + 1, index) }
    }
    if (char === "(") return literal()
    if (char === "[") return array()
    if (char === "]") {
      index += 1
      return undefined
    }
    if (char === "<") {
      if (content[index + 1] === "<") {
        // 内容流里的字典只出现在标记内容中，整段跳过。
        let depth = 0
        while (index < content.length) {
          if (content[index] === "<" && content[index + 1] === "<") {
            depth += 1
            index += 2
            continue
          }
          if (content[index] === ">" && content[index + 1] === ">") {
            depth -= 1
            index += 2
            if (depth <= 0) break
            continue
          }
          index += 1
        }
        return undefined
      }
      return hexString()
    }
    const start = index
    while (index < content.length && !isWhitespace(content[index]!) && !isDelimiter(content[index]!)) index += 1
    const text = content.slice(start, index)
    if (text === "") {
      index += 1
      return undefined
    }
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) return { kind: "number", value: Number(text) }
    return { kind: "operator", value: text }
  }

  while (index < content.length) {
    const item = operand()
    if (!item) continue
    if (item.kind !== "operator") {
      operands.push(item)
      continue
    }
    if (item.value === "BI") {
      // 内联图片：ID 之后是二进制，直接跳到 EI。
      const tail = content.slice(index)
      const end = /\sEI(\s|$)/.exec(tail)
      index = end ? index + end.index + end[0].length : content.length
      operands = []
      continue
    }
    steps.push({ operator: item.value, operands })
    operands = []
  }
  return steps
}
