import { expect, test } from "bun:test"
import { chooseIconName } from "./choose"

test("common formats resolve to real symbols in the shared sprite", async () => {
  const sprite = await Bun.file(new URL("./sprite.svg", import.meta.url)).text()
  const formats = {
    js: "SourceCode",
    ts: "Typescript",
    sql: "Database",
    sh: "Console",
    css: "Css",
    html: "Html",
    csv: "Table",
    xlsx: "Excel",
    xlsm: "Excel",
    pdf: "Pdf",
    docx: "Word",
    eml: "Email",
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
  expect(artwork("main.mjs")).toContain("#64748b")
  expect(artwork("main.cts")).toContain("#3178c6")
  expect(artwork("main.py")).toContain("#306998")
  expect(artwork("main.py")).toContain("#ffd43b")
  expect(artwork("main.go")).toContain("#00ACD7")
  expect(artwork("style.css")).toContain('fill="#639"')
})


test("Microsoft document symbols keep their upstream shapes and colors", async () => {
  const sprite = await Bun.file(new URL("./sprite.svg", import.meta.url)).text()
  for (const [extension, fill] of Object.entries({ docx: "#185ABD", xlsx: "#107C41", pptx: "#C43E1C", pdf: "#D65532" })) {
    const name = chooseIconName(`file.${extension}`, "file", false)
    const symbol = sprite.split(`viewBox="0 0 48 48" id="${name}">`)[1]?.split("</symbol>")[0]
    expect(symbol).toContain(fill)
  }
})


test("verified project marks resolve for primary extensions and aliases", async () => {
  const sprite = await Bun.file(new URL("./sprite.svg", import.meta.url)).text()
  for (const [extension, name] of Object.entries({
    html: "Html", htm: "Html", css: "Css", rs: "Rust", php: "Php", svelte: "Svelte", rb: "Ruby",
    java: "Java", lua: "Lua", scala: "Scala", graphql: "Graphql", ex: "Elixir", jl: "Julia",
    r: "R", sass: "Sass", zig: "Zig", erl: "Erlang", jsx: "React", tsx: "React",
    cpp: "Cpp", hpp: "Cpp", cs: "Csharp", hs: "Haskell", less: "Less", ps1: "Powershell", psm1: "Powershell",
    vue: "Vue", kt: "Kotlin", kts: "Kotlin", swift: "Swift", dart: "Dart",
  } as const)) {
    expect(chooseIconName(`file.${extension}`, "file", false)).toBe(name)
    expect(sprite.includes(`id="${name}">`), name).toBe(true)
  }
})


test("JavaScript and C use the neutral source icon instead of unverified brand marks", () => {
  for (const extension of ["js", "mjs", "cjs", "js.map", "c", "h"]) {
    expect(chooseIconName(`file.${extension}`, "file", false)).toBe("SourceCode")
  }
})
