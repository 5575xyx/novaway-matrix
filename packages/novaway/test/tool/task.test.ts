import { afterEach, describe, expect } from "bun:test"
import path from "node:path"
import { isSiblingWorktree, remove as removeWorktree } from "../../src/tool/worktree-helper"
import { Deferred, Effect, Exit, Fiber, Layer } from "effect"
import { Agent } from "../../src/agent/agent"
import { BackgroundJob } from "@/background/job"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { CrossSpawnSpawner } from "@novaway/core/cross-spawn-spawner"
import { Session } from "@/session/session"
import { MessageV2 } from "../../src/session/message-v2"
import type { SessionPrompt } from "../../src/session/prompt"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { SessionRunState } from "@/session/run-state"
import { SessionStatus } from "@/session/status"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { TaskTool, type TaskPromptOps } from "../../src/tool/task"
import { Truncate } from "@/tool/truncate"
import { ToolRegistry } from "@/tool/registry"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Service as TeamService, defaultLayer as TeamLayer } from "@/team/team"
import { defaultLayer as AgentTaskListLayer } from "@/team/task-list"
import { defaultLayer as AgentMailboxLayer } from "@/team/mailbox"
import { defaultLayer as HookLayer } from "@/hook/service"
import { disposeAllInstances } from "../fixture/fixture"
import { awaitWithTimeout, testEffect } from "../lib/effect"

afterEach(async () => {
  await disposeAllInstances()
})

const ref = {
  providerID: ProviderID.make("test"),
  modelID: ModelID.make("test-model"),
}

const layer = (flags: Partial<RuntimeFlags.Info> = {}) =>
  Layer.mergeAll(
    Agent.defaultLayer,
    BackgroundJob.defaultLayer,
    Bus.defaultLayer,
    Config.defaultLayer,
    CrossSpawnSpawner.defaultLayer,
    Session.defaultLayer,
    SessionRunState.defaultLayer,
    SessionStatus.defaultLayer,
    Truncate.defaultLayer,
    ToolRegistry.defaultLayer,
    TeamLayer,
    AgentTaskListLayer,
    AgentMailboxLayer,
    HookLayer,
    RuntimeFlags.layer(flags),
  )

const it = testEffect(layer())
const background = testEffect(layer({ experimentalBackgroundSubagents: true }))
const backgroundDisabled = testEffect(layer({ experimentalBackgroundSubagents: false }))

function defer<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const seed = Effect.fn("TaskToolTest.seed")(function* (title = "Pinned") {
  const session = yield* Session.Service
  const chat = yield* session.create({ title })
  const user = yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "user",
    sessionID: chat.id,
    agent: "build",
    model: ref,
    time: { created: Date.now() },
  })
  const assistant: MessageV2.Assistant = {
    id: MessageID.ascending(),
    role: "assistant",
    parentID: user.id,
    sessionID: chat.id,
    mode: "build",
    agent: "build",
    cost: 0,
    path: { cwd: "/tmp", root: "/tmp" },
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ref.modelID,
    providerID: ref.providerID,
    time: { created: Date.now() },
  }
  yield* session.updateMessage(assistant)
  return { chat, assistant }
})

function stubOps(opts?: { onPrompt?: (input: SessionPrompt.PromptInput) => void; text?: string }): TaskPromptOps {
  return {
    cancel: () => Effect.void,
    resolvePromptParts: (template) => Effect.succeed([{ type: "text" as const, text: template }]),
    prompt: (input) =>
      Effect.sync(() => {
        opts?.onPrompt?.(input)
        return reply(input, opts?.text ?? "done")
      }),
    loop: (input) => Effect.succeed(reply({ sessionID: input.sessionID, parts: [] }, opts?.text ?? "done")),
  }
}

function reply(input: SessionPrompt.PromptInput, text: string): MessageV2.WithParts {
  const id = MessageID.ascending()
  return {
    info: {
      id,
      role: "assistant",
      parentID: input.messageID ?? MessageID.ascending(),
      sessionID: input.sessionID,
      mode: input.agent ?? "general",
      agent: input.agent ?? "general",
      cost: 0,
      path: { cwd: "/tmp", root: "/tmp" },
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      modelID: input.model?.modelID ?? ref.modelID,
      providerID: input.model?.providerID ?? ref.providerID,
      time: { created: Date.now() },
      finish: "stop",
    },
    parts: [
      {
        id: PartID.ascending(),
        messageID: id,
        sessionID: input.sessionID,
        type: "text",
        text,
      },
    ],
  }
}

