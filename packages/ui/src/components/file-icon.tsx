import type { Component, JSX } from "solid-js"
import { createMemo, createSignal, createUniqueId, splitProps } from "solid-js"
import { chooseIconName } from "./file-icons/choose"

// Keep the artwork inside the icon so it travels with rows moved into a pop-out window.
const parse = (sprite: string) =>
  new Map(
    Array.from(sprite.matchAll(/<symbol\b([^>]*)>([\s\S]*?)<\/symbol>/g), (match) => [
      match[1].match(/\bid="([^"]+)"/)?.[1],
      { attributes: match[1].replace(/\s+id="[^"]+"/, ""), body: match[2] },
    ]),
  )

let symbols: ReturnType<typeof parse> | undefined
let pending: Promise<void> | undefined
const [ready, setReady] = createSignal(false)
function loadIcons() {
  return (pending ??= import("./file-icons/sprite.svg?raw")
    .then((module) => {
      symbols = parse(module.default)
      setReady(true)
    })
    .catch(() => {
      pending = undefined
    }))
}

export function fileIconArtwork(
  path: string,
  type: "file" | "directory",
  id: string,
  expanded = false,
  refresh?: () => void,
) {
  if (!symbols) {
    const loading = loadIcons()
    if (refresh)
      void loading.then(() => {
        if (symbols) refresh()
      })
    const shape = type === "directory" ? "M2 5h8l2 3h10v12H2Z" : "M5 2h9l5 5v15H5ZM14 2v6h5"
    return (
      '<svg viewBox="0 0 24 24" width="100%" height="100%"><path d="' +
      shape +
      '" stroke="currentColor" stroke-width="1.6" fill="none"/></svg>'
    )
  }
  const name = chooseIconName(path, type, expanded)
  const symbol = symbols.get(name) ?? symbols.get("Document")!
  // The sprite is bundled, trusted markup. Namespace gradients, clips and internal uses per icon.
  const body = symbol.body
    .replace(/\bid="([^"]+)"/g, `id="${id}-$1"`)
    .replace(/url\(#([^)]+)\)/g, `url(#${id}-$1)`)
    .replace(/\b(?:xlink:)?href="#([^"]+)"/g, `href="#${id}-$1"`)
  return `<svg${symbol.attributes} width="100%" height="100%">${body}</svg>`
}

export type FileIconProps = JSX.GSVGAttributes<SVGSVGElement> & {
  node: { path: string; type: "file" | "directory" }
  expanded?: boolean
}

export const FileIcon: Component<FileIconProps> = (props) => {
  const [local, rest] = splitProps(props, ["node", "class", "classList", "expanded"])
  const id = `file-icon-${createUniqueId()}`
  const artwork = createMemo(() => {
    ready()
    return fileIconArtwork(local.node.path, local.node.type, id, local.expanded)
  })
  return (
    <svg
      data-component="file-icon"
      aria-hidden="true"
      {...rest}
      classList={{
        ...local.classList,
        [local.class ?? ""]: !!local.class,
      }}
      innerHTML={artwork()}
    />
  )
}
