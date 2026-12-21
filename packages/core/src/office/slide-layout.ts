export const slideLayouts = {
  standard: "标准汇报",
  compare: "左右对照",
  brief: "重点简报",
}
export type SlideLayout = keyof typeof slideLayouts

/** Positions and font sizes in points on a 960 × 540 slide. */
export function slideFrames(title: string, lines: readonly string[], layout: SlideLayout = "standard") {
  const frame = (
    texts: readonly string[],
    x: number,
    y: number,
    w: number,
    h: number,
    size: number,
    color: string,
    bold = false,
  ) => {
    const widths = texts.map((text) => Array.from(text).reduce((n, c) => n + (c.charCodeAt(0) < 128 ? 0.62 : 1), 0))
    const fits = (pt: number) =>
      widths.reduce((n, width) => n + Math.max(1, Math.ceil((width * pt) / w)), 0) * pt * 1.32 <= h
    const font = Array.from({ length: size - 11 }, (_, i) => size - i).find(fits) ?? 12
    return { texts, x, y, w, h, size: font, color, bold, overflow: !fits(font) }
  }
  if (layout === "brief" && lines.length) {
    return [frame([title], 56, 80, 285, 360, 42, "08665E", true), frame(lines, 386, 80, 518, 360, 26, "203D42")]
  }
  const heading = frame(
    [title],
    60,
    36,
    840,
    94,
    32,
    layout === "compare" ? "4F3677" : layout === "brief" ? "08665E" : "163D71",
    true,
  )
  if (!lines.length) return [heading]
  if (layout === "compare" && lines.length > 1) {
    const middle = Math.ceil(lines.length / 2)
    const left = frame(lines.slice(0, middle), 60, 150, 394, 340, 24, "4F3677")
    const right = frame(lines.slice(middle), 506, 150, 394, 340, 24, "155B73")
    const size = Math.min(left.size, right.size)
    return [heading, { ...left, size }, { ...right, size }]
  }
  return [heading, frame(lines, 60, 140, 840, 360, 22, "26374D")]
}
