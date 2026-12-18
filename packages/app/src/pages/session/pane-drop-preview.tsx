import { Show } from "solid-js"
import { useLanguage } from "@/context/language"
import type { SplitEdge } from "./pane-layout"

export function PaneDropPreview(props: {
  area: "chat" | "side-pane"
  edge: SplitEdge | "center"
  box: { x: number; y: number; width: number; height: number }
  title: string | undefined
  createsGroup: boolean
}) {
  const language = useLanguage()
  return (
    <div
      aria-hidden="true"
      data-component={`${props.area}-${props.edge === "center" ? "merge" : "split"}-drop-preview`}
      data-edge={props.edge}
      class="pointer-events-none absolute z-30 grid place-items-center overflow-hidden rounded-md border border-interactive-active"
      style={{
        left: `${props.box.x}px`,
        top: `${props.box.y}px`,
        width: `${props.box.width}px`,
        height: `${props.box.height}px`,
        background: "color-mix(in srgb, var(--border-interactive-active) 18%, transparent)",
      }}
    >
      <Show when={props.title}>
        {(title) => (
          <span class="max-w-[calc(100%-1rem)] truncate rounded-md border border-border bg-surface px-3 py-1.5 text-ui-xs font-medium text-foreground shadow-md">
            {title()}
          </span>
        )}
      </Show>
      <span class="absolute bottom-2 left-2 max-w-[calc(100%-1rem)] truncate rounded bg-surface px-1.5 py-0.5 text-ui-xs font-medium text-interactive-base">
        {language.t(
          props.edge === "center"
            ? "session.split.dropMerge"
            : props.createsGroup
              ? "session.split.dropCreate"
              : "session.split.dropMove",
        )}
      </span>
    </div>
  )
}
