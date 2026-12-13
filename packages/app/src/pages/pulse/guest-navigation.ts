/** Each loadURL promise belongs to one main-frame navigation. Events from subframes or
 * a previous URL cannot settle it. Release the timer and abort listener on every path. */
export function createGuestNavigation(guest: {
  loadURL: (url: string) => Promise<void>
  getURL: () => string
  getTitle: () => string
  stop: () => void
}) {
  let active: AbortController | undefined
  let disposed = false
  return {
    async navigate(url: string, timeoutMs: number) {
      if (disposed) throw new Error("平台页面已关闭")
      if (active) throw new Error("页面正在导航，请稍后重试")
      const controller = new AbortController()
      active = controller
      const canceled = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true })
      })
      const timer = setTimeout(() => {
        controller.abort(new Error("平台页面导航超时"))
        void Promise.resolve()
          .then(() => guest.stop())
          .catch(() => undefined)
      }, timeoutMs)
      try {
        const loading = Promise.resolve().then(() => {
          controller.signal.throwIfAborted()
          return guest.loadURL(url)
        })
        await Promise.race([loading, canceled])
        controller.signal.throwIfAborted()
        return { url: guest.getURL(), title: guest.getTitle() }
      } finally {
        clearTimeout(timer)
        active = undefined
        controller.abort()
      }
    },
    cancel() {
      active?.abort(new Error("页面已刷新，导航已取消"))
    },
    dispose() {
      disposed = true
      active?.abort(new Error("平台页面已关闭"))
    },
  }
}
