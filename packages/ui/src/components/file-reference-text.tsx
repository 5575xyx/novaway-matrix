import { createMemo, For } from "solid-js"
import { FileIcon } from "./file-icon"
import { fileReferences } from "./markdown-file-path"

export function FileReferenceText(props: { text: string }) {
  const references = createMemo(() => fileReferences(props.text))
  return (
    <>
      <For each={references()}>
        {(ref, index) => (
          <>
            {props.text.slice(references()[index() - 1]?.end ?? 0, ref.start)}
            <span data-file-reference="">
              <FileIcon node={{ path: ref.path, type: "file" }} />
              {ref.path}
            </span>
          </>
        )}
      </For>
      {props.text.slice(references().at(-1)?.end ?? 0)}
    </>
  )
}