describe("tool.task fork", () => {
  it.instance(
    "requested isolation never silently dispatches into a shared directory",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const seeded = yield* seed()
        const child = yield* sessions.create({ parentID: seeded.chat.id, title: "Shared" })
        const tool = yield* TaskTool
        const def = yield* tool.init()
        const sent: SessionPrompt.PromptInput[] = []
        for (const task_id of [undefined, child.id]) {
          const result = yield* def
            .execute(
              {
                description: "isolated change",
                prompt: "work",
                subagent_type: "general",
                isolation: "worktree",
                task_id,
              },
              {
                sessionID: seeded.chat.id,
                messageID: seeded.assistant.id,
                agent: "build",
                abort: new AbortController().signal,
                extra: { promptOps: stubOps({ onPrompt: (input) => sent.push(input) }) },
                messages: [],
                metadata: () => Effect.void,
                ask: () => Effect.void,
              },
            )
            .pipe(Effect.exit)
          expect(Exit.isFailure(result)).toBe(true)
          expect(String(result)).toContain("isolated Git worktree")
        }
        expect(sent).toHaveLength(0)
        expect(yield* sessions.children(seeded.chat.id)).toHaveLength(1)
      }),
    { git: false },
  )

  it.instance(
    "isolated forks and resumes use the child worktree for relative writes",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const seeded = yield* seed()
        const parent = seeded.chat.directory
        const tool = yield* TaskTool
        const def = yield* tool.init()
        const target = "isolated-worker.txt"
        const ops = stubOps()
        const dispatch = (task_id?: string) =>
          def.execute(
            {
              description: "isolated change",
              prompt: "work",
              subagent_type: "general",
              isolation: "worktree",
              fork: !task_id,
              task_id,
            },
            {
              sessionID: seeded.chat.id,
              messageID: seeded.assistant.id,
              agent: "build",
              abort: new AbortController().signal,
              messages: [],
              metadata: () => Effect.void,
              ask: () => Effect.void,
              extra: {
                promptOps: {
                  ...ops,
                  prompt: (input: SessionPrompt.PromptInput) =>
                    Effect.gen(function* () {
                      const worker = yield* sessions.get(input.sessionID)
                      yield* Effect.promise(() =>
                        Bun.write(path.join(worker.directory, target), task_id ? "resumed" : "first"),
                      )
                      return reply(input, "done")
                    }),
                },
              },
            },
          )
        const result = yield* dispatch()
        const worker = yield* sessions.get(result.metadata.sessionId)
        expect(yield* Effect.promise(() => isSiblingWorktree(parent, worker.directory))).toBe(true)
        yield* Effect.addFinalizer(() => Effect.promise(() => removeWorktree(parent, worker.directory)))
        expect(result.metadata).toMatchObject({ separateDirectory: true })
        expect(result.output).toContain("worker_directory: " + JSON.stringify(worker.directory))
        const file = Bun.file(path.join(worker.directory, target))
        expect(yield* Effect.promise(() => file.text())).toBe("first")
        yield* dispatch(worker.id)
        expect(yield* Effect.promise(() => file.text())).toBe("resumed")
        expect(yield* Effect.promise(() => Bun.file(path.join(parent, target)).exists())).toBe(false)
      }),
    { git: true },
  )

  it.instance("verification flags conflicting static and execution requests before dispatch", () =>
    Effect.gen(function* () {
      const seeded = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const sent: SessionPrompt.PromptInput[] = []
      const dispatch = (prompt: string) =>
        def.execute(
          { description: "review", prompt, subagent_type: "verification" },
          {
            sessionID: seeded.chat.id,
            messageID: seeded.assistant.id,
            agent: "build",
            abort: new AbortController().signal,
            extra: {
              promptOps: stubOps({ onPrompt: (input) => sent.push(input) }),
              verificationCriteria: JSON.stringify([{ id: "C1-0123456789ab", text: "执行 bun test" }]),
            },
            messages: [],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )
      const result = yield* dispatch("在项目目录执行 `bun test` 确认全绿。不要修改文件。").pipe(Effect.exit)
      expect(Exit.isFailure(result)).toBe(true)
      const pilot = yield* dispatch(
        "在项目目录执行 `bun test`，记录完整输出。\n你是只读验证者，不要修改任何文件。",
      ).pipe(Effect.exit)
      expect(Exit.isFailure(pilot)).toBe(true)
      for (const prompt of [
        "运行命令 `bun test`，不要运行其他命令，不要修改任何文件。",
        "不要修改任何文件，并按用户授权执行唯一允许的测试命令：bun test（不要追加参数）。",
        "Run bun test. Do not edit files. Do not run other commands.",
      ]) {
        expect(Exit.isFailure(yield* dispatch(prompt).pipe(Effect.exit))).toBe(true)
      }
      expect(sent).toHaveLength(0)
      yield* dispatch("不要修改文件。不要运行 bun test。")
      yield* dispatch("按授权执行 bun test。")
      expect(sent).toHaveLength(2)
      expect(JSON.stringify(sent[0].parts)).toContain("不要运行 bun test")
    }),
  )

  it.instance("short verification dispatch requires a fresh host brief and preserves restrictions literally", () =>
    Effect.gen(function* () {
      const seeded = yield* seed()
      const def = yield* (yield* TaskTool).init()
      const sent: SessionPrompt.PromptInput[] = []
      const dispatch = (verificationBrief?: string, task_id?: string) =>
        def.execute(
          { description: "review", prompt: "VERIFY_CURRENT", subagent_type: "verification", task_id },
          {
            sessionID: seeded.chat.id,
            messageID: seeded.assistant.id,
            agent: "build",
            abort: new AbortController().signal,
            extra: {
              promptOps: {
                ...stubOps({ onPrompt: (input) => sent.push(input) }),
                resolvePromptParts: () => Effect.die("brief must not expand references"),
              },
              verificationCriteria: JSON.stringify([{ id: "C1-0123456789ab", text: "按 id 去重" }]),
              verificationBrief,
            },
            messages: [],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )
      const brief = "仅允许 bun test。检查 @example。不要访问网络。"
      expect(Exit.isFailure(yield* dispatch().pipe(Effect.exit))).toBe(true)
      expect(Exit.isFailure(yield* dispatch(brief, seeded.chat.id).pipe(Effect.exit))).toBe(true)
      yield* dispatch(brief)
      expect(sent).toHaveLength(1)
      expect(sent[0].parts[0]).toEqual({ type: "text", text: brief })
      expect(JSON.stringify(sent[0].parts)).toContain("都满足")
    }),
  )

  it.instance("only the verification agent receives the bound acceptance list", () =>
    Effect.gen(function* () {
      const seeded = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const sent: SessionPrompt.PromptInput[] = []
      for (const name of ["verification", "general"]) {
        yield* def.execute(
          { description: "check behavior", prompt: "Inspect the change", subagent_type: name },
          {
            sessionID: seeded.chat.id,
            messageID: seeded.assistant.id,
            agent: "build",
            abort: new AbortController().signal,
            extra: {
              promptOps: stubOps({ onPrompt: (input) => sent.push(input) }),
              verificationCriteria: JSON.stringify([{ id: "C1-0123456789ab", text: "Verify @example" }]),
            },
            messages: [],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )
      }
      expect(sent).toHaveLength(2)
      expect(JSON.stringify(sent[0].parts)).toContain("C1-0123456789ab")
      expect(JSON.stringify(sent[0].parts)).toContain("Verify @example")
      expect(JSON.stringify(sent[1].parts)).not.toContain("C1-0123456789ab")
    }),
  )

  it.instance("fork inherits the parent agent and injects the fork directive", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()

      let seen: SessionPrompt.PromptInput | undefined
      const result = yield* def.execute(
        {
          description: "audit branch",
          prompt: "check what is left before shipping",
          subagent_type: "general",
          fork: true,
        },
        {
          sessionID: chat.id,
          messageID: assistant.id,
          agent: "build",
          abort: new AbortController().signal,
          extra: { promptOps: stubOps({ onPrompt: (input) => (seen = input) }) },
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        },
      )

      // The fork must run as the parent's agent, otherwise the system prompt
      // and tool pool differ and the shared prefix (prompt cache) is lost.
      expect(seen?.agent).toBe("build")
      expect(seen?.tools).toBeUndefined()

      const text = JSON.stringify(seen?.parts ?? [])
      expect(text).toContain("[fork-worker]")
      expect(text).toContain("check what is left before shipping")

      expect(result.metadata.sessionId).toBeDefined()
    }),
  )

  it.instance("fork refuses to fork again from inside a fork", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const session = yield* Session.Service
      // Simulate a fork child: its transcript carries the marker.
      yield* session.updatePart({
        id: PartID.ascending(),
        messageID: assistant.id,
        sessionID: chat.id,
        type: "text",
        text: "[fork-worker] you are a forked worker",
      })

      const tool = yield* TaskTool
      const def = yield* tool.init()
      const exit = yield* def
        .execute(
          { description: "nested", prompt: "do more", subagent_type: "general", fork: true },
          {
            sessionID: chat.id,
            messageID: assistant.id,
            agent: "build",
            abort: new AbortController().signal,
            extra: { promptOps: stubOps() },
            messages: [],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )
        .pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
    }),
  )
})

