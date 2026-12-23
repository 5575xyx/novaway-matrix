import type { OfficeArtifact } from "./office-artifact"
import type { OfficePptxTemplateFillSlide } from "@novaway/core/office/pptx-fill-plan"
import { bytesToBase64 } from "./office-export"

export * from "@novaway/core/office/pptx-fill-plan"

export type OfficePptxTemplateFillClient = {
  office: {
    pptxTemplate: {
      fill: (parameters: {
        directory: string
        filename: string
        templateBase64: string
        slides: OfficePptxTemplateFillSlide[]
      }) => Promise<{ data?: { path: string; bytes: number | string } }>
    }
  }
}

export function fillOfficePptxTemplate(input: {
  client: OfficePptxTemplateFillClient
  directory: string
  filename: string
  templateBytes: Uint8Array
  slides: OfficePptxTemplateFillSlide[]
}) {
  return input.client.office.pptxTemplate.fill({
    directory: input.directory,
    filename: input.filename,
    templateBase64: bytesToBase64(input.templateBytes),
    slides: input.slides,
  })
}

export function officePptxTemplateFillFilename(artifact: OfficeArtifact) {
  return `${
    artifact.title
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, "-")
      .replace(/\s+/g, " ")
      .trim() || "office-ppt"
  }-套版.pptx`
}

export function officePptxFillPlanSummary(slides: OfficePptxTemplateFillSlide[]) {
  const summary = slides.reduce(
    (result, slide) => ({
      texts: result.texts + slide.texts.length,
      images: result.images + (slide.images?.length ?? 0),
      tables: result.tables + (slide.tables?.length ?? 0),
      charts: result.charts + (slide.charts?.length ?? 0),
      audio: result.audio + (slide.audio ? 1 : 0),
    }),
    { texts: 0, images: 0, tables: 0, charts: 0, audio: 0 },
  )
  return `已带入 ${summary.texts} 段文本、${summary.images} 张图片、${summary.tables} 个表格、${summary.charts} 个图表${summary.audio ? `、${summary.audio} 段旁白` : ""}`
}
