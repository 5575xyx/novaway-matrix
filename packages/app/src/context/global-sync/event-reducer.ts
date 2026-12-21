import { Binary } from "@novaway/core/util/binary"
import { produce, reconcile, type SetStoreFunction, type Store } from "solid-js/store"
import type {
  BackgroundJobInfo,
  Message,
  Part,
  PermissionRequest,
  Project,
  QuestionRequest,
  Session,
  SessionStatus,
  SnapshotFileDiff,
  Todo,
} from "@novaway/sdk/v2/client"
import type { State, VcsCache } from "./types"
import { markSessionStatusEvent } from "./session-status-snapshot"
import { trimSessions } from "./session-trim"
import { dropSessionCaches } from "./session-cache"
import { diffs as list, message as clean } from "@/utils/diffs"

const SKIP_PARTS = new Set(["patch", "step-start", "step-finish"])
const LARGE_TEXT_COMMIT_SIZE = 32_768

type PendingTextChunks = { sessionID: string; messageID: string; chunks: string[]; length: number }
const pendingTextBySetter = new WeakMap<SetStoreFunction<State>, Map<string, PendingTextChunks>>()
const activeTodoTurnBySetter = new WeakMap<SetStoreFunction<State>, Map<string, string>>()

function pendingText(
  store: Store<State>,
  setStore: SetStoreFunction<State>,
  partID: string,
  sessionID: string,
  messageID: string,
) {
  let map = pendingTextBySetter.get(setStore)
  if (!map) {
    map = new Map()
    pendingTextBySetter.set(setStore, map)
  }
  let pending = map.get(partID)
  if (!pending) {
    pending = { sessionID, messageID, chunks: [], length: 0 }
    map.set(partID, pending)
    // A slow stream may never hit the size limit. Start a deadline on its first delta, not its last.
    const batch = pending
    setTimeout(() => {
      if (map.get(partID) === batch) flushPendingText(store, setStore, partID)
    }, 48)
  }
  return pending
}

function discardPendingText(setStore: SetStoreFunction<State>, partID: string) {
  pendingTextBySetter.get(setStore)?.delete(partID)
}

function flushPendingText(store: Store<State>, setStore: SetStoreFunction<State>, partID: string) {
  const map = pendingTextBySetter.get(setStore)
  const pending = map?.get(partID)
  if (!pending) return
  map?.delete(partID)
  const current = store.part_text_accum_chunks[partID]
  if (!current || !pending.length) return
  setStore(
    "part_text_accum_chunks",
    partID,
    produce((draft) => {
      draft.chunks.push(pending.chunks.join(""))
      draft.length += pending.length
    }),
  )
}

function clearPendingTextForSession(setStore: SetStoreFunction<State>, sessionID: string) {
  const map = pendingTextBySetter.get(setStore)
  if (!map) return
  for (const [partID, pending] of map) {
    if (pending.sessionID === sessionID) map.delete(partID)
  }
}

function clearPendingTextForMessage(setStore: SetStoreFunction<State>, messageID: string) {
  const map = pendingTextBySetter.get(setStore)
  if (!map) return
  for (const [partID, pending] of map) {
    if (pending.messageID === messageID) map.delete(partID)
  }
}

function flushPendingTextForSession(store: Store<State>, setStore: SetStoreFunction<State>, sessionID: string) {
  const map = pendingTextBySetter.get(setStore)
  if (!map) return
  for (const [partID, pending] of map) {
    if (pending.sessionID !== sessionID) continue
    flushPendingText(store, setStore, partID)
  }
}

function clearPartTextDelta(setStore: SetStoreFunction<State>, partID: string) {
  if (!partID) return
  discardPendingText(setStore, partID)
  clearSmallTextOverlay(setStore, partID)
  setStore(
    "part_text_accum_chunks",
    produce((draft) => {
      delete draft[partID]
    }),
  )
}

function clearSmallTextOverlay(setStore: SetStoreFunction<State>, partID: string) {
  setStore(
    "part_text_accum_delta",
    produce((draft) => {
      delete draft[partID]
    }),
  )
}

