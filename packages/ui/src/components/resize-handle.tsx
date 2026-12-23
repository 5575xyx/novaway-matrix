import { onCleanup, splitProps, type JSX } from "solid-js"
import { createFrameCoalescer } from "../util/frame-coalesce"

export interface ResizeHandleProps extends Omit<JSX.HTMLAttributes<HTMLDivElement>, "onResize"> {
  direction: "horizontal" | "vertical"
  edge?: "start" | "end"
  size: number
  min: number
  max: number
  onResize: (size: number) => void
  /** Preview during a drag, then clear with undefined on commit or cancellation. */
  onPreviewSize?: (size: number | undefined) => void
  onCollapse?: () => void
  collapseThreshold?: number
}

export function ResizeHandle(props: ResizeHandleProps) {
  const [local, rest] = splitProps(props, [
    "direction",
    "edge",
    "size",
    "min",
    "max",
    "onResize",
    "onPreviewSize",
    "onCollapse",
    "collapseThreshold",
    "class",
    "classList",
  ])

  let cancel: (() => void) | undefined
  let captured: number | undefined
  onCleanup(() => cancel?.())
  const handleMouseDown = (e: MouseEvent) => {
    if (e.button !== 0 || cancel) return
    e.preventDefault()
    const edge = local.edge ?? (local.direction === "vertical" ? "start" : "end")
    const start = local.direction === "horizontal" ? e.clientX : e.clientY
    const startSize = local.size
    let current = startSize

    // 拖动期间才显示指示线（规格：默认隐藏，hover / 键盘聚焦 / 拖动时显示）。
    const el = e.currentTarget instanceof HTMLElement ? e.currentTarget : undefined
    el?.setAttribute("data-dragging", "")

    const previousSelect = document.body.style.userSelect
    const previousOverflow = document.body.style.overflow
    document.body.style.userSelect = "none"
    document.body.style.overflow = "hidden"
    document.body.setAttribute("data-resizing", "")

    // 拖动期间按帧合并：mousemove 在高回报率下每秒可发上千次，逐次写布局会把
    // 拖拽变成一堆排队中的重算。这里只保证「每帧应用到最后的指针位置」。
    let applied = startSize
    const applySize = createFrameCoalescer<number>((size) => {
      if (size === applied) return
      applied = size
      if (local.onPreviewSize) local.onPreviewSize(size)
      else local.onResize(size)
    })

    const finish = () => {
      cancel = undefined
      if (captured !== undefined && el?.hasPointerCapture(captured)) el.releasePointerCapture(captured)
      captured = undefined
      el?.removeAttribute("data-dragging")
      document.body.style.userSelect = previousSelect
      document.body.style.overflow = previousOverflow
      document.body.removeAttribute("data-resizing")
      document.removeEventListener("mousemove", onMouseMove)
      document.removeEventListener("mouseup", onMouseUp)
      window.removeEventListener("blur", interrupt)
      window.removeEventListener("pointercancel", interrupt)
      window.removeEventListener("keydown", escape, true)
      document.removeEventListener("visibilitychange", interrupt)
      local.onPreviewSize?.(undefined)
    }
    const interrupt = () => {
      applySize.cancel()
      finish()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      interrupt()
      if (!local.onPreviewSize) local.onResize(startSize)
    }

    const onMouseMove = (moveEvent: MouseEvent) => {
      const pos = local.direction === "horizontal" ? moveEvent.clientX : moveEvent.clientY
      const delta =
        local.direction === "vertical"
          ? edge === "end"
            ? pos - start
            : start - pos
          : edge === "start"
            ? start - pos
            : pos - start
      current = startSize + delta
      const clamped = Math.min(local.max, Math.max(local.min, current))
      applySize.push(clamped)
    }

    const onMouseUp = () => {
      applySize.flush()
      if (local.onPreviewSize && applied !== startSize) local.onResize(applied)
      finish()

      const threshold = local.collapseThreshold ?? 0
      if (local.onCollapse && threshold > 0 && current < threshold) {
        local.onCollapse()
      }
    }

    cancel = interrupt
    window.addEventListener("blur", interrupt)
    window.addEventListener("pointercancel", interrupt)
    window.addEventListener("keydown", escape, true)
    document.addEventListener("visibilitychange", interrupt)
    document.addEventListener("mousemove", onMouseMove)
    document.addEventListener("mouseup", onMouseUp)
  }

  return (
    <div
      {...rest}
      data-component="resize-handle"
      data-direction={local.direction}
      data-edge={local.edge ?? (local.direction === "vertical" ? "start" : "end")}
      classList={{
        ...local.classList,
        [local.class ?? ""]: !!local.class,
      }}
      on:pointerdown={(event) => {
        // The handle moves on the next frame. Keep hover and move events off
        // the conversation, editor and embedded views while the pointer leads it.
        if (event.pointerType !== "mouse" || event.button !== 0 || cancel || !event.isTrusted) return
        event.currentTarget.setPointerCapture(event.pointerId)
        captured = event.pointerId
      }}
      onMouseDown={handleMouseDown}
    />
  )
}
