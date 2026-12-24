import { batch } from "solid-js"

const windows = new WeakMap<HTMLElement, ReturnType<typeof createTaskWindow>>()

// All groups in one scrollport share a single read pass. A selected row can move
// scrollTop during animationFrame, after the browser has dispatched scroll events.
function createTaskWindow(scroll: HTMLElement) {
  const blocks = new Map<HTMLElement, (visible: boolean) => void>()
  let pending = false
  const sync = () => {
    const bounds = scroll.getBoundingClientRect()
    batch(() => {
      for (const [block, show] of blocks) {
        const rect = block.getBoundingClientRect()
        show(rect.bottom >= bounds.top - 240 && rect.top <= bounds.bottom + 240)
      }
    })
  }
  scroll.addEventListener("scroll", sync, { passive: true })
  const resize = new ResizeObserver(sync)
  resize.observe(scroll)
  // An earlier project may load or collapse without changing the scrollport size.
  const observer = new IntersectionObserver(sync, { root: scroll, rootMargin: "240px 0px" })
  return {
    sync,
    register(block: HTMLElement, show: (visible: boolean) => void) {
      blocks.set(block, show)
      observer.observe(block)
      if (!pending) {
        pending = true
        queueMicrotask(() => {
          pending = false
          if (blocks.size) sync()
        })
      }
      return () => {
        observer.unobserve(block)
        blocks.delete(block)
        if (blocks.size) return
        scroll.removeEventListener("scroll", sync)
        resize.disconnect()
        observer.disconnect()
        windows.delete(scroll)
      }
    },
  }
}

export function registerTaskBlock(block: HTMLElement, show: (visible: boolean) => void) {
  const scroll = block.closest<HTMLElement>('[data-slot="sidebar-task-scroll"]')
  if (!scroll || typeof IntersectionObserver === "undefined" || typeof ResizeObserver === "undefined") {
    show(true)
    return () => {}
  }
  const view = windows.get(scroll) ?? createTaskWindow(scroll)
  windows.set(scroll, view)
  return view.register(block, show)
}

export function syncTaskWindows(scroll: HTMLElement) {
  windows.get(scroll)?.sync()
}
