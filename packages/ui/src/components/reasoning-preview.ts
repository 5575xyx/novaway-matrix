export function reasoningPreview(text: string) {
  const value = text.trimEnd()
  let start = value.length
  while (start && value[start - 1] !== "\n" && value[start - 1] !== "\r") start--
  const line = value.slice(start).trimStart()
  if (line.length <= 220) return line
  const end = /[\uD800-\uDBFF]/.test(line.charAt(219)) ? 219 : 220
  return `${line.slice(0, end)}…`
}
