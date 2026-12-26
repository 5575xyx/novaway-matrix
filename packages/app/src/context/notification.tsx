import { verificationResult } from "@/pages/session/session-error"
import { createStore, reconcile } from "solid-js/store"
import { batch, createEffect, createMemo, onCleanup } from "solid-js"
import { useParams } from "@solidjs/router"
import { createSimpleContext } from "@novaway/ui/context"
import { useGlobalSDK } from "./global-sdk"
import { useGlobalSync } from "./global-sync"
import { usePlatform } from "@/context/platform"
import { useLanguage } from "@/context/language"
import { useSettings } from "@/context/settings"
import { Binary } from "@novaway/core/util/binary"
import { base64Encode } from "@novaway/core/util/encode"
import { decode64 } from "@/utils/base64"
import { EventSessionError } from "@novaway/sdk/v2"
import { Persist, persisted } from "@/utils/persist"
import { playSoundById } from "@/utils/sound"
import {
  restoreTurnDeliveryLabels,
  shouldNotifyTeamRunTransition,
  TEAM_RUN_ATTENTION_STATES,
} from "./notification.logic"
import { createAdaptivePoll } from "@/utils/adaptive-poll"
import { pathKey } from "@/utils/path-key"
import { turnDeliveryKey, readWorkflowState } from "@/components/session/workflow-status-state"

type NotificationBase = {
  directory?: string
  session?: string
  metadata?: unknown
  time: number
  viewed: boolean
}

type TurnCompleteNotification = NotificationBase & {
  type: "turn-complete"
}

type ErrorNotification = NotificationBase & {
  type: "error"
  error: EventSessionError["properties"]["error"]
}

type PlanApprovalNotification = NotificationBase & {
  type: "plan-approval"
  requestID: string
}

type TeamRunNotification = NotificationBase & {
  type: "team-run"
  runID: string
  state: "done" | "partial" | "failed" | "awaiting_approval" | "needs_review" | "blocked"
  goal: string
}

export type Notification = TurnCompleteNotification | ErrorNotification | PlanApprovalNotification | TeamRunNotification

const isErrorNotification = (notification: Notification) =>
  notification.type === "error" || (notification.type === "team-run" && notification.state === "failed")

type NotificationIndex = {
  session: {
    all: Record<string, Notification[]>
    unseen: Record<string, Notification[]>
    unseenCount: Record<string, number>
    unseenHasError: Record<string, boolean>
  }
  project: {
    all: Record<string, Notification[]>
    unseen: Record<string, Notification[]>
    unseenCount: Record<string, number>
    unseenHasError: Record<string, boolean>
  }
}

const MAX_NOTIFICATIONS = 500
const NOTIFICATION_TTL_MS = 1000 * 60 * 60 * 24 * 30

function pruneNotifications(list: Notification[]) {
  const cutoff = Date.now() - NOTIFICATION_TTL_MS
  const pruned = list.filter((n) => n.time >= cutoff)
  if (pruned.length <= MAX_NOTIFICATIONS) return pruned
  return pruned.slice(pruned.length - MAX_NOTIFICATIONS)
}

function createNotificationIndex(): NotificationIndex {
  return {
    session: {
      all: {},
      unseen: {},
      unseenCount: {},
      unseenHasError: {},
    },
    project: {
      all: {},
      unseen: {},
      unseenCount: {},
      unseenHasError: {},
    },
  }
}

function buildNotificationIndex(list: Notification[]) {
  const index = createNotificationIndex()

  list.forEach((notification) => {
    if (notification.session) {
      const all = index.session.all[notification.session] ?? []
      index.session.all[notification.session] = [...all, notification]
      if (!notification.viewed) {
        const unseen = index.session.unseen[notification.session] ?? []
        index.session.unseen[notification.session] = [...unseen, notification]
        index.session.unseenCount[notification.session] = unseen.length + 1
        if (isErrorNotification(notification)) index.session.unseenHasError[notification.session] = true
      }
    }

    if (notification.directory) {
      const all = index.project.all[notification.directory] ?? []
      index.project.all[notification.directory] = [...all, notification]
      if (!notification.viewed) {
        const unseen = index.project.unseen[notification.directory] ?? []
        index.project.unseen[notification.directory] = [...unseen, notification]
        index.project.unseenCount[notification.directory] = unseen.length + 1
        if (isErrorNotification(notification)) index.project.unseenHasError[notification.directory] = true
      }
    }
  })

  return index
}

