import { Show, Suspense, createEffect, createMemo, createSignal, lazy, onCleanup, onMount } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { Dialog as Kobalte } from "@kobalte/core/dialog"
import { Button } from "@novaway/ui/button"
import { Dialog } from "@novaway/ui/dialog"
import type { ElicitationRequest } from "@novaway/sdk/v2/client"
import { fieldsOf, type ElicitationField } from "./elicitation-schema"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"

/**
 * MCP elicitation 弹窗：服务器在工具调用中途要一个答案。
 *
 * 与问题/权限弹窗的区别：它不属于任何会话（工具可能还没结束、也可能在后台跑），
 * 所以挂在应用级 layout 上，靠 elicitation.* 事件驱动，而不是从会话 store 里读。
 */

const ElicitationDialogContent = lazy(() =>
  import("./elicitation-dialog-content").then((module) => ({ default: module.ElicitationDialogContent })),
)

export function ElicitationDialog(props: { directory: string }) {
  const globalSDK = useGlobalSDK()
  const language = useLanguage()
  const [requests, setRequests] = createStore<{ items: ElicitationRequest[] }>({ items: [] })
  const [values, setValues] = createSignal<Record<string, unknown>>({})
  const [busy, setBusy] = createSignal(false)
  /** 事件自带目录：后台会话的请求也能回到正确的实例上回答。 */
  const directoryOf = new Map<string, string>()

  const current = createMemo(() => requests.items[0])
  const title = createMemo(() => {
    const request = current()
    if (!request) return undefined
    return language.t("elicitation.title", { server: request.serverName })
  })
  const fields = createMemo<ElicitationField[]>(() => {
    const request = current()
    if (!request || request.mode !== "form") return []
    return fieldsOf(request.requestedSchema)
  })

  const reset = (request: ElicitationRequest | undefined) => {
    if (!request) {
      setValues({})
      return
    }
    const next: Record<string, unknown> = {}
    for (const field of fieldsOf(request.requestedSchema)) next[field.name] = field.value
    setValues(next)
  }

  onMount(() => {
    const upsert = (request: ElicitationRequest) => {
      setRequests(
        produce((draft) => {
          const index = draft.items.findIndex((item) => item.id === request.id)
          if (index === -1) draft.items.push(request)
          else draft.items[index] = request
        }),
      )
    }
    const remove = (id: string) => {
      setRequests(
        produce((draft) => {
          draft.items = draft.items.filter((item) => item.id !== id)
        }),
      )
    }

    const unsubscribe = globalSDK.event.listen((event) => {
      const details = event.details
      if (!details) return
      switch (details.type) {
        case "elicitation.asked":
          directoryOf.set(details.properties.id, event.name)
          upsert(details.properties)
          return
        case "elicitation.replied":
        case "elicitation.rejected":
          directoryOf.delete(details.properties.requestID)
          remove(details.properties.requestID)
          return
        case "elicitation.completed": {
          const pending = requests.items.filter(
            (item) =>
              item.serverName === details.properties.serverName &&
              item.elicitationId === details.properties.elicitationId,
          )
          for (const item of pending) upsert({ ...item, completed: true })
          return
        }
      }
    })
    onCleanup(unsubscribe)

    // 重连/刷新后事件已经错过：拉一次待处理队列。
    void globalSDK.client.elicitation
      .list({ directory: props.directory })
      .then((response) => {
        for (const item of response.data ?? []) {
          directoryOf.set(item.id, props.directory)
          upsert(item)
        }
      })
      .catch(() => undefined)
  })

  let initialized: string | undefined
  createEffect(() => {
    const request = current()
    if (!request) {
      initialized = undefined
      reset(undefined)
      return
    }
    if (initialized === request.id) return
    initialized = request.id
    reset(request)
  })

  const reply = (action: "accept" | "decline") => {
    const request = current()
    if (!request || busy()) return
    setBusy(true)
    const content =
      action === "accept" && request.mode === "form"
        ? Object.fromEntries(
            Object.entries(values()).map(([key, value]) => {
              const field = fields().find((item) => item.name === key)
              if (field?.type === "number" || field?.type === "integer") {
                const parsed = typeof value === "string" ? Number.parseFloat(value) : Number(value)
                return [key, Number.isNaN(parsed) ? value : parsed]
              }
              return [key, value]
            }),
          )
        : undefined
    void globalSDK.client.elicitation
      .reply({
        requestID: request.id,
        action,
        ...(content ? { content } : {}),
        directory: directoryOf.get(request.id) ?? props.directory,
      })
      .catch(() => undefined)
      .finally(() => setBusy(false))
  }

  const dismiss = () => {
    const request = current()
    if (!request || busy()) return
    setBusy(true)
    void globalSDK.client.elicitation
      .reject({ requestID: request.id, directory: directoryOf.get(request.id) ?? props.directory })
      .catch(() => undefined)
      .finally(() => setBusy(false))
  }

  return (
    <Kobalte modal preventScroll={false} open={!!current()} onOpenChange={(open: boolean) => !open && dismiss()}>
      <Kobalte.Portal>
        <Kobalte.Overlay data-component="dialog-overlay" />
        <Show when={current()}>
          {(request) => (
            <Suspense
              fallback={
                <Dialog
                  title={title()}
                  fit
                  footer={
                    <div class="flex justify-end">
                      <Button variant="ghost" size="large" onClick={dismiss} disabled={busy()}>
                        {language.t("common.cancel")}
                      </Button>
                    </div>
                  }
                >
                  <div data-slot="dialog-body" class="flex flex-col gap-3 p-4">
                    <div class="text-14-regular text-foreground">{request().message}</div>
                    <div class="text-12-regular text-foreground-subtle">{language.t("common.loading")}</div>
                  </div>
                </Dialog>
              }
            >
              <ElicitationDialogContent
                request={request()}
                title={title()}
                fields={fields()}
                values={values()}
                setValues={setValues}
                busy={busy}
                dismiss={dismiss}
                reply={reply}
              />
            </Suspense>
          )}
        </Show>
      </Kobalte.Portal>
    </Kobalte>
  )
}