describe("tool.task", () => {
  it.instance(
    "description sorts subagents by name and is stable across calls",
    () =>
      Effect.gen(function* () {
        const agent = yield* Agent.Service
        const build = (yield* agent.get("build"))!
        const registry = yield* ToolRegistry.Service
        const get = Effect.fnUntraced(function* () {
          const tools = yield* registry.tools({ ...ref, agent: build })
          return tools.find((tool) => tool.id === TaskTool.id)?.description ?? ""
        })
        const first = yield* get()
        const second = yield* get()

        expect(first).toBe(second)

        const alpha = first.indexOf("- alpha: Alpha agent")
        const explore = first.indexOf("- explore:")
        const general = first.indexOf("- general:")
        const zebra = first.indexOf("- zebra: Zebra agent")

        expect(alpha).toBeGreaterThan(-1)
        expect(explore).toBeGreaterThan(alpha)
        expect(general).toBeGreaterThan(explore)
        expect(zebra).toBeGreaterThan(general)
      }),
    {
      config: {
        agent: {
          zebra: {
            description: "Zebra agent",
            mode: "subagent",
          },
          alpha: {
            description: "Alpha agent",
            mode: "subagent",
          },
        },
      },
    },
  )

  it.instance(
    "description hides denied subagents for the caller",
    () =>
      Effect.gen(function* () {
        const agent = yield* Agent.Service
        const build = (yield* agent.get("build"))!
        const registry = yield* ToolRegistry.Service
        const description =
          (yield* registry.tools({ ...ref, agent: build })).find((tool) => tool.id === TaskTool.id)?.description ?? ""

        expect(description).toContain("- alpha: Alpha agent")
        expect(description).not.toContain("- zebra: Zebra agent")
      }),
    {
      config: {
        permission: {
          task: {
            "*": "allow",
            zebra: "deny",
          },
        },
        agent: {
          zebra: {
            description: "Zebra agent",
            mode: "subagent",
          },
          alpha: {
            description: "Alpha agent",
            mode: "subagent",
          },
        },
      },
    },
  )

  it.instance("execute resumes an existing task session from task_id", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const { chat, assistant } = yield* seed()
      const child = yield* sessions.create({ parentID: chat.id, title: "Existing child" })
      const tool = yield* TaskTool
      const def = yield* tool.init()
      let seen: SessionPrompt.PromptInput | undefined
      const promptOps = stubOps({ text: "resumed", onPrompt: (input) => (seen = input) })

      const result = yield* def.execute(
        {
          description: "inspect bug",
          prompt: "look into the cache key path",
          subagent_type: "general",
          task_id: child.id,
        },
        {
          sessionID: chat.id,
          messageID: assistant.id,
          agent: "build",
          abort: new AbortController().signal,
          extra: { promptOps },
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        },
      )

      const kids = yield* sessions.children(chat.id)
      expect(kids).toHaveLength(1)
      expect(kids[0]?.id).toBe(child.id)
      expect(result.metadata.sessionId).toBe(child.id)
      expect(result.output).toContain(`task_id: ${child.id}`)
      expect(result.output).not.toContain("worker_directory:")
      expect(seen?.sessionID).toBe(child.id)
      expect(seen?.model).toEqual(ref)
    }),
  )

  it.instance("execute asks by default and skips checks when bypassed", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const calls: unknown[] = []
      const promptOps = stubOps()

      const exec = (extra?: Record<string, any>) =>
        def.execute(
          {
            description: "inspect bug",
            prompt: "look into the cache key path",
            subagent_type: "general",
          },
          {
            sessionID: chat.id,
            messageID: assistant.id,
            agent: "build",
            abort: new AbortController().signal,
            extra: { promptOps, ...extra },
            messages: [],
            metadata: () => Effect.void,
            ask: (input) =>
              Effect.sync(() => {
                calls.push(input)
              }),
          },
        )

      yield* exec()
      yield* exec({ bypassAgentCheck: true })

      expect(calls).toHaveLength(1)
      expect(calls[0]).toEqual({
        permission: "task",
        patterns: ["general"],
        always: ["*"],
        metadata: {
          description: "inspect bug",
          subagent_type: "general",
        },
      })
    }),
  )

  it.instance("execute cancels child session when abort signal fires", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()
      const ready = defer<SessionPrompt.PromptInput>()
      const cancelled = defer<SessionID>()
      const abort = new AbortController()
      const promptOps: TaskPromptOps = {
        cancel: (sessionID) =>
          Effect.sync(() => {
            cancelled.resolve(sessionID)
          }),
        resolvePromptParts: (template) => Effect.succeed([{ type: "text" as const, text: template }]),
        prompt: (input) =>
          Effect.promise(() => {
            ready.resolve(input)
            return cancelled.promise
          }).pipe(Effect.as(reply(input, "cancelled"))),
        loop: (input) => Effect.succeed(reply({ sessionID: input.sessionID, parts: [] }, "done")),
      }

      const fiber = yield* def
        .execute(
          {
            description: "inspect bug",
            prompt: "look into the cache key path",
            subagent_type: "general",
          },
          {
            sessionID: chat.id,
            messageID: assistant.id,
            agent: "build",
            abort: abort.signal,
            extra: { promptOps },
            messages: [],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )
        .pipe(Effect.forkChild)

      const input = yield* Effect.promise(() => ready.promise)
      abort.abort()
      expect(yield* Effect.promise(() => cancelled.promise)).toBe(input.sessionID)

      const exit = yield* Fiber.await(fiber)
      expect(Exit.isSuccess(exit)).toBe(true)
    }),
  )

  it.instance("execute creates a child when task_id does not exist", () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()
      let seen: SessionPrompt.PromptInput | undefined
      const promptOps = stubOps({ text: "created", onPrompt: (input) => (seen = input) })

      const result = yield* def.execute(
        {
          description: "inspect bug",
          prompt: "look into the cache key path",
          subagent_type: "general",
          task_id: "ses_missing",
        },
        {
          sessionID: chat.id,
          messageID: assistant.id,
          agent: "build",
          abort: new AbortController().signal,
          extra: { promptOps },
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        },
      )

      const kids = yield* sessions.children(chat.id)
      expect(kids).toHaveLength(1)
      expect(kids[0]?.id).toBe(result.metadata.sessionId)
      expect(result.metadata.sessionId).not.toBe("ses_missing")
      expect(result.output).toContain(`task_id: ${result.metadata.sessionId}`)
      expect(seen?.sessionID).toBe(result.metadata.sessionId)
    }),
  )

  it.instance(
    "execute shapes child permissions for task, todowrite, and primary tools",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const { chat, assistant } = yield* seed()
        const tool = yield* TaskTool
        const def = yield* tool.init()
        let seen: SessionPrompt.PromptInput | undefined
        const promptOps = stubOps({ onPrompt: (input) => (seen = input) })

        const result = yield* def.execute(
          {
            description: "inspect bug",
            prompt: "look into the cache key path",
            subagent_type: "reviewer",
          },
          {
            sessionID: chat.id,
            messageID: assistant.id,
            agent: "build",
            abort: new AbortController().signal,
            extra: { promptOps },
            messages: [],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )

        const child = yield* sessions.get(result.metadata.sessionId)
        expect(child.parentID).toBe(chat.id)
        expect(child.permission).toEqual([
          {
            permission: "todowrite",
            pattern: "*",
            action: "deny",
          },
          {
            permission: "bash",
            pattern: "*",
            action: "deny",
          },
          {
            permission: "read",
            pattern: "*",
            action: "deny",
          },
        ])
        expect(seen?.tools).toEqual({
          todowrite: false,
          bash: false,
          read: false,
        })
      }),
    {
      config: {
        agent: {
          reviewer: {
            mode: "subagent",
            permission: {
              task: "allow",
            },
          },
        },
        experimental: {
          primary_tools: ["bash", "read"],
        },
      },
    },
  )

  backgroundDisabled.instance("rejects background execution when the experiment is disabled", () =>
    Effect.gen(function* () {
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()

      const exit = yield* def
        .execute(
          {
            description: "inspect bug",
            prompt: "look into the cache key path",
            subagent_type: "general",
            background: true,
          },
          {
            sessionID: chat.id,
            messageID: assistant.id,
            agent: "build",
            abort: new AbortController().signal,
            extra: { promptOps: stubOps() },
            messages: [],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )
        .pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
    }),
  )

  background.instance("execute launches background tasks without waiting for completion", () =>
    Effect.gen(function* () {
      const jobs = yield* BackgroundJob.Service
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()

      const result = yield* def.execute(
        {
          description: "inspect bug",
          prompt: "look into the cache key path",
          subagent_type: "general",
          background: true,
        },
        {
          sessionID: chat.id,
          messageID: assistant.id,
          agent: "build",
          abort: new AbortController().signal,
          extra: {
            promptOps: {
              ...stubOps(),
              prompt: () => Effect.never,
            } satisfies TaskPromptOps,
          },
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        },
      )

      const job = yield* jobs.get(result.metadata.sessionId)
      expect(result.metadata.background).toBe(true)
      expect(result.output).toContain("state: running")
      expect(job?.status).toBe("running")
    }),
  )

  background.instance("background tasks complete through the background job service", () =>
    Effect.gen(function* () {
      const jobs = yield* BackgroundJob.Service
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()

      const result = yield* def.execute(
        {
          description: "inspect bug",
          prompt: "look into the cache key path",
          subagent_type: "general",
          background: true,
        },
        {
          sessionID: chat.id,
          messageID: assistant.id,
          agent: "build",
          abort: new AbortController().signal,
          extra: { promptOps: stubOps({ text: "background done" }) },
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        },
      )

      const waited = yield* jobs.wait({ id: result.metadata.sessionId, timeout: 1_000 })
      expect(waited.timedOut).toBe(false)
      expect(waited.info?.status).toBe("completed")
      expect(waited.info?.output).toBe("background done")
    }),
  )

  for (const scenario of [
    "success",
    "failure",
    "deleted",
    "replaced",
    "mismatched",
    "wrong-job",
    "reverted",
    "archived",
    "archived-failure",
  ] as const) {
    background.instance("background delivery waits for its original tool call — " + scenario, () =>
      Effect.gen(function* () {
        const jobs = yield* BackgroundJob.Service
        const sessions = yield* Session.Service
        const seeded = yield* seed()
        const sessionID = seeded.chat.id
        const messageID = seeded.assistant.id
        const callID = "call_background"
        const task = yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID,
          sessionID,
          type: "tool",
          callID,
          tool: "task",
          state: { status: "running", input: {}, time: { start: Date.now() } },
        })
        const waiting = yield* Deferred.make<void>()
        const saved = yield* Deferred.make<void>()
        const notifications: SessionPrompt.PromptInput[] = []
        const failed = scenario === "failure" || scenario === "archived-failure"
        const promptOps: TaskPromptOps = {
          ...stubOps(),
          awaitToolCall: Deferred.succeed(waiting, undefined).pipe(Effect.andThen(Deferred.await(saved))),
          prompt: (input) => {
            if (!input.noReply && failed) return Effect.die(new Error("worker failed"))
            return Effect.sync(() => {
              if (input.noReply) notifications.push(input)
              return reply(input, "worker done")
            })
          },
        }
        const def = yield* (yield* TaskTool).init()
        const result = yield* def.execute(
          { description: "inspect", prompt: "inspect", subagent_type: "general", background: true },
          {
            sessionID,
            messageID,
            callID,
            agent: "build",
            abort: new AbortController().signal,
            extra: { promptOps },
            messages: [],
            metadata: () => Effect.void,
            ask: () => Effect.void,
          },
        )
        yield* awaitWithTimeout(Deferred.await(waiting), "worker never waited for its launch record")
        expect(notifications).toHaveLength(0)
        expect((yield* jobs.get(result.metadata.sessionId))?.status).toBe("running")
        const completed = yield* sessions.updatePart({
          ...task,
          state: {
            status: "completed",
            input: {},
            output: result.output,
            metadata: {
              ...result.metadata,
              ...(scenario === "mismatched" ? { sessionId: sessionID } : {}),
              ...(scenario === "wrong-job" ? { jobId: "another-job" } : {}),
            },
            title: result.title,
            time: { start: task.state.time.start, end: Date.now() },
          },
        })
        if (scenario === "deleted" || scenario === "replaced")
          yield* sessions.removePart({ sessionID, messageID, partID: task.id })
        if (scenario === "replaced") yield* sessions.updatePart({ ...completed, id: PartID.ascending() })
        if (scenario === "reverted")
          yield* sessions.setRevert({
            sessionID,
            revert: { messageID },
            summary: { additions: 0, deletions: 0, files: 0 },
          })
        if (scenario === "archived" || scenario === "archived-failure")
          yield* sessions.setArchived({ sessionID, time: Date.now() })
        yield* Deferred.succeed(saved, undefined)
        const done = yield* jobs.wait({ id: result.metadata.sessionId, timeout: 2_000 })
        expect(done.info?.status).toBe(failed ? "error" : "completed")
        const savedPart = yield* sessions.getPart({ sessionID, messageID, partID: task.id })
        if (scenario !== "success" && scenario !== "failure") {
          expect(notifications).toHaveLength(0)
          if (scenario === "deleted" || scenario === "replaced") expect(savedPart).toBeUndefined()
          else expect(savedPart).toMatchObject({ state: { status: "completed", output: result.output } })
          return
        }
        expect(savedPart).toMatchObject({
          state: {
            metadata: { parentSessionId: sessionID, sessionId: result.metadata.sessionId, jobId: result.metadata.sessionId },
            ...(failed
              ? { status: "error", error: expect.stringContaining("worker failed") }
              : { status: "completed", output: expect.stringContaining("state: completed") }),
          },
        })
        expect(notifications).toHaveLength(1)
        expect(notifications[0]?.sessionID).toBe(sessionID)
        expect(notifications[0]?.parts[0]).toMatchObject({
          synthetic: true,
          text: expect.stringContaining(
            scenario === "failure" ? "<status>failed</status>" : "<status>completed</status>",
          ),
        })
      }),
    )
  }

  background.instance("background task completion does not wait for the parent resume loop", () =>
    Effect.gen(function* () {
      const jobs = yield* BackgroundJob.Service
      const sessions = yield* Session.Service
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()

      const result = yield* def.execute(
        {
          description: "inspect bug",
          prompt: "look into the cache key path",
          subagent_type: "general",
          background: true,
        },
        {
          sessionID: chat.id,
          messageID: assistant.id,
          agent: "build",
          abort: new AbortController().signal,
          extra: {
            promptOps: {
              ...stubOps({ text: "background done" }),
              prompt: (input) =>
                input.noReply
                  ? Effect.gen(function* () {
                      const user = yield* sessions.updateMessage({
                        id: input.messageID ?? MessageID.ascending(),
                        role: "user",
                        sessionID: input.sessionID,
                        agent: input.agent ?? "build",
                        model: input.model ?? ref,
                        time: { created: Date.now() },
                      })
                      const parts = input.parts.map((part) => ({
                        ...part,
                        id: part.id ?? PartID.ascending(),
                        messageID: user.id,
                        sessionID: input.sessionID,
                      }))
                      yield* Effect.forEach(parts, (part) => sessions.updatePart(part), { discard: true })
                      return { info: user, parts }
                    })
                  : Effect.succeed(reply(input, "background done")),
              loop: () => Effect.never,
            } satisfies TaskPromptOps,
          },
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        },
      )

      const waited = yield* jobs.wait({ id: result.metadata.sessionId, timeout: 1_000 })
      expect(waited.timedOut).toBe(false)
      expect(waited.info?.status).toBe("completed")
    }),
  )

  background.instance("removing the parent session cancels running background tasks", () =>
    Effect.gen(function* () {
      const jobs = yield* BackgroundJob.Service
      const sessions = yield* Session.Service
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()

      const result = yield* def.execute(
        {
          description: "inspect bug",
          prompt: "look into the cache key path",
          subagent_type: "general",
          background: true,
        },
        {
          sessionID: chat.id,
          messageID: assistant.id,
          agent: "build",
          abort: new AbortController().signal,
          extra: {
            promptOps: {
              ...stubOps(),
              prompt: () => Effect.never,
            } satisfies TaskPromptOps,
          },
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        },
      )

      yield* sessions.remove(chat.id)
      const waited = yield* jobs.wait({ id: result.metadata.sessionId, timeout: 1_000 })
      expect(waited.timedOut).toBe(false)
      expect(waited.info?.status).toBe("cancelled")
    }),
  )

  background.instance("removing the child task session cancels its running background task", () =>
    Effect.gen(function* () {
      const jobs = yield* BackgroundJob.Service
      const sessions = yield* Session.Service
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()

      const result = yield* def.execute(
        {
          description: "inspect bug",
          prompt: "look into the cache key path",
          subagent_type: "general",
          background: true,
        },
        {
          sessionID: chat.id,
          messageID: assistant.id,
          agent: "build",
          abort: new AbortController().signal,
          extra: {
            promptOps: {
              ...stubOps(),
              prompt: () => Effect.never,
            } satisfies TaskPromptOps,
          },
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        },
      )

      yield* sessions.remove(result.metadata.sessionId)
      const waited = yield* jobs.wait({ id: result.metadata.sessionId, timeout: 1_000 })
      expect(waited.timedOut).toBe(false)
      expect(waited.info?.status).toBe("cancelled")
    }),
  )

  background.instance("cancelling the parent run cancels running background tasks", () =>
    Effect.gen(function* () {
      const jobs = yield* BackgroundJob.Service
      const runState = yield* SessionRunState.Service
      const { chat, assistant } = yield* seed()
      const tool = yield* TaskTool
      const def = yield* tool.init()

      const result = yield* def.execute(
        {
          description: "inspect bug",
          prompt: "look into the cache key path",
          subagent_type: "general",
          background: true,
        },
        {
          sessionID: chat.id,
          messageID: assistant.id,
          agent: "build",
          abort: new AbortController().signal,
          extra: {
            promptOps: {
              ...stubOps(),
              prompt: () => Effect.never,
            } satisfies TaskPromptOps,
          },
          messages: [],
          metadata: () => Effect.void,
          ask: () => Effect.void,
        },
      )

      yield* runState.cancel(chat.id)
      const waited = yield* jobs.wait({ id: result.metadata.sessionId, timeout: 1_000 })
      expect(waited.timedOut).toBe(false)
      expect(waited.info?.status).toBe("cancelled")
    }),
  )

  it.instance("cancelling a parent run recursively cancels descendant background tasks", () =>
    Effect.gen(function* () {
      const jobs = yield* BackgroundJob.Service
      const runState = yield* SessionRunState.Service
      const sessions = yield* Session.Service
      const { chat } = yield* seed()
      const child = yield* sessions.create({ parentID: chat.id, title: "child" })
      const grandchild = yield* sessions.create({ parentID: child.id, title: "grandchild" })

      yield* jobs.start({
        id: child.id,
        type: "task",
        metadata: { parentSessionId: chat.id, sessionId: child.id },
        run: Effect.never,
      })
      yield* jobs.start({
        id: grandchild.id,
        type: "task",
        metadata: { parentSessionId: child.id, sessionId: grandchild.id },
        run: Effect.never,
      })

      yield* runState.cancel(chat.id)

      expect((yield* jobs.get(child.id))?.status).toBe("cancelled")
      expect((yield* jobs.get(grandchild.id))?.status).toBe("cancelled")
    }),
  )
})
