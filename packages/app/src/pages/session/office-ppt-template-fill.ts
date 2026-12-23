import JSZip from "jszip"
import type { OfficeArtifact } from "./office-artifact"
import { officePptTemplateFile } from "./office-ppt-template-catalog"
import type { OfficeExportFile, OfficePptTemplateChoice } from "./office-export"
import { derivePptxAnimationConfig, fillPptxTemplate, hydrateOfficeSlideAssets, isOfficePptAnimationConfig, normalizePartPath, parseRelationships, parseTemplateSlideShapes, slideRoleSourceIndex, templatePageIndex, type OfficeAssetContent, type OfficePptTemplateShape } from "@novaway/core/office/pptx-template-fill"

export { derivePptxAnimationConfig, fillPptxTemplate, hydrateOfficeSlideAssets, officePptTemplateSlideCount, xlsxSheetNamesFromBase64 } from "@novaway/core/office/pptx-template-fill"
export type { OfficeAssetContent, OfficePptAnimationConfig, OfficePptTemplateShape } from "@novaway/core/office/pptx-template-fill"

export async function createOfficeExportFileFromPptxTemplate(
  artifact: OfficeArtifact,
  template: OfficePptTemplateChoice,
  options?: {
    includeAnimations?: boolean
    includeNarration?: boolean
    readAsset?: (path: string) => Promise<OfficeAssetContent>
  },
): Promise<OfficeExportFile> {
  if (typeof template !== "string" || !officePptTemplateFile(template)) {
    throw new Error("当前模板不是真实 PPTX 模板")
  }
  const templatePath = officePptTemplateFile(template)
  if (!templatePath) throw new Error(`模板文件不存在：${template}`)
  const response = await fetch(templatePath)
  if (!response.ok) throw new Error(`模板加载失败：${template}`)
  const templateBytes = new Uint8Array(await response.arrayBuffer())
  const chartTemplateResponse = await fetch("/assets/office-ppt-templates/chart-template.xml")
  const chartTemplateXml = chartTemplateResponse.ok ? await chartTemplateResponse.text() : undefined
  const animationsResponse = await fetch(templatePath.replace(/\/template\.pptx$/, "/animations.json"))
  const animationsData = animationsResponse.ok ? await animationsResponse.json() : undefined
  const animations = isOfficePptAnimationConfig(animationsData)
    ? animationsData
    : await derivePptxAnimationConfig(templateBytes)
  const includeAnimations = options?.includeAnimations === true
  const exportArtifact =
    options?.includeNarration === false
      ? { ...artifact, slides: artifact.slides.map((slide) => ({ ...slide, audio: undefined })) }
      : artifact
  const hydratedArtifact = options?.readAsset
    ? await hydrateOfficeSlideAssets(exportArtifact, options.readAsset)
    : exportArtifact
  const bytes = await fillPptxTemplate(templateBytes, hydratedArtifact, {
    chartTemplateXml,
    animations: includeAnimations ? animations : undefined,
    disableAnimations: !includeAnimations,
  })
  return {
    filename: `${filenameSafe(artifact.title)}.pptx`,
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    bytes,
    label: "导出 PPTX",
  }
}

export async function officePptTemplateSlideShapes(
  template: OfficePptTemplateChoice,
  role: string,
  templateBytes?: Uint8Array,
  options?: { pageIndex?: number; totalPages?: number },
): Promise<OfficePptTemplateShape[]> {
  return createSlideShapeReader(template, templateBytes)(role, options)
}

async function openShapeTemplate(template: OfficePptTemplateChoice, templateBytes?: Uint8Array, signal?: AbortSignal) {
  const bytes = templateBytes ?? (await loadTemplateBytes(template, signal))
  if (!bytes) return undefined
  const zip = await JSZip.loadAsync(bytes)
  const presentationRels = await zip.file("ppt/_rels/presentation.xml.rels")?.async("string")
  if (!presentationRels) return undefined
  const sourceSlides = parseRelationships(presentationRels)
    .filter((item) => item.type.endsWith("/slide"))
    .map((item) => normalizePartPath(item.target))
  if (!sourceSlides.length) return undefined
  return { zip, sourceSlides }
}

// Each open editor owns one archive. Concurrent page changes share the download
// and relationship index, but a failed download can be retried on the next page.
export function createSlideShapeReader(
  template: OfficePptTemplateChoice,
  templateBytes?: Uint8Array,
  signal?: AbortSignal,
) {
  let archive: ReturnType<typeof openShapeTemplate> | undefined
  return async (role: string, options?: { pageIndex?: number; totalPages?: number }, pageSignal?: AbortSignal) => {
    if (signal?.aborted || pageSignal?.aborted) return []
    archive ??= openShapeTemplate(template, templateBytes, signal).then(
      (result) => {
        if (!result) archive = undefined
        return result
      },
      (error) => {
        archive = undefined
        throw error
      },
    )
    const source = await archive
    if (!source || signal?.aborted || pageSignal?.aborted) return []
    const sourceSlides = source.sourceSlides
    const sourceIndex =
      options?.pageIndex !== undefined && options.totalPages
        ? templatePageIndex(sourceSlides.length, options.totalPages, options.pageIndex)
        : slideRoleSourceIndex(role, sourceSlides.length)
    const sourcePath = sourceSlides[sourceIndex]
    const slideXml = sourcePath ? await source.zip.file(sourcePath)?.async("string") : undefined
    if (signal?.aborted || pageSignal?.aborted) return []
    const shapes = slideXml ? parseTemplateSlideShapes(slideXml) : []
    if (role === "data" && !shapes.some((item) => item.id === 200)) {
      shapes.push({
        id: 200,
        name: "Chart",
        kind: "chart",
        x: 685800,
        y: 1550000,
        cx: 7772400,
        cy: 2600000,
      })
    }
    return shapes
  }
}

async function loadTemplateBytes(template: OfficePptTemplateChoice, signal?: AbortSignal) {
  const templatePath = officePptTemplateFile(template)
  if (!templatePath) return undefined
  const response = await fetch(templatePath, { signal })
  if (!response.ok) return undefined
  return new Uint8Array(await response.arrayBuffer())
}

function filenameSafe(input: string) {
  const value = input
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
  return value || "办公产物"
}
