/** A top-level Markdown heading starts a slide. Plain input uses the file title. */
export function slideOutline(title: string, body: string) {
  const slides: { title: string; lines: string[]; source: string }[] = []
  const source = body.trim() ? body.replace(/\r\n?/g, "\n") : ""
  for (const part of source.split(/\f|\n(?=#(?:[ \t]|$))/m)) {
    if (source && !part.trim()) continue
    const rows = part.split("\n")
    const heading = /^#(?:[ \t]+(.*))?$/.exec(rows[0]!)
    const label = heading?.[1]?.trim() || (slides.length ? "幻灯片 " + (slides.length + 1) : title)
    const content = heading ? rows.slice(1) : rows
    slides.push({
      title: label,
      lines: content.map((row) => row.trim().replace(/^(?:[-*]|#+)\s+/, "")).filter(Boolean),
      source: heading ? part : "# " + label + "\n" + part,
    })
  }
  return slides
}

/** Estimate wrapped rows at 20 pt, leaving space for word wrapping and font substitution. */
export function splitSlide(lines: string[]) {
  const pages: string[][] = [[]]
  let remaining = 11
  for (const line of lines) {
    const chars = Array.from(line)
    for (let start = 0; start < chars.length; start += 418) {
      const text = chars.slice(start, start + 418).join("")
      const rows = Math.ceil(Array.from(text).length / 38)
      if (rows > remaining) {
        pages.push([])
        remaining = 11
      }
      pages[pages.length - 1]!.push(text)
      remaining -= rows
    }
  }
  return pages
}
