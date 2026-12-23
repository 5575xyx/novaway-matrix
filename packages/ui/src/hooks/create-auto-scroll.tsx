import { createEffect, on, onCleanup } from "solid-js"
import { createStore } from "solid-js/store"
import { createEventListener } from "@solid-primitives/event-listener"
import { createResizeObserver } from "@solid-primitives/resize-observer"

export interface AutoScrollOptions {
  working: () => boolean
  onUserInteracted?: () => void
  overflowAnchor?: "none" | "auto" | "dynamic"
  bottomThreshold?: number
  /** The consumer already owns resize-driven anchoring, e.g. a virtualized list. */
  resizeHandledExternally?: boolean
}

export function createAutoScroll(options: AutoScrollOptions) {
  let settling = false
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let autoTimer: ReturnType<typeof setTimeout> | undefined
  let auto: { top: number; time: number } | undefined

  const threshold = () => options.bottomThreshold ?? 10
  let measuredMaxScrollTop = 0
  const geometry = { clientHeight: 0, scrollHeight: 0, scrollTop: 0 }

  const measureMaxScrollTop = (el: HTMLElement) => {
    geometry.scrollHeight = el.scrollHeight
    geometry.clientHeight = el.clientHeight
    geometry.scrollTop = el.scrollTop
    measuredMaxScrollTop = Math.max(0, geometry.scrollHeight - geometry.clientHeight)
    return measuredMaxScrollTop
  }

  const distanceFromBottom = (el: HTMLElement) => {
    return measuredMaxScrollTop - el.scrollTop
  }

  const canScroll = () => measuredMaxScrollTop > 1

  const [store, setStore] = createStore({
    contentRef: undefined as HTMLElement | undefined,
    scrollRef: undefined as HTMLElement | undefined,
    userScrolled: false,
  })

  const active = () => options.working() || settling

  // Browsers can dispatch scroll events asynchronously. If new content arrives
  // between us calling `scrollTo()` and the subsequent `scroll` event firing,
  // the handler can see a non-zero `distanceFromBottom` and incorrectly assume
  // the user scrolled.
  const markAuto = () => {
    auto = {
      top: measuredMaxScrollTop,
      time: Date.now(),
    }

    // Refresh the timestamp/target on every follow, but keep only one expiry
    // timer alive instead of clearing and reallocating one for each resize tick.
    if (autoTimer) return
    const expire = () => {
      const remaining = 1500 - (Date.now() - (auto?.time ?? 0))
      if (remaining > 0) {
        autoTimer = setTimeout(expire, remaining)
        return
      }
      auto = undefined
      autoTimer = undefined
    }
    autoTimer = setTimeout(expire, 1500)
  }

  const isAuto = (offset: number) => {
    const a = auto
    if (!a) return false

    if (Date.now() - a.time > 1500) {
      auto = undefined
      return false
    }

    return Math.abs(offset - a.top) < 2
  }

  const scrollToBottomNow = (behavior: ScrollBehavior) => {
    const el = store.scrollRef
    if (!el) return
    markAuto()
    if (behavior === "smooth") {
      el.scrollTo({ top: measuredMaxScrollTop, behavior })
      return
    }

    // `scrollTop` assignment bypasses any CSS `scroll-behavior: smooth`.
    el.scrollTop = measuredMaxScrollTop
  }

  const scrollToBottom = (force: boolean) => {
    if (!force && !active()) return

    if (force && store.userScrolled) setStore("userScrolled", false)

    const el = store.scrollRef
    if (!el) return

    if (!force && store.userScrolled) return

    const distance = distanceFromBottom(el)
    if (distance < 2) {
      markAuto()
      return
    }

    // For auto-following content we prefer immediate updates to avoid
    // visible "catch up" animations while content is still settling.
    scrollToBottomNow("auto")
  }

  const stop = () => {
    const el = store.scrollRef
    if (!el) return
    if (!canScroll()) {
      if (store.userScrolled) setStore("userScrolled", false)
      return
    }
    if (store.userScrolled) return

    setStore("userScrolled", true)
    options.onUserInteracted?.()
  }

  const handleWheel = (e: WheelEvent) => {
    if (e.deltaY >= 0) return
    // If the user is scrolling within a nested scrollable region (tool output,
    // code block, etc), don't treat it as leaving the "follow bottom" mode.
    // Those regions opt in via `data-scrollable`.
    const el = store.scrollRef
    const target = e.target instanceof Element ? e.target : undefined
    const nested = target?.closest("[data-scrollable]")
    if (el && nested && nested !== el) return
    stop()
  }

  const handleScrollOffset = (offset: number) => {
    if (!store.scrollRef) return

    // Auto-follow scroll events are already identified by their target offset.
    // Check that marker before reading scrollHeight, which can force layout on
    // every virtualizer-driven update while assistant text is streaming.
    if (!store.userScrolled && isAuto(offset)) return

    if (!canScroll()) {
      if (store.userScrolled) setStore("userScrolled", false)
      return
    }

    geometry.scrollTop = offset
    if (measuredMaxScrollTop - geometry.scrollTop < threshold()) {
      if (store.userScrolled) setStore("userScrolled", false)
      return
    }

    stop()
  }

  const handleInteraction = () => {
    if (!active()) return
    const selection = window.getSelection()
    if (selection && selection.toString().length > 0) {
      stop()
    }
  }

  const updateOverflowAnchor = (el: HTMLElement) => {
    const mode = options.overflowAnchor ?? "dynamic"

    if (mode === "none") {
      el.style.overflowAnchor = "none"
      return
    }

    if (mode === "auto") {
      el.style.overflowAnchor = "auto"
      return
    }

    el.style.overflowAnchor = store.userScrolled ? "auto" : "none"
  }

  createResizeObserver(
    () => [store.contentRef, store.scrollRef],
    () => {
      const el = store.scrollRef
      if (el) measureMaxScrollTop(el)
      if (el && !canScroll()) {
        if (store.userScrolled) setStore("userScrolled", false)
        return
      }
      if (options.resizeHandledExternally) return
      if (!active()) return
      if (store.userScrolled) return
      // ResizeObserver fires after layout, before paint.
      // Keep the bottom locked in the same frame to avoid visible
      // "jump up then catch up" artifacts while streaming content.
      scrollToBottom(false)
    },
  )

  createEffect(
    on(options.working, (working: boolean) => {
      settling = false
      if (settleTimer) clearTimeout(settleTimer)
      settleTimer = undefined

      if (working) {
        if (!store.userScrolled) scrollToBottom(true)
        return
      }

      settling = true
      settleTimer = setTimeout(() => {
        settling = false
      }, 300)
    }),
  )

  createEffect(() => {
    // Track `userScrolled` even before `scrollRef` is attached, so we can
    // update overflow anchoring once the element exists.
    store.userScrolled
    const el = store.scrollRef
    if (!el) return
    updateOverflowAnchor(el)
  })

  createEventListener(() => store.scrollRef, "wheel", handleWheel, { passive: true })

  onCleanup(() => {
    if (settleTimer) clearTimeout(settleTimer)
    if (autoTimer) clearTimeout(autoTimer)
  })

  return {
    scrollRef: (el: HTMLElement | undefined) => {
      if (el) measureMaxScrollTop(el)
      setStore("scrollRef", el)
    },
    contentRef: (el: HTMLElement | undefined) => setStore("contentRef", el),
    handleScrollOffset,
    handleScroll: () => {
      if (store.scrollRef) handleScrollOffset(store.scrollRef.scrollTop)
    },
    // Borrowed snapshot refreshed on resize and manual scroll. Keep frame
    // callbacks from forcing layout after the virtualizer has changed rows.
    geometry: () => geometry as Readonly<typeof geometry>,
    handleInteraction,
    pause: stop,
    resume: () => {
      if (store.userScrolled) setStore("userScrolled", false)
      scrollToBottom(true)
    },
    scrollToBottom: () => scrollToBottom(false),
    forceScrollToBottom: () => scrollToBottom(true),
    userScrolled: () => store.userScrolled,
  }
}
