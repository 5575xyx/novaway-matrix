import { beforeAll, beforeEach, describe, expect, mock, test } from "bun:test"
import type { ContextItem, Prompt } from "@/context/prompt"
import { TeamSelection } from "@/context/team-selection"
import { FastModeSelection } from "@/context/fast-mode-selection"

let createPromptSubmit: typeof import("./submit").createPromptSubmit

const createdClients: string[] = []
const createdSessions: string[] = []
const createInputs: Array<Record<string, unknown>> = []
const globallyCreated: string[] = []
const enabledAutoAccept: Array<{ sessionID: string; directory: string }> = []
const optimistic: Array<{
  directory?: string
  sessionID?: string
  message: {
    agent: string
    model: { providerID: string; modelID: string }
    variant?: string
  }
}> = []
const optimisticSeeded: boolean[] = []
const storedSessions: Record<string, Array<{ id: string; title?: string }>> = {}
const promoted: Array<{ directory: string; sessionID: string }> = []
const sentShell: string[] = []
const prompted: Array<{ sessionID: string; goalExecution?: unknown }> = []
const submittedSession: string[] = []
const createdWorktrees: string[] = []
const syncedDirectories: string[] = []

let params: { id?: string } = {}
let directory = "/repo/main"
let selected = "/repo/worktree-a"
let variant: string | undefined
let afterPrompt: (() => void | Promise<void>) | undefined
let afterToast: (() => void) | undefined
let onStopRequest: (() => Promise<void>) | undefined
const stopRequests: string[] = []
const toasts: unknown[] = []

const textPrompt = (content: string): Prompt => [{ type: "text", content, start: 0, end: content.length }]
const promptValue = textPrompt("ls")
const makeDraft = (initial: Prompt, clear = true) => {
  let value = initial
  let contextItems: (ContextItem & { key: string })[] = []
  const context = {
    items: () => contextItems,
    add: (item: ContextItem) => {
      contextItems = [...contextItems, { ...item, key: String(contextItems.length) }]
    },
    remove: (key: string) => {
      contextItems = contextItems.filter((item) => item.key !== key)
    },
  }
  return {
    current: () => value,
    reset: () => {
      if (clear) value = textPrompt("")
    },
    set: (next: Prompt) => {
      value = next
    },
    dirty: () => value[0]?.type === "text" && value[0].content !== "",
    context,
  }
}
let activeDraft = makeDraft(promptValue, false)

const clientFor = (directory: string) => {
  createdClients.push(directory)
  return {
    session: {
      create: async (input: Record<string, unknown>) => {
        createInputs.push(input)
        createdSessions.push(directory)
        return {
          data: {
            id: `session-${createdSessions.length}`,
            title: `New session ${createdSessions.length}`,
          },
        }
      },
      globalCreate: async () => {
        globallyCreated.push(directory)
        createdSessions.push(directory)
        return {
          data: {
            id: `session-${createdSessions.length}`,
            title: `New session ${createdSessions.length}`,
          },
        }
      },
      shell: async () => {
        sentShell.push(directory)
        return { data: undefined }
      },
      prompt: async () => ({ data: undefined }),
      promptAsync: async (input: { sessionID: string; goalExecution?: unknown }) => {
        prompted.push(input)
        submittedSession.push(input.sessionID)
        await afterPrompt?.()
        return { data: undefined }
      },
      command: async () => ({ data: undefined }),
      abort: async (input: { sessionID: string }) => {
        stopRequests.push(input.sessionID)
        await onStopRequest?.()
        return { data: true }
      },
    },
    worktree: {
      create: async () => {
        createdWorktrees.push(directory)
        return { data: { directory: `${directory}/new` } }
      },
    },
  }
}

