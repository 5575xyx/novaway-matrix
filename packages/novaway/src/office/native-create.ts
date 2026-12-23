import { Schema } from "effect"
import { docxFromBlocks, xlsxFromSheets } from "@novaway/core/office/create"
import { engineFor, officeFormatOf } from "@novaway/core/office/engine/registry"
import { readSlideCharts } from "@novaway/core/office/pptx-edit"
import { slideFrames } from "@novaway/core/office/slide-layout"
import { loadPptxTemplate } from "./pptx/template-assets"

const Table = Schema.Array(Schema.Array(Schema.Union([Schema.String, Schema.Number])))
const Cell = Schema.Union([
  Schema.String,
  Schema.Number,
  Schema.Null,
  Schema.Struct({ formula: Schema.String, format: Schema.optional(Schema.Literal("percent")) }),
])
const Chart = Schema.Struct({
  categories: Schema.Array(Schema.String),
  series: Schema.Array(Schema.Struct({ name: Schema.String, values: Schema.Array(Schema.Number) })),
})

export const CreateParameters = Schema.Struct({
  filePath: Schema.String.annotate({ description: "New .docx, .xlsx or .pptx file, relative to the workspace." }),
  title: Schema.String,
  pptxTemplate: Schema.optional(
    Schema.String.annotate({
      description:
        "PPTX only. Exact real template ID from the user or template picker, such as pptx-swiss-grid. Omit for automatic styling.",
    }),
  ),
  sections: Schema.optional(
    Schema.Array(
      Schema.Struct({
        heading: Schema.optional(Schema.String),
        text: Schema.optional(Schema.String),
        table: Schema.optional(Table),
      }),
    ),
  ),
  sheets: Schema.optional(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        rows: Schema.Array(Schema.Array(Cell)),
      }),
    ),
  ),
  slides: Schema.optional(
    Schema.Array(
      Schema.Struct({
        title: Schema.String,
        lines: Schema.optional(Schema.Array(Schema.String)),
        layout: Schema.optional(Schema.Literals(["standard", "compare", "brief"])),
        chart: Schema.optional(Chart),
        table: Schema.optional(Table),
        source: Schema.optional(Schema.String),
        notes: Schema.optional(Schema.String),
      }),
    ),
  ),
})

export type NativeDocument = typeof CreateParameters.Type

async function presentation(title: string, slides: NonNullable<NativeDocument["slides"]>) {
  const Pptx = (await import("pptxgenjs")).default
  const deck = new Pptx()
  deck.layout = "LAYOUT_WIDE"
  deck.title = title
  deck.author = "NovaWay"
  const fontFace = "Microsoft YaHei"
  for (const [index, spec] of slides.entries()) {
    const slide = deck.addSlide()
    const lines = spec.lines ?? []
    if (!spec.title.trim() || [lines.length, spec.table, spec.chart].filter(Boolean).length !== 1)
      throw new Error("每页需提供标题和一种内容（lines、table 或 chart）")
    slide.background = { color: "F7F9FC" }
    if (lines.length && spec.layout) {
      for (const [i, frame] of slideFrames(spec.title, lines, spec.layout).entries()) {
        slide.addText(frame.texts.join("\n"), {
          objectName: i ? "Content " + i : "Title 1",
          x: frame.x / 72,
          y: frame.y / 72,
          w: frame.w / 72,
          h: frame.h / 72,
          fontFace,
          fontSize: frame.size,
          color: frame.color,
          bold: frame.bold,
          margin: 0,
          valign: "top",
          fit: "shrink",
        })
      }
    }
    if (!lines.length || !spec.layout)
      slide.addText(spec.title, {
        objectName: "Title 1",
        x: 0.8,
        y: 0.42,
        w: 11.7,
        h: 0.9,
        color: "18304C",
        fontFace,
        fontSize: 29,
        bold: true,
        margin: 0,
        fit: "shrink",
      })
    const area = { x: 0.8, y: 1.55, w: 11.7, h: 5.05 }
    if (spec.chart) {
      const labels = [...spec.chart.categories]
      if (
        !labels.length ||
        !spec.chart.series.length ||
        spec.chart.series.some((s) => s.values.length !== labels.length)
      )
        throw new Error("柱状图的每个系列必须与类别一一对应")
      const data = spec.chart.series.map((s) => ({ name: s.name, labels, values: [...s.values] }))
      slide.addChart(deck.ChartType.bar, data, {
        ...area,
        barDir: "col",
        barGrouping: "clustered",
        showLegend: data.length > 1,
        legendPos: "b",
        chartColors: data.length === 1 ? ["225B9B"] : ["225B9B", "158677", "DB842C", "705CAB"],
        showValue: labels.length * data.length <= 16,
        dataLabelPosition: "outEnd",
        dataLabelColor: "18304C",
        dataLabelFormatCode: "General",
      })
    }
    if (spec.table) {
      if (!spec.table[0]?.length || spec.table.some((row) => row.length !== spec.table?.[0]?.length))
        throw new Error("幻灯片表格各行列数必须一致")
      slide.addTable(
        spec.table.map((row, i) =>
          row.map((value) => ({
            text: String(value),
            options: { bold: !i, fill: { color: !i ? "D9E8F8" : i % 2 ? "FFFFFF" : "EFF4FA" } },
          })),
        ),
        { ...area, autoPage: false, fontFace, color: "18304C", fontSize: 16, margin: 0.1, valign: "middle" },
      )
    }
    if (lines.length && !spec.layout)
      slide.addText(lines.join("\n"), {
        ...area,
        fontFace,
        fontSize: 21,
        color: "273E57",
        valign: "top",
        paraSpaceAfter: 16,
        fit: "shrink",
        margin: 0,
      })
    slide.addText([String(index + 1).padStart(2, "0"), spec.source].filter(Boolean).join("    "), {
      x: 0.8,
      y: 6.94,
      w: 11.7,
      h: 0.33,
      fontFace,
      color: "526780",
      fontSize: 11,
      margin: 0,
    })
    if (spec.notes) slide.addNotes(spec.notes)
  }
  const bytes = await deck.write({ outputType: "uint8array" })
  if (!(bytes instanceof Uint8Array)) throw new Error("无法生成演示文稿")
  const charts = await readSlideCharts(bytes)
  const expected = slides.flatMap((slide, i) => (slide.chart ? [{ slide: i + 1, chart: slide.chart }] : []))
  if (
    charts.length !== expected.length ||
    charts.some((chart, i) => {
      const item = expected[i]!
      return (
        chart.slide !== item.slide ||
        chart.series.length !== item.chart.series.length ||
        chart.series.some(
          (series, j) =>
            series.points.length !== item.chart.categories.length ||
            series.points.some(
              (p, k) => p.value !== item.chart.series[j]?.values[k] || p.label !== item.chart.categories[k],
            ),
        )
      )
    })
  )
    throw new Error("演示文稿图表数据核验失败")
  return bytes
}

