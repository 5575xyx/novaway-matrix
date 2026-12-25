import { createUniqueId, Show, type JSX } from "solid-js"
import { Icon } from "@novaway/ui/icon"
import { ToolStatusIcon, type ToolStatusTone } from "@novaway/ui/tool-status-icon"

/**
 * Shared Orca-style process group shell.
 * The timeline supplies the localized summary and process rows; this component
 * owns the stable DOM contract used by the desktop UI and browser regression tests.
 */
export function TurnFoldView(props: {
  label: string
  open: boolean
  count?: string
  duration?: string
  failure?: string
  statusTone?: ToolStatusTone
  working?: boolean
  completed?: boolean
  collapseLabel?: string
  onToggle?: () => void
  children: JSX.Element
}): JSX.Element {
  const detailID = createUniqueId()
  let trigger!: HTMLButtonElement
  const rows = () => props.children
  const tone = (): ToolStatusTone => {
    if (props.statusTone) return props.statusTone
    if (props.working) return "active"
    if (props.failure) return "error"
    return "done"
  }

  return (
    <div data-component="turn-fold" data-open={props.open} data-history={props.completed || undefined} class="w-full">
      <button
        ref={trigger}
        type="button"
        data-component="turn-fold-trigger"
        class="flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-hover"
        title={[props.label, props.count, props.failure, props.duration].filter(Boolean).join(" · ")}
        aria-expanded={props.open}
        aria-controls={detailID}
        data-working={props.working ? "true" : undefined}
        data-failed={props.failure ? "true" : undefined}
        onClick={() => props.onToggle?.()}
      >
        <ToolStatusIcon tone={tone()} />
        <span class="min-w-0 truncate text-13-regular text-foreground-subtle">{props.label}</span>
        <Show when={props.count}>
          <span data-slot="fold-count" class="shrink-0 whitespace-nowrap text-12-regular tabular-nums text-foreground-subtle">
            · {props.count}
          </span>
        </Show>
        <Show when={props.failure}>
          <span data-slot="fold-failure">{props.failure}</span>
        </Show>
        <Show when={props.duration}>
          <span data-slot="fold-duration" class="shrink-0 tabular-nums text-ui-xs text-foreground-subtle">
            {props.duration}
          </span>
        </Show>
        <span
          class="grid size-4 shrink-0 place-items-center text-foreground-subtlest motion-safe:transition-transform duration-150"
          classList={{ "rotate-180": props.open }}
        >
          <Icon name="lu-chevron-down" size="small" />
        </span>
      </button>
      <div
        id={detailID}
        data-component="turn-fold-detail"
        class="grid motion-safe:transition-[grid-template-rows] duration-150 ease-out"
        style={{ "grid-template-rows": props.open ? "1fr" : "0fr" }}
        inert={!props.open}
        aria-hidden={!props.open}
      >
        <div class="overflow-hidden">
          {rows()}
          <Show when={props.collapseLabel}>
            <div data-slot="history-footer">
              <button
                type="button"
                aria-controls={detailID}
                onClick={() => {
                  trigger.focus({ preventScroll: true })
                  props.onToggle?.()
                  trigger.scrollIntoView({ block: "nearest" })
                }}
              >
                {props.collapseLabel}
                <Icon name="lu-chevron-down" size="small" class="rotate-180" />
              </button>
            </div>
          </Show>
        </div>
      </div>
    </div>
  )
}