export function applyGlobalEvent(input: {
  event: { type: string; properties?: unknown }
  project: Project[]
  setGlobalProject: (next: Project[] | ((draft: Project[]) => Project[])) => void
  refresh: () => void
}) {
  if (input.event.type === "global.disposed" || input.event.type === "server.connected") {
    input.refresh()
    return
  }

  if (input.event.type !== "project.updated") return
  const properties = input.event.properties as Project
  const result = Binary.search(input.project, properties.id, (s) => s.id)
  if (result.found) {
    input.setGlobalProject(
      produce((draft) => {
        draft[result.index] = { ...draft[result.index], ...properties }
      }),
    )
    return
  }
  input.setGlobalProject(
    produce((draft) => {
      draft.splice(result.index, 0, properties)
    }),
  )
}

function cleanupSessionCaches(
  setStore: SetStoreFunction<State>,
  sessionID: string,
  setSessionTodo?: (sessionID: string, todos: Todo[] | undefined) => void,
) {
  if (!sessionID) return
  clearPendingTextForSession(setStore, sessionID)
  setSessionTodo?.(sessionID, undefined)
  setStore(
    produce((draft) => {
      dropSessionCaches(draft, [sessionID])
    }),
  )
}

export function cleanupDroppedSessionCaches(
  store: Store<State>,
  setStore: SetStoreFunction<State>,
  next: Session[],
  setSessionTodo?: (sessionID: string, todos: Todo[] | undefined) => void,
  preserve?: Iterable<string>,
) {
  // preserve:用户正在查看的会话。列表只是显示窗口(store.limit 初始仅 5),不该拿它决定缓存生死。
  const keep = new Set([...next.map((item) => item.id), ...(preserve ?? [])])
  const stale = [
    ...Object.keys(store.message),
    ...Object.keys(store.backgroundJob),
    ...Object.keys(store.session_diff),
    ...Object.keys(store.todo),
    ...Object.keys(store.permission),
    ...Object.keys(store.question),
    ...Object.keys(store.session_status),
    ...Object.values(store.part)
      .map((parts) => parts?.find((part) => !!part?.sessionID)?.sessionID)
      .filter((sessionID): sessionID is string => !!sessionID),
  ].filter((sessionID, index, list) => !keep.has(sessionID) && list.indexOf(sessionID) === index)
  if (stale.length === 0) return
  for (const sessionID of stale) {
    clearPendingTextForSession(setStore, sessionID)
    setSessionTodo?.(sessionID, undefined)
  }
  setStore(
    produce((draft) => {
      dropSessionCaches(draft, stale)
    }),
  )
}

