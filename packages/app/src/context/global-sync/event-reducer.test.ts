import { describe, expect, test, vi } from "bun:test"
import type {
  BackgroundJobInfo,
  Message,
  Part,
  PermissionRequest,
  Project,
  QuestionRequest,
  Session,
  Todo,
} from "@novaway/sdk/v2/client"
import { createStore } from "solid-js/store"
import type { State } from "./types"
import { applyDirectoryEvent, applyGlobalEvent, cleanupDroppedSessionCaches } from "./event-reducer"

const rootSession = (input: { id: string; parentID?: string; archived?: number }) =>
  ({
    id: input.id,
    parentID: input.parentID,
    time: {
      created: 1,
      updated: 1,
      archived: input.archived,
    },
  }) as Session

const userMessage = (id: string, sessionID: string) =>
  ({
    id,
    sessionID,
    role: "user",
    time: { created: 1 },
    agent: "assistant",
    model: { providerID: "openai", modelID: "gpt" },
  }) as Message

const textPart = (id: string, sessionID: string, messageID: string) =>
  ({
    id,
    sessionID,
    messageID,
    type: "text",
    text: id,
  }) as Part

const permissionRequest = (id: string, sessionID: string, title = id) =>
  ({
    id,
    sessionID,
    permission: title,
    patterns: ["*"],
    metadata: {},
    always: [],
  }) as PermissionRequest

const questionRequest = (id: string, sessionID: string, title = id) =>
  ({
    id,
    sessionID,
    questions: [
      {
        question: title,
        header: title,
        options: [{ label: title, description: title }],
      },
    ],
  }) as QuestionRequest

const baseState = (input: Partial<State> = {}) =>
  ({
    status: "complete",
    agent: [],
    command: [],
    plugin_contributions: [],
    project: "",
    projectMeta: undefined,
    icon: undefined,
    provider: {} as State["provider"],
    config: {} as State["config"],
    path: { directory: "/tmp" } as State["path"],
    session: [],
    sessionTotal: 0,
    session_status: {},
    session_diff: {},
    todo: {},
    permission: {},
    question: {},
    mcp: {},
    lsp: [],
    vcs: undefined,
    limit: 10,
    message: {},
    backgroundJob: {},
    part: {},
    part_text_accum_delta: {},
    part_text_accum_chunks: {},
    ...input,
  }) as State

describe("applyGlobalEvent", () => {
  test("upserts project.updated in sorted position", () => {
    const project = [{ id: "a" }, { id: "c" }] as Project[]
    let refreshCount = 0
    applyGlobalEvent({
      event: { type: "project.updated", properties: { id: "b" } },
      project,
      refresh: () => {
        refreshCount += 1
      },
      setGlobalProject(next) {
        if (typeof next === "function") next(project)
      },
    })

    expect(project.map((x) => x.id)).toEqual(["a", "b", "c"])
    expect(refreshCount).toBe(0)
  })

  test("handles global.disposed by triggering refresh", () => {
    let refreshCount = 0
    applyGlobalEvent({
      event: { type: "global.disposed" },
      project: [],
      refresh: () => {
        refreshCount += 1
      },
      setGlobalProject() {},
    })

    expect(refreshCount).toBe(1)
  })

  test("handles server.connected by triggering refresh", () => {
    let refreshCount = 0
    applyGlobalEvent({
      event: { type: "server.connected" },
      project: [],
      refresh: () => {
        refreshCount += 1
      },
      setGlobalProject() {},
    })

    expect(refreshCount).toBe(1)
  })
})

