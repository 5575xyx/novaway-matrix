import { FileReferenceText } from "@novaway/ui/file-reference-text"
import { createMemo, For, Show } from "solid-js"
import { useLanguage } from "@/context/language"
import { useGlobalSync } from "@/context/global-sync"
import { useSessionKey } from "@/pages/session/session-layout"
import type { Todo } from "@novaway/sdk/v2/client"
import { isTodoDone, todoSectionModel, type TodoSectionModel } from "./todo-section-model"
import type { StatusPanelSection } from "./status-panel"

export { todoSectionModel, isTodoDone, type TodoSectionModel } from "./todo-section-model"

// Read-only status markers, not interactive checkboxes.
const STATUS_STYLE = {
  pending: { dot: "bg-foreground-subtle", label: "pending" },
  in_progress: { dot: "bg-icon-interactive-base novaway-breathe-dot", label: "running" },
  completed: { dot: "", label: "done" },
  cancelled: { dot: "bg-foreground-subtle", label: "cancelled" },
}

function TodoStatusMarker(props: { status: Todo["status"] }) {
  const style = () => {
    const status = props.status
    if (status === "in_progress" || status === "completed" || status === "cancelled") return STATUS_STYLE[status]
    return STATUS_STYLE.pending
  }
  return (
    <span data-component="todo-status" data-status={style().label} class="grid size-4 shrink-0 place-items-center">
      <Show when={style().label === "done"}>
        <svg viewBox="0 0 12 12" class="size-2.5 text-text-success-base" fill="none" aria-hidden="true">
          <path
            d="M2.5 6.2L4.8 8.5L9.5 3.8"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </Show>
      <Show when={style().dot}>
        <span class={`size-1.5 rounded-full ${style().dot}`} />
      </Show>
    </span>
  )
}

// 区块描述符由调用方的 memo 驱动：model 为 null 时该区块整体不进 sections，面板随之不挂载。
export function useTodoSection(): () => StatusPanelSection | null {
  const language = useLanguage()
  const globalSync = useGlobalSync()
  const { sessionKey } = useSessionKey()

  const sessionID = createMemo(() => sessionKey().split("/").at(-1) ?? "")
  const todos = createMemo<Todo[]>(() => {
    const id = sessionID()
    if (!id) return []
    return globalSync.data.session_todo[id] ?? []
  })
  const model = createMemo(() => todoSectionModel(todos()))

  return () => {
    const current = model()
    if (!current) return null
    // 展示全部待办（不再只取 3 条焦点窗口）：卡片体本身可滚动，
    // 长清单也能一条条看完，而不是被截断成 "+N 条"。
    const list = current.focus.length === current.total ? current.focus : todos()

    return {
      id: "todo",
      title: language.t("session.todo.title"),
      summary: (
        <>
          {current.done}/{current.total}
        </>
      ),
      // 收起态实时播报当前正在执行的那一条待办。
      ticker: () => {
        const running = todos().find((todo) => todo.status === "in_progress")
        return running ? language.t("statusPanel.ticker.todo") : undefined
      },
      defaultOpen: false,
      bodyHeight: "max-h-64",
      children: (
        <div class="flex flex-col gap-0.5 px-2 pb-2">
          <div data-slot="todo-progress">
            <progress aria-label={language.t("session.todo.title")} value={current.done} max={current.total} />
            <span>
              {current.done}/{current.total}
            </span>
          </div>
          <For each={list}>
            {(todo) => {
              const done = isTodoDone(todo)
              return (
                <div
                  data-component="todo-row"
                  data-status={todo.status}
                  class="flex items-start gap-2 rounded-md px-1.5 py-1.5 transition-colors hover:bg-hover"
                >
                  <span class="mt-0.5">
                    <TodoStatusMarker status={todo.status} />
                  </span>
                  <span
                    class="min-w-0 flex-1 text-ui-base leading-5"
                    classList={{
                      "text-foreground": !done,
                      "text-foreground-subtle line-through decoration-foreground-subtlest": todo.status === "cancelled",
                      "text-foreground-subtle": todo.status === "completed",
                      "text-interactive-base font-medium": todo.status === "in_progress",
                    }}
                  >
                    <FileReferenceText text={todo.content} />
                  </span>
                </div>
              )
            }}
          </For>
        </div>
      ),
    }
  }
}
