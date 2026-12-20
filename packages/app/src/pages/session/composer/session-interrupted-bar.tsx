import { createMemo, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Button } from "@novaway/ui/button"
import { Icon } from "@novaway/ui/icon"
import { Tooltip } from "@novaway/ui/tooltip"
import { showToast } from "@novaway/ui/toast"
import { writeClipboard } from "@novaway/ui/util/clipboard"
import { useLanguage } from "@/context/language"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { verificationResult } from "../session-error"
import { useSessionKey } from "@/pages/session/session-layout"

const errorMessage = (error: unknown) => {
  if (typeof error === "string") return error.trim()
  if (!error || typeof error !== "object") return ""
  const data = "data" in error ? error.data : undefined
  if (data && typeof data === "object" && "message" in data && typeof data.message === "string") {
    return data.message.trim()
  }
  return "message" in error && typeof error.message === "string" ? error.message.trim() : ""
}

/**
 * 输入框上方的「任务中断」提示条。
 *
 * 这一条**始终挂在输入框正上方**（不是跟着会话底部走），只有一行卡片高度，
 * 一眼能看到"这轮没跑完 + 为什么断的 + 可以继续"。
 *
 * 只有**意外中断**才出现：
 *  - 最后一轮最后一条 assistant 带 error 且不是 `MessageAbortedError`（那是用户自己点的停止）；
 *  - 或没有 error 但也没有 `time.completed`（进程/流被硬切断）。
 * 会话还在跑、或这一轮已经正常收尾时不出现，所以「继续」点完、开始跑起来它就自然消失。
 */
export function SessionInterruptedBar() {
  const language = useLanguage()
  const sync = useSync()
  const sdk = useSDK()
  const route = useSessionKey()

  const sessionID = createMemo(() => route.params.id)

  /** 意外中断的现场（原因 + 中断的回复）；null 表示不该显示这条。 */
  const interrupted = createMemo(() => {
    const id = sessionID()
    if (!id) return
    const status = sync.data.session_status[id]?.type ?? "idle"
    if (status !== "idle") return
    const messages = sync.data.message[id] ?? []
    const user = messages.findLast((message) => message.role === "user")
    if (!user) return
    const last = messages.findLast((message) => message.role === "assistant" && message.parentID === user.id)
    if (!last || last.role !== "assistant" || last.error?.name === "MessageAbortedError") return
    if (!last.error && typeof last.time.completed === "number") return
    if (verificationResult(last.error)) return
    return { id: last.id, reason: errorMessage(last.error) }
  })

  const reason = () => interrupted()?.reason ?? ""
  const [state, setState] = createStore({
    pending: {} as Partial<Record<string, boolean>>,
    failure: undefined as { id: string; message: string } | undefined,
  })
  const resuming = () => !!state.pending[sessionID() ?? ""]
  const failure = () => (state.failure?.id === interrupted()?.id ? state.failure?.message : undefined)
  const resume = () => {
    const id = sessionID()
    const attempt = interrupted()
    if (!id || !attempt || resuming()) return
    setState("pending", id, true)
    setState("failure", undefined)
    void sdk.client.session
      .resume({ sessionID: id }, { throwOnError: true, signal: AbortSignal.timeout(30_000) })
      .catch((error: unknown) => {
        if (sessionID() !== id || interrupted()?.id !== attempt.id) return
        const message = errorMessage(error) || language.t("common.requestFailed")
        setState("failure", { id: attempt.id, message })
      })
      .finally(() => setState("pending", id, undefined))
  }

  const copy = () => {
    const value = reason().trim() || language.t("session.error.resume.title")
    void writeClipboard(value).then((copied) => {
      showToast(
        copied
          ? { variant: "success", icon: "circle-check", title: language.t("common.copied") }
          : { variant: "error", title: language.t("toast.copyFailed.title"), description: value },
      )
    })
  }

  return (
    <Show when={interrupted()}>
      <div
        data-component="session-interrupted-bar"
        aria-busy={resuming()}
        class="relative mb-1.5 flex w-full items-center gap-2 overflow-hidden rounded-xl px-2.5 py-1.5 backdrop-blur-xl"
        style={{
          // 中断状态统一使用主题警告色；半透明通过覆盖层 opacity 实现，避免改变主题色相。
          "--interrupted-amber": "var(--surface-warning-base)",
          "backdrop-filter": "blur(16px) saturate(1.8)",
          "-webkit-backdrop-filter": "blur(16px) saturate(1.8)",
          "box-shadow": "0 10px 26px -18px var(--interrupted-amber)",
        }}
      >
        <span
          aria-hidden="true"
          class="pointer-events-none absolute inset-0 opacity-[0.18] dark:opacity-[0.26]"
          style={{ background: "var(--interrupted-amber)" }}
        />
        <span
          aria-hidden="true"
          class="pointer-events-none absolute inset-0 rounded-xl"
          style={{ "box-shadow": "inset 0 0 0 1px var(--interrupted-amber)", opacity: "0.6" }}
        />
        <span
          class="relative z-10 grid size-6 shrink-0 place-items-center rounded-full"
          style={{ background: "var(--interrupted-amber)" }}
        >
          <Icon name="warning" size="small" style={{ color: "var(--text-on-warning-base)" }} />
        </span>
        <span role="status" class="relative z-10 shrink-0 text-13-medium text-foreground">
          {language.t("session.error.resume.title")}
        </span>
        <Tooltip
          value={reason() || language.t("session.error.resume.hint")}
          placement="top"
          gutter={6}
          class="relative z-10 min-w-0 flex-1"
        >
          <span class="block cursor-help truncate font-mono text-12-regular text-foreground-subtle">
            {reason() || language.t("session.error.resume.hint")}
          </span>
        </Tooltip>
        <Show when={reason().trim()}>
          <button
            type="button"
            class="relative z-10 flex size-6 shrink-0 items-center justify-center rounded-md text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
            title={language.t("session.error.resume.copy")}
            aria-label={language.t("session.error.resume.copy")}
            onClick={copy}
          >
            <Icon name="copy" size="small" />
          </button>
        </Show>
        <Tooltip
          value={language.t("session.error.resume.tooltip")}
          placement="top"
          gutter={6}
          class="relative z-10 shrink-0"
        >
          <Button
            variant="secondary"
            size="small"
            data-action="session-error-resume"
            disabled={resuming()}
            class="shrink-0"
            style={{
              background: "var(--interrupted-amber)",
              "border-color": "var(--interrupted-amber)",
              color: "var(--text-on-warning-base)",
            }}
            onClick={resume}
          >
            <Show when={resuming()}>
              <Icon name="refresh" size="small" class="animate-spin" />
            </Show>
            {language.t(failure() ? "run.action.retry" : "session.error.resume.action")}
          </Button>
        </Tooltip>
        <Show when={failure()}>
          <div role="alert" data-slot="resume-error" class="relative z-10 order-2 w-full text-ui-xs text-critical-base">
            <strong>{language.t("session.error.resume.failed")}</strong> · {failure()}
          </div>
        </Show>
      </div>
    </Show>
  )
}
