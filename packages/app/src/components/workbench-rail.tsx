import { createUniqueId } from "solid-js"
import { createStore } from "solid-js/store"
import { createResizeObserver } from "@solid-primitives/resize-observer"
import { Icon } from "@novaway/ui/icon"

export function createWorkbenchRail(label: () => string) {
  const id = createUniqueId()
  const [state, setState] = createStore({ compact: false, open: false, folded: false })
  const expanded = () => (state.compact ? state.open : !state.folded)
  let toggle: HTMLButtonElement | undefined
  const dismiss = () => {
    if (!state.compact || !state.open) return
    setState("open", false)
    toggle?.focus({ preventScroll: true })
  }
  const observe = (element: HTMLDivElement) => {
    createResizeObserver(element, ({ width }) => {
      const compact = width <= 640
      if (width && state.compact !== compact) setState({ compact, open: false })
    })
  }
  const Toggle = () => (
    <button
      ref={toggle}
      type="button"
      data-wb="rail-toggle"
      aria-controls={id}
      aria-expanded={expanded()}
      aria-label={label()}
      title={label()}
      onClick={() => {
        if (state.compact) return setState("open", !state.open)
        setState("folded", !state.folded)
      }}
    >
      <Icon name={expanded() ? "sidebar-active" : "sidebar"} size="small" />
      <span>{label()}</span>
    </button>
  )
  return {
    id,
    observe,
    Toggle,
    expanded,
    dismiss,
    exclusive: () => state.compact && state.open,
    onKeyDown(event: KeyboardEvent) {
      if (!state.compact || !state.open || event.key !== "Escape" || event.isComposing || event.defaultPrevented) return
      if (event.target instanceof HTMLInputElement && event.target.value) return
      event.preventDefault()
      event.stopPropagation()
      dismiss()
    },
  }
}
