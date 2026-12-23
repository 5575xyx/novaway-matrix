import { readdir } from "node:fs/promises"
import path from "node:path"

export async function officeTemplateAssets(packageDir: string) {
  const root = path.resolve(packageDir, "../app/public/assets/office-ppt-templates")
  const families = await Promise.all(
    ["pptx", "presenton-pptx"].map(async (family) =>
      (await readdir(path.join(root, family), { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => family + "/" + entry.name + "/template.pptx"),
    ),
  )
  return ["chart-template.xml", ...families.flat().sort()].map((file) => ({
    key: "office-templates/" + file,
    spec: path.relative(packageDir, path.join(root, file)).split(path.sep).join("/"),
  }))
}