export function applyDirectoryEvent(input: {
  event: { type: string; properties?: unknown }
  store: Store<State>
  setStore: SetStoreFunction<State>
  push: (directory: string) => void
  directory: string
  loadLsp: () => void
  loadAgents?: () => void
  loadCommands?: () => void
  loadContributions?: () => void
  loadProviders?: () => void
  vcsCache?: VcsCache
  setSessionTodo?: (sessionID: string, todos: Todo[] | undefined) => void
  pinnedSessions?: Iterable<string>
}) {
  const event = input.event
  switch (event.type) {
    case "plugin.changed": {
      const props = event.properties as { pluginID?: string; enabled?: boolean }
      // 停用事件带有目标状态：先本地移除该插件贡献，rail 图标立即消失（§6.4 SSE → 重渲染 < 300ms），
      // 随后 loadContributions 再与服务端对齐；进入/未带状态的事件只走重拉。
      if (props.pluginID && props.enabled === false) {
        const pluginID = props.pluginID
        if (input.store.plugin_contributions.some((item) => item.pluginID === pluginID)) {
          input.setStore(
            "plugin_contributions",
            input.store.plugin_contributions.filter((item) => item.pluginID !== pluginID),
          )
        }
      }
      input.loadAgents?.()
      input.loadCommands?.()
      input.loadContributions?.()
      return
    }
    case "server.instance.disposed": {
      input.push(input.directory)
      return
    }
    // 服务端免费模型目录刷新（周期 live 发现发现增删）后广播：重拉 provider 查询
    case "catalog.updated": {
      input.loadProviders?.()
      break
    }
    case "session.created": {
      const info = (event.properties as { info: Session }).info
      const result = Binary.search(input.store.session, info.id, (s) => s.id)
      if (result.found) {
        input.setStore("session", result.index, reconcile(info))
        break
      }
      const next = input.store.session.slice()
      next.splice(result.index, 0, info)
      const trimmed = trimSessions(next, { limit: input.store.limit, permission: input.store.permission })
      input.setStore("session", reconcile(trimmed, { key: "id" }))
      cleanupDroppedSessionCaches(input.store, input.setStore, trimmed, input.setSessionTodo, input.pinnedSessions)
      if (!info.parentID) input.setStore("sessionTotal", (value) => value + 1)
      break
    }
    case "session.updated": {
      const info = (event.properties as { info: Session }).info
      const result = Binary.search(input.store.session, info.id, (s) => s.id)
      if (info.time.archived) {
        if (result.found && input.store.session[result.index]?.time.archived === info.time.archived) break
        if (result.found) {
          input.setStore(
            "session",
            produce((draft) => {
              draft.splice(result.index, 1)
            }),
          )
        }
        cleanupSessionCaches(input.setStore, info.id, input.setSessionTodo)
        if (info.parentID) break
        input.setStore("sessionTotal", (value) => Math.max(0, value - 1))
        break
      }
      if (result.found) {
        input.setStore("session", result.index, reconcile(info))
        break
      }
      const next = input.store.session.slice()
      next.splice(result.index, 0, info)
      const trimmed = trimSessions(next, { limit: input.store.limit, permission: input.store.permission })
      input.setStore("session", reconcile(trimmed, { key: "id" }))
      cleanupDroppedSessionCaches(input.store, input.setStore, trimmed, input.setSessionTodo, input.pinnedSessions)
      break
    }
    case "session.deleted": {
      const info = (event.properties as { info: Session }).info
      const result = Binary.search(input.store.session, info.id, (s) => s.id)
      if (result.found) {
        input.setStore(
          "session",
          produce((draft) => {
            draft.splice(result.index, 1)
          }),
        )
      }
      cleanupSessionCaches(input.setStore, info.id, input.setSessionTodo)
      if (info.parentID) break
      input.setStore("sessionTotal", (value) => Math.max(0, value - 1))
      break
    }
    case "session.diff": {
      const props = event.properties as { sessionID: string; diff: SnapshotFileDiff[] }
      input.setStore("session_diff", props.sessionID, reconcile(list(props.diff), { key: "file" }))
      break
    }
    case "todo.updated": {
      const props = event.properties as { sessionID: string; turnID?: string; reset?: boolean; todos: Todo[] }
      let active = activeTodoTurnBySetter.get(input.setStore)
      if (!active) {
        active = new Map()
        activeTodoTurnBySetter.set(input.setStore, active)
      }
      if (props.reset && props.turnID) active.set(props.sessionID, props.turnID)
      const currentTurn = active.get(props.sessionID)
      if (currentTurn && props.turnID && props.turnID !== currentTurn) break
      input.setStore("todo", props.sessionID, reconcile(props.todos, { key: "id" }))
      input.setSessionTodo?.(props.sessionID, props.todos)
      break
    }
    case "session.status": {
      const props = event.properties as { sessionID: string; status: SessionStatus }
      if (props.status.type === "idle") {
        flushPendingTextForSession(input.store, input.setStore, props.sessionID)
      }
      markSessionStatusEvent(input.setStore, props.sessionID)
      input.setStore("session_status", props.sessionID, reconcile(props.status))
      break
    }
    case "message.updated": {
      const info = clean((event.properties as { info: Message }).info)
      if (info.role === "assistant" && typeof info.time.completed === "number") {
        // A completion can precede the authoritative part snapshot. Preserve the last streamed text.
        for (const part of input.store.part[info.id] ?? []) {
          if (part.type !== "text" && part.type !== "reasoning") continue
          flushPendingText(input.store, input.setStore, part.id)
          const state = input.store.part_text_accum_chunks[part.id]
          if (!state) continue
          const text = state.baseText + state.chunks.join("")
          input.setStore("part", info.id, (item) => item.id === part.id, { text })
          clearPartTextDelta(input.setStore, part.id)
        }
      }
      const messages = input.store.message[info.sessionID]
      if (!messages) {
        input.setStore("message", info.sessionID, [info])
        break
      }
      const result = Binary.search(messages, info.id, (m) => m.id)
      if (result.found) {
        input.setStore("message", info.sessionID, result.index, reconcile(info))
        break
      }
      input.setStore(
        "message",
        info.sessionID,
        produce((draft) => {
          draft.splice(result.index, 0, info)
        }),
      )
      break
    }
    case "message.cleared": {
      const props = event.properties as { sessionID: string }
      clearPendingTextForSession(input.setStore, props.sessionID)
      input.setStore(
        produce((draft) => {
          const messages = draft.message[props.sessionID] ?? []
          for (const message of messages) {
            for (const part of draft.part[message.id] ?? []) {
              delete draft.part_text_accum_delta[part.id]
              delete draft.part_text_accum_chunks[part.id]
            }
            delete draft.part[message.id]
          }
          delete draft.message[props.sessionID]
        }),
      )
      break
    }
    case "message.removed": {
      const props = event.properties as { sessionID: string; messageID: string }
      clearPendingTextForMessage(input.setStore, props.messageID)
      input.setStore(
        produce((draft) => {
          const messages = draft.message[props.sessionID]
          if (messages) {
            const result = Binary.search(messages, props.messageID, (m) => m.id)
            if (result.found) messages.splice(result.index, 1)
          }
          for (const part of draft.part[props.messageID] ?? []) {
            delete draft.part_text_accum_delta[part.id]
            delete draft.part_text_accum_chunks[part.id]
          }
          delete draft.part[props.messageID]
        }),
      )
      break
    }
    case "message.part.updated": {
      const part = (event.properties as { part: Part }).part
      if (SKIP_PARTS.has(part.type)) break
      clearPartTextDelta(input.setStore, part.id)
      const parts = input.store.part[part.messageID]
      if (!parts) {
        input.setStore("part", part.messageID, [part])
        break
      }
      const result = Binary.search(parts, part.id, (p) => p.id)
      if (result.found) {
        input.setStore("part", part.messageID, result.index, reconcile(part))
        break
      }
      input.setStore(
        "part",
        part.messageID,
        produce((draft) => {
          draft.splice(result.index, 0, part)
        }),
      )
      break
    }
    case "message.part.removed": {
      const props = event.properties as { messageID: string; partID: string }
      clearPartTextDelta(input.setStore, props.partID)
      const parts = input.store.part[props.messageID]
      if (!parts) break
      const result = Binary.search(parts, props.partID, (p) => p.id)
      if (result.found) {
        input.setStore(
          produce((draft) => {
            const list = draft.part[props.messageID]
            if (!list) return
            const next = Binary.search(list, props.partID, (p) => p.id)
            if (!next.found) return
            list.splice(next.index, 1)
            if (list.length === 0) delete draft.part[props.messageID]
          }),
        )
      }
      break
    }
    case "message.part.delta": {
      const props = event.properties as { messageID: string; partID: string; field: string; delta: string }
      if (props.field === "officeDraft") break // scoped to the live Office panel
      const parts = input.store.part[props.messageID]
      if (!parts) break
      const result = Binary.search(parts, props.partID, (p) => p.id)
      if (!result.found) break
      const part = parts[result.index]
      if (props.field === "text" && (part.type === "text" || part.type === "reasoning")) {
        const baseText = part.text ?? ""
        const chunks = input.store.part_text_accum_chunks[part.id]
        if (chunks) {
          const pending = pendingText(input.store, input.setStore, part.id, part.sessionID, props.messageID)
          pending.chunks.push(props.delta)
          pending.length += props.delta.length
          if (pending.length >= LARGE_TEXT_COMMIT_SIZE) {
            flushPendingText(input.store, input.setStore, part.id)
          }
          break
        }
        const accumulated = input.store.part_text_accum_delta[part.id] ?? baseText
        const next = accumulated + props.delta
        // Mount a previously empty body once so timeline grouping can create its row.
        if (!baseText.trim() && next.trim()) {
          input.setStore(
            "part",
            props.messageID,
            result.index,
            produce((draft) => {
              ;(draft as unknown as Record<string, unknown>).text = next
            }),
          )
        }
        if (next.length > 16_384) {
          // The first non-empty delta is copied into the part to mount its row.
          // Treat that text as the chunks base rather than appending it twice.
          const mountedAsBase = !baseText.trim() && next.trim() !== ""
          const pendingText = mountedAsBase
            ? ""
            : accumulated.startsWith(baseText)
              ? accumulated.slice(baseText.length)
              : accumulated
          const pendingChunks = mountedAsBase ? [] : [pendingText, props.delta].filter(Boolean)
          input.setStore("part_text_accum_chunks", part.id, {
            baseText: mountedAsBase ? next : baseText,
            chunks: pendingChunks,
            length: pendingChunks.reduce((length, chunk) => length + chunk.length, 0),
          })
          clearSmallTextOverlay(input.setStore, part.id)
        } else {
          input.setStore("part_text_accum_delta", part.id, next)
        }
        break
      }
      const field = props.field as keyof Part
      const current = part[field]
      const next = (typeof current === "string" ? current : "") + props.delta
      input.setStore(
        "part",
        props.messageID,
        result.index,
        produce((draft) => {
          ;(draft as unknown as Record<string, unknown>)[props.field] = next
        }),
      )
      break
    }
    case "vcs.branch.updated": {
      const props = event.properties as { branch?: string }
      if (input.store.vcs?.branch === props.branch) break
      const next = { ...input.store.vcs, branch: props.branch }
      input.setStore("vcs", next)
      if (input.vcsCache) input.vcsCache.setStore("value", next)
      break
    }
    case "permission.asked": {
      const permission = event.properties as PermissionRequest
      const permissions = input.store.permission[permission.sessionID]
      if (!permissions) {
        input.setStore("permission", permission.sessionID, [permission])
        break
      }
      const result = Binary.search(permissions, permission.id, (p) => p.id)
      if (result.found) {
        input.setStore("permission", permission.sessionID, result.index, reconcile(permission))
        break
      }
      input.setStore(
        "permission",
        permission.sessionID,
        produce((draft) => {
          draft.splice(result.index, 0, permission)
        }),
      )
      break
    }
    case "permission.replied": {
      const props = event.properties as { sessionID: string; requestID: string }
      const permissions = input.store.permission[props.sessionID]
      if (!permissions) break
      const result = Binary.search(permissions, props.requestID, (p) => p.id)
      if (!result.found) break
      input.setStore(
        "permission",
        props.sessionID,
        produce((draft) => {
          draft.splice(result.index, 1)
        }),
      )
      break
    }
    case "question.asked": {
      const question = event.properties as QuestionRequest
      const questions = input.store.question[question.sessionID]
      if (!questions) {
        input.setStore("question", question.sessionID, [question])
        break
      }
      const result = Binary.search(questions, question.id, (q) => q.id)
      if (result.found) {
        input.setStore("question", question.sessionID, result.index, reconcile(question))
        break
      }
      input.setStore(
        "question",
        question.sessionID,
        produce((draft) => {
          draft.splice(result.index, 0, question)
        }),
      )
      break
    }
    case "question.replied":
    case "question.rejected": {
      const props = event.properties as { sessionID: string; requestID: string }
      const questions = input.store.question[props.sessionID]
      if (!questions) break
      const result = Binary.search(questions, props.requestID, (q) => q.id)
      if (!result.found) break
      input.setStore(
        "question",
        props.sessionID,
        produce((draft) => {
          draft.splice(result.index, 1)
        }),
      )
      break
    }
    case "lsp.updated": {
      input.loadLsp()
      break
    }
    case "background.started":
    case "background.updated":
    case "background.completed": {
      const props = event.properties as { info: BackgroundJobInfo }
      // 子代理 job 的 sessionId 是子会话、parentSessionId 是父会话；父会话的
      // 后台任务卡片与 composer 入口都按父键读取，所以两个键都要写——否则实时
      // 事件落不到父键，只有重新进入会话触发 GET 引导时父会话才看得到。
      const keys = [...new Set([props.info.metadata?.sessionId, props.info.metadata?.parentSessionId])].filter(
        (value): value is string => typeof value === "string" && value !== "",
      )
      if (keys.length === 0) break
      for (const sessionID of keys) {
        const jobs = input.store.backgroundJob[sessionID]
        if (!jobs) {
          input.setStore("backgroundJob", sessionID, [props.info])
          continue
        }
        const result = Binary.search(jobs, props.info.id, (j) => j.id)
        if (result.found) {
          input.setStore("backgroundJob", sessionID, result.index, reconcile(props.info))
          continue
        }
        input.setStore(
          "backgroundJob",
          sessionID,
          produce((draft) => {
            draft.splice(result.index, 0, props.info)
          }),
        )
      }
      break
    }
  }
}