describe("applyDirectoryEvent", () => {
  test("ignores a late todo update from a previous turn after the active turn resets", () => {
    const sessionID = "ses_todo_turn"
    const [store, setStore] = createStore(baseState())
    let cached: Todo[] | undefined
    const applyTodo = (turnID: string, todos: Todo[], reset = false) =>
      applyDirectoryEvent({
        event: { type: "todo.updated", properties: { sessionID, turnID, reset, todos } },
        store,
        setStore,
        push() {},
        directory: "/tmp",
        loadLsp() {},
        setSessionTodo(id, value) {
          if (id === sessionID) cached = value
        },
      })

    applyTodo("msg_turn_a", [{ content: "old", status: "in_progress", priority: "high" }], true)
    applyTodo("msg_turn_b", [{ content: "new", status: "pending", priority: "medium" }], true)
    applyTodo("msg_turn_a", [{ content: "late old", status: "in_progress", priority: "high" }])

    expect(store.todo[sessionID]?.map((item) => item.content)).toEqual(["new"])
    expect(cached?.map((item) => item.content)).toEqual(["new"])
  })
  test("refreshes Agent and Command snapshots when a plugin changes", () => {
    const [store, setStore] = createStore(baseState())
    let agents = 0
    let commands = 0
    let contributions = 0
    applyDirectoryEvent({
      event: { type: "plugin.changed", properties: { pluginID: "sample", generation: 2 } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
      loadAgents: () => {
        agents += 1
      },
      loadCommands: () => {
        commands += 1
      },
      loadContributions: () => {
        contributions += 1
      },
    })
    expect(agents).toBe(1)
    expect(commands).toBe(1)
    expect(contributions).toBe(1)
  })

  test("drops a disabled plugin's contributions immediately from the event", () => {
    const [store, setStore] = createStore(
      baseState({
        plugin_contributions: [
          { pluginID: "sample", kind: "surface", name: "home", localName: "home", status: "active", title: "Home" },
          { pluginID: "other", kind: "surface", name: "other", localName: "other", status: "active", title: "Other" },
        ] as State["plugin_contributions"],
      }),
    )
    let contributions = 0
    applyDirectoryEvent({
      event: { type: "plugin.changed", properties: { pluginID: "sample", enabled: false, generation: 3 } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
      loadContributions: () => {
        contributions += 1
      },
    })
    expect(store.plugin_contributions.map((item) => item.pluginID)).toEqual(["other"])
    expect(contributions).toBe(1)
  })

  test("keeps contributions on enable events and when the state is unknown", () => {
    for (const properties of [
      { pluginID: "sample", enabled: true, generation: 4 },
      { pluginID: "sample", generation: 5 },
    ]) {
      const [store, setStore] = createStore(
        baseState({
          plugin_contributions: [
            { pluginID: "sample", kind: "surface", name: "home", localName: "home", status: "active", title: "Home" },
          ] as State["plugin_contributions"],
        }),
      )
      applyDirectoryEvent({
        event: { type: "plugin.changed", properties },
        store,
        setStore,
        push() {},
        directory: "/tmp",
        loadLsp() {},
      })
      expect(store.plugin_contributions.map((item) => item.pluginID)).toEqual(["sample"])
    }
  })

  test("inserts root sessions in sorted order and updates sessionTotal", () => {
    const [store, setStore] = createStore(
      baseState({
        session: [rootSession({ id: "b" })],
        sessionTotal: 1,
      }),
    )

    applyDirectoryEvent({
      event: { type: "session.created", properties: { info: rootSession({ id: "a" }) } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })

    expect(store.session.map((x) => x.id)).toEqual(["a", "b"])
    expect(store.sessionTotal).toBe(2)

    applyDirectoryEvent({
      event: { type: "session.created", properties: { info: rootSession({ id: "c", parentID: "a" }) } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })

    expect(store.sessionTotal).toBe(2)
  })

  test("cleans session caches when archived", () => {
    const message = userMessage("msg_1", "ses_1")
    const [store, setStore] = createStore(
      baseState({
        session: [rootSession({ id: "ses_1" }), rootSession({ id: "ses_2" })],
        sessionTotal: 2,
        message: { ses_1: [message] },
        part: { [message.id]: [textPart("prt_1", "ses_1", message.id)] },
        session_diff: { ses_1: [] },
        todo: { ses_1: [] },
        permission: { ses_1: [] },
        question: { ses_1: [] },
        session_status: { ses_1: { type: "busy" } },
      }),
    )

    applyDirectoryEvent({
      event: { type: "session.updated", properties: { info: rootSession({ id: "ses_1", archived: 10 }) } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })

    expect(store.session.map((x) => x.id)).toEqual(["ses_2"])
    expect(store.sessionTotal).toBe(1)
    expect(store.message.ses_1).toBeUndefined()
    expect(store.part[message.id]).toBeUndefined()
    expect(store.session_diff.ses_1).toBeUndefined()
    expect(store.todo.ses_1).toBeUndefined()
    expect(store.permission.ses_1).toBeUndefined()
    expect(store.question.ses_1).toBeUndefined()
    expect(store.session_status.ses_1).toBeUndefined()
  })

  test("handles an archive event for a child that has not been loaded", () => {
    const [store, setStore] = createStore(baseState({ session: [rootSession({ id: "root" })], sessionTotal: 1 }))
    const info = rootSession({ id: "unseen-child", parentID: "root", archived: 10 })
    applyDirectoryEvent({
      event: { type: "session.updated", properties: { info } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })

    expect(store.session.map((item) => item.id)).toEqual(["root"])
    expect(store.sessionTotal).toBe(1)
  })

  test("cleans session caches when deleted and decrements only root totals", () => {
    const cases = [
      { info: rootSession({ id: "ses_1" }), expectedTotal: 1 },
      { info: rootSession({ id: "ses_2", parentID: "ses_1" }), expectedTotal: 2 },
    ]

    for (const item of cases) {
      const message = userMessage("msg_1", item.info.id)
      const [store, setStore] = createStore(
        baseState({
          session: [
            rootSession({ id: "ses_1" }),
            rootSession({ id: "ses_2", parentID: "ses_1" }),
            rootSession({ id: "ses_3" }),
          ],
          sessionTotal: 2,
          message: { [item.info.id]: [message] },
          part: { [message.id]: [textPart("prt_1", item.info.id, message.id)] },
          session_diff: { [item.info.id]: [] },
          todo: { [item.info.id]: [] },
          permission: { [item.info.id]: [] },
          question: { [item.info.id]: [] },
          session_status: { [item.info.id]: { type: "busy" } },
        }),
      )

      applyDirectoryEvent({
        event: { type: "session.deleted", properties: { info: item.info } },
        store,
        setStore,
        push() {},
        directory: "/tmp",
        loadLsp() {},
      })

      expect(store.session.find((x) => x.id === item.info.id)).toBeUndefined()
      expect(store.sessionTotal).toBe(item.expectedTotal)
      expect(store.message[item.info.id]).toBeUndefined()
      expect(store.part[message.id]).toBeUndefined()
      expect(store.session_diff[item.info.id]).toBeUndefined()
      expect(store.todo[item.info.id]).toBeUndefined()
      expect(store.permission[item.info.id]).toBeUndefined()
      expect(store.question[item.info.id]).toBeUndefined()
      expect(store.session_status[item.info.id]).toBeUndefined()
    }
  })

  test("cleans caches for trimmed sessions on session.created", () => {
    const dropped = rootSession({ id: "ses_b" })
    const kept = rootSession({ id: "ses_a" })
    const message = userMessage("msg_1", dropped.id)
    const todos: string[] = []
    const [store, setStore] = createStore(
      baseState({
        limit: 1,
        session: [dropped],
        message: { [dropped.id]: [message] },
        part: { [message.id]: [textPart("prt_1", dropped.id, message.id)] },
        session_diff: { [dropped.id]: [] },
        todo: { [dropped.id]: [] },
        permission: { [dropped.id]: [] },
        question: { [dropped.id]: [] },
        session_status: { [dropped.id]: { type: "busy" } },
      }),
    )

    applyDirectoryEvent({
      event: { type: "session.created", properties: { info: kept } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
      setSessionTodo(sessionID, value) {
        if (value !== undefined) return
        todos.push(sessionID)
      },
    })

    expect(store.session.map((x) => x.id)).toEqual([kept.id])
    expect(store.message[dropped.id]).toBeUndefined()
    expect(store.part[message.id]).toBeUndefined()
    expect(store.session_diff[dropped.id]).toBeUndefined()
    expect(store.todo[dropped.id]).toBeUndefined()
    expect(store.permission[dropped.id]).toBeUndefined()
    expect(store.question[dropped.id]).toBeUndefined()
    expect(store.session_status[dropped.id]).toBeUndefined()
    expect(todos).toEqual([dropped.id])
  })

  test("cleanupDroppedSessionCaches clears part-only orphan state", () => {
    const [store, setStore] = createStore(
      baseState({
        session: [rootSession({ id: "ses_keep" })],
        part: { msg_1: [textPart("prt_1", "ses_drop", "msg_1")] },
      }),
    )

    cleanupDroppedSessionCaches(store, setStore, store.session)

    expect(store.part.msg_1).toBeUndefined()
  })

  // 服务端 session.updated 心跳到达时,event-reducer 会按 store.limit 裁剪会话列表,
  // 再把不在裁剪结果里的会话缓存整个删掉(session-cache.ts 的 delete store.message[id])。
  // 用户正在看的会话若不在保留窗口里,消息就会被清空再拉回,表现为每隔几秒闪一下。
  test("cleanupDroppedSessionCaches keeps preserved sessions missing from the list", () => {
    const [store, setStore] = createStore(
      baseState({
        session: [rootSession({ id: "ses_listed" })],
        message: {
          ses_listed: [userMessage("msg_listed", "ses_listed")],
          ses_open: [userMessage("msg_open", "ses_open")],
        },
      }),
    )

    cleanupDroppedSessionCaches(store, setStore, store.session, undefined, ["ses_open"])

    expect(store.message.ses_open).toBeDefined()
    expect(store.message.ses_listed).toBeDefined()
  })

  test("upserts and removes messages while clearing orphaned parts", () => {
    const sessionID = "ses_1"
    const [store, setStore] = createStore(
      baseState({
        message: { [sessionID]: [userMessage("msg_1", sessionID), userMessage("msg_3", sessionID)] },
        part: { msg_2: [textPart("prt_1", sessionID, "msg_2")] },
      }),
    )

    applyDirectoryEvent({
      event: { type: "message.updated", properties: { info: userMessage("msg_2", sessionID) } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })

    expect(store.message[sessionID]?.map((x) => x.id)).toEqual(["msg_1", "msg_2", "msg_3"])

    applyDirectoryEvent({
      event: {
        type: "message.updated",
        properties: {
          info: {
            ...userMessage("msg_2", sessionID),
            role: "assistant",
          } as Message,
        },
      },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })

    expect(store.message[sessionID]?.find((x) => x.id === "msg_2")?.role).toBe("assistant")

    applyDirectoryEvent({
      event: { type: "message.removed", properties: { sessionID, messageID: "msg_2" } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })

    expect(store.message[sessionID]?.map((x) => x.id)).toEqual(["msg_1", "msg_3"])
    expect(store.part.msg_2).toBeUndefined()
  })

  test("upserts and prunes message parts", () => {
    const sessionID = "ses_1"
    const messageID = "msg_1"
    const [store, setStore] = createStore(
      baseState({
        part: { [messageID]: [textPart("prt_1", sessionID, messageID), textPart("prt_3", sessionID, messageID)] },
      }),
    )

    applyDirectoryEvent({
      event: { type: "message.part.updated", properties: { part: textPart("prt_2", sessionID, messageID) } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })
    expect(store.part[messageID]?.map((x) => x.id)).toEqual(["prt_1", "prt_2", "prt_3"])

    applyDirectoryEvent({
      event: {
        type: "message.part.updated",
        properties: {
          part: {
            ...textPart("prt_2", sessionID, messageID),
            text: "changed",
          } as Part,
        },
      },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })
    const updated = store.part[messageID]?.find((x) => x.id === "prt_2")
    expect(updated?.type).toBe("text")
    if (updated?.type === "text") expect(updated.text).toBe("changed")

    applyDirectoryEvent({
      event: { type: "message.part.removed", properties: { messageID, partID: "prt_1" } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })
    applyDirectoryEvent({
      event: { type: "message.part.removed", properties: { messageID, partID: "prt_2" } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })
    applyDirectoryEvent({
      event: { type: "message.part.removed", properties: { messageID, partID: "prt_3" } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })

    expect(store.part[messageID]).toBeUndefined()
  })

  test("tracks permission and question request lifecycles", () => {
    const sessionID = "ses_1"
    const [store, setStore] = createStore(
      baseState({
        permission: { [sessionID]: [permissionRequest("perm_1", sessionID), permissionRequest("perm_3", sessionID)] },
        question: { [sessionID]: [questionRequest("q_1", sessionID), questionRequest("q_3", sessionID)] },
      }),
    )

    applyDirectoryEvent({
      event: { type: "permission.asked", properties: permissionRequest("perm_2", sessionID) },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })
    expect(store.permission[sessionID]?.map((x) => x.id)).toEqual(["perm_1", "perm_2", "perm_3"])

    applyDirectoryEvent({
      event: { type: "permission.asked", properties: permissionRequest("perm_2", sessionID, "updated") },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })
    expect(store.permission[sessionID]?.find((x) => x.id === "perm_2")?.permission).toBe("updated")

    applyDirectoryEvent({
      event: { type: "permission.replied", properties: { sessionID, requestID: "perm_2" } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })
    expect(store.permission[sessionID]?.map((x) => x.id)).toEqual(["perm_1", "perm_3"])

    applyDirectoryEvent({
      event: { type: "question.asked", properties: questionRequest("q_2", sessionID) },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })
    expect(store.question[sessionID]?.map((x) => x.id)).toEqual(["q_1", "q_2", "q_3"])

    applyDirectoryEvent({
      event: { type: "question.asked", properties: questionRequest("q_2", sessionID, "updated") },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })
    expect(store.question[sessionID]?.find((x) => x.id === "q_2")?.questions[0]?.header).toBe("updated")

    applyDirectoryEvent({
      event: { type: "question.rejected", properties: { sessionID, requestID: "q_2" } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })
    expect(store.question[sessionID]?.map((x) => x.id)).toEqual(["q_1", "q_3"])
  })

  test("updates vcs branch in store and cache", () => {
    const [store, setStore] = createStore(baseState({ vcs: { branch: "main", default_branch: "main" } }))
    const [cacheStore, setCacheStore] = createStore({
      value: { branch: "main", default_branch: "main" } as State["vcs"],
    })

    applyDirectoryEvent({
      event: { type: "vcs.branch.updated", properties: { branch: "feature/test" } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
      vcsCache: {
        store: cacheStore,
        setStore: setCacheStore,
        ready: () => true,
      },
    })

    expect(store.vcs).toEqual({ branch: "feature/test", default_branch: "main" })
    expect(cacheStore.value).toEqual({ branch: "feature/test", default_branch: "main" })
  })

  test("routes disposal and lsp events to side-effect handlers", () => {
    const [store, setStore] = createStore(baseState())
    const pushes: string[] = []
    let lspLoads = 0

    applyDirectoryEvent({
      event: { type: "server.instance.disposed" },
      store,
      setStore,
      push(directory) {
        pushes.push(directory)
      },
      directory: "/tmp",
      loadLsp() {
        lspLoads += 1
      },
    })

    applyDirectoryEvent({
      event: { type: "lsp.updated" },
      store,
      setStore,
      push(directory) {
        pushes.push(directory)
      },
      directory: "/tmp",
      loadLsp() {
        lspLoads += 1
      },
    })

    expect(pushes).toEqual(["/tmp"])
    expect(lspLoads).toBe(1)
  })

  test("attributes background job events to both child and parent sessions", () => {
    const [store, setStore] = createStore(baseState())
    const job = (status: BackgroundJobInfo["status"]) =>
      ({
        id: "job-1",
        type: "task",
        status,
        started_at: 1,
        metadata: { sessionId: "child", parentSessionId: "parent" },
      }) as BackgroundJobInfo

    applyDirectoryEvent({
      event: { type: "background.started", properties: { info: job("running") } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })

    expect(store.backgroundJob["parent"]?.map((x) => x.id)).toEqual(["job-1"])
    expect(store.backgroundJob["child"]?.map((x) => x.id)).toEqual(["job-1"])

    applyDirectoryEvent({
      event: { type: "background.completed", properties: { info: job("completed") } },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })

    expect(store.backgroundJob["parent"]).toHaveLength(1)
    expect(store.backgroundJob["parent"]?.[0]?.status).toBe("completed")
    expect(store.backgroundJob["child"]?.[0]?.status).toBe("completed")
  })

  test("writes shell jobs once when both metadata keys match and drops unowned events", () => {
    const [store, setStore] = createStore(baseState())

    applyDirectoryEvent({
      event: {
        type: "background.started",
        properties: {
          info: {
            id: "job-shell",
            type: "shell",
            status: "running",
            started_at: 1,
            metadata: { sessionId: "s1", parentSessionId: "s1" },
          } as BackgroundJobInfo,
        },
      },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })

    applyDirectoryEvent({
      event: {
        type: "background.started",
        properties: {
          info: { id: "job-orphan", type: "monitor", status: "running", started_at: 1 } as BackgroundJobInfo,
        },
      },
      store,
      setStore,
      push() {},
      directory: "/tmp",
      loadLsp() {},
    })

    expect(Object.keys(store.backgroundJob)).toEqual(["s1"])
    expect(store.backgroundJob["s1"]).toHaveLength(1)
  })
})

test("large text streams switch from copied snapshots to append-only chunks", () => {
  const baseText = "a".repeat(16_384)
  const [store, setStore] = createStore(
    baseState({
      part: { msg: [{ ...textPart("prt", "ses", "msg"), text: baseText } as Part] },
    }),
  )
  const apply = (type: string, properties: unknown) =>
    applyDirectoryEvent({
      event: { type, properties },
      store,
      setStore,
      directory: "/tmp",
      push() {},
      loadLsp() {},
    })
  const append = (delta: string) =>
    apply("message.part.delta", {
      messageID: "msg",
      partID: "prt",
      field: "text",
      delta,
    })
  append(" first")
  expect(store.part_text_accum_delta.prt).toBeUndefined()
  expect(store.part_text_accum_chunks.prt).toEqual({ baseText, chunks: [" first"], length: 6 })
  append(" second")
  expect(store.part_text_accum_chunks.prt).toEqual({ baseText, chunks: [" first"], length: 6 })
  apply("session.status", { sessionID: "ses", status: { type: "idle" } })
  expect(store.part_text_accum_chunks.prt).toEqual({
    baseText,
    chunks: [" first", " second"],
    length: 13,
  })
  apply("message.part.updated", { part: { ...textPart("prt", "ses", "msg"), text: "authoritative" } })
  expect(store.part_text_accum_chunks.prt).toBeUndefined()
})

test("a long live reply publishes short deltas by deadline and retains its tail on completion", () => {
  const base = "**start**\n" + "x".repeat(65_536) + "\n"
  const [store, setStore] = createStore(
    baseState({ part: { msg: [{ ...textPart("prt", "ses", "msg"), text: base } as Part] } }),
  )
  const apply = (type: string, properties: unknown) =>
    applyDirectoryEvent({ event: { type, properties }, store, setStore, directory: "/tmp", push() {}, loadLsp() {} })
  const append = (delta: string) =>
    apply("message.part.delta", { messageID: "msg", partID: "prt", field: "text", delta })
  vi.useFakeTimers()
  try {
    append("one")
    append(" two")
    vi.advanceTimersByTime(40)
    append(" three")
    vi.advanceTimersByTime(8)
    expect(store.part_text_accum_chunks.prt?.chunks.join("")).toBe("one two three")
    append(" end")
    apply("message.updated", {
      info: { id: "msg", role: "assistant", sessionID: "ses", time: { created: 1, completed: 2 } },
    })
    expect(store.part.msg?.[0]).toMatchObject({ text: base + "one two three end" })
    expect(store.part_text_accum_chunks.prt).toBeUndefined()
    apply("message.part.updated", { part: { ...textPart("prt", "ses", "msg"), text: "final" } })
    vi.advanceTimersByTime(100)
    expect(store.part.msg?.[0]).toMatchObject({ text: "final" })
  } finally {
    vi.useRealTimers()
  }
})

test("large text chunks commit at the threshold and idle flushes a short tail", () => {
  const baseText = "a".repeat(16_385)
  const [store, setStore] = createStore(
    baseState({
      part: { msg: [{ ...textPart("prt", "ses", "msg"), text: baseText } as Part] },
    }),
  )
  const apply = (type: string, properties: unknown) =>
    applyDirectoryEvent({
      event: { type, properties },
      store,
      setStore,
      directory: "/tmp",
      push() {},
      loadLsp() {},
    })
  const append = (delta: string) =>
    apply("message.part.delta", {
      messageID: "msg",
      partID: "prt",
      field: "text",
      delta,
    })

  append("seed")
  append("x".repeat(32_767))
  expect(store.part_text_accum_chunks.prt?.length).toBe(4)
  append("y")
  expect(store.part_text_accum_chunks.prt?.length).toBe(32_772)
  expect(store.part_text_accum_chunks.prt?.chunks.join("")).toBe("seed" + "x".repeat(32_767) + "y")

  append("tail")
  expect(store.part_text_accum_chunks.prt?.length).toBe(32_772)
  apply("session.status", { sessionID: "ses", status: { type: "idle" } })
  expect(store.part_text_accum_chunks.prt?.chunks.join("")).toBe("seed" + "x".repeat(32_767) + "ytail")
  expect(store.part_text_accum_chunks.prt?.length).toBe(32_776)
})

test("message removal discards uncommitted chunk text", () => {
  const sessionID = "ses"
  const messageID = "msg"
  const baseText = "a".repeat(16_385)
  const [store, setStore] = createStore(
    baseState({
      message: { [sessionID]: [userMessage(messageID, sessionID)] },
      part: { [messageID]: [{ ...textPart("prt", sessionID, messageID), text: baseText } as Part] },
    }),
  )
  const apply = (type: string, properties: unknown) =>
    applyDirectoryEvent({
      event: { type, properties },
      store,
      setStore,
      directory: "/tmp",
      push() {},
      loadLsp() {},
    })
  apply("message.part.delta", { messageID, partID: "prt", field: "text", delta: "seed" })
  apply("message.part.delta", { messageID, partID: "prt", field: "text", delta: "stale" })
  apply("message.removed", { sessionID, messageID })
  apply("message.updated", { info: userMessage(messageID, sessionID) })
  apply("message.part.updated", { part: { ...textPart("prt", sessionID, messageID), text: baseText } })
  apply("message.part.delta", { messageID, partID: "prt", field: "text", delta: "fresh" })
  apply("session.status", { sessionID, status: { type: "idle" } })
  expect(store.part_text_accum_chunks.prt?.chunks.join("")).toBe("fresh")
})

test("a first oversized delta on a blank part is used once as the chunk base", () => {
  const blank = { ...textPart("prt", "ses", "msg"), text: "" }
  const [store, setStore] = createStore(baseState({ part: { msg: [blank] } }))
  const text = "x".repeat(16_385)
  applyDirectoryEvent({
    event: { type: "message.part.delta", properties: { messageID: "msg", partID: "prt", field: "text", delta: text } },
    store,
    setStore,
    directory: "/tmp",
    push() {},
    loadLsp() {},
  })
  expect(store.part.msg?.[0]).toMatchObject({ text })
  expect(store.part_text_accum_chunks.prt).toEqual({ baseText: text, chunks: [], length: 0 })
})

test("the first non-empty text delta mounts an initially blank part", () => {
  const blank = { ...textPart("prt", "ses", "msg"), text: "" }
  const [store, setStore] = createStore(baseState({ part: { msg: [blank] } }))
  applyDirectoryEvent({
    event: {
      type: "message.part.delta",
      properties: { messageID: "msg", partID: "prt", field: "text", delta: "hello" },
    },
    store,
    setStore,
    directory: "/tmp",
    push() {},
    loadLsp() {},
  })
  expect(store.part.msg?.[0]).toMatchObject({ text: "hello" })
  expect(store.part_text_accum_delta.prt).toBe("hello")
})

test("text deltas update the narrow overlay and reset on authoritative snapshots", () => {
  const [store, setStore] = createStore(baseState({ part: { msg: [textPart("prt", "ses", "msg")] } }))
  const apply = (type: string, properties: unknown) =>
    applyDirectoryEvent({
      event: { type, properties },
      store,
      setStore,
      directory: "/tmp",
      push() {},
      loadLsp() {},
    })
  const append = (delta: string) =>
    apply("message.part.delta", {
      messageID: "msg",
      partID: "prt",
      field: "text",
      delta,
    })
  append(" existing suffix")
  expect(store.part.msg?.[0]).toMatchObject({ text: "prt" })
  expect(store.part_text_accum_delta.prt).toBe("prt existing suffix")

  apply("message.part.updated", { part: { ...textPart("prt", "ses", "msg"), text: "replacement" } })
  expect(store.part.msg?.[0]).toMatchObject({ text: "replacement" })
  expect(store.part_text_accum_delta.prt).toBeUndefined()
  append(" one")
  append(" two")
  expect(store.part.msg?.[0]).toMatchObject({ text: "replacement" })
  expect(store.part_text_accum_delta.prt).toBe("replacement one two")
})
