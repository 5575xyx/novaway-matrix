import { Global } from "@novaway/core/global"
import * as Marketplace from "@/extension/marketplace"
import JSZip from "jszip"

export const officePluginID = "office-suite"
export const officeCoordinator = "office-suite_coordinator"
const packageName = "com.novaway.office-suite"

export function installOfficeArchive(archive: string) {
  return installWorkbenchArchive(archive, packageName)
}

/** Keep the specialist dispatch contract executable in CI without the sibling marketplace checkout. */
export async function installOfficeSpecialists(archive?: string) {
  if (archive) return installOfficeArchive(archive)
  const zip = new JSZip()
  const agents = [
    { id: "document", name: "Word", output: "DOCX" },
    { id: "spreadsheet", name: "Excel", output: "XLSX" },
    { id: "presentation", name: "PPT", output: "PPTX" },
  ].map(({ id, name, output }) => {
    const read = id === "presentation" ? "office_pptx_read" : "office_document_read"
    const tools = [read, "office_document_create"]
    return {
      id,
      description: name + " specialist",
      mode: "subagent",
      prompt: { file: "./agent.md" },
      tools: ["skill", ...tools],
      permission: { "*": "ask", skill: { "*": "deny", "office-suite_office-copilot": "allow" } },
      options: {
        businessCapability: {
          id, name, group: "office", whenToUse: "Create editable " + name + " files", tools,
          skills: ["office-suite_office-copilot"], outputs: [output], sideEffects: ["Write project files"],
        },
      },
    }
  })
  zip.file("agent.md", "Use the office skill. Check the delivered file.")
  zip.file("SKILL.md", "---\nname: office-copilot\ndescription: Check office files\n---\nCheck the file after writing.")
  zip.file("plugin.json", JSON.stringify({
    apiVersion: 2, name: officePluginID, version: "1.0.0", kind: "declarative", activationEvents: ["onStartup"],
    contributes: { agents, skills: [{ id: "office-copilot", description: "Check office files", source: { file: "./SKILL.md" } }] },
  }))
  return installWorkbenchArchive(await zip.generateAsync({ type: "nodebuffer" }), packageName)
}

export async function installWorkbenchArchive(archive: string | Buffer, name: string) {
  const bytes = typeof archive === "string" ? Buffer.from(await Bun.file(archive).arrayBuffer()) : archive
  const manifest = await (await JSZip.loadAsync(bytes)).file("plugin.json")?.async("text")
  if (!manifest) throw new Error("Missing plugin manifest in " + name)
  const version: unknown = JSON.parse(manifest).version
  if (typeof version !== "string" || !version) throw new Error("Missing plugin version in " + name)
  // Exercise the actual archive installer without requiring market access in tests.
  const url = "https://1.1.1.1/" + name + "-test.zip"
  const original = globalThis.fetch
  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(input) === url ? Promise.resolve(new Response(new Uint8Array(bytes))) : original(input, init),
    { preconnect: original.preconnect },
  )
  try {
    return await Marketplace.installZip({ name, version, url, sha256: Marketplace.digest(bytes) })
  } finally {
    globalThis.fetch = original
  }
}

export function removeWorkbenchArchive(name: string) {
  return Marketplace.remove(name, Global.Path.config)
}

export function removeOfficeArchive() {
  return removeWorkbenchArchive(packageName)
}
