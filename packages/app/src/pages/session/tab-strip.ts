import { onCleanup } from "solid-js"

// Keep scrolling local to the strip. scrollIntoView can also move the surrounding pane.
export function bindTabStrip(el: HTMLDivElement) {
  const edges = () => {
    el.toggleAttribute("data-scroll-start", el.scrollLeft > 1)
    el.toggleAttribute("data-scroll-end", el.scrollWidth - el.clientWidth - el.scrollLeft > 1)
  }
  el.addEventListener("scroll", edges, { passive: true })
  const reveal = () => {
    if (
      !el.hasAttribute("data-scroll-start") &&
      !el.hasAttribute("data-scroll-end") &&
      el.scrollWidth <= el.clientWidth
    )
      return
    edges()
    const active = el.querySelector<HTMLElement>(
      '[data-active="true"], [data-slot="tabs-trigger-wrapper"]:has([aria-selected="true"])',
    )
    if (!active || !el.clientWidth) return
    const box = el.getBoundingClientRect()
    const tab = active.getBoundingClientRect()
    const right = box.right - (el.querySelector<HTMLElement>('[data-slot="terminal-new"]')?.offsetWidth ?? 0)
    if (tab.left < box.left) el.scrollLeft += tab.left - box.left
    else if (tab.right > right) el.scrollLeft += tab.right - right
  }
  const size = new ResizeObserver(reveal)
  size.observe(el)
  let frame = 0
  const changes = new MutationObserver(() => {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      reveal()
    })
  })
  changes.observe(el, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: ["data-active", "aria-selected"],
  })
  const wheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
    const before = el.scrollLeft
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientWidth : 1
    el.scrollLeft += event.deltaY * scale
    if (before !== el.scrollLeft) event.preventDefault()
  }
  el.addEventListener("wheel", wheel, { passive: false })
  const navigate = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) return
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
    const buttons = Array.from(el.querySelectorAll<HTMLElement>(":scope > [data-active]"))
      .map((tab) => tab.querySelector("button"))
      .filter((button): button is HTMLButtonElement => !!button && !button.disabled)
    const index = buttons.findIndex((button) => button === event.target)
    if (index < 0) return
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : (index + (event.key === "ArrowLeft" ? -1 : 1) + buttons.length) % buttons.length
    event.preventDefault()
    event.stopPropagation()
    buttons[next]?.focus()
  }
  el.addEventListener("keydown", navigate)
  onCleanup(() => {
    el.removeEventListener("scroll", edges)
    el.removeEventListener("keydown", navigate)
    el.removeEventListener("wheel", wheel)
    cancelAnimationFrame(frame)
    changes.disconnect()
    size.disconnect()
  })
}
