// Kobalte opens its context menu from a contextmenu event. Electron and
// Chromium do not consistently generate one for the keyboard shortcut.
export function openPaneContextMenu(event: KeyboardEvent) {
  if (event.defaultPrevented || event.repeat) return
  if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return
  if (!(event.currentTarget instanceof HTMLElement)) return
  event.preventDefault()
  event.stopPropagation()
  const anchor = (event.target instanceof HTMLElement ? event.target : event.currentTarget).getBoundingClientRect()
  event.currentTarget.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: anchor.left, clientY: anchor.bottom }),
  )
}
