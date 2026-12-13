import { createSimpleContext } from "@novaway/ui/context"
import { createEffect, onCleanup, onMount } from "solid-js"
import { useGlobalSDK } from "./global-sdk"
import { useSDK } from "./sdk"
import {
  createWebviewDispatch,
  findWebview,
  hasWebview,
  type WebviewHandle,
} from "@/pages/pulse/platform-webview-registry"

/**
 * 把服务端发来的「在用户眼前的平台页面里执行 X」请求交给真实的 webview。
 *
 * 通道是请求/响应式的（和 `question` 同构）：
 *   服务端 bus → `platform.webview.request` → 这里执行 → POST /platform/webview/:id/result
 *
 * 为什么不在服务端直接开无头浏览器：公众号这类后台只认浏览器里已经登录的会话，
 * 而且用户必须能看见模型在点什么（否则"自动发布"就变成黑箱操作）。
 */
type Request = import("@novaway/sdk/v2").PlatformWebviewListResponse[number]

const NO_PAGE = "未找到唯一匹配的平台页面。请在运营工作台选中目标账号后重试。"

export const { use: useWebviewAutomation, provider: WebviewAutomationProvider } = createSimpleContext({
  name: "WebviewAutomation",
  init: () => {
    const sdk = useSDK()
    const stream = useGlobalSDK().event
    const client = sdk.client
    const directory = sdk.directory
    const lifetime = new AbortController()
    onCleanup(() => lifetime.abort())

    const report = (requestID: string, result: { ok: boolean; data?: unknown; error?: string }) =>
      client.platformWebview
        .resolve({
          requestID,
          directory,
          ok: result.ok,
          ...(result.data === undefined ? {} : { data: result.data }),
          ...(result.error === undefined ? {} : { error: result.error }),
        })
        .catch(() => undefined)

    const describe = (handle: WebviewHandle) => ({
      platform: handle.platform,
      accountId: handle.accountId,
      nickname: handle.nickname,
      url: handle.getURL(),
      title: handle.getTitle(),
      ready: handle.ready(),
    })

    const run = async (request: Request): Promise<void | false> => {
      const handle = findWebview(request.target)
      const desktop = window.api?.platform
      if (!handle) {
        // A different Desktop window may own the requested account. Let the server
        // report its existing no-client timeout rather than racing a valid result.
        if (desktop?.claimWebviewRequest) return false
        await report(request.id, { ok: false, error: NO_PAGE })
        return
      }
      let ownsRequest = !desktop?.claimWebviewRequest
      let claimAttempted = false
      try {
        if (desktop?.claimWebviewRequest) {
          // Check pending state before claiming: a delayed event may no longer be actionable.
          const pending = await client.platformWebview.list(
            { directory },
            {
              signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(8_000)]),
            },
          )
          if (lifetime.signal.aborted || !pending.data?.some((item) => item.id === request.id)) return
          if (findWebview(request.target) !== handle) return false
          const timeout = request.timeoutMs ?? 30_000
          if (typeof timeout !== "number") return
          claimAttempted = true
          if (!(await desktop.claimWebviewRequest(request.id, timeout))) return
          ownsRequest = true
          if (lifetime.signal.aborted) return
          if (findWebview(request.target) !== handle) {
            await report(request.id, { ok: false, error: NO_PAGE })
            return
          }
        }
        if (request.action === "status") {
          await report(request.id, { ok: true, data: describe(handle) })
          return
        }
        if (!handle.ready()) {
          await report(request.id, { ok: false, error: "平台页面还在加载，请稍后再试。" })
          return
        }
        if (request.action === "script") {
          if (!request.script) {
            await report(request.id, { ok: false, error: "缺少 script" })
            return
          }
          const data = await handle.execute(request.script)
          await report(request.id, { ok: true, data: data === undefined ? null : data })
          return
        }
        if (request.action === "navigate") {
          if (!request.url) {
            await report(request.id, { ok: false, error: "缺少 url" })
            return
          }
          const timeout = request.timeoutMs ?? 30_000
          if (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0 || timeout > 2_147_483_647) {
            await report(request.id, { ok: false, error: "无效的页面导航超时时间" })
            return
          }
          const data = await handle.navigate(request.url, timeout)
          await report(request.id, { ok: true, data })
          return
        }
        if (request.action === "click") {
          if (
            typeof request.x !== "number" ||
            typeof request.y !== "number" ||
            !Number.isFinite(request.x) ||
            !Number.isFinite(request.y)
          ) {
            await report(request.id, { ok: false, error: "坐标无效（x / y）" })
            return
          }
          await handle.clickAt(request.x, request.y)
          await report(request.id, { ok: true, data: { x: request.x, y: request.y } })
          return
        }
        if (request.action === "screenshot") {
          const dataURL = await handle.capture()
          await report(request.id, dataURL ? { ok: true, data: { dataURL } } : { ok: false, error: "页面截图失败" })
          return
        }
        await report(request.id, { ok: false, error: "不支持的页面操作" })
      } catch (error) {
        if (lifetime.signal.aborted) return
        if (!ownsRequest) return claimAttempted ? undefined : false
        await report(request.id, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    onMount(() => {
      const dispatch = createWebviewDispatch(run)
      const off = sdk.event.listen((event) => {
        const detail = event.details
        if (detail?.type !== "platform.webview.request") return
        void dispatch.submit(detail.properties)
      })
      // A new stream can have missed requests while offline. Cancel obsolete snapshots,
      // but never cancel or repeat a side effect that already owns a Desktop claim.
      createEffect(() => {
        if (stream.connection() !== "online") return
        stream.reconnectVersion()
        const recovery = new AbortController()
        onCleanup(() => recovery.abort())
        void client.platformWebview
          .list({ directory }, { signal: AbortSignal.any([recovery.signal, AbortSignal.timeout(8_000)]) })
          .then((result) => {
            if (recovery.signal.aborted || lifetime.signal.aborted) return
            for (const item of result.data ?? []) void dispatch.submit(item, true)
          })
          .catch(() => undefined)
      })
      onCleanup(() => {
        dispatch.dispose()
        off()
      })
    })

    // 只暴露"有没有可操作的页面"，界面需要时可以据此提示；实际执行走事件通道。
    return { available: () => hasWebview() }
  },
})
