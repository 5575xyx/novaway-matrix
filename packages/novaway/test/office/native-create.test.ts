import { expect, test } from "bun:test"
import { ZipReader, Uint8ArrayReader, TextWriter, Uint8ArrayWriter } from "@zip.js/zip.js"
import { readSlideCharts } from "@novaway/core/office/pptx-edit"
import { createNativeDocument } from "../../src/office/native-create"
import { officeTemplateAssets } from "../../script/office-template-assets"
import { fileURLToPath } from "node:url"

const packageDir = fileURLToPath(new URL("../../", import.meta.url))
const assets = (await officeTemplateAssets(packageDir)).flatMap((asset) => {
  const match = /^office-templates\/(pptx|presenton-pptx)\/([^/]+)\/template\.pptx$/.exec(asset.key)
  return match ? [(match[1] === "pptx" ? "pptx-" : "presenton-") + match[2]] : []
})

test.each(assets)("%s creates fresh slides with the requested text, table and chart", async (id) => {
  const bytes = await createNativeDocument({
    filePath: "quarter.pptx",
    title: "业务月报",
    pptxTemplate: id,
    slides: [
      { title: "正文开始", lines: ["本轮业务数据", "本轮独立结论"], notes: "内部核对说明" },
      { title: "正文续页", lines: ["以下为季度数据"] },
      { title: "文本页", lines: ["无示例图表和表格"] },
      {
        title: "实际数据",
        table: [
          ["地区", "环比"],
          ["华北", "12%"],
        ],
      },
      { title: "季度营收", chart: { categories: ["上季", "本季"], series: [{ name: "营收", values: [100, 112] }] } },
      { title: "核对步骤", lines: ["核对来源"] },
    ],
  })
  const zip = new ZipReader(new Uint8ArrayReader(bytes))
  const entries = await zip.getEntries()
  const slides = await Promise.all(
    entries
      .filter((entry) => /^ppt\/slides\/slide\d+\.xml$/.test(entry.filename))
      .map((entry) => entry.getData?.(new TextWriter())),
  )
  const workbook = await entries
    .find((entry) => entry.filename === "ppt/embeddings/office-chart-5.xlsx")
    ?.getData?.(new Uint8ArrayWriter())
  const chartXml = await entries
    .find((entry) => entry.filename === "ppt/charts/chart-auto-5.xml")
    ?.getData?.(new TextWriter())
  await zip.close()
  expect(slides).toHaveLength(6)
  const combined = slides.join("\n")
  for (const sample of ["Lorem ipsum", "Your Name", "4.4%", "原生可编辑 PPTX"]) expect(combined).not.toContain(sample)
  for (const text of ["本轮业务数据", "本轮独立结论", "无示例图表和表格", "核对来源", "华北", "12%"])
    expect(combined).toContain(text)
  expect(combined.match(/<a:tbl>/g)).toHaveLength(1)
  expect(chartXml).toContain("Sheet1!$B$2:$B$3")
  expect(chartXml).toContain('<c:externalData r:id="rId1">')
  expect(workbook?.length).toBeGreaterThan(0)
  const spreadsheet = new ZipReader(new Uint8ArrayReader(workbook!))
  const rows = (await spreadsheet.getEntries()).find((entry) => entry.filename === "xl/worksheets/sheet1.xml")
  expect(await rows?.getData?.(new TextWriter())).toContain('<c r="B3"><v>112</v></c>')
  await spreadsheet.close()
  const charts = await readSlideCharts(bytes)
  expect(charts).toHaveLength(1)
  expect(charts[0]?.slide).toBe(5)
  expect(charts[0]?.series[0]).toMatchObject({
    name: "营收",
    points: [
      { label: "上季", value: 100 },
      { label: "本季", value: 112 },
    ],
  })
})
