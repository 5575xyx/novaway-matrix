import type { Component, JSX } from "solid-js"
import { createMemo, createUniqueId, splitProps } from "solid-js"
import sprite from "./file-icons/sprite.svg?raw"
import { chooseIconName } from "./file-icons/choose"

// Keep the artwork inside the icon so it travels with rows moved into a pop-out window.
const symbols = new Map(
  Array.from(sprite.matchAll(/<symbol\b([^>]*)>([\s\S]*?)<\/symbol>/g), (match) => [
    match[1].match(/\bid="([^"]+)"/)?.[1],
    { attributes: match[1].replace(/\s+id="[^"]+"/, ""), body: match[2] },
  ]),
)

export function fileIconArtwork(path: string, type: "file" | "directory", id: string, expanded = false) {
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
  const artwork = createMemo(() => fileIconArtwork(local.node.path, local.node.type, id, local.expanded))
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