beforeAll(async () => {
  const rootClient = clientFor("/repo/main")

  mock.module("@solidjs/router", () => ({
    useNavigate: () => () => undefined,
    useParams: () => params,
    // mock.module 是全局的：本文件之外、后续加载的模块链上的组件也会用到 useLocation，
    // 不在这里补一个空壳就会以「导出缺失」直接报错。
    useLocation: () => ({ path: "/", params: {}, query: "", hash: "" }),
  }))

  mock.module("@novaway/ui/toast", () => ({
    showToast: (toast: unknown) => {
      toasts.push(toast)
      afterToast?.()
    },
  }))

  mock.module("@/context/local", () => ({
    useLocal: () => ({
      model: {
        current: () => ({ id: "model", provider: { id: "provider" } }),
        variant: { current: () => variant },
      },
      agent: {
        current: () => ({ name: "agent" }),
      },
      session: {
        promote(directory: string, sessionID: string) {
          promoted.push({ directory, sessionID })
        },
      },
    }),
  }))

  // Auto Mode 默认关闭：不走内置网关的 auto 模型，保留用户当前模型。
  mock.module("@/context/models", () => ({
    useModels: () => ({
      autoMode: () => false,
      list: () => [],
    }),
  }))

  mock.module("@/context/permission", () => ({
    usePermission: () => ({
      enableAutoAccept(sessionID: string, directory: string) {
        enabledAutoAccept.push({ sessionID, directory })
      },
      // 新会话提交后要清掉「待定档位」，submit.ts 会调用它；mock 里给个空实现。
      consumePendingMode: () => undefined,
    }),
  }))

  mock.module("@/context/prompt", () => ({
    usePrompt: () => ({
      draft: (scope?: { id?: string }) => (scope ? makeDraft(textPrompt("")) : activeDraft),
    }),
  }))

  mock.module("@/context/layout", () => ({
    useLayout: () => ({
      mode: {
        // 非 forge 模式：不改写 agent，保持测试关注 worktree / optimistic 行为。
        current: () => "zen" as const,
      },
      handoff: {
        setTabs: () => undefined,
      },
    }),
  }))

  mock.module("@/context/sdk", () => ({
    useSDK: () => {
      const sdk = {
        directory,
        client: clientFor(directory),
        url: "http://localhost:4096",
        createClient(opts: any) {
          return clientFor(opts.directory)
        },
      }
      return sdk
    },
  }))

  mock.module("@/context/sync", () => ({
    useSync: () => ({
      data: { command: [] },
      session: {
        optimistic: {
          add: (value: {
            directory?: string
            sessionID?: string
            message: { agent: string; model: { providerID: string; modelID: string; variant?: string } }
          }) => {
            optimistic.push(value)
            optimisticSeeded.push(
              !!value.directory &&
                !!value.sessionID &&
                !!storedSessions[value.directory]?.find((item) => item.id === value.sessionID)?.title,
            )
          },
          remove: () => undefined,
        },
      },
      set: () => undefined,
    }),
  }))

  mock.module("@/context/global-sync", () => ({
    useGlobalSync: () => ({
      todo: { set: () => undefined },
      child: (directory: string) => {
        syncedDirectories.push(directory)
        storedSessions[directory] ??= []
        return [
          { session: storedSessions[directory] },
          (...args: unknown[]) => {
            if (args[0] !== "session") return
            const next = args[1]
            if (typeof next === "function") {
              storedSessions[directory] = next(storedSessions[directory]) as Array<{ id: string; title?: string }>
              return
            }
            if (Array.isArray(next)) {
              storedSessions[directory] = next as Array<{ id: string; title?: string }>
            }
          },
        ]
      },
    }),
  }))

  mock.module("@/context/platform", () => ({
    usePlatform: () => ({
      fetch: fetch,
    }),
  }))

  mock.module("@/context/language", () => ({
    useLanguage: () => ({
      t: (key: string) => key,
    }),
  }))

  const mod = await import("./submit")
  createPromptSubmit = mod.createPromptSubmit
})

beforeEach(() => {
  createdClients.length = 0
  createdSessions.length = 0
  createInputs.length = 0
  TeamSelection.clearPending("/repo/main")
  FastModeSelection.clearPending("/repo/main")
  globallyCreated.length = 0
  enabledAutoAccept.length = 0
  optimistic.length = 0
  optimisticSeeded.length = 0
  promoted.length = 0
  params = {}
  directory = "/repo/main"
  sentShell.length = 0
  prompted.length = 0
  afterPrompt = undefined
  afterToast = undefined
  activeDraft = makeDraft(promptValue, false)
  onStopRequest = undefined
  stopRequests.length = 0
  toasts.length = 0
  createdWorktrees.length = 0
  syncedDirectories.length = 0
  selected = "/repo/worktree-a"
  variant = undefined
  for (const key of Object.keys(storedSessions)) delete storedSessions[key]
})