export const { use: useNotification, provider: NotificationProvider } = createSimpleContext({
  name: "Notification",
  init: () => {
    const params = useParams()
    const globalSDK = useGlobalSDK()
    const globalSync = useGlobalSync()
    const platform = usePlatform()
    const settings = useSettings()
    const language = useLanguage()

    const empty: Notification[] = []

    const currentDirectory = createMemo(() => {
      return decode64(params.dir)
    })

    const currentSession = createMemo(() => params.id)

    const [store, setStore, _, ready] = persisted(
      Persist.global("notification", ["notification.v1"]),
      createStore({
        list: [] as Notification[],
      }),
    )
    const [index, setIndex] = createStore<NotificationIndex>(buildNotificationIndex(store.list))

    const meta = { pruned: false, disposed: false }

    const updateUnseen = (scope: "session" | "project", key: string, unseen: Notification[]) => {
      setIndex(scope, "unseen", key, unseen)
      setIndex(scope, "unseenCount", key, unseen.length)
      setIndex(scope, "unseenHasError", key, unseen.some(isErrorNotification))
    }

    const appendToIndex = (notification: Notification) => {
      if (notification.session) {
        setIndex("session", "all", notification.session, (all = []) => [...all, notification])
        if (!notification.viewed) {
          setIndex("session", "unseen", notification.session, (unseen = []) => [...unseen, notification])
          setIndex("session", "unseenCount", notification.session, (count = 0) => count + 1)
          if (isErrorNotification(notification)) setIndex("session", "unseenHasError", notification.session, true)
        }
      }

      if (notification.directory) {
        setIndex("project", "all", notification.directory, (all = []) => [...all, notification])
        if (!notification.viewed) {
          setIndex("project", "unseen", notification.directory, (unseen = []) => [...unseen, notification])
          setIndex("project", "unseenCount", notification.directory, (count = 0) => count + 1)
          if (isErrorNotification(notification)) setIndex("project", "unseenHasError", notification.directory, true)
        }
      }
    }

    const removeFromIndex = (notification: Notification) => {
      if (notification.session) {
        setIndex("session", "all", notification.session, (all = []) => all.filter((n) => n !== notification))
        if (!notification.viewed) {
          const unseen = (index.session.unseen[notification.session] ?? empty).filter((n) => n !== notification)
          updateUnseen("session", notification.session, unseen)
        }
      }

      if (notification.directory) {
        setIndex("project", "all", notification.directory, (all = []) => all.filter((n) => n !== notification))
        if (!notification.viewed) {
          const unseen = (index.project.unseen[notification.directory] ?? empty).filter((n) => n !== notification)
          updateUnseen("project", notification.directory, unseen)
        }
      }
    }

    createEffect(() => {
      if (!ready()) return
      if (meta.pruned) return
      meta.pruned = true
      const list = pruneNotifications(store.list)
      batch(() => {
        setStore("list", list)
        setIndex(reconcile(buildNotificationIndex(list), { merge: false }))
      })
    })

    const append = (notification: Notification) => {
      const list = pruneNotifications([...store.list, notification])
      const keep = new Set(list)
      const removed = store.list.filter((n) => !keep.has(n))

      batch(() => {
        if (keep.has(notification)) appendToIndex(notification)
        removed.forEach((n) => removeFromIndex(n))
        setStore("list", list)
      })
    }

    const lookup = async (directory: string, sessionID?: string) => {
      if (!sessionID) return undefined
      const [syncStore] = globalSync.child(directory, { bootstrap: false })
      const match = Binary.search(syncStore.session, sessionID, (s) => s.id)
      if (match.found) return syncStore.session[match.index]
      return globalSDK.client.session
        .get({ directory, sessionID })
        .then((x) => x.data)
        .catch(() => undefined)
    }

    const viewedInCurrentSession = (directory: string, sessionID?: string) => {
      const activeDirectory = currentDirectory()
      const activeSession = currentSession()
      if (!activeDirectory) return false
      if (!activeSession) return false
      if (!sessionID) return false
      if (directory !== activeDirectory) return false
      return sessionID === activeSession
    }

    const sendFeishuNotification = (
      title: string,
      description: string | undefined,
      href: string | undefined,
      enabledType: boolean,
      directory?: string,
      sessionID?: string,
    ) => {
      if (!settings.notifications.feishu.enabled()) return
      if (!enabledType) return
      if (settings.notifications.feishu.onlyWhenUnfocused() && document.hasFocus()) return
      const projectName = directory ? directory.split(/[\\/]/).filter(Boolean).pop() : undefined
      const text = `NovaWay：${title}${projectName ? `\n项目：${projectName}` : ""}${description ? `\n${description}` : ""}${href ? `\n${href}` : ""}\n直接回复这条消息即可继续该会话。`
      void globalSDK.client.office.platform.connector
        .action({
          id: "feishu",
          action: "send_message",
          arguments: { text, ...(directory ? { directory } : {}), ...(sessionID ? { sessionID } : {}) },
        })
        .catch(() => {})
    }

    /**
     * 上一次看到的状态：只有"真的从运行中变成空闲"才算一次完成。
     *
     * 服务端在一次收尾里会连发好几条 `session.idle`（处理器、状态层各发一次），
     * 之前每条都弹一次通知，同一个任务就连续提醒多次。这里按状态边沿去重。
     */
    const running = new Map<string, boolean>()
    const identity = (directory: string, id: string) => JSON.stringify([pathKey(directory), id])
    const pendingIdle = new Map<string, symbol>()
    const [delivery, setDelivery] = createStore<Record<string, ReturnType<typeof turnDeliveryKey>>>({})
    createEffect(() => {
      if (!ready() || !meta.pruned) return
      const directory = currentDirectory()
      if (!directory) {
        setDelivery(reconcile({}, { merge: false }))
        return
      }
      const [child] = globalSync.child(directory)
      const latestTurnBySession = new Map<string, string>()
      for (const notification of store.list) {
        if (notification.type !== "turn-complete" || notification.directory !== directory || !notification.session)
          continue
        if (child.session_working(notification.session)) continue
        const latestTurnID = child.message[notification.session]?.findLast((message) => message.role === "user")?.id
        if (latestTurnID) latestTurnBySession.set(notification.session, latestTurnID)
      }
      setDelivery(
        reconcile(
          restoreTurnDeliveryLabels({
            notifications: store.list,
            directory,
            latestTurnBySession,
            identity,
          }),
          { merge: false },
        ),
      )
    })
    /** 每轮只提醒一次：记住已经提醒过的会话，重新开跑时清掉。 */
    const notified = new Set<string>()
    /** 用户正在看这个会话（窗口有焦点）时不打扰。 */
    const watching = (directory: string, sessionID?: string) =>
      viewedInCurrentSession(directory, sessionID) && typeof document !== "undefined" && document.hasFocus()

    const handleSessionIdle = (directory: string, event: { properties: { sessionID?: string } }, time: number) => {
      const sessionID = event.properties.sessionID
      if (!sessionID) return
      // 已知处于空闲（同一次收尾里的第二条 idle）就直接跳过；
      // 没观察到运行状态的（比如页面中途连上）允许提醒一次。
      const key = identity(directory, sessionID)
      const wasRunning = running.get(key)
      running.set(key, false)
      if (wasRunning === false) return
      if (notified.has(key)) return
      notified.add(key)
      const token = Symbol()
      pendingIdle.set(key, token)

      void lookup(directory, sessionID).then(async (session) => {
        if (meta.disposed || pendingIdle.get(key) !== token) return
        if (!session || session.parentID) {
          pendingIdle.delete(key)
          return
        }
        const [child] = globalSync.child(directory, { bootstrap: false })
        const latestTurn = () => child.message[sessionID]?.findLast((message) => message.role === "user")?.id
        const turnID = latestTurn()
        const state = turnID ? await readWorkflowState(globalSDK, sessionID, directory) : undefined
        if (meta.disposed || pendingIdle.get(key) !== token) return
        pendingIdle.delete(key)
        if (turnID !== latestTurn()) return
        const label = turnDeliveryKey(state, turnID)
        setDelivery(key, label)
        const title = language.t(label ?? "notification.session.responseReady.title")

        const viewed = viewedInCurrentSession(directory, sessionID)
        if (watching(directory, sessionID)) return

        if (settings.sounds.agentEnabled()) {
          void playSoundById(settings.sounds.agent())
        }

        append({
          directory,
          time,
          viewed,
          type: "turn-complete",
          session: sessionID,
          metadata: label ? { kind: "turn-complete", turnID, deliveryKey: label } : undefined,
        })

        const href = `/${base64Encode(directory)}/session/${sessionID}`
        if (settings.notifications.agent()) {
          void platform.notify(title, session.title ?? sessionID, href, {
            actionLabel: language.t("notification.action.goToSession"),
          })
        }
        sendFeishuNotification(
          title,
          session.title ?? sessionID,
          href,
          settings.notifications.feishu.agent(),
          directory,
          sessionID,
        )
      })
    }

    const handleSessionError = (
      directory: string,
      event: { properties: { sessionID?: string; error?: EventSessionError["properties"]["error"] } },
      time: number,
    ) => {
      const sessionID = event.properties.sessionID
      if (verificationResult(event.properties.error)) return
      // 同一个错误在一次收尾里也会重复广播；同一会话的报错一轮只提醒一次。
      const id = identity(directory, sessionID ?? "global")
      const key = `error:${id}`
      if (notified.has(key)) return
      notified.add(key)
      if (sessionID) {
        running.set(id, false)
        pendingIdle.delete(id)
        setDelivery(id, undefined)
      }
      void lookup(directory, sessionID).then((session) => {
        if (meta.disposed) return
        if (session?.parentID) return
        if (watching(directory, sessionID)) return
        if (settings.sounds.errorsEnabled()) {
          void playSoundById(settings.sounds.errors())
        }

        const error = "error" in event.properties ? event.properties.error : undefined
        append({
          directory,
          time,
          viewed: viewedInCurrentSession(directory, sessionID),
          type: "error",
          session: sessionID ?? "global",
          error,
        })
        const description =
          session?.title ??
          (typeof error === "string" ? error : language.t("notification.session.error.fallbackDescription"))
        const href = sessionID ? `/${base64Encode(directory)}/session/${sessionID}` : `/${base64Encode(directory)}`
        if (settings.notifications.errors()) {
          void platform.notify(language.t("notification.session.error.title"), description, href, {
            actionLabel: language.t("notification.action.goToSession"),
          })
        }
        sendFeishuNotification(
          language.t("notification.session.error.title"),
          description,
          href,
          settings.notifications.feishu.errors(),
          directory,
          sessionID,
        )
      })
    }

    const teamRunStates = new Map<string, string>()
    const teamRunInitialized = new Set<string>()
    const notifiedTeamRunStates = new Map<string, string>()
    // Keep the current poll intact while comparing transitions, then discard the oldest runs.
    const trimRuns = () => {
      while (teamRunStates.size > MAX_NOTIFICATIONS * 4) {
        const oldest = teamRunStates.keys().next().value!
        teamRunStates.delete(oldest)
        notifiedTeamRunStates.delete(oldest)
      }
    }

    const handleTeamRunState = (input: {
      directory: string
      runID: string
      from: string
      state: string
      goal: string
      sessionID?: string
    }) => {
      const key = `${input.directory}:${input.runID}`
      teamRunStates.delete(key)
      teamRunStates.set(key, input.state)
      if (!TEAM_RUN_ATTENTION_STATES.has(input.state)) {
        notifiedTeamRunStates.delete(key)
        return
      }
      if (
        !shouldNotifyTeamRunTransition({
          from: input.from,
          state: input.state,
          lastNotifiedState: notifiedTeamRunStates.get(key),
        })
      )
        return
      notifiedTeamRunStates.set(key, input.state)

      const kind = input.state as TeamRunNotification["state"]
      const viewed = viewedInCurrentSession(input.directory, input.sessionID)
      const href = input.sessionID
        ? `/${base64Encode(input.directory)}/session/${input.sessionID}`
        : `/${base64Encode(input.directory)}`
      append({
        directory: input.directory,
        session: input.sessionID,
        time: Date.now(),
        viewed,
        type: "team-run",
        runID: input.runID,
        state: kind,
        goal: input.goal,
        metadata: { kind: "team-run", runID: input.runID, state: input.state },
      })
      if (viewed || watching(input.directory, input.sessionID)) return
      const title = language.t(`notification.teamRun.${input.state}.title` as never)
      const description = language.t("notification.teamRun.description", { goal: input.goal } as never)
      if (input.state === "failed") {
        if (settings.notifications.errors()) {
          void platform.notify(title, description, href, {
            actionLabel: language.t("notification.action.goToSession"),
          })
        }
        return
      }
      if (settings.notifications.agent()) {
        void platform.notify(title, description, href, {
          actionLabel: language.t("notification.action.goToSession"),
        })
      }
    }

    /**
     * The event stream gives immediate/background state edges; this visible-only
     * durable poll recovers a missed event without waking a hidden window every few seconds.
     */
    const pollTeamRuns = async (directory: string) => {
      try {
        const result = await globalSDK.client.run.list({ directory })
        const runs = result.data ?? []
        const firstPoll = !teamRunInitialized.has(directory)
        for (const run of runs) {
          const key = `${directory}:${run.id}`
          const state = String(run.state)
          const previous = teamRunStates.get(key)
          teamRunStates.delete(key)
          teamRunStates.set(key, state)
          if (firstPoll || previous === undefined || previous === state) continue
          handleTeamRunState({
            directory,
            runID: run.id,
            from: previous,
            state,
            goal: typeof run.goal === "string" ? run.goal : run.id,
            sessionID: run.sessionID,
          })
        }
        trimRuns()
        teamRunInitialized.delete(directory)
        teamRunInitialized.add(directory)
        if (teamRunInitialized.size > 128) teamRunInitialized.delete(teamRunInitialized.values().next().value!)
      } catch {
        // A transient offline/error response must not create a false failure notification.
      }
    }

    createEffect(() => {
      const directory = currentDirectory()
      if (!directory) return
      const poll = createAdaptivePoll(() => pollTeamRuns(directory), {
        // The SSE event is the realtime path; this is only a recovery safety net.
        fast: 30_000,
        active: () => true,
        // 隐藏窗口依赖实时事件推送，不再以高频 HTTP 轮询唤醒。
        visible: () => typeof document === "undefined" || document.visibilityState === "visible",
      })
      onCleanup(() => poll.stop())
    })

    const unsub = globalSDK.event.listen((e) => {
      const event = e.details
      const directory = e.name
      const time = Date.now()

      if ((event as { type: string }).type === "team.run.state") {
        const properties = (
          event as unknown as {
            properties: { runID: string; sessionID: string; from: string; to: string; goal: string }
          }
        ).properties
        handleTeamRunState({
          directory,
          runID: properties.runID,
          from: properties.from,
          state: properties.to,
          goal: properties.goal,
          sessionID: properties.sessionID,
        })
        trimRuns()
        return
      }

      if (event.type === "session.deleted") {
        const key = identity(directory, event.properties.info.id)
        running.delete(key)
        pendingIdle.delete(key)
        notified.delete(key)
        notified.delete(`error:${key}`)
        setDelivery(key, undefined)
        return
      }

      // 跟踪每个会话"是否真的在跑"，供下面按边沿去重。
      if (event.type === "session.status") {
        const props = event.properties as { sessionID: string; status: { type: string } }
        // 只在这里记"开始了"。"结束"必须由 session.idle 来判定：服务端在收尾时
        // 先发 status=idle 再发 session.idle，若这里就把状态置回空闲，
        // 后面那条 idle 会被当成重复而吞掉，用户就永远收不到完成提醒。
        if (props.status.type !== "idle") {
          const key = identity(directory, props.sessionID)
          running.set(key, true)
          pendingIdle.delete(key)
          setDelivery(key, undefined)
          // 重新开跑：允许下一轮结束时再提醒一次，并把这一轮的报错去重键复位。
          notified.delete(key)
          notified.delete(`error:${key}`)
        }
        return
      }

      if (event.type !== "session.idle" && event.type !== "session.error") return

      if (event.type === "session.idle") {
        handleSessionIdle(directory, event, time)
        return
      }
      handleSessionError(directory, event, time)
    })
    onCleanup(() => {
      meta.disposed = true
      unsub()
    })

    return {
      ready,
      session: {
        delivery(directory: string, sessionID: string) {
          const label = delivery[identity(directory, sessionID)]
          return label ? language.t(label) : undefined
        },
        all(session: string) {
          return index.session.all[session] ?? empty
        },
        unseen(session: string) {
          return index.session.unseen[session] ?? empty
        },
        unseenCount(session: string) {
          return index.session.unseenCount[session] ?? 0
        },
        unseenHasError(session: string) {
          return index.session.unseenHasError[session] ?? false
        },
        planApproval(directory: string, session: string, requestID: string, plan: string) {
          if (!directory || !session || !requestID) return
          if (store.list.some((item) => item.type === "plan-approval" && item.requestID === requestID)) return
          const viewed = watching(directory, session)
          append({ directory, session, time: Date.now(), viewed, type: "plan-approval", requestID, metadata: { plan } })
          if (!viewed) {
            const href = `/${base64Encode(directory)}/session/${session}`
            if (settings.notifications.agent()) {
              void platform.notify("计划等待审阅", plan || session, href, {
                actionLabel: language.t("notification.action.goToSession"),
              })
            }
          }
        },
        markViewed(session: string) {
          const unseen = index.session.unseen[session] ?? empty
          if (!unseen.length) return

          const projects = [
            ...new Set(unseen.flatMap((notification) => (notification.directory ? [notification.directory] : []))),
          ]
          batch(() => {
            setStore("list", (n) => n.session === session && !n.viewed, "viewed", true)
            updateUnseen("session", session, [])
            projects.forEach((directory) => {
              const next = (index.project.unseen[directory] ?? empty).filter(
                (notification) => notification.session !== session,
              )
              updateUnseen("project", directory, next)
            })
          })
        },
      },
      project: {
        all(directory: string) {
          return index.project.all[directory] ?? empty
        },
        unseen(directory: string) {
          return index.project.unseen[directory] ?? empty
        },
        unseenCount(directory: string) {
          return index.project.unseenCount[directory] ?? 0
        },
        unseenHasError(directory: string) {
          return index.project.unseenHasError[directory] ?? false
        },
        markViewed(directory: string) {
          const unseen = index.project.unseen[directory] ?? empty
          if (!unseen.length) return

          const sessions = [
            ...new Set(unseen.flatMap((notification) => (notification.session ? [notification.session] : []))),
          ]
          batch(() => {
            setStore("list", (n) => n.directory === directory && !n.viewed, "viewed", true)
            updateUnseen("project", directory, [])
            sessions.forEach((session) => {
              const next = (index.session.unseen[session] ?? empty).filter(
                (notification) => notification.directory !== directory,
              )
              updateUnseen("session", session, next)
            })
          })
        },
      },
    }
  },
})