export async function createNativeDocument(input: NativeDocument) {
  const format = officeFormatOf(input.filePath)
  if (!input.title.trim() || [input.sections, input.sheets, input.slides].filter(Boolean).length !== 1)
    throw new Error("需要标题和与文件类型对应的 sections、sheets 或 slides")
  if (/\\u00(?:0[0-8bcef]|1[0-9a-f])/i.test(JSON.stringify(input).replaceAll("\\\\", "")))
    throw new Error("文档包含无效控制字符")
  if (input.pptxTemplate !== undefined && (format !== "pptx" || !input.slides?.length))
    throw new Error("pptxTemplate 仅适用于使用 slides 新建 PPTX")
  const build = async () => {
    if (format === "docx" && input.sections?.length) {
      return docxFromBlocks(
        input.title,
        input.sections.flatMap((section) => {
          if (!section.text?.trim() && !section.table) throw new Error("Word 章节需要正文或表格")
          return [
            ...(section.heading ? [{ text: section.heading, heading: 1 }] : []),
            ...(section.text ?? "").split(/\r?\n/).map((text) => ({ text })),
            ...(section.table ? [{ text: "", table: section.table.map((row) => row.map(String)) }] : []),
          ]
        }),
      )
    }
    if (format === "xlsx" && input.sheets?.length) {
      const names = new Set<string>()
      for (const sheet of input.sheets) {
        const key = sheet.name.toLowerCase()
        if (!key || key.trim() !== key || key.length > 31 || /[\\/?*[\]:]|^'|'$/.test(key) || names.has(key))
          throw new Error("工作表名称无效或重复：" + sheet.name)
        names.add(key)
        if (!sheet.rows.length || sheet.rows.length > 1048576 || sheet.rows.some((r) => r.length > 16384))
          throw new Error("请提供有效的工作表数据")
      }
      return xlsxFromSheets(
        input.title,
        input.sheets.map((sheet) => ({ ...sheet, header: true })),
      )
    }
    if (format === "pptx" && input.slides?.length) {
      if (input.pptxTemplate === undefined) return presentation(input.title, input.slides)
      const [template, module] = await Promise.all([
        loadPptxTemplate(input.pptxTemplate),
        import("@novaway/core/office/pptx-template-fill"),
      ])
      const slides = input.slides.map((slide, index) => {
        const chart = slide.chart
        if (!slide.title.trim() || [slide.lines?.length, slide.table, chart].filter(Boolean).length !== 1)
          throw new Error("每页需提供标题和一种内容（lines、table 或 chart）")
        if (
          chart &&
          (!chart.categories.length ||
            !chart.series.length ||
            chart.series.some((series) => series.values.length !== chart.categories.length))
        )
          throw new Error("柱状图的每个系列必须与类别一一对应")
        if (
          slide.table &&
          (!slide.table[0]?.length || slide.table.some((row) => row.length !== slide.table?.[0].length))
        )
          throw new Error("幻灯片表格各行列数必须一致")
        return {
          index: index + 1,
          title: slide.title,
          content: [...(slide.lines ?? []), ...(slide.source ? ["来源 " + slide.source] : [])].join("\n"),
          notes: slide.notes,
          table: slide.table?.map((row) => row.map(String)),
          chart: chart && {
            categories: [...chart.categories],
            series: chart.series.map((series) => ({ name: series.name, values: [...series.values] })),
          },
        }
      })
      return module.fillPptxTemplate(
        template.bytes,
        {
          title: input.title,
          body: "",
          memory: "",
          filename: input.filePath,
          slides,
        },
        {
          chartTemplateXml: template.chartTemplateXml,
          disableAnimations: true,
          replaceSampleContent: true,
          fillPlan: slides.map((slide) => ({
            slide: slide.index,
            texts: [slide.title, slide.content],
            ...(slide.chart ? { charts: [slide.chart] } : slide.table ? { tables: [slide.table] } : {}),
          })),
        },
      )
    }
    throw new Error("DOCX 使用 sections，XLSX 使用 sheets，PPTX 使用 slides，内容不能为空")
  }
  const bytes = await build()
  const engine = format && engineFor(format)
  if (!engine) throw new Error("不支持的文档格式")
  const opened = await engine.open(bytes)
  if (!opened.ok) throw new Error(opened.error.message)
  return bytes
}
