/**
 * 已挂载的平台 webview 登记表。
 *
 * 运营工作台的中间那一栏是用户眼前那块登录好的平台页面（Electron `<webview>`）。
 * 模型跑在服务端，够不到这块 webview；它能做的只是发一个"请在我眼前这块页面上
 * 执行 X"的请求（见 `context/webview-automation.tsx`），由渲染进程找到登记表里
 * 的那个 handle 去执行。
 *
 * 登记表只装"当前真的显示着"的页面：组件卸载就注销，所以模型永远不会操作一个
 * 用户看不见的后台页面。
 */
export type WebviewHandle = {
  /** 平台 id，例如 wxGzh / xhs。 */
  platform: string
  accountId: string
  nickname: string
  /** 页面是否已经加载完（dom-ready 之后）。 */
  ready: () => boolean
  getURL: () => string
  getTitle: () => string
  /** 在页面上下文里执行脚本并返回可序列化的结果。 */
  execute: (script: string) => Promise<unknown>
  /** 导航并等待加载完成。 */
  navigate: (url: string, timeoutMs: number) => Promise<{ url: string; title: string }>
  /**
   * 在视口坐标上用真实输入事件点一下。
   *
   * 平台（典型是小红书）会把发布按钮放进 closed shadow root，脚本里
   * `querySelector` 根本进不去；只有浏览器自己的输入管线能把点击路由进去。
   */
  clickAt: (x: number, y: number) => Promise<void>
  /** 截取用户看到的那一屏（data URL）。 */
  capture: () => Promise<string | undefined>
}

const handles = new Set<WebviewHandle>()

export function registerWebview(handle: WebviewHandle) {
  handles.add(handle)
  return () => {
    handles.delete(handle)
  }
}

export function hasWebview() {
  return handles.size > 0
}

/** Never substitute a different account when a requested target is absent or ambiguous. */
export function findWebview(target?: string): WebviewHandle | undefined {
  const all = [...handles]
  if (target === undefined) return all.length === 1 ? all[0] : undefined
  if (!target.trim()) return undefined
  const accounts = all.filter((item) => item.accountId === target)
  if (accounts.length) return accounts.length === 1 ? accounts[0] : undefined
  const platforms = all.filter((item) => item.platform === target)
  return platforms.length === 1 ? platforms[0] : undefined
}

/** Live events can race recovery. Only a definite pre-execution failure is retryable. */
export function createWebviewDispatch<T extends { id: string }>(run: (request: T) => Promise<void | false>) {
  const running = new Map<string, Promise<void | false>>()
  const recent = new Set<string>()
  let closed = false

  const submit = async (request: T, recover = false): Promise<void> => {
    if (closed || !request.id || recent.has(request.id)) return
    const active = running.get(request.id)
    if (active) {
      if (recover && (await active) === false) await submit(request)
      return
    }
    const attempt = Promise.resolve().then(async (): Promise<void | false> => {
      if (closed) return false
      try {
        const result = await run(request)
        if (result === false) return false
      } finally {
        running.delete(request.id)
      }
      if (closed) return
      recent.add(request.id)
      if (recent.size > 512) recent.delete(recent.values().next().value!)
    })
    running.set(request.id, attempt)
    await attempt
  }

  return {
    submit,
    dispose() {
      closed = true
      recent.clear()
      running.clear()
    },
  }
}
