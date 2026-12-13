import { expect, test } from "bun:test"
import { splitFileIconArtwork } from "./file-icon-assets"
import { chooseIconName, mappedFileIconNames } from "../../ui/src/components/file-icons/choose"

const sprite = new URL("../../ui/src/components/file-icons/sprite.svg", import.meta.url)

test("packages all mapped symbols in a compact catalog and keeps theme-dependent symbols inline", async () => {
  const original = await Bun.file(sprite).text()
  const split = splitFileIconArtwork(original)
  const symbols = new Map(
    [...split.sprite.matchAll(/<symbol\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/symbol>/g)].map((match) => [
      match[1],
      match[2],
    ]),
  )
  expect(new Set(symbols.keys())).toEqual(mappedFileIconNames())
  expect(split.sprite.length).toBeLessThan(original.length / 10)
  for (const name of ["Folder", "FolderOpen", "FolderGithub"]) {
    expect(symbols.get(name)).toContain("currentColor")
    expect(split.assets.has(name)).toBe(false)
  }
  for (const folder of ["src", "docs", ".github", "unknown-folder"]) {
    expect(symbols.has(chooseIconName(folder, "directory", false))).toBe(true)
    expect(symbols.has(chooseIconName(folder, "directory", true))).toBe(true)
  }
  expect(split.assets.has("Document")).toBe(false)
  expect(symbols.get("Document")).toContain("<path")
  expect(symbols.get("Rollup")).toContain('<image x="100" y="100" width="800" height="800"')
  for (const [name, color] of Object.entries({
    Typescript: "#3178c6",
    Word: "#185ABD",
    Excel: "#107C41",
    Powerpoint: "#C43E1C",
  })) {
    expect(symbols.get(name)).toContain(`${name}.svg`)
    expect(split.assets.get(name)).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(split.assets.get(name)?.toLowerCase()).toContain(color.toLowerCase())
  }
})

test("fails the build instead of shipping a missing mapped icon", async () => {
  const missing = (await Bun.file(sprite).text()).replace('id="Excel"', 'id="RemovedExcel"')
  expect(() => splitFileIconArtwork(missing)).toThrow("Missing file icon symbols: Excel")
})
