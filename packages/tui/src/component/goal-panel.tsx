import { useKeyboard } from "@opentui/solid"
import { createSignal, createMemo, For, Show } from "solid-js"
import { useToast } from "../ui/toast"
import { useDialog } from "../ui/dialog"
import { DialogPrompt } from "../ui/dialog-prompt"
import { useSDK } from "../context/sdk"
import { useTheme } from "../context/theme"
import { goalApi, type GoalItem, type GoalStatus } from "../util/mimo-panel-api"
import { useAutoRefresh } from "../util/auto-refresh"

export interface GoalPanelProps {
  sessionID: string
  reveal: (id: string) => void
  reopen: () => void
}

export function GoalPanel(props: GoalPanelProps) {
  const dialog = useDialog()
  const toast = useToast()
  const sdk = useSDK()
  const { theme } = useTheme()

  async function createGoal() {
    const title = (await DialogPrompt.show(dialog, "创建目标", { placeholder: "输入可验证的目标" }))?.trim()
    if (!title) return props.reopen()
    const ok = await goalApi.create(sdk.client, props.sessionID, title, "medium").catch(() => false)
    props.reopen()
    if (!ok) toast.show({ message: "创建目标失败，请检查会话连接。", variant: "error" })
  }

  return (
    <GoalList client={sdk.client} sessionID={props.sessionID} theme={theme} create={createGoal} reveal={props.reveal} />
  )
}

