import type { HomeActionId } from "./zen-office"

export type OfficeStarterIconKind = "word" | "excel" | "ppt" | "pdf" | "mail" | "html" | "image"

const fileByKind: Record<OfficeStarterIconKind, string> = {
  word: "document.docx",
  excel: "workbook.xlsx",
  ppt: "slides.pptx",
  pdf: "document.pdf",
  mail: "message.eml",
  html: "page.html",
  image: "image.png",
}

const kindByScene: Record<HomeActionId, OfficeStarterIconKind> = {
  document: "word",
  ppt: "ppt",
  knowledge: "pdf",
  data: "excel",
  design: "image",
  web: "html",
  meeting: "word",
  task: "excel",
  communication: "mail",
}

/**
 * 办公示例卡片使用应用已有的文件类型图标（`@novaway/ui` 的 `FileIcon` 图集），
 * 而不是把每个场景都套上同一个线框场景图标。
 *
 * 优先采用插件 `detail` 前缀写明的交付格式（Word / Excel / PPT / PDF / 邮件），
 * 没写格式时按场景对应到它实际产出的文件类型。
 */
export function officeStarterIcon(scene: HomeActionId, detail: string) {
  const label = detail.trim()
  const lower = label.toLowerCase()
  const kind: OfficeStarterIconKind = lower.startsWith("word")
    ? "word"
    : lower.startsWith("excel")
      ? "excel"
      : lower.startsWith("ppt")
        ? "ppt"
        : lower.startsWith("pdf")
          ? "pdf"
          : label.startsWith("邮件")
            ? "mail"
            : kindByScene[scene]
  return { kind, path: fileByKind[kind] }
}
