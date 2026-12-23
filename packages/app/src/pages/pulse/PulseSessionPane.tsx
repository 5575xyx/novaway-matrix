import { createAdaptivePoll } from "@/utils/adaptive-poll"
import { base64Encode } from "@novaway/core/util/encode"
import { Icon } from "@novaway/ui/icon"
import { AssistantParts, Message } from "@novaway/ui/message-part"
import { Spinner } from "@novaway/ui/spinner"
import { TextShimmer } from "@novaway/ui/text-shimmer"
import type { AssistantMessage, UserMessage } from "@novaway/sdk/v2"
import { useLocation, useNavigate, useParams } from "@solidjs/router"
import { createEffect, createMemo, createResource, Index, on, Show } from "solid-js"
import { useSessionIdentity } from "@/context/session-identity"
import { pathKey } from "@/utils/path-key"
import { PromptInput } from "@/components/prompt-input"
import { DraftEmptyState } from "@/components/session/draft-empty-state"
import { useLanguage } from "@/context/language"
import { useSDK } from "@/context/sdk"
import { useSettings } from "@/context/settings"
import { useSync } from "@/context/sync"
import { usePermission } from "@/context/permission"
import { workingActivity } from "@/pages/session/working-status"
import { useWorkingPhrase } from "@/pages/session/use-working-phrase"
import { sessionPermissionRequest, sessionQuestionRequest } from "@/pages/session/composer/session-request-tree"

/** 面板里最多渲染多少条消息（与 side-pane-session 的取舍一致）。 */
const MAX_ROWS = 40

