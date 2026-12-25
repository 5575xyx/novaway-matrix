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
}