export function GoalList(props: {
  client: Parameters<typeof goalApi.list>[0]
  sessionID: string
  theme: ReturnType<typeof useTheme>["theme"]
  create: () => void
  reveal: (id: string) => void
}) {
  const theme = props.theme
  const [selected, select] = createSignal<string>()
  const [failed, setFailed] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [updateError, setUpdateError] = createSignal<string>()
  const waits: Record<string, string> = {
    waiting_approval: "任务正在等待审批，请先处理权限请求。",
    waiting_input: "任务正在等待输入，请先在会话中回复。",
    waiting_external: "任务正在等待外部结果。",
    needs_review: "任务需要人工复核。",
    failed: "任务执行失败，请检查运行记录。",
  }
  let revision = 0
  let refreshing = false
  const [goals, setGoals] = createSignal<GoalItem[]>([])
  const [loading, setLoading] = createSignal(true)
  const [filter, setFilter] = createSignal<"all" | GoalStatus>("all")

  const filteredGoals = createMemo(() => {
    if (filter() === "all") return goals()
    return goals().filter((g) => g.status === filter())
  })

  const current = createMemo(() => filteredGoals().find((goal) => goal.id === selected()) ?? filteredGoals()[0])

  async function loadData() {
    refreshing = true
    const request = ++revision
    const result = await goalApi.list(props.client, props.sessionID).catch(() => undefined)
    if (request !== revision) return
    refreshing = false
    setLoading(false)
    setFailed(!result)
    if (result) setGoals(result)
  }

  function canManage(goal: GoalItem) {
    return (
      goal.executionConfig?.mode !== "durable" || (!!goal.executionConfig.superAgentRunId && goal.status !== "pending")
    )
  }

  async function updateGoalStatus(goal: GoalItem, status: GoalStatus) {
    if (busy() || failed()) return
    setBusy(true)
    select(goal.id)
    setUpdateError(undefined)
    const ok = await goalApi
      .updateStatus(props.client, props.sessionID, goal, status, (state) => setUpdateError(waits[state]))
      .catch(() => false)
    if (!ok && !updateError()) setUpdateError("目标状态更新失败，请检查目标详情后重试。")
    await loadData()
    setBusy(false)
  }

  useKeyboard((event) => {
    if (event.ctrl || event.meta || event.shift || event.defaultPrevented) return
    const key = event.name
    if (!["up", "down", "return", "n", "r"].includes(key)) return
    event.preventDefault()
    event.stopPropagation()
    if (busy()) return
    if (key === "n") return props.create()
    if (key === "r") {
      setUpdateError(undefined)
      return void loadData()
    }
    const goal = current()
    if (!goal) return
    if (key === "return") {
      if (!canManage(goal) || goal.status === "completed" || goal.status === "cancelled") return
      return void updateGoalStatus(goal, goal.status === "in_progress" ? "paused" : "in_progress")
    }
    const items = filteredGoals()
    const next = items[items.indexOf(goal) + (key === "up" ? -1 : 1)]
    if (!next) return
    select(next.id)
    props.reveal(next.id)
  })

  function priorityLabel(priority: string): string {
    const labels: Record<string, string> = {
      high: "🔴 高",
      medium: "🟡 中",
      low: "🟢 低",
    }
    return labels[priority] ?? priority
  }

  function statusLabel(status: string): string {
    const labels: Record<string, string> = {
      pending: "待处理",
      in_progress: "进行中",
      completed: "已完成",
      paused: "已暂停",
      blocked: "受阻",
      cancelled: "已取消",
    }
    return labels[status] ?? status
  }

  // 挂载即加载 + 定时轮询(分区折叠/切走标签页时面板卸载,轮询自动停)
  useAutoRefresh(() => {
    if (!refreshing && !busy()) return loadData()
  })

  return (
    <box flexDirection="column" gap={1}>
      {/* 创建按钮 */}
      <text fg={theme.primary} onMouseUp={props.create}>
        [N 创建目标]
      </text>

      <text fg={theme.textMuted}>↑↓ 选择 · Enter 开始/暂停/恢复 · R 刷新</text>
      <Show when={failed()}>
        <text fg={theme.error}>加载目标失败，请按 R 重试。</text>
      </Show>
      <Show when={updateError()}>
        <text fg={theme.error}>{updateError()}</text>
      </Show>
      <Show when={busy()}>
        <text fg={theme.textMuted}>正在更新目标…</text>
      </Show>
      {/* 筛选 */}
      <box flexDirection="row" gap={1}>
        <For each={["all", "pending", "in_progress", "paused", "blocked", "completed"] as const}>
          {(f) => (
            <text fg={filter() === f ? theme.primary : theme.textMuted} onMouseUp={() => setFilter(f)}>
              [{f === "all" ? "全部" : statusLabel(f)}]
            </text>
          )}
        </For>
      </box>

      {/* 列表 */}
      <Show
        when={filteredGoals().length > 0}
        fallback={<text fg={theme.textMuted}>{loading() ? "加载中..." : failed() ? "" : "暂无目标"}</text>}
      >
        <For each={filteredGoals()}>
          {(goal) => (
            <box id={goal.id} flexDirection="column" gap={0} paddingBottom={1}>
              <text fg={theme.text} wrapMode="none">
                <span style={{ fg: theme.accent }}>{current()?.id === goal.id ? "▶" : "●"}</span> {goal.title}
              </text>
              <box flexDirection="row" gap={1}>
                <text fg={theme.textMuted}>
                  {goal.executionConfig?.mode === "durable" ? "长期任务 · " : ""}
                  {priorityLabel(goal.priority)} · {statusLabel(goal.status)}
                </text>
              </box>
              {/* 进度条 */}
              <box flexDirection="row" gap={1}>
                <text fg={theme.textMuted}>进度:</text>
                <text fg={theme.primary}>{goal.progress.toFixed(0)}%</text>
              </box>
              <Show when={goal.tags.length > 0}>
                <box flexDirection="row" gap={1} flexWrap="wrap">
                  <For each={goal.tags.slice(0, 3)}>{(tag) => <text fg={theme.textMuted}>[{tag}]</text>}</For>
                </box>
              </Show>
              <Show when={goal.stop?.detail}>{(detail) => <text fg={theme.textMuted}>{detail()}</text>}</Show>
              <Show when={goal.usage}>
                {(usage) => (
                  <text fg={theme.textMuted}>
                    {usage().tokens} tokens · {Math.floor(usage().activeMs / 1000)} 秒
                    {usage().maxTokens !== undefined
                      ? " · 剩余 " + Math.max(0, (usage().maxTokens ?? 0) - usage().tokens)
                      : ""}
                  </text>
                )}
              </Show>
              {/* 操作按钮 */}
              <box flexDirection="row" gap={1}>
                <Show when={canManage(goal)} fallback={<text>长期任务尚未绑定运行记录</text>}>
                  <Show when={goal.status === "pending" || goal.status === "blocked" || goal.status === "paused"}>
                    <text fg={theme.success} onMouseUp={() => updateGoalStatus(goal, "in_progress")}>
                      {goal.status === "pending" ? "[开始]" : "[恢复]"}
                    </text>
                  </Show>
                  <Show when={goal.status === "in_progress"}>
                    <text fg={theme.success} onMouseUp={() => updateGoalStatus(goal, "paused")}>
                      [暂停]
                    </text>
                  </Show>
                  <Show when={goal.status !== "cancelled" && goal.status !== "completed" && goal.status !== "pending"}>
                    <text fg={theme.error} onMouseUp={() => updateGoalStatus(goal, "cancelled")}>
                      [取消]
                    </text>
                  </Show>
                </Show>
              </box>
            </box>
          )}
        </For>
      </Show>
    </box>
  )
}