/** Use the project conversation. Opening a plugin or toggling its chat must never create a session. */
export function PulseSessionPane(props: { directory: string }) {
  const language = useLanguage()
  const sdk = useSDK()
  const sync = useSync()
  const settings = useSettings()
  const permission = usePermission()
  const navigate = useNavigate()

  const identity = useSessionIdentity(useParams)
  const location = useLocation()
  const sessionID = () => identity.id
  const selectSession = (id?: string) => {
    navigate(location.pathname, { replace: true, state: { workspaceSession: { dir: identity.dir, id } } })
  }
  const [ready, { refetch }] = createResource(
    () => ({ id: sessionID(), directory: props.directory, client: sdk.client }),
    async ({ id, directory }) => {
      if (!id) return true
      const session = await sync.session.sync(id).then(() => sync.session.get(id)).catch(() => undefined)
      return !!session && pathKey(session.directory) === pathKey(directory)
    },
  )
  const messages = createMemo(() => {
    const id = sessionID()
    if (!id) return []
    return sync.data.message[id] ?? []
  })

  const rows = createMemo(() => {
    const all = messages()
    if (all.length <= MAX_ROWS) return all
    let start = all.length - MAX_ROWS
    while (start > 0 && all[start]?.role !== "user") start--
    return all.slice(start)
  })
  const hidden = createMemo(() => Math.max(0, messages().length - rows().length))

  type Turn = { user?: UserMessage; assistants: AssistantMessage[]; key: string }
  const turns = createMemo<Turn[]>(() => {
    const result: Turn[] = []
    for (const message of rows()) {
      if (message.role === "user") {
        result.push({ user: message, assistants: [], key: message.id })
        continue
      }
      const current = result.at(-1)
      if (!current) {
        // 窗口从某一轮中间开始（早期消息被裁掉）时，孤立的 assistant 也要能渲染。
        result.push({ assistants: [message], key: `assistant:${message.id}` })
        continue
      }
      current.assistants.push(message)
    }
    return result
  })

  const partsOf = (messageID: string) => sync.data.part[messageID] ?? []

  const working = createMemo(() => {
    const id = sessionID()
    if (!id) return false
    if ((sync.data.session_status[id]?.type ?? "idle") !== "idle") return true
    const last = messages().at(-1)
    return !!last && last.role === "assistant" && typeof last.time?.completed !== "number"
  })

  // Force sync fetches the entire loaded history. Keep the fast fallback only
  // while working, stop timers when hidden, and catch up on visibility changes.
  createAdaptivePoll(
    () => {
      const id = sessionID()
      if (id) void sync.session.sync(id, { force: true }).catch(() => undefined)
    },
    {
      fast: 2_000,
      idle: 12_000,
      active: working,
      visible: () => !!sessionID() && !ready.loading && !!ready(),
      immediate: false,
    },
  )

  const showThinking = createMemo(() => {
    if (!working()) return false
    const turn = turns().at(-1)
    if (!turn) return false
    return !turn.assistants.some((message) =>
      partsOf(message.id).some((part) => {
        if (part.type === "text") return !!part.text?.trim()
        if (part.type === "reasoning") return !!part.text?.trim()
        if (part.type === "tool") return part.state.status !== "pending" || part.tool !== "question"
        return false
      }),
    )
  })

  // 提示行的文案与输入框状态条共用 workingActivity 一份推导，随本轮真正在动的东西变。
  const workWaiting = createMemo((): "permission" | "question" | undefined => {
    const id = sessionID()
    if (!id) return undefined
    if (
      sessionPermissionRequest(
        sync.data.session,
        sync.data.permission,
        id,
        (item) => !permission.autoResponds(item, sdk.directory),
      )
    )
      return "permission"
    if (sessionQuestionRequest(sync.data.session, sync.data.question, id)) return "question"
    return undefined
  })
  const workActivity = createMemo(() =>
    workingActivity({
      status: sync.data.session_status[sessionID() ?? ""],
      waiting: workWaiting(),
      parts:
        turns()
          .at(-1)
          ?.assistants.flatMap((message) => partsOf(message.id)) ?? [],
    }),
  )
  const workPhrase = useWorkingPhrase(workActivity)

  // 流式输出时跟着底部走。
  let scrollRef: HTMLDivElement | undefined
  const scrollToBottom = () => scrollRef?.scrollTo({ top: scrollRef.scrollHeight })
  const streamSignature = createMemo(() => {
    const last = messages().at(-1)
    if (!last) return ""
    return `${last.id}:${partsOf(last.id)
      .map((part) => (part.type === "text" || part.type === "reasoning" ? (part.text?.length ?? 0) : 0))
      .join(",")}`
  })
  createEffect(
    on(
      streamSignature,
      () => {
        queueMicrotask(scrollToBottom)
      },
      { defer: true },
    ),
  )

  /** 打开完整会话：跳到会话路由（整帧页面会随路由变化自动收起）。 */
  const openFull = () => {
    const id = sessionID()
    if (!id) return
    navigate(`/${base64Encode(props.directory)}/session/${id}`)
  }

  const empty = createMemo(() => messages().length === 0)

  const composer = () => (
    <PromptInput onSessionCreated={selectSession} onSubmit={() => queueMicrotask(scrollToBottom)} />
  )

  return (
    <div data-component="pulse-chat" data-session-id={sessionID()} class="flex h-full min-h-0 flex-col">
      {/* 列标题：和平台网页区分开，并提供"新对话 / 打开完整会话"。 */}
      <div class="flex h-9 shrink-0 items-center gap-1.5 border-b border-border px-3">
        <Icon name="speech-bubble" size="small" class="text-foreground-subtle" />
        <span class="text-12-medium text-foreground">{language.t("pulse.chat.title")}</span>
        <div class="flex-1" />
        <Show when={!!sessionID()}>
          <button
            type="button"
            class="flex size-6 items-center justify-center rounded-[6px] text-foreground-subtle hover:bg-hover hover:text-foreground"
            aria-label={language.t("pulse.chat.openFull")}
            title={language.t("pulse.chat.openFull")}
            onClick={openFull}
          >
            <Icon name="expand" size="small" />
          </button>
          <button
            type="button"
            class="flex size-6 items-center justify-center rounded-[6px] text-foreground-subtle hover:bg-hover hover:text-foreground"
            aria-label={language.t("pulse.chat.new")}
            title={language.t("pulse.chat.new")}
            disabled={ready.loading}
            onClick={() => selectSession()}
          >
            <Icon name="plus" size="small" />
          </button>
        </Show>
      </div>

      <Show
        when={!ready.loading && ready()}
        fallback={
          <div class="flex min-h-0 flex-1 items-center justify-center gap-2 text-ui-caption text-foreground-subtle">
            <Show
              when={ready.loading}
              fallback={
                <button
                  type="button"
                  class="rounded-md px-3 py-2 hover:bg-hover"
                  onClick={() => void refetch()}
                >
                  {language.t("session.history.retry")}
                </button>
              }
            >
              <Spinner class="size-4" />
              {language.t("common.loading")}
            </Show>
          </div>
        }
      >
        <Show
          when={!empty()}
          fallback={
            // 草稿态：和会话页的新会话一模一样 —— 同一句问候、同一个输入框。
            <div class="flex min-h-0 flex-1 flex-col justify-center gap-6 overflow-y-auto px-4 py-4">
              <DraftEmptyState />
              <div class="w-full">{composer()}</div>
            </div>
          }
        >
          <div ref={(el) => (scrollRef = el)} class="min-h-0 flex-1 overflow-y-auto px-3 py-2">
            <div class="flex flex-col gap-4">
              <Index each={turns()}>
                {(turnAccessor) => {
                  const turn = () => turnAccessor()
                  return (
                    <div data-component="pulse-chat-turn" class="flex flex-col gap-2">
                      <Show when={turn().user}>
                        {(user) => <Message message={user()} parts={partsOf(user().id)} />}
                      </Show>
                      <div data-slot="pulse-chat-assistant" class="flex flex-col items-start gap-2">
                        <AssistantParts
                          messages={turn().assistants}
                          showReasoningSummaries={settings.general.showReasoningSummaries()}
                        />
                      </div>
                    </div>
                  )
                }}
              </Index>
              <Show when={showThinking()}>
                <div class="flex items-center gap-2 pl-1 text-ui-caption text-foreground-subtle">
                  <Spinner class="size-3" />
                  <TextShimmer text={workPhrase()} />
                </div>
              </Show>
            </div>
            <Show when={hidden() > 0}>
              <div class="px-1 py-1.5 text-ui-xs text-foreground-subtlest">
                {language.t("pulse.chat.recent", { count: rows().length, total: messages().length })}
              </div>
            </Show>
          </div>
          <div class="shrink-0 px-2 pb-2">{composer()}</div>
        </Show>
      </Show>
    </div>
  )
}
