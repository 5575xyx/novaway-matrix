import { Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import { showToast } from "@novaway/ui/toast"
import { writeClipboard } from "@novaway/ui/util/clipboard"
import { Button } from "@novaway/ui/button"
import { Icon } from "@novaway/ui/icon"

import { useLanguage } from "@/context/language"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import type { SidePaneSessionTab } from "@/context/layout"
import {
  JOB_ICONS,
  jobKind,
  backgroundTail,
  mergeBackgroundSnapshot,
  type BackgroundJob,
} from "./status-panel/background-section-model"

const TAIL_LINES = 500

/** 距底部多少像素以内仍算"贴着底部"。 */
const FOLLOW_THRESHOLD = 32

const statusKey = (status: BackgroundJob["status"]) => {
  if (status === "running") return "statusPanel.background.running"
  if (status === "completed") return "statusPanel.background.completed"
  if (status === "error") return "statusPanel.background.failed"
  return "statusPanel.background.cancelled"
}

/**
 * 后台任务输出侧栏：
 * 顶栏状态 + 等宽输出区，输出实时跟随底部；向上滚动即暂停跟随并冻结画面，
 * 底部中央浮出「回到底部」按钮，点击或滚回底部恢复跟随。
 *
 * 数据直接读 global-sync store——`background.updated` 事件每次都带全量 output，
 * 不需要轮询。标签重新打开而任务已不在缓存里（切会话清理/重启后过期）时补一次
 * GET 引导；补完还找不到（超出持久化保留条数）就显示缺位提示。
 */
export function SidePaneBackgroundOutput(props: { tab: SidePaneSessionTab }) {
  const sync = useSync()
  const sdk = useSDK()
  const language = useLanguage()

  const jobs = createMemo(() => sync.data.backgroundJob[props.tab.sessionID] ?? [])
  const job = createMemo(() => jobs().find((item) => item.id === props.tab.jobID))
  const icon = () => (job() ? JOB_ICONS[jobKind(job()!)] : "dash")
  const title = () => props.tab.title || job()?.title || props.tab.jobID
  const [load, setLoad] = createSignal<"loading" | "missing" | "failed">("loading")
  const [retry, setRetry] = createSignal(0)
  const [frozen, setFrozen] = createSignal<ReturnType<typeof backgroundTail>>()
  const outputTail = createMemo(() => frozen() ?? backgroundTail(job()?.output ?? "", TAIL_LINES))
  let viewport: HTMLDivElement | undefined
  let lastTop = 0

  createEffect(
    on(
      [() => props.tab.sessionID, () => props.tab.jobID, () => sdk.directory, retry] as const,
      ([sessionID, , directory]) => {
        setFrozen(undefined)
        if (job()) return
        setLoad("loading")
        const controller = new AbortController()
        onCleanup(() => controller.abort())
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
        void sdk.client.session
          .background({ directory, sessionID }, { signal, throwOnError: true })
          .then((result) => {
            if (controller.signal.aborted) return
            const live = sync.data.backgroundJob[sessionID] ?? []
            sync.set("backgroundJob", sessionID, mergeBackgroundSnapshot(result.data ?? [], live))
            setLoad("missing")
          })
          .catch(() => {
            if (!controller.signal.aborted) setLoad("failed")
          })
      },
    ),
  )

  const copyOutput = async () => {
    const text = outputTail().text
    if (!text) return
    const copied = await writeClipboard(text)
    showToast(
      copied
        ? { variant: "success", icon: "circle-check", title: language.t("common.copied") }
        : { variant: "error", title: language.t("toast.copyFailed.title") },
    )
  }

  const toBottom = () => {
    if (!viewport) return
    viewport.scrollTop = viewport.scrollHeight
    setFrozen(undefined)
  }

  const handleScroll = () => {
    if (!viewport) return
    const nearEnd = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < FOLLOW_THRESHOLD
    if (nearEnd) setFrozen(undefined)
    if (!nearEnd && viewport.scrollTop < lastTop && !frozen()) setFrozen(outputTail())
    lastTop = viewport.scrollTop
  }

  createEffect(() => {
    outputTail()
    if (frozen()) return
    const frame = requestAnimationFrame(() => {
      if (viewport && !frozen()) viewport.scrollTop = viewport.scrollHeight
    })
    onCleanup(() => cancelAnimationFrame(frame))
  })

  return (
    <Show
      when={job()}
      fallback={
        <div
          role="status"
          class="flex h-full flex-col gap-3 items-center justify-center px-6 text-center text-ui-xs text-foreground-subtle"
        >
          {load() === "loading"
            ? language.t("common.loading")
            : load() === "failed"
              ? language.t("common.requestFailed")
              : language.t("sidePane.background.missing")}
          <Show when={load() !== "loading"}>
            <Button variant="secondary" size="small" icon="refresh" onClick={() => setRetry((n) => n + 1)}>
              {language.t("run.action.retry")}
            </Button>
          </Show>
        </div>
      }
    >
      {(current) => (
        <div data-component="background-output" class="relative flex h-full min-h-0 flex-col">
          <div class="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3">
            <Icon name={icon()} size="small" class="shrink-0 text-foreground-subtlest" />
            <span class="min-w-0 flex-1 truncate text-ui-xs text-foreground" title={current().title ?? current().id}>
              {title()}
            </span>
            <span data-state={current().status} class="shrink-0 text-ui-xs tabular-nums">
              {language.t(statusKey(current().status))}
            </span>
            <Button
              variant="ghost"
              size="small"
              icon="copy"
              data-action="copy-background-output"
              aria-label={language.t("sidePane.background.copy")}
              title={language.t("sidePane.background.copy")}
              disabled={!outputTail().text}
              onClick={copyOutput}
            />
          </div>
          <Show when={current().status === "error" && current().error}>
            <div role="alert" class="max-h-32 overflow-auto px-3 py-2 text-ui-xs text-critical-base break-words">
              {current().error}
            </div>
          </Show>
          <div
            ref={(el) => {
              viewport = el
              const observer = new ResizeObserver(() => {
                if (frozen()) return
                el.scrollTop = el.scrollHeight
                lastTop = el.scrollTop
              })
              observer.observe(el)
              onCleanup(() => observer.disconnect())
            }}
            tabIndex={0}
            aria-label={language.t("sidePane.background.title")}
            class="flex-1 min-h-0 overflow-y-auto"
            onScroll={handleScroll}
          >
            <pre class="whitespace-pre-wrap break-words px-3 py-2 font-mono text-ui-xs leading-5 text-foreground-subtle">
              <Show when={outputTail().clipped}>
                <span class="text-foreground-subtlest">
                  {outputTail().clipped === "size"
                    ? language.t("sidePane.background.limited")
                    : language.t("sidePane.background.truncated", { count: TAIL_LINES })}
                </span>
              </Show>
              <Show when={outputTail().text} fallback={language.t("sidePane.background.empty")}>
                {outputTail().text}
              </Show>
            </pre>
          </div>
          <Show when={frozen()}>
            <button
              type="button"
              data-component="side-pane-background-follow"
              class="absolute bottom-4 left-1/2 flex whitespace-nowrap h-8 -translate-x-1/2 items-center gap-1 rounded-full border border-border bg-panel px-3 text-ui-xs text-foreground shadow-md transition-colors hover:bg-hover"
              onClick={toBottom}
            >
              <Icon name="chevron-down" size="small" class="shrink-0" />
              {language.t("sidePane.background.follow")}
            </button>
          </Show>
        </div>
      )}
    </Show>
  )
}
