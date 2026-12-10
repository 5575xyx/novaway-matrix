import { readFile, writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import postcss from "postcss"
import selectorParser from "postcss-selector-parser"

const office = resolve(import.meta.dir, "../public/office")
const assets: Array<{ css: string; scope: string; js?: string; root?: string; saved?: string }> = [
  { css: "docx-editor.css", js: "docx-editor.js", scope: "office-docx-editor", root: "n", saved: "x" },
  { css: "slides-editor.css", js: "slides-editor.js", scope: "office-slides-editor", root: "n", saved: "I" },
  { css: "pdf-editor.css", js: "pdf-editor.js", scope: "office-pdf-editor", root: "t", saved: "me" },
  { css: "sheets-editor.css", scope: "office-sheets-editor" },
]

function scopeCss(source: string, scope: string) {
  const root = postcss.parse(source)
  const parser = selectorParser((selectors) => {
    selectors.each((selector) => {
      const first = selector.nodes.find((node) => node.type !== "comment")
      if (!first) return
      const wrapper = selectorParser.className({ value: scope })
      if (first.type === "class" && first.value === scope) return
      if (first.type === "pseudo" && first.value === ":root") {
        first.replaceWith(wrapper)
        return
      }
      if (first.type === "tag" && ["html", "body"].includes(first.value.toLowerCase())) {
        first.replaceWith(wrapper)
        return
      }
      if (first.type === "id" && first.value === "root") {
        first.replaceWith(wrapper)
        return
      }
      if (first.type === "attribute" && first.attribute === "data-theme") {
        selector.prepend(wrapper)
        return
      }
      selector.prepend(selectorParser.combinator({ value: " " }))
      selector.prepend(wrapper)
    })
  })

  root.walkRules((rule) => {
    let ancestor = rule.parent
    while (ancestor && ancestor.type !== "root") {
      if (ancestor.type === "atrule" && /keyframes$/i.test(ancestor.name)) return
      ancestor = ancestor.parent
    }
    rule.selector = parser.processSync(rule.selector, { lossless: false })
  })
  return `/* novaway-office-scope:${scope} */\n${root.toString()}`
}

function replaceOnce(source: string, before: string, after: string, file: string) {
  const count = source.split(before).length - 1
  if (count !== 1) throw new Error(`${file}: expected exactly one occurrence, found ${count}: ${before}`)
  return source.replace(before, after)
}

for (const asset of assets) {
  const cssPath = resolve(office, asset.css)
  const css = await readFile(cssPath, "utf8")
  if (!css.startsWith(`/* novaway-office-scope:${asset.scope} */`)) {
    await writeFile(cssPath, scopeCss(css, asset.scope))
  }
  if (!asset.js || !asset.root || !asset.saved) continue

  const jsPath = resolve(office, asset.js)
  let js = await readFile(jsPath, "utf8")
  if (!js.includes(`novaway-theme-scope:${asset.scope}`)) {
    js = replaceOnce(
      js,
      `let ${asset.saved} = document.documentElement.getAttribute("data-theme")`,
      `let ${asset.saved} = ${asset.root}.getAttribute("data-theme") /* novaway-theme-scope:${asset.scope} */`,
      asset.js,
    )
    const environmentTheme = `document.documentElement.setAttribute("data-theme", e.environment.colorScheme)`
    const environmentThemeCount = js.split(environmentTheme).length - 1
    if (!environmentThemeCount) throw new Error(`${asset.js}: editor theme setter not found`)
    js = js.replaceAll(environmentTheme, `${asset.root}.setAttribute("data-theme", e.environment.colorScheme)`)
    js = replaceOnce(
      js,
      `document.documentElement.setAttribute("data-theme", ${asset.saved})`,
      `${asset.root}.setAttribute("data-theme", ${asset.saved})`,
      asset.js,
    )
    js = replaceOnce(
      js,
      `document.documentElement.removeAttribute("data-theme")`,
      `${asset.root}.removeAttribute("data-theme")`,
      asset.js,
    )
  }
  // These callbacks are outside the mount function. Its minified local names
  // are not in scope here; resolve the editor element, never the app root.
  const editor = `document.querySelector(".${asset.scope}")?`
  js = js.replace(
    /document\.documentElement\.(lang|dir) = (\w+\(\w+\))/g,
    (_, attribute, value) => `${editor}.setAttribute("${attribute}", ${value})`,
  )
  js = js.replaceAll(
    'document.documentElement.classList.toggle("genoffice-popover-open",',
    `${editor}.classList.toggle("genoffice-popover-open",`,
  )
  js = js.replace(
    /document\.body\.classList\.(add|remove)\("(show-curtain|docs-crop-active)"\)/g,
    (_, method, state) => `${editor}.classList.${method}("${state}")`,
  )
  if (asset.scope === "office-docx-editor") {
    js = js.replace(
      'let t = document.documentElement.getAttribute("data-theme")',
      'let t = document.documentElement.getAttribute("data-color-scheme")',
    )
  }
  await writeFile(jsPath, js)
}

const sheetsPath = resolve(office, "sheets-editor.js")
let sheets = await readFile(sheetsPath, "utf8")
const sheetsDarkMode = `;(L(W),
        W
          ? document.documentElement.classList.add("univer-dark")
          : document.documentElement.classList.remove("univer-dark"))`
if (sheets.includes(sheetsDarkMode)) {
  sheets = replaceOnce(sheets, sheetsDarkMode, `L(W)`, "sheets-editor.js")
  await writeFile(sheetsPath, sheets)
}
