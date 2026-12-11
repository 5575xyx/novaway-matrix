import { expect, test } from "bun:test"
import { chooseIconName } from "./choose"

test("common formats resolve to real symbols in the shared sprite", async () => {
  const sprite = await Bun.file(new URL("./sprite.svg", import.meta.url)).text()
  const formats = {
    js: "Javascript",
    ts: "Typescript",
    sql: "Database",
    sh: "Console",
    css: "Css",
    html: "Html",
    csv: "Table",
    xlsx: "Table",
    docx: "Word",
    pptx: "Powerpoint",
    md: "Markdown",
    jsonc: "Json",
    woff2: "Font",
    webp: "Image",
  } as const
  for (const [extension, name] of Object.entries(formats)) {
    expect(chooseIconName(`C:\\workspace\\file.${extension.toUpperCase()}`, "file", false)).toBe(name)
    expect(sprite).toContain(`id="${name}"`)
  }
  expect(chooseIconName("file.unknown", "file", false)).toBe("Document")
  expect(chooseIconName("constructor", "file", false)).toBe("Document")
})


test("shared language icons have distinct original fills", async () => {
  const sprite = await Bun.file(new URL("./sprite.svg", import.meta.url)).text()
  const artwork = (path: string) => {
    const name = chooseIconName(path, "file", false)
    return sprite.split(`id="${name}"`)[1]?.split("</symbol>")[0] ?? ""
  }
  expect(artwork("main.mjs")).toContain("#ffca28")
  expect(artwork("main.cts")).toContain("#3178c6")
  expect(artwork("main.py")).toContain("#306998")
  expect(artwork("main.py")).toContain("#ffd43b")
  expect(artwork("main.go")).toContain("#00ACD7")
  expect(artwork("style.css")).toContain("#7e57c2")
})
