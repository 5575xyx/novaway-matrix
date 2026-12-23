import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

let bundled: Promise<Record<string, string> | undefined> | undefined

async function readTemplateAsset(file: string) {
  bundled ??=
    // @ts-expect-error generated in both the Node and standalone builds
    import("novaway-skills.gen.ts").then(
      (module) => module.default as Record<string, string>,
      () => undefined,
    )
  const source = (await bundled)?.["office-templates/" + file]
  if (source) return readFile(path.resolve(path.dirname(fileURLToPath(import.meta.url)), source))
  return readFile(new URL("../../../../app/public/assets/office-ppt-templates/" + file, import.meta.url))
}

export async function loadPptxTemplate(id: string) {
  const match = /^(pptx|presenton)-([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(id)
  if (!match) throw new Error("未知 PPTX 模板 ID，请提供模板选择器中显示的实际模板 ID。")
  const family = match[1] === "pptx" ? "pptx" : "presenton-pptx"
  const bytes = await readTemplateAsset(family + "/" + match[2] + "/template.pptx").catch(() => {
    throw new Error("当前宿主没有指定模板 " + id + "。请告知用户，勿悄悄使用其他版式。")
  })
  return { bytes, chartTemplateXml: (await readTemplateAsset("chart-template.xml")).toString("utf8") }
}
