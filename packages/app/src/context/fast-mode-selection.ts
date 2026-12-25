import { createStore, produce } from "solid-js/store"

/**
 * 新会话的待定快速模式。
 *
 * 快速模式按会话生效，默认标准模式（`false`）。已有会话把值存在会话行上，
 * 界面直接读它；新建会话在第一条消息创建会话前还没有会话 id，所以先把
 * 用户的选择暂存在这里，`session.create` 时一起写进 `fastMode`，创建成功
 * 后立刻清掉，避免这一次的选择被带到下一次新会话。
 */
const [store, setStore] = createStore<{ pending: Record<string, boolean> }>({ pending: {} })
const sessionUpdates = new Map<string, Promise<boolean>>()
const sessionKey = (directory: string, sessionID: string) => `${directory}\0${sessionID}`

export const FastModeSelection = {
  pending(directory: string): boolean | undefined {
    return store.pending[directory]
  },
  setPending(directory: string, enabled: boolean) {
    setStore("pending", directory, enabled)
  },
  /** 写进会话后清掉；不清的话下一次新会话会带着上一次的选择。 */
  clearPending(directory: string) {
    setStore(
      "pending",
      produce((draft) => {
        delete draft[directory]
      }),
    )
  },
  trackSessionUpdate(directory: string, sessionID: string, update: Promise<boolean>) {
    const key = sessionKey(directory, sessionID)
    const tracked = update.catch(() => false)
    sessionUpdates.set(key, tracked)
    void tracked.then((succeeded) => {
      if (succeeded && sessionUpdates.get(key) === tracked) sessionUpdates.delete(key)
    })
    return tracked
  },
  async waitForSessionUpdate(directory: string, sessionID: string) {
    const key = sessionKey(directory, sessionID)
    while (sessionUpdates.has(key)) {
      const update = sessionUpdates.get(key)!
      const succeeded = await update
      if (sessionUpdates.get(key) !== update) continue
      return succeeded
    }
    return true
  },
}