test("deduplicates pending stop requests, reports failures, and allows a manual retry", async () => {
  const gate = Promise.withResolvers<void>()
  onStopRequest = () => gate.promise
  const submit = createPromptSubmit({
    sessionID: () => "running",
    info: () => undefined,
    imageAttachments: () => [],
    commentCount: () => 0,
    autoAccept: () => false,
    permissionMode: () => "default",
    mode: () => "shell",
    working: () => true,
    editor: () => undefined,
    queueScroll: () => undefined,
    promptLength: () => 0,
    addToHistory: () => undefined,
    resetHistoryNavigation: () => undefined,
    setMode: () => undefined,
    setPopover: () => undefined,
    newSessionWorktree: () => selected,
    onNewSessionWorktreeReset: () => undefined,
    onSubmit: () => undefined,
  })

  const first = submit.abort()
  await submit.abort("running")
  expect(stopRequests).toEqual(["running"])
  gate.reject(new Error("connection lost"))
  await first
  expect(toasts).toMatchObject([{ variant: "error", description: "connection lost" }])

  onStopRequest = undefined
  await submit.abort("running")
  expect(stopRequests).toEqual(["running", "running"])
  expect(toasts).toHaveLength(1)
  expect(submit.stopPhase("running")).toBe("waiting")
  await submit.abort("running")
  expect(stopRequests).toHaveLength(2)
  submit.confirmStopped("running")
  expect(submit.stopPhase("running")).toBeUndefined()
})

describe("prompt submit worktree selection", () => {
  test("reads the latest worktree accessor value per submit", async () => {
    let transforms = 0
    const submit = createPromptSubmit({
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      permissionMode: () => "default",
      mode: () => "shell",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      transformPrompt: async (value) => {
        await Promise.resolve()
        transforms += 1
        return value
      },
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      newSessionWorktree: () => selected,
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    const event = { preventDefault: () => undefined } as unknown as Event

    await submit.handleSubmit(event)
    selected = "/repo/worktree-b"
    await submit.handleSubmit(event)

    expect(transforms).toBe(2)
    expect(createdClients.slice(1)).toEqual(["/repo/worktree-a", "/repo/worktree-b"])
    expect(createdSessions).toEqual(["/repo/worktree-a", "/repo/worktree-b"])
    expect(sentShell).toEqual(["/repo/worktree-a", "/repo/worktree-b"])
    expect(syncedDirectories).toEqual(["/repo/worktree-a", "/repo/worktree-a", "/repo/worktree-b", "/repo/worktree-b"])
    expect(promoted).toEqual([
      { directory: "/repo/worktree-a", sessionID: "session-1" },
      { directory: "/repo/worktree-b", sessionID: "session-2" },
    ])
    expect(syncedDirectories).toEqual(["/repo/worktree-a", "/repo/worktree-a", "/repo/worktree-b", "/repo/worktree-b"])
  })

  test("persists on-demand team mode on a new conversation before sending its first prompt", async () => {
    TeamSelection.setPending(directory, { mode: "auto", teamIDs: [] })
    const submit = createPromptSubmit({
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      permissionMode: () => "default",
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      newSessionWorktree: () => selected,
    })
    const sent = Promise.withResolvers<void>()
    afterPrompt = sent.resolve
    await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
    await sent.promise

    expect(createInputs).toEqual([{ directory: "/repo/worktree-a", permissionMode: "default", teamMode: "auto" }])
    expect(TeamSelection.pending(directory)).toBeUndefined()
  })

  test("persists the selected fast mode on a new conversation before sending its first prompt", async () => {
    FastModeSelection.setPending(directory, true)
    const submit = createPromptSubmit({
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      permissionMode: () => "default",
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      newSessionWorktree: () => selected,
    })
    const sent = Promise.withResolvers<void>()
    afterPrompt = sent.resolve
    await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
    await sent.promise

    expect(createInputs).toEqual([{ directory: "/repo/worktree-a", permissionMode: "default", fastMode: true }])
    expect(FastModeSelection.pending(directory)).toBeUndefined()
  })

  test("creates the conversation with the selected expert before sending its first prompt", async () => {
    TeamSelection.setPending(directory, { mode: "selected", teamIDs: [], employeeID: "expert-test" })
    const submit = createPromptSubmit({
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      permissionMode: () => "default",
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      newSessionWorktree: () => selected,
    })
    const sent = Promise.withResolvers<void>()
    afterPrompt = sent.resolve
    await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
    await sent.promise
    expect(createInputs).toEqual([
      { directory: "/repo/worktree-a", permissionMode: "default", teamMode: "selected", expertID: "expert-test" },
    ])
    expect(prompted[0]?.sessionID).toBe("session-1")
    expect(TeamSelection.pending(directory)).toBeUndefined()
  })

  test("retains the chosen queue destination while preparing a followup", async () => {
    params = { id: "session-current" }
    const queued: string[] = []
    let queue = true
    const submit = createPromptSubmit({
      info: () => ({ id: "session-current" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      permissionMode: () => "default",
      mode: () => "normal",
      working: () => true,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: () => 1,
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      shouldQueue: () => queue,
      onQueue: (draft) => queued.push(draft.sessionID),
      transformPrompt: async (value) => {
        queue = false
        return value
      },
    })
    await submit.handleSubmit(new Event("submit"))
    expect(queued).toEqual(["session-current"])
    expect(prompted).toHaveLength(0)
  })

  test("applies auto-accept to newly created sessions", async () => {
    const submit = createPromptSubmit({
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => true,
      permissionMode: () => "default",
      mode: () => "shell",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      newSessionWorktree: () => selected,
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    const event = { preventDefault: () => undefined } as unknown as Event

    await submit.handleSubmit(event)

    expect(enabledAutoAccept).toEqual([{ sessionID: "session-1", directory: "/repo/worktree-a" }])
  })

  test("waits for the selected team mode to persist before sending a follow-up", async () => {
    params = { id: "session-team-mode" }
    const update = Promise.withResolvers<boolean>()
    TeamSelection.trackSessionUpdate(directory, "session-team-mode", update.promise)
    const submit = createPromptSubmit({
      info: () => ({ id: "session-team-mode" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      permissionMode: () => "default",
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
    })

    const sent = Promise.withResolvers<void>()
    afterPrompt = sent.resolve
    const submission = submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
    expect(prompted).toHaveLength(0)
    update.resolve(true)
    await submission
    await sent.promise

    expect(prompted).toHaveLength(1)
    expect(prompted[0]?.sessionID).toBe("session-team-mode")
  })

  test("waits for the selected fast mode to persist before sending a follow-up", async () => {
    params = { id: "session-fast-mode" }
    const update = Promise.withResolvers<boolean>()
    FastModeSelection.trackSessionUpdate(directory, "session-fast-mode", update.promise)
    const submit = createPromptSubmit({
      info: () => ({ id: "session-fast-mode" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      permissionMode: () => "default",
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
    })

    const sent = Promise.withResolvers<void>()
    afterPrompt = sent.resolve
    const submission = submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
    // waitForWorktree 是异步的，发送在下一个微任务里才开始；等一拍再断言未放行。
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(prompted).toHaveLength(0)
    update.resolve(true)
    await submission
    await sent.promise

    expect(prompted).toHaveLength(1)
    expect(prompted[0]?.sessionID).toBe("session-fast-mode")
  })

  test("includes the selected variant on optimistic prompts", async () => {
    params = { id: "session-1" }
    variant = "high"

    const submit = createPromptSubmit({
      info: () => ({ id: "session-1" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      permissionMode: () => "default",
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      onSubmit: () => undefined,
    })

    const event = { preventDefault: () => undefined } as unknown as Event

    await submit.handleSubmit(event)

    expect(optimistic).toHaveLength(1)
    expect(optimistic[0]).toMatchObject({
      message: {
        agent: "agent",
        model: { providerID: "provider", modelID: "model", variant: "high" },
      },
    })
  })

  test("creates isolated no-workspace sessions and retains normal permission behavior", async () => {
    directory = "global-chat"
    const submit = createPromptSubmit({
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => true,
      permissionMode: () => "default",
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      newSessionWorktree: () => "create",
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)

    expect(createdWorktrees).toEqual([])
    expect(globallyCreated).toEqual(["global-chat"])
    expect(createdSessions).toEqual(["global-chat"])
    expect(enabledAutoAccept).toEqual([{ sessionID: "session-1", directory: "global-chat" }])
    expect(sentShell).toEqual([])
    expect(promoted).toEqual([{ directory: "global-chat", sessionID: "session-1" }])
  })

  test("does not reuse a goal from another session", async () => {
    params = { id: "session-current" }
    let created = 0
    const submit = createPromptSubmit({
      info: () => ({ id: "session-current" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      permissionMode: () => "default",
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      goalMode: () => true,
      longTask: () => ({ enabled: false }),
      goalMaxIterations: () => 10,
      goalExecution: () => ({ sessionID: "session-old", goalId: "old-goal", title: "old" }),
      createGoal: async () => {
        created += 1
        return { goalId: "current-goal", title: "current" }
      },
    })

    await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(created).toBe(1)
    expect(prompted).toHaveLength(1)
    expect(prompted[0]).toMatchObject({
      sessionID: "session-current",
      goalExecution: { goalId: "current-goal", maxIterations: 10, title: "current" },
    })
  })

  test("passes the newly created session and selected directory to goal creation", async () => {
    const createdGoals: Array<{ text: string; durable?: boolean; sessionID?: string; directory?: string }> = []
    const submit = createPromptSubmit({
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      permissionMode: () => "default",
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      newSessionWorktree: () => selected,
      goalMode: () => true,
      longTask: () => ({ enabled: false }),
      createGoal: async (text, durable, sessionID, targetDirectory) => {
        createdGoals.push({ text, durable, sessionID, directory: targetDirectory })
        return { goalId: "new-goal", title: "new goal" }
      },
    })

    await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(createdGoals).toEqual([
      { text: "ls", durable: false, sessionID: "session-1", directory: "/repo/worktree-a" },
    ])
    expect(prompted[0]).toMatchObject({
      sessionID: "session-1",
      goalExecution: { goalId: "new-goal", title: "new goal" },
    })
  })

  test("passes durable goal execution to the session prompt after launch", async () => {
    params = { id: "session-current" }
    const submit = createPromptSubmit({
      info: () => ({ id: "session-current" }),
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      permissionMode: () => "default",
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      goalMode: () => true,
      longTask: () => ({ enabled: true }),
      goalMaxIterations: () => 0,
      createGoal: async (_text, durable) => {
        expect(durable).toBe(true)
        return { goalId: "durable-goal", title: "durable" }
      },
    })

    await submit.handleSubmit({ preventDefault: () => undefined } as unknown as Event)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(prompted[0]).toMatchObject({
      goalExecution: { goalId: "durable-goal", maxIterations: 0, title: "durable" },
    })
  })

  test("seeds new sessions before optimistic prompts are added", async () => {
    const submit = createPromptSubmit({
      info: () => undefined,
      imageAttachments: () => [],
      commentCount: () => 0,
      autoAccept: () => false,
      permissionMode: () => "default",
      mode: () => "normal",
      working: () => false,
      editor: () => undefined,
      queueScroll: () => undefined,
      promptLength: (value) => value.reduce((sum, part) => sum + ("content" in part ? part.content.length : 0), 0),
      addToHistory: () => undefined,
      resetHistoryNavigation: () => undefined,
      setMode: () => undefined,
      setPopover: () => undefined,
      newSessionWorktree: () => selected,
      onNewSessionWorktreeReset: () => undefined,
      onSubmit: () => undefined,
    })

    const event = { preventDefault: () => undefined } as unknown as Event

    await submit.handleSubmit(event)

    expect(storedSessions["/repo/worktree-a"]).toEqual([{ id: "session-1", title: "New session 1" }])
    expect(optimisticSeeded).toEqual([true])
  })
})

describe("draft recovery after a failed send", () => {
  for (const scenario of ["unchanged", "newer input", "newer context", "switched session"] as const) {
    test(scenario, async () => {
      const original = textPrompt("original draft")
      const source = makeDraft(original)
      activeDraft = source
      const requested = Promise.withResolvers<void>()
      const response = Promise.withResolvers<void>()
      const notified = Promise.withResolvers<void>()
      afterPrompt = () => {
        requested.resolve()
        return response.promise
      }
      afterToast = notified.resolve
      const modeChanges: string[] = []
      params = { id: "existing" }
      const submit = createPromptSubmit({
        info: () => ({ id: "existing" }) as ReturnType<Parameters<typeof createPromptSubmit>[0]["info"]>,
        imageAttachments: () => [],
        commentCount: () => 0,
        autoAccept: () => false,
        permissionMode: () => "default",
        mode: () => "normal",
        working: () => false,
        editor: () => undefined,
        queueScroll: () => undefined,
        promptLength: () => 14,
        addToHistory: () => undefined,
        resetHistoryNavigation: () => undefined,
        setMode: (mode) => {
          modeChanges.push(mode)
        },
        setPopover: () => undefined,
        newSessionWorktree: () => selected,
      })

      await submit.handleSubmit(new Event("submit"))
      await requested.promise
      expect(source.current()).toEqual(textPrompt(""))
      const newer = textPrompt("newer draft")
      if (scenario === "newer input") source.set(newer)
      if (scenario === "newer context") source.context.add({ type: "file", path: "new.md" })
      if (scenario === "switched session") activeDraft = makeDraft(newer)
      response.reject(new Error("delayed failure"))
      await notified.promise

      const expected = scenario === "newer input" ? newer : scenario === "newer context" ? textPrompt("") : original
      expect(source.current()).toEqual(expected)
      expect(activeDraft.current()).toEqual(scenario === "switched session" ? newer : expected)
      expect(modeChanges).toHaveLength(scenario === "unchanged" ? 2 : 1)
      expect(toasts[0]).toMatchObject({ description: "delayed failure" })
      if (scenario === "newer context") expect(source.context.items()).toMatchObject([{ path: "new.md" }])
      if (scenario === "newer input" || scenario === "newer context") {
        expect(toasts[0]).toMatchObject({ actions: [{ label: "prompt.toast.copyUnsentText" }] })
      }
    })
  }
})
