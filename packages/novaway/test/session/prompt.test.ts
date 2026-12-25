import { eq } from "drizzle-orm"
import { NodeFileSystem } from "@effect/platform-node"
import { FetchHttpClient } from "effect/unstable/http"
import { expect, test } from "bun:test"
import { BlobWriter, TextReader, ZipWriter } from "@zip.js/zip.js"
import { Cause, Deferred, Duration, Effect, Exit, Fiber, Layer } from "effect"
import path from "path"
import { fileURLToPath, pathToFileURL } from "url"
import { NamedError } from "@novaway/core/util/error"
import { Agent as AgentSvc } from "../../src/agent/agent"
import { BackgroundJob } from "@/background/job"
import { BackgroundJobTable } from "@/background/job.sql"
import { Bus } from "../../src/bus"
import { Command } from "../../src/command"
import { Config } from "@/config/config"
import { LSP } from "@/lsp/lsp"
import { MCP } from "../../src/mcp"
import { Permission } from "../../src/permission"
import { planFile } from "../../src/permission/plan"
import { Plugin } from "../../src/plugin"
import { Provider as ProviderSvc } from "@/provider/provider"
import { Env } from "../../src/env"
import { Git } from "../../src/git"
import { Image } from "../../src/image/image"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { Question } from "../../src/question"
import { Todo } from "../../src/session/todo"
import { SessionTurn } from "../../src/session/turn"
import { Session } from "@/session/session"
import { SessionMessageTable, SessionTable } from "../../src/session/session.sql"
import { LLM } from "../../src/session/llm"
import { MessageV2 } from "../../src/session/message-v2"
import { AppFileSystem } from "@novaway/core/filesystem"
import { SessionCompaction } from "../../src/session/compaction"
import { Memory } from "@/memory/service"
import * as SkillUsage from "@/skill/usage"
import { SessionSummary } from "../../src/session/summary"
import { Instruction } from "../../src/session/instruction"
import { SessionProcessor } from "../../src/session/processor"
import { SessionPrompt, resetBackgroundNotifications } from "../../src/session/prompt"
import { Goal } from "../../src/session/goal"
import { GoalBudgetTable, GoalTable } from "../../src/session/goal.sql"
import { SessionRevert } from "../../src/session/revert"
import { SessionRunState } from "../../src/session/run-state"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { SessionStatus } from "../../src/session/status"
import { SessionV2 } from "../../src/v2/session"
import { Skill } from "../../src/skill"
import { HookLayer } from "../../src/hook"
import { SystemPrompt } from "../../src/session/system"
import { Shell } from "../../src/shell/shell"
import { Snapshot } from "../../src/snapshot"
import { ToolRegistry } from "@/tool/registry"
import { BrowserService } from "@/browser/browser"
import { Truncate } from "@/tool/truncate"
import { ReadState } from "@/tool/read-state"
import * as Log from "@novaway/core/util/log"
import { CrossSpawnSpawner } from "@novaway/core/cross-spawn-spawner"
import * as Database from "../../src/storage/db"
import { Ripgrep } from "../../src/file/ripgrep"
import { Format } from "../../src/format"
import { Reference } from "../../src/reference/reference"
import { TestInstance } from "../fixture/fixture"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../lib/effect"
import { httpError, reply, TestLLMServer } from "../lib/llm-server"
import { SyncEvent } from "@/sync"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { defaultLayer as TeamOpLogLayer, Service as TeamOpLogService } from "@/team/op-log"
import { defaultLayer as TeamLayer, Service as TeamService } from "@/team/team"
import { defaultLayer as TeamProfileLayer, Service as TeamProfileService } from "@/team/profile"
import { Service as TeamRunService, type TeamRun } from "@/team/run"
import { defaultLayer as AgentTaskListLayer, Service as AgentTaskListService } from "@/team/task-list"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Auth } from "@/auth"
import { ClientCapabilities } from "@/effect/client-capabilities"
import { defaultLayer as CronDefaultLayer } from "@/cron/service"
import { defaultLayer as DatabaseDefaultLayer } from "@/database/service"
import { defaultLayer as TruncateDefaultLayer } from "@/tool/truncate"
import * as WorkflowPolicy from "@/workflow/policy"
import { SessionWorkflowPolicyTable } from "@/workflow/policy.sql"
import { goalCriteria, requestCriteria } from "@/session/goal-criteria"
import { rename, unlink, utimes } from "node:fs/promises"
import { Global } from "@novaway/core/global"
import { engineFor } from "@novaway/core/office/engine/registry"
import { entryData, readPptxDocument, readSlideCharts, readZip } from "@novaway/core/office/pptx-edit"
import { loadPptxTemplate } from "@/office/pptx/template-assets"
import { PluginHost } from "@/plugin/host"
import { PluginRuntimeService } from "@/plugin/runtime/service"
import { PluginStorage } from "@/plugin/storage"
import {
  installOfficeArchive,
  installOfficeSpecialists,
  installWorkbenchArchive,
  officeCoordinator,
  officePluginID,
  removeOfficeArchive,
  removeWorkbenchArchive,
} from "../fixture/office-marketplace"

void Log.init({ print: false })

const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
  }),
)

const ref = {
  providerID: ProviderID.make("test"),
  modelID: ModelID.make("test-model"),
}

function withSh<A, E, R>(fx: () => Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const prev = process.env.SHELL
      process.env.SHELL = "/bin/sh"
      Shell.preferred.reset()
      return prev
    }),
    () => fx(),
    (prev) =>
      Effect.sync(() => {
        if (prev === undefined) delete process.env.SHELL
        else process.env.SHELL = prev
        Shell.preferred.reset()
      }),
  )
}

function toolPart(parts: MessageV2.Part[]) {
  return parts.find((part): part is MessageV2.ToolPart => part.type === "tool")
}

type CompletedToolPart = MessageV2.ToolPart & { state: MessageV2.ToolStateCompleted }
type ErrorToolPart = MessageV2.ToolPart & { state: MessageV2.ToolStateError }

function completedTool(parts: MessageV2.Part[]) {
  const part = toolPart(parts)
  expect(part?.state.status).toBe("completed")
  return part?.state.status === "completed" ? (part as CompletedToolPart) : undefined
}

function errorTool(parts: MessageV2.Part[]) {
  const part = toolPart(parts)
  expect(part?.state.status).toBe("error")
  return part?.state.status === "error" ? (part as ErrorToolPart) : undefined
}

const mcp = Layer.succeed(
  MCP.Service,
  MCP.Service.of({
    status: () => Effect.succeed({}),
    clients: () => Effect.succeed({}),
    tools: () => Effect.succeed({}),
    prompts: () => Effect.succeed({}),
    resources: () => Effect.succeed({}),
    add: () => Effect.succeed({ status: { status: "disabled" as const } }),
    connect: () => Effect.void,
    disconnect: () => Effect.void,
    callTool: () => Effect.die("unexpected MCP callTool in prompt-effect tests"),
    getPrompt: () => Effect.succeed(undefined),
    readResource: () => Effect.succeed(undefined),
    startAuth: () => Effect.die("unexpected MCP auth in prompt-effect tests"),
    authenticate: () => Effect.die("unexpected MCP auth in prompt-effect tests"),
    finishAuth: () => Effect.die("unexpected MCP auth in prompt-effect tests"),
    removeAuth: () => Effect.void,
    supportsOAuth: () => Effect.succeed(false),
    hasStoredTokens: () => Effect.succeed(false),
    getAuthStatus: () => Effect.succeed("not_authenticated" as const),
  }),
)

const lsp = Layer.succeed(
  LSP.Service,
  LSP.Service.of({
    init: () => Effect.void,
    status: () => Effect.succeed([]),
    hasClients: () => Effect.succeed(false),
    touchFile: () => Effect.void,
    diagnostics: () => Effect.succeed({}),
    hover: () => Effect.succeed(undefined),
    definition: () => Effect.succeed([]),
    references: () => Effect.succeed([]),
    implementation: () => Effect.succeed([]),
    documentSymbol: () => Effect.succeed([]),
    workspaceSymbol: () => Effect.succeed([]),
    prepareCallHierarchy: () => Effect.succeed([]),
    incomingCalls: () => Effect.succeed([]),
    outgoingCalls: () => Effect.succeed([]),
  }),
)

const status = SessionStatus.layer.pipe(Layer.provideMerge(Bus.layer))
const run = SessionRunState.layer.pipe(Layer.provide(status))
const infra = Layer.mergeAll(NodeFileSystem.layer, CrossSpawnSpawner.defaultLayer)

const processorCreateStarted: Array<() => void> = []
const teamRunLookupStarted: Array<() => void> = []
const blockingProcessor = Layer.succeed(
  SessionProcessor.Service,
  SessionProcessor.Service.of({
    create: () => Effect.sync(() => processorCreateStarted.shift()?.()).pipe(Effect.andThen(Effect.never)),
  }),
)

function makeHttp(input?: {
  learning?: boolean
  processor?: "blocking"
  workflow?: boolean
  teamRuns?: () => TeamRun[]
  failTeamRunLookup?: boolean
  blockTeamRunLookup?: boolean
  pluginRuntime?: boolean
}) {
  const agents = input?.pluginRuntime
    ? AgentSvc.defaultLayer.pipe(Layer.provideMerge(PluginRuntimeService.layer))
    : AgentSvc.defaultLayer
  const deps = Layer.mergeAll(
    input?.learning ? Memory.defaultLayer : Layer.empty,
    Session.defaultLayer,
    Snapshot.defaultLayer,
    LLM.defaultLayer,
    Env.defaultLayer,
    agents,
    Command.defaultLayer,
    Permission.defaultLayer,
    Plugin.defaultLayer,
    Config.defaultLayer,
    ProviderSvc.defaultLayer,
    lsp,
    mcp,
    AppFileSystem.defaultLayer,
    BackgroundJob.defaultLayer,
    status,
    SyncEvent.defaultLayer,
    EventV2Bridge.defaultLayer,
    Auth.defaultLayer,
    HookLayer,
    ReadState.defaultLayer,
    TeamOpLogLayer,
    TeamLayer,
    TeamProfileLayer,
    AgentTaskListLayer,
    ClientCapabilities.layer({ client: "test", capabilities: ["question", "plan"] }),
  ).pipe(Layer.provideMerge(infra))
  const question = Question.layer.pipe(Layer.provideMerge(deps))
  const todo = Todo.layer.pipe(Layer.provideMerge(deps))
  const registry = ToolRegistry.layer.pipe(
    Layer.provide(BrowserService.defaultLayer),
    Layer.provide(Skill.defaultLayer),
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(CrossSpawnSpawner.defaultLayer),
    Layer.provide(Git.defaultLayer),
    Layer.provide(Reference.defaultLayer),
    Layer.provide(Ripgrep.defaultLayer),
    Layer.provide(Format.defaultLayer),
    Layer.provide(RuntimeFlags.layer({ experimentalEventSystem: true })),
    Layer.provideMerge(todo),
    Layer.provideMerge(question),
    Layer.provide(CronDefaultLayer),
    Layer.provide(DatabaseDefaultLayer),
    Layer.provide(Instruction.defaultLayer),
    Layer.provide(TruncateDefaultLayer),
    Layer.provideMerge(deps),
  )
  const trunc = Truncate.layer.pipe(Layer.provideMerge(deps))
  const proc =
    input?.processor === "blocking"
      ? blockingProcessor
      : SessionProcessor.layer.pipe(
          Layer.provide(summary),
          Layer.provide(Image.defaultLayer),
          Layer.provide(RuntimeFlags.layer({ experimentalEventSystem: true })),
          Layer.provideMerge(deps),
        )
  const teamRunLayer =
    input?.teamRuns || input?.failTeamRunLookup || input?.blockTeamRunLookup
      ? Layer.mock(TeamRunService, {
          listChanged: (filter) =>
            input.blockTeamRunLookup
              ? Effect.sync(() => teamRunLookupStarted.shift()?.()).pipe(Effect.andThen(Effect.never))
              : input.failTeamRunLookup
                ? Effect.die(new Error("simulated TeamRun lookup failure"))
                : Effect.sync(() =>
                    (input.teamRuns?.() ?? [])
                      .filter(
                        (run) =>
                          run.sessionID === filter.sessionID &&
                          run.updatedAt >= filter.updatedSince &&
                          filter.states.includes(run.state),
                      )
                      .sort((a, b) => b.updatedAt - a.updatedAt)
                      .slice(0, filter.limit),
                  ),
        })
      : Layer.empty
  const compact = SessionCompaction.layer.pipe(
    Layer.provide(RuntimeFlags.layer({ experimentalEventSystem: true })),
    Layer.provide(Memory.defaultLayer),
    Layer.provideMerge(proc),
    Layer.provideMerge(deps),
  )
  return Layer.mergeAll(
    TestLLMServer.layer,
    Goal.defaultLayer,
    SessionPrompt.layer.pipe(
      Layer.provide(teamRunLayer),
      Layer.provide(input?.workflow ? WorkflowPolicy.layer : Layer.empty),
      Layer.provide(SessionRevert.defaultLayer),
      Layer.provide(Image.defaultLayer),
      Layer.provide(Reference.defaultLayer),
      Layer.provide(summary),
      Layer.provideMerge(run),
      Layer.provideMerge(compact),
      Layer.provideMerge(proc),
      Layer.provideMerge(registry),
      Layer.provideMerge(trunc),
      Layer.provide(Instruction.defaultLayer),
      Layer.provide(SystemPrompt.defaultLayer),
      Layer.provide(RuntimeFlags.layer({ experimentalEventSystem: true })),
      Layer.provideMerge(deps),
    ),
  ).pipe(Layer.provide(summary))
}

const it = testEffect(makeHttp() as any)
const race = testEffect(makeHttp({ processor: "blocking" }) as any)
const workflow = testEffect(makeHttp({ workflow: true }) as any)
const unix = process.platform !== "win32" ? it.instance : it.instance.skip
const marketplace = testEffect(makeHttp({ pluginRuntime: true }) as any)

// Config that registers a custom "test" provider with a "test-model" model
// so provider model lookup succeeds inside the loop.
const cfg = {
  provider: {
    test: {
      name: "Test",
      id: "test",
      env: [],
      npm: "@ai-sdk/openai-compatible",
      models: {
        "test-model": {
          id: "test-model",
          name: "Test Model",
          attachment: false,
          reasoning: false,
          temperature: false,
          tool_call: true,
          release_date: "2025-01-01",
          limit: { context: 100000, output: 10000 },
          cost: { input: 0, output: 0 },
          options: {},
        },
      },
      options: {
        apiKey: "test-key",
        baseURL: "http://localhost:1/v1",
      },
    },
  },
}

function providerCfg(url: string) {
  return {
    ...cfg,
    provider: {
      ...cfg.provider,
      test: {
        ...cfg.provider.test,
        options: {
          ...cfg.provider.test.options,
          baseURL: url,
        },
      },
    },
  }
}

workflow.instance(
  "writes during clarification without extra authorization and resumes after the question in the same turn",
  () =>
    Effect.gen(function* () {
      const { directory } = yield* TestInstance
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const questions = yield* Question.Service
      const session = yield* sessions.create({
        title: "Prototype from clarification",
        permissionMode: "acceptEdits",
        permission: [{ permission: "edit", pattern: "protected.html", action: "deny" }],
      })
      const filePath = path.join(directory, "prototype.html")
      const protectedPath = path.join(directory, "protected.html")
      const content = "<main>Prototype</main>"
      yield* llm.tool("write", { filePath: protectedPath, content: "Do not write" })
      yield* llm.tool("write", { filePath, content })
      yield* llm.tool("question", {
        questions: [
          {
            question: "你希望如何让我产出遥控器原型文件？",
            header: "下一步",
            options: [
              { label: "开始实现", description: "写入原型" },
              { label: "继续讨论", description: "暂不写入" },
            ],
          },
        ],
      })
      yield* llm.text("Prototype saved.")
      const run = yield* prompt
        .prompt({
          sessionID: session.id,
          model: ref,
          parts: [{ type: "text", text: "做一个原型" }],
        })
        .pipe(Effect.forkScoped)
      const question = yield* pollWithTimeout(
        questions.list().pipe(Effect.map((items) => items.find((item) => item.sessionID === session.id))),
        "waiting for clarification card",
        "15 seconds",
      )
      expect(yield* Effect.promise(() => Bun.file(filePath).text())).toBe(content)
      expect(yield* Effect.promise(() => Bun.file(protectedPath).exists())).toBe(false)
      yield* questions.reply({ requestID: question.id, answers: [["开始实现"]] })
      yield* awaitWithTimeout(Fiber.join(run), "prompt did not finish after approval", "20 seconds")
      expect(yield* Effect.promise(() => Bun.file(filePath).text())).toBe(content)
      const messages = yield* sessions.messages({ sessionID: session.id })
      expect(messages.filter((msg) => msg.info.role === "user")).toHaveLength(1)
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "explicit read-only scope blocks writes even with bypass and survives bare continuations until implementation",
  () =>
    Effect.gen(function* () {
      const { directory } = yield* TestInstance
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Task scope", permissionMode: "bypassPermissions" })
      const filePath = path.join(directory, "prototype.html")
      yield* llm.tool("write", { filePath, content: "Not allowed" })
      yield* llm.tool("bash", { command: "echo unsafe > shell-marker.txt", description: "Write marker" })
      yield* llm.tool("task", {
        prompt: "Write prototype.html",
        subagent_type: "general",
        description: "Write prototype",
      })
      yield* llm.text("Inspection done.")
      yield* prompt.prompt({
        sessionID: session.id,
        model: ref,
        parts: [{ type: "text", text: "先分析，不要修改文件" }],
      })
      const messages = yield* sessions.messages({ sessionID: session.id })
      const denied = messages.flatMap((msg) =>
        msg.parts.flatMap((part) =>
          part.type === "tool" && part.state.status === "error" && part.state.error.includes("explicitly read-only")
            ? [part.tool]
            : [],
        ),
      )
      expect(denied).toEqual(["write", "bash", "task"])
      const request = (yield* llm.hits)[0]!.body
      expect(hasTool(request, "task")).toBe(false)
      expect(hasTool(request, "tool_search")).toBe(false)
      expect(hasTool(request, "read")).toBe(true)
      expect(JSON.stringify(request)).not.toContain("Marketplace capability")
      expect(yield* Effect.promise(() => Bun.file(filePath).exists())).toBe(false)
      expect(yield* Effect.promise(() => Bun.file(path.join(directory, "shell-marker.txt")).exists())).toBe(false)
      expect(yield* sessions.children(session.id)).toHaveLength(0)
      for (const text of ["继续", "再把右侧面板的布局也分析一下", "全部做完再告诉我", "请继续吧！"]) {
        yield* llm.tool("write", { filePath, content: "Still not allowed" })
        yield* llm.text("Continued inspection.")
        const reply = yield* prompt.prompt({
          sessionID: session.id,
          model: ref,
          parts: [{ type: "text", text }],
        })
        const turn = reply.info.role === "assistant" ? reply.info.parentID : reply.info.id
        const history = yield* sessions.messages({ sessionID: session.id })
        const attempts = history.flatMap((msg) =>
          msg.info.role === "assistant" && msg.info.parentID === turn ? msg.parts : [],
        )
        expect(attempts).toContainEqual(
          expect.objectContaining({
            tool: "write",
            state: expect.objectContaining({ status: "error", error: expect.stringContaining("explicitly read-only") }),
          }),
        )
        expect(yield* Effect.promise(() => Bun.file(filePath).exists())).toBe(false)
      }
      yield* llm.tool("write", { filePath, content: "Allowed" })
      yield* llm.text("Prototype saved.")
      yield* prompt.prompt({
        sessionID: session.id,
        model: ref,
        parts: [{ type: "text", text: "现在开始实现原型" }],
      })
      expect(yield* Effect.promise(() => Bun.file(filePath).text())).toBe("Allowed")
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "plan mode can write its plan but not source files during clarification",
  () =>
    Effect.gen(function* () {
      const { directory } = yield* TestInstance
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        permissionMode: "plan",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const source = path.join(directory, "prototype.html")
      const plan = planFile({ slug: session.slug, created: session.time.created }, { directory, worktree: directory })
      yield* llm.tool("write", { filePath: source, content: "Not allowed" })
      yield* llm.tool("write", { filePath: plan, content: "# Prototype plan" })
      yield* llm.text("The plan is ready.")
      yield* prompt.prompt({ sessionID: session.id, model: ref, parts: [{ type: "text", text: "做一个原型" }] })
      expect(yield* Effect.promise(() => Bun.file(source).exists())).toBe(false)
      expect(yield* Effect.promise(() => Bun.file(plan).text())).toBe("# Prototype plan")
      expect(yield* sessions.permissionModeOf(session.id)).toBe("plan")
    }),
  { git: true },
  60_000,
)

const compactConversation = Effect.fn("test.compactConversation")(function* (original: MessageV2.User, at = Date.now()) {
  const sessions = yield* Session.Service
  const { directory } = yield* TestInstance
  const compacted = yield* sessions.updateMessage({ ...original, id: MessageID.ascending(), time: { created: at } })
  yield* sessions.updatePart({
    id: PartID.ascending(),
    messageID: compacted.id,
    sessionID: original.sessionID,
    type: "compaction",
    auto: true,
  })
  const summary = yield* sessions.updateMessage({
    id: MessageID.ascending(),
    sessionID: original.sessionID,
    role: "assistant",
    parentID: compacted.id,
    ...ref,
    mode: "build",
    agent: "build",
    path: { cwd: directory, root: directory },
    time: { created: at, completed: at },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    summary: true,
    finish: "stop",
  })
  yield* sessions.updatePart({
    id: PartID.ascending(),
    messageID: summary.id,
    sessionID: original.sessionID,
    type: "text",
    text: "Resume the task.",
  })
  const continuation = yield* sessions.updateMessage({ ...original, id: MessageID.ascending(), time: { created: at } })
  yield* sessions.updatePart({
    id: PartID.ascending(),
    messageID: continuation.id,
    sessionID: original.sessionID,
    type: "text",
    text: "Continue the task",
    synthetic: true,
    metadata: { compaction_continue: true },
  })
  const visible = yield* MessageV2.filterCompactedEffect(original.sessionID)
  expect(visible.some((message) => message.info.id === original.id)).toBe(false)
  return continuation
})

for (const reference of [false, true]) workflow.instance(
  reference ? "numbered continuation retains the earlier failed suite" : "resubmitting unfinished requirements cannot hide a prior edit and failing suite",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const todo = yield* Todo.Service
      const session = yield* sessions.create({ title: "Repeated repair", permissionMode: "bypassPermissions" })
      const text = "1. 修复订单导出\n2. 运行 bun test"
      const original = yield* user(session.id, text)
      const instance = yield* TestInstance
      const at = Date.now()
      const assistant = yield* sessions.updateMessage({
        id: MessageID.ascending(), role: "assistant", sessionID: session.id, parentID: original.id,
        ...ref, agent: "build", mode: "build", cost: 0, finish: "tool-calls",
        path: { cwd: instance.directory, root: instance.directory },
        time: { created: at, completed: at },
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      for (const call of [
        { tool: "write", input: { filePath: "export.ts" }, output: "written" },
        { tool: "bash", input: { command: "bun test" }, output: "(fail) export\n0 pass\n1 fail" },
      ]) {
        yield* sessions.updatePart({
          id: PartID.ascending(), messageID: assistant.id, sessionID: session.id, type: "tool",
          tool: call.tool, callID: PartID.ascending(),
          state: { status: "completed", input: call.input, title: call.tool, output: call.output,
            metadata: { exit: call.tool === "bash" ? 1 : 0 }, time: { start: at, end: at } },
        })
      }
      yield* todo.add({ sessionID: session.id, turnID: original.id, content: "Verify export" })
      if (reference) {
        yield* user(session.id, "现在进度如何？")
        yield* server.llm.text("Tests still failing.")
        yield* prompt.loop({ sessionID: session.id })
        const snapshot = JSON.stringify((yield* server.llm.hits)[0].body)
        expect(snapshot).toContain("unresolvedTests")
        expect(snapshot).toContain("Verify export")
        expect(yield* sessions.children(session.id)).toHaveLength(0)
      }
      yield* user(session.id, reference ? "按照这2点继续改进" : text)
      yield* server.llm.tool("todoedit", { action: "complete", position: 0 })
      for (let i = 0; i < 3; i++) yield* server.llm.text("Done.")
      const reply = yield* prompt.loop({ sessionID: session.id })
      const hits = yield* server.llm.hits
      expect(JSON.stringify(hits[reference ? 3 : 2].body)).toContain("<test-review>")
      expect(reply.info).toMatchObject({ finish: "error" })
      expect(reply.parts.find((part) => part.type === "text")?.metadata?.blockedDraft).toBe(true)
      expect(JSON.stringify(reply.info)).toContain("1 项失败")
    }),
  { git: true },
  60_000,
)

for (const reference of [false, true]) workflow.instance(
  reference ? "numbered continuation keeps pending work and its original revision" : "repeating a full checklist carries unfinished work into a new verification revision",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const todo = yield* Todo.Service
      const session = yield* sessions.create({ title: "Repeated checklist", permissionMode: "bypassPermissions" })
      const text = "1. 检查文档。\n2. 检查示例。按照这2点继续对novaway进行改进"
      const previous = yield* user(session.id, text)
      const first = requestCriteria(previous.id, text)
      yield* todo.update({ sessionID: session.id, turnID: previous.id, todos: [
        { content: first[0].id + " inspect docs", status: "completed", priority: "medium" },
        { content: first[1].id + " inspect examples", status: "in_progress", priority: "high" },
      ] })
      const current = yield* user(session.id, reference ? "按照这2点继续对NovaWay进行改进，优先处理第二项" : text.replace("\n", ""))
      yield* server.llm.tool("todoedit", { action: "complete", position: 1 })
      yield* server.llm.text("Checked both documents.")
      yield* prompt.loop({ sessionID: session.id })
      const next = reference ? first : requestCriteria(current.id, text)
      const resumed = JSON.stringify((yield* server.llm.hits)[0].body)
      expect(resumed).toContain(next[0].id + " inspect docs")
      expect(resumed).toContain(next[1].id + " inspect examples")
      if (reference) expect(resumed).toContain("用户指定优先验收项 " + first[1].id)
      if (!reference) expect(resumed).not.toContain(first[1].id)
      expect(yield* server.llm.calls).toBe(2)
      expect(yield* todo.get(session.id, current.id)).toEqual([])
      expect((yield* todo.get(session.id, previous.id))[1].status).toBe("in_progress")
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "cleared checklist survives compaction as reported progress only within its revision",
  () => Effect.gen(function* () {
    const server = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const todo = yield* Todo.Service
    const session = yield* sessions.create({ title: "Cleared checklist", permissionMode: "bypassPermissions" })
    const original = yield* user(session.id, "1. 检查文档。2. 检查示例。按这2点继续对NovaWay进行改进")
    yield* server.llm.tool("todowrite", { todos: ["docs", "examples"].map((content) => ({
      content, status: "completed", priority: "medium",
    })) })
    yield* server.llm.text("Reviewed.")
    yield* prompt.loop({ sessionID: session.id })
    expect(yield* todo.get(session.id, original.id)).toEqual([])
    expect(JSON.stringify((yield* server.llm.hits).at(-1)?.body)).toContain("本版清单已有 2 项标记完成")
    yield* compactConversation(original)
    const ask = Effect.fnUntraced(function* (text: string) {
      yield* user(session.id, text)
      yield* server.llm.text("Reported.")
      yield* prompt.loop({ sessionID: session.id })
      return JSON.stringify((yield* server.llm.hits).at(-1)?.body)
    })
    const snapshot = yield* ask("进度如何？")
    expect(snapshot).toContain("checklistCleared")
    expect(snapshot.replaceAll("\\", "")).toContain('"completed":2')
    const resumed = yield* ask("按照这2点继续对NovaWay进行改进")
    expect(resumed).toContain("本版清单已有 2 项标记完成")
    expect(resumed).not.toContain("多步骤任务先确认依赖关系")
    yield* ask("第二项改为检查教程")
    const amended = (yield* ask("进度如何？")).replaceAll("\\", "")
    expect(amended).not.toContain("checklistCleared")
    expect(amended).toContain('"remaining":null')
    const latest = yield* user(session.id, "继续")
    yield* todo.update({ sessionID: session.id, turnID: latest.id, todos: [
      { content: "old example", priority: "low", status: "cancelled" },
      { content: "tutorial", priority: "high", status: "pending" },
    ] })
    const pending = (yield* ask("做完了吗？")).replaceAll("\\", "")
    expect(pending).toContain('"cancelled":1')
    expect(pending).toContain('"completed":0')
    expect(pending).toContain('"remaining":1')
  }),
  { git: true },
  60_000,
)

workflow.instance(
  "progress inquiry reports the saved list without changing it and continuation resumes work",
  () => Effect.gen(function* () {
    const server = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const todo = yield* Todo.Service
    const instance = yield* TestInstance
    const filePath = path.join(instance.directory, "unauthorized.txt")
    const session = yield* sessions.create({ title: "Progress", permissionMode: "bypassPermissions" })
    const text = "1. 检查文档。2. 检查示例。按这2点继续对NovaWay进行改进"
    const original = yield* user(session.id, text)
    const criteria = requestCriteria(original.id, text)
    const tasks = [
      { content: criteria[0].id + " docs", priority: "medium", status: "completed" },
      { content: criteria[1].id + " examples", priority: "high", status: "in_progress" },
    ]
    yield* todo.update({ sessionID: session.id, turnID: original.id, todos: tasks })
    const status = yield* user(session.id, "现在进度怎么样？")
    yield* server.llm.tool("todoedit", { action: "complete", position: 1 })
    yield* server.llm.tool("write", { filePath, content: "no" })
    yield* server.llm.text("One open item.")
    yield* prompt.loop({ sessionID: session.id })
    const body = JSON.stringify((yield* server.llm.hits)[0].body)
    expect(body).toContain("当前任务进度快照")
    expect(body).toContain(tasks[1].content)
    expect(yield* todo.get(session.id, status.id)).toEqual(tasks)
    expect(yield* Effect.promise(() => Bun.file(filePath).exists())).toBe(false)
    const next = yield* user(session.id, "继续")
    yield* server.llm.tool("todoedit", { action: "complete", position: 1 })
    yield* server.llm.text("Checked.")
    yield* prompt.loop({ sessionID: session.id })
    expect(JSON.stringify((yield* server.llm.hits)[3].body)).toContain(tasks[1].content)
    expect(yield* todo.get(session.id, next.id)).toEqual([])
    expect(yield* todo.get(session.id, original.id)).toEqual(tasks)
    yield* user(session.id, "按这2点继续对NovaWay进行改进，但先不要修改代码")
    yield* server.llm.tool("write", { filePath, content: "blocked" })
    yield* server.llm.text("Inspection done.")
    yield* prompt.loop({ sessionID: session.id })
    expect(yield* Effect.promise(() => Bun.file(filePath).exists())).toBe(false)
  }),
  { git: true },
  60_000,
)

workflow.instance(
  "a numbered reference to a different project cannot resume the old todo list",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const todo = yield* Todo.Service
      const session = yield* sessions.create({ title: "Different project", permissionMode: "bypassPermissions" })
      const original = yield* user(session.id, "1. 检查文档。2. 检查示例。按照这2点继续对NovaWay进行改进")
      yield* todo.add({ sessionID: session.id, turnID: original.id, content: "old project pending step" })
      const current = yield* user(session.id, "按照这2点继续对OtherApp进行改进")
      yield* server.llm.text("请确认 OtherApp 的清单。")
      yield* prompt.loop({ sessionID: session.id })
      const body = JSON.stringify((yield* server.llm.hits)[0].body)
      expect(body).toContain("先确认清单指向")
      expect(body).not.toContain("old project pending step")
      expect(yield* todo.get(session.id, current.id)).toEqual([])
      expect(yield* todo.get(session.id, original.id)).toHaveLength(1)
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "checklist review continues a premature finish and ignores cancelled items and unrelated goals",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Review checklist", permissionMode: "bypassPermissions" })
      const instance = yield* TestInstance
      const filePath = path.join(instance.directory, "note.txt")
      yield* Effect.promise(() => Bun.write(filePath, "checklist-evidence"))
      const todo = yield* Todo.Service
      // Another goal owns the first slot. The current model cannot create or mutate it.
      const unrelated = { content: "Unrelated", status: "pending", priority: "medium", goalId: "goal_other" }
      yield* todo.update({ sessionID: session.id, turnID: "other", todos: [unrelated] })
      yield* server.llm.tool("todowrite", { todos: [
        { content: "Out of scope", status: "cancelled", priority: "medium" },
        { content: "Inspect the note", status: "pending", priority: "high" },
      ] })
      yield* server.llm.text("Done.")
      yield* server.llm.tool("read", { filePath })
      yield* server.llm.tool("todoedit", { action: "complete", position: 2 })
      yield* server.llm.text("Checked the note.")
      yield* user(session.id, "Inspect the note")
      yield* prompt.loop({ sessionID: session.id })
      const hits = yield* server.llm.hits
      expect(hits).toHaveLength(5)
      expect(JSON.stringify(hits[3].body)).toContain("checklist-evidence")
      const messages = yield* sessions.messages({ sessionID: session.id })
      const reviews = messages.flatMap((message) => message.parts.flatMap((part) =>
        part.type === "text" && part.synthetic && part.text.startsWith("<checklist-review>") ? [part.text] : [],
      ))
      expect(reviews).toHaveLength(1)
      expect(reviews[0]).toContain('"position":2')
      expect(yield* todo.getByGoal({ sessionID: session.id, goalId: unrelated.goalId })).toEqual([unrelated])
      expect(reviews[0]).toContain("Inspect the note")
      expect(reviews[0]).not.toContain("Unrelated")
      expect(reviews[0]).not.toContain("Out of scope")
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "checklist review continues beyond two reminders while verified items advance",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Check several notes", permissionMode: "bypassPermissions" })
      const todos = ["one", "two", "three", "four"].map((content) => ({ content, status: "pending", priority: "high" }))
      yield* server.llm.tool("todowrite", { todos })
      for (const position of todos.keys()) {
        yield* server.llm.text("Stage finished.")
        yield* server.llm.tool("todoedit", { action: "complete", position })
      }
      yield* server.llm.text("All notes checked.")
      yield* user(session.id, "Review all four notes.")
      const result = yield* prompt.loop({ sessionID: session.id })
      expect(result.info).toMatchObject({ finish: "stop" })
      const history = yield* sessions.messages({ sessionID: session.id })
      const reviews = history.flatMap((message) => message.parts.flatMap((part) =>
        part.type === "text" && part.synthetic && part.metadata?.checklistTurn ? [part.metadata.remaining] : []))
      expect(reviews).toEqual([4, 3, 2, 1])
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "checklist progress survives discovering a new dependency after each completed step",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Growing checklist", permissionMode: "bypassPermissions" })
      const notes = ["index", "first link", "next link", "final link"]
      for (const index of notes.keys()) {
        const todos = notes.slice(0, index + 1).map((content, position) => ({
          content, status: position === index ? "pending" : "completed", priority: "high",
        }))
        yield* server.llm.tool("todowrite", { todos: todos.reverse() })
        yield* server.llm.text("Stage finished.")
      }
      yield* server.llm.tool("todoedit", { action: "complete", position: 0 })
      yield* server.llm.text("All links checked.")
      yield* user(session.id, "Review the notes linked by the index.")
      const result = yield* prompt.loop({ sessionID: session.id })
      expect(result.info).toMatchObject({ finish: "stop" })
      const history = yield* sessions.messages({ sessionID: session.id })
      const reviews = history.flatMap((message) => message.parts.flatMap((part) =>
        part.type === "text" && part.synthetic && part.metadata?.checklistTurn ? [part.metadata.remaining] : []))
      expect(reviews).toEqual([1, 1, 1, 1])
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "a delayed model edit cannot remove a replacement at the same position",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const todo = yield* Todo.Service
      const session = yield* sessions.create({ title: "Delayed checklist", permissionMode: "bypassPermissions" })
      const request = yield* user(session.id, "Review the document and its examples.")
      const scope = { sessionID: session.id, turnID: request.id }
      yield* todo.add({ ...scope, content: "Review old examples" })
      const gate = defer<void>()
      yield* server.llm.push(reply().wait(gate.promise).tool("todoedit", { action: "remove", position: 0 }).toolCalls())
      yield* server.llm.tool("todoedit", { action: "complete", position: 0 })
      yield* server.llm.text("Reviewed the revised examples.")
      const running = yield* prompt.loop({ sessionID: session.id }).pipe(Effect.forkChild)
      yield* awaitWithTimeout(server.llm.wait(1), "model request did not start", "15 seconds")
      const replacement = { content: "Review revised examples", status: "pending", priority: "high" }
      yield* todo.update({ ...scope, todos: [replacement] })
      gate.resolve(undefined)
      yield* Fiber.join(running)
      const hits = yield* server.llm.hits
      expect(JSON.stringify(hits[0].body)).toContain("Review old examples")
      expect(JSON.stringify(hits[1].body)).toContain("No changes applied")
      expect(JSON.stringify(hits[1].body)).toContain(replacement.content)
      expect(JSON.stringify(hits[2].body)).toContain("1/1 completed")
      expect(yield* todo.get(session.id, request.id)).toEqual([])
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "checklist exhaustion blocks delivery and a bare continuation resumes the unfinished item",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const todo = yield* Todo.Service
      const session = yield* sessions.create({ title: "Resume checklist", permissionMode: "bypassPermissions" })
      const original = yield* user(session.id, "Review this file")
      yield* server.llm.tool("todoedit", { action: "add", content: "Check formatting" })
      for (let i = 0; i < 3; i++) yield* server.llm.text("Done.")
      const result = yield* prompt.loop({ sessionID: session.id })
      expect(result.info).toMatchObject({ finish: "error" })
      expect(result.parts.find((part) => part.type === "text")?.text).toContain("任务尚未完成")
      expect(yield* server.llm.calls).toBe(4)
      const state = Database.use((db) => db.select().from(SessionWorkflowPolicyTable)
        .where(eq(SessionWorkflowPolicyTable.session_id, session.id)).get())
      expect(state?.delivery_status).toBe("blocked")
      const next = yield* user(session.id, "继续")
      yield* server.llm.text("Resuming.")
      yield* server.llm.tool("todoedit", { position: 0, action: "complete" })
      yield* server.llm.text("Checked.")
      yield* prompt.loop({ sessionID: session.id })
      expect(yield* server.llm.calls).toBe(7)
      const resumed = JSON.stringify((yield* server.llm.hits)[4].body)
      expect(resumed).toContain("以下是保存的待办数据")
      expect(resumed).toContain("Check formatting")
      expect(yield* todo.get(session.id, next.id)).toEqual([])
      expect((yield* todo.get(session.id, original.id))[0]?.status).toBe("pending")
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "a checklist-only request can leave planned work pending without triggering execution",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const todo = yield* Todo.Service
      const session = yield* sessions.create({ title: "Checklist only", permissionMode: "bypassPermissions" })
      const task = yield* user(session.id, "只列出待办清单，先不要执行")
      yield* server.llm.tool("todoedit", { action: "add", content: "Update configuration" })
      yield* server.llm.text("清单已列出。")
      yield* prompt.loop({ sessionID: session.id })
      expect(yield* server.llm.calls).toBe(2)
      expect(yield* todo.get(session.id, task.id)).toMatchObject([{ status: "pending" }])
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "a refinement keeps outstanding work while a separate task starts clean",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const todo = yield* Todo.Service
      const session = yield* sessions.create({ title: "Checklist scope", permissionMode: "bypassPermissions" })
      const initial = yield* user(session.id, "Check the layout")
      yield* todo.add({ sessionID: session.id, turnID: initial.id, content: "Inspect sidebar" })
      const revised = yield* user(session.id, "另外还要检查主面板")
      yield* server.llm.text("Checked main panel.")
      yield* server.llm.tool("todoedit", { action: "complete", position: 0 })
      yield* server.llm.text("Checked sidebar too.")
      yield* prompt.loop({ sessionID: session.id })
      expect(yield* server.llm.calls).toBe(3)
      expect(JSON.stringify((yield* server.llm.hits)[1].body)).toContain("Inspect sidebar")
      yield* todo.add({ sessionID: session.id, turnID: revised.id, content: "Previous work" })
      const other = yield* user(session.id, "New task: explain the settings screen")
      yield* server.llm.text("Settings explained.")
      yield* prompt.loop({ sessionID: session.id })
      expect(yield* todo.get(session.id, other.id)).toEqual([])
      expect(yield* server.llm.calls).toBe(4)
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "repeated file errors redirect the next step and allow corrected arguments",
  () =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Recover failed reads", permissionMode: "bypassPermissions" })
      const filePath = path.join(instance.directory, "correct.txt")
      yield* Effect.promise(() => Bun.write(filePath, "recovered-content"))
      const missing = { filePath: path.join(instance.directory, "missing.txt") }
      yield* server.llm.tool("read", missing)
      yield* server.llm.tool("read", missing)
      yield* server.llm.tool("read", missing)
      yield* server.llm.tool("read", { filePath })
      yield* server.llm.text("Recovered.")
      yield* user(session.id, "Read the project note")
      yield* prompt.loop({ sessionID: session.id })
      const hits = yield* server.llm.hits
      expect(hits).toHaveLength(5)
      expect(JSON.stringify(hits[1].body)).not.toContain("failed twice with identical results")
      expect(JSON.stringify(hits[2].body)).toContain("failed twice with identical results")
      expect(JSON.stringify(hits[3].body)).toContain("[repeated-tool-failure]")
      expect(JSON.stringify(hits[4].body)).toContain("recovered-content")
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "consecutive invalid tool calls stop the turn",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Invalid tool calls", permissionMode: "bypassPermissions" })
      yield* server.llm.tool("does-not-exist", { value: "one" })
      yield* server.llm.tool("does-not-exist", { value: "two" })
      yield* server.llm.tool("does-not-exist", { value: "three" })
      yield* user(session.id, "Use the invalid tool three times")
      yield* prompt.loop({ sessionID: session.id })

      const hits = yield* server.llm.hits
      const calls = yield* server.llm.calls
      const invalid = (yield* sessions.messages({ sessionID: session.id })).flatMap((msg) =>
        msg.parts.filter((part): part is MessageV2.ToolPart => part.type === "tool" && part.tool === "invalid"),
      )

      expect(calls).toBe(3)
      expect(hits).toHaveLength(3)
      expect(invalid).toHaveLength(3)
      expect(invalid.map((part) => part.state.status)).toEqual(["completed", "completed", "completed"])

      // `invalid` is an internal repair target and must never be advertised as a
      // callable tool to the model.
      const advertised = ((hits[0]!.body as Record<string, unknown>).tools as Record<string, unknown>[]).map(
        (entry) => (entry.function as { name?: string } | undefined)?.name ?? (entry as { name?: string }).name,
      )
      expect(advertised).not.toContain("invalid")
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "fast mode trims tool catalog, heavy directives, and automatic verification",
  () =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Fast mode",
        permissionMode: "bypassPermissions",
        fastMode: true,
      })
      const target = path.join(instance.directory, "fast-mode.txt")
      yield* server.llm.tool("write", { filePath: target, content: "fast" })
      yield* server.llm.text("Done.")
      yield* user(session.id, "Write a small file")
      yield* prompt.loop({ sessionID: session.id })

      const hits = yield* server.llm.hits
      expect(hits).toHaveLength(2)
      const first = hits[0]!.body as Record<string, unknown>
      const second = hits[1]!.body as Record<string, unknown>
      const names = (Array.isArray(first.tools) ? first.tools : []).map(
        (entry: Record<string, any>) => entry.function?.name ?? entry.name,
      )
      expect(names).toContain("read")
      expect(names).toContain("write")
      expect(names).toContain("question")
      expect(names).toContain("plan_exit")
      expect(names).not.toContain("invalid")
      expect(names).not.toContain("browser_navigate")
      expect(names).not.toContain("task")
      expect(names).not.toContain("office_document_create")

      const system = JSON.stringify(first.messages)
      expect(system).not.toContain("<verification>")
      expect(system).not.toContain("<document-review>")
      expect(system).not.toContain("powersnexus_grill-me")
      expect(system).toContain("<novaway-fast-policy>")

      const children = yield* sessions.children(session.id)
      expect(children.some((child) => child.agent === "verification")).toBe(false)
      const secondText = JSON.stringify(second.messages)
      expect(secondText).not.toContain("spawn the verification subagent")
      expect(yield* Effect.promise(() => Bun.file(target).text())).toBe("fast")
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "fast mode is per-session and inherited by child sessions",
  () =>
    Effect.gen(function* () {
      const sessions = yield* Session.Service
      const fast = yield* sessions.create({ title: "Fast", fastMode: true })
      const standard = yield* sessions.create({ title: "Standard" })
      const child = yield* sessions.create({ parentID: fast.id, title: "Child" })

      expect(yield* sessions.fastModeOf(fast.id)).toBe(true)
      expect(yield* sessions.fastModeOf(standard.id)).toBe(false)
      expect(yield* sessions.fastModeOf(child.id)).toBe(true)

      // 子会话自身 fastMode 为空，但分叉必须沿用实际生效的父模式。
      const forked = yield* sessions.fork({ sessionID: child.id, title: "Fork" })
      expect(yield* sessions.fastModeOf(forked.id)).toBe(true)

      yield* sessions.setFastMode({ sessionID: fast.id, enabled: false })
      expect(yield* sessions.fastModeOf(fast.id)).toBe(false)
      expect(yield* sessions.fastModeOf(child.id)).toBe(false)
      expect(yield* sessions.fastModeOf(standard.id)).toBe(false)
    }),
  { git: true },
  30_000,
)

workflow.instance(
  "automatic compaction retains the repeated failure guard and permits corrected arguments",
  () =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Resume reads", permissionMode: "bypassPermissions" })
      const original = yield* user(session.id, "Read the project note after locating it")
      const missing = { filePath: path.join(instance.directory, "missing.txt") }
      for (const callID of ["one", "two"]) {
        const assistant = yield* sessions.updateMessage({
          id: MessageID.ascending(), role: "assistant", sessionID: session.id, parentID: original.id,
          ...ref, agent: "build", mode: "build", cost: 0, finish: "tool-calls",
          path: { cwd: instance.directory, root: instance.directory },
          time: { created: Date.now(), completed: Date.now() },
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        yield* sessions.updatePart({
          id: PartID.ascending(), messageID: assistant.id, sessionID: session.id, type: "tool", tool: "read", callID,
          state: { status: "error", input: missing, error: "Missing note", time: { start: Date.now(), end: Date.now() } },
        })
      }
      yield* compactConversation(original)
      const filePath = path.join(instance.directory, "correct.txt")
      yield* Effect.promise(() => Bun.write(filePath, "read-after-compaction"))
      yield* server.llm.tool("read", missing)
      yield* server.llm.tool("read", { filePath })
      yield* server.llm.text("Read the note.")
      yield* prompt.loop({ sessionID: session.id })
      const hits = yield* server.llm.hits
      expect(hits).toHaveLength(3)
      expect(JSON.stringify(hits[0].body)).toContain("failed twice with identical results")
      expect(JSON.stringify(hits[1].body)).toContain("[repeated-tool-failure]")
      expect(JSON.stringify(hits[2].body)).toContain("read-after-compaction")
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "restricted shell sends exact test choices without generic shell examples",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      for (const extra of [false, true]) {
        const session = yield* sessions.create({
          title: "Restricted shell",
          permission: [
            { permission: "bash", pattern: "*", action: "deny" },
            { permission: "bash", pattern: "bun test", action: "allow" },
            ...(extra ? [{ permission: "bash", pattern: "private-tool *", action: "allow" as const }] : []),
          ],
        })
        yield* user(session.id, "Check the project")
        yield* server.llm.text("Checked.")
        yield* prompt.loop({ sessionID: session.id })
        const tools = (yield* server.llm.hits).at(-1)?.body.tools
        if (!Array.isArray(tools)) throw new Error("Missing tool declarations")
        const shell = tools.find((item) => item.function?.name === "bash")?.function
        expect(shell).toBeDefined()
        expect(JSON.stringify(shell)).not.toContain("private-tool")
        if (extra) {
          expect(shell.parameters.properties.command.enum).toBeUndefined()
          continue
        }
        expect(shell.parameters.properties.command.enum).toEqual(["bun test"])
        expect(JSON.stringify(shell)).not.toContain("Get-ChildItem")
        expect(JSON.stringify(shell)).not.toContain("git status")
      }
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "a separate worker edit requires destination review before delivery",
  () =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Delivery", permissionMode: "bypassPermissions" })
      const history = yield* seed(session.id, { finish: "tool-calls" })
      const worker = yield* sessions.create({
        parentID: session.id, directory: path.join(instance.directory, "worker"), agent: "general", title: "Separate",
      })
      const start = Date.now()
      const writer = yield* seed(worker.id, { finish: "stop" })
      yield* sessions.updatePart({
        id: PartID.ascending(), messageID: writer.assistant.id, sessionID: worker.id,
        type: "tool", tool: "write", callID: PartID.ascending(),
        state: { status: "completed", input: { filePath: "welcome.txt" }, title: "Write", output: "written",
          metadata: {}, time: { start, end: Date.now() } },
      })
      yield* sessions.updatePart({
        id: PartID.ascending(), messageID: history.assistant.id, sessionID: session.id,
        type: "tool", tool: "task", callID: PartID.ascending(),
        state: { status: "completed", input: { subagent_type: "general" }, title: "Work", output: "done",
          metadata: { parentSessionId: session.id, sessionId: worker.id, separateDirectory: true },
          time: { start, end: Date.now() } },
      })
      for (const text of ["Done.", "Checking.", "Still checking."]) yield* server.llm.text(text)
      const reply = yield* prompt.loop({ sessionID: session.id })
      expect(reply.info).toMatchObject({ finish: "error" })
      expect(JSON.stringify((yield* server.llm.hits)[1].body)).toContain("子任务在其他目录修改了文件")
    }),
  { git: true },
  60_000,
)

for (const mode of ["local", "nested", "resumed"]) workflow.instance(
  mode === "resumed"
    ? "a resumed nested worker contributes only failures after redispatch across compaction"
    : mode === "nested"
    ? "a nested worker failure survives compaction and only a matching parent retest clears delivery"
    : "a masked test failure survives compaction and blocks premature delivery after bounded repair",
  () =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Repair after compaction", permissionMode: "bypassPermissions" })
      const nested = mode !== "local"
      const original = yield* user(session.id, "Update the welcome note and test it")
      const worker = nested
        ? yield* sessions.create({ parentID: session.id, agent: "general", title: "Delegate" })
        : session
      const writer = nested
        ? yield* sessions.create({ parentID: worker.id, agent: "general", title: "Implement" })
        : session
      if (mode === "resumed") {
        Database.use((db) => db.update(SessionTable).set({ time_created: original.time.created - 60000 })
          .where(eq(SessionTable.id, writer.id)).run())
        const previous = yield* seed(writer.id, { finish: "tool-calls" })
        const at = previous.assistant.time.created
        yield* sessions.updatePart({
          id: PartID.ascending(), messageID: previous.assistant.id, sessionID: writer.id,
          type: "tool", tool: "bash", callID: PartID.ascending(),
          state: { status: "completed", input: { command: "bun test old.test.ts" }, title: "previous task",
            output: "0 pass\n1 fail", metadata: { exit: 1 }, time: { start: at, end: at } },
        })
        const dispatch = yield* seed(worker.id, { finish: "tool-calls" })
        const start = dispatch.assistant.time.created
        yield* sessions.updateMessage({ ...previous.assistant, time: { created: start - 1, completed: start - 1 } })
        yield* sessions.updatePart({
          id: PartID.ascending(), messageID: dispatch.assistant.id, sessionID: worker.id,
          type: "tool", tool: "task", callID: PartID.ascending(),
          state: { status: "completed", input: { task_id: writer.id, subagent_type: "general" }, title: "Resume writer",
            output: "returned", metadata: { parentSessionId: worker.id, sessionId: writer.id }, time: { start, end: start } },
        })
      }
      const request = nested ? yield* user(writer.id, "Write and test the note") : original
      const at = Date.now()
      const assistant = yield* sessions.updateMessage({
        id: MessageID.ascending(), role: "assistant", sessionID: writer.id, parentID: request.id,
        ...ref, agent: "build", mode: "build", cost: 0, finish: "tool-calls",
        path: { cwd: instance.directory, root: instance.directory },
        time: { created: at, completed: at },
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      for (const call of [
        { tool: "write", input: { filePath: "welcome.txt" }, output: "written" },
        { tool: "bash", input: { command: "bun test" }, output: "(fail) refund [0.13ms]\n2 pass\n1 fail" },
        { tool: "bash", input: { command: "bun test unrelated.test.ts" }, output: "1 pass\n0 fail" },
      ]) {
        yield* sessions.updatePart({
          id: PartID.ascending(), messageID: assistant.id, sessionID: writer.id, type: "tool",
          tool: call.tool, callID: PartID.ascending(),
          state: {
            status: "completed", input: call.input, title: call.tool, output: call.output,
            metadata: { exit: 0 }, time: { start: at, end: at },
          },
        })
      }
      if (!nested) {
        yield* sessions.updatePart({
          id: PartID.ascending(), messageID: assistant.id, sessionID: writer.id, type: "tool",
          tool: "bash", callID: PartID.ascending(),
          state: {
            status: "completed", input: { command: "bun test" }, title: "Tests",
            output: "(skip) refund\n(pass) unrelated\n3 pass\n1 skip\n0 fail",
            metadata: { exit: 0 }, time: { start: at + 1, end: at + 2 },
          },
        })
      }
      if (nested) {
        // The worker passed a retest, then edited the same file again before compaction.
        for (const call of [
          { tool: "bash", input: { command: "bun test" }, output: "3 pass\n0 fail", time: at + 1 },
          { tool: "edit", input: { filePath: "welcome.txt" }, output: "updated", time: at + 2 },
        ]) {
          yield* sessions.updatePart({
            id: PartID.ascending(), messageID: assistant.id, sessionID: writer.id, type: "tool",
            tool: call.tool, callID: PartID.ascending(),
            state: {
              status: "completed", input: call.input, title: call.tool, output: call.output,
              metadata: { exit: 0 }, time: { start: call.time, end: call.time },
            },
          })
        }
      }
      yield* compactConversation(original)
      for (const text of ["Done.", "All passed.", "Finished."]) yield* server.llm.text(text)
      const reply = yield* prompt.loop({ sessionID: session.id })
      const hits = yield* server.llm.hits
      expect(hits).toHaveLength(3)
      expect(JSON.stringify(hits[1].body)).toContain("<test-review>")
      expect(JSON.stringify(hits[1].body)).toContain("bun test")
      if (nested) expect(JSON.stringify(hits[1].body)).toContain("edited after retest started")
      if (!nested) expect(JSON.stringify(hits[1].body)).toContain("previously failing test skipped")
      expect(reply.info).toMatchObject({ finish: "error", error: { name: "UnknownError" } })
      const state = Database.use((db) => db.select().from(SessionWorkflowPolicyTable)
        .where(eq(SessionWorkflowPolicyTable.session_id, session.id)).get())
      expect(state).toMatchObject({ delivery_status: "blocked", verification_status: "failed" })
      const resume = yield* user(session.id, "那就继续优化")
      yield* server.llm.text("Already done.")
      const stillBlocked = yield* prompt.loop({ sessionID: session.id })
      expect(stillBlocked.info).toMatchObject({ finish: "error" })
      expect(yield* server.llm.calls).toBe(4)
      const retest = yield* sessions.updateMessage({
        ...assistant, id: MessageID.ascending(), sessionID: session.id, parentID: resume.id,
        time: { created: Date.now(), completed: Date.now() },
      })
      yield* sessions.updatePart({
        id: PartID.ascending(), messageID: retest.id, sessionID: session.id, type: "tool",
        tool: "bash", callID: "retest",
        state: {
          status: "completed", input: { command: "bun test" }, title: "Tests", output: "3 pass\n0 fail",
          metadata: { exit: 0 }, time: { start: Date.now(), end: Date.now() },
        },
      })
      yield* server.llm.text("All three tests passed.")
      const recovered = yield* prompt.loop({ sessionID: session.id })
      expect(recovered.info).toMatchObject({ finish: "stop" })
      yield* user(session.id, "Explain the welcome note")
      yield* server.llm.text("It welcomes readers.")
      yield* prompt.loop({ sessionID: session.id })
      expect(yield* server.llm.calls).toBe(6)
    }),
  { git: true },
  60_000,
)

for (const separate of [false, true]) workflow.instance(
  separate ? "a repaired suite earns only one extra review while another suite still fails"
    : "a partial repair earns only one extra review across continuation",
  () =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Partial repair", permissionMode: "bypassPermissions" })
      const original = yield* user(session.id, "Fix the welcome note and test it")
      const record = Effect.fnUntraced(function* (output: string, exit = 1) {
        const at = Date.now()
        const assistant = yield* sessions.updateMessage({
          id: MessageID.ascending(), role: "assistant", sessionID: session.id, parentID: original.id,
          ...ref, agent: "build", mode: "build", cost: 0, finish: "tool-calls",
          path: { cwd: instance.directory, root: instance.directory },
          time: { created: at, completed: at + 2 },
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        for (const call of [
          { tool: "edit", input: { filePath: "welcome.txt" }, output: "edited", time: at + 1, exit: 0 },
          { tool: "bash", input: { command: "bun test" }, output, time: at + 2, exit },
          ...(separate ? [{ tool: "bash", input: { command: "bun test api" },
            output: "(fail) api\n0 pass\n1 fail", time: at + 2, exit: 1 }] : []),
        ]) {
          yield* sessions.updatePart({
            id: PartID.ascending(), messageID: assistant.id, sessionID: session.id, type: "tool",
            tool: call.tool, callID: PartID.ascending(), state: {
              status: "completed", input: call.input, title: call.tool, output: call.output,
              metadata: { exit: call.exit }, time: { start: call.time, end: call.time },
            },
          })
        }
      })
      yield* record("(fail) alpha\n(fail) beta\n(fail) gamma\n0 pass\n3 fail")
      for (const text of ["Done.", "Retry.", "Finished."]) yield* server.llm.text(text)
      expect((yield* prompt.loop({ sessionID: session.id })).info).toMatchObject({ finish: "error" })
      yield* compactConversation(original)
      yield* user(session.id, "继续，优先修复上次失败的测试")
      if (separate) yield* record("(pass) alpha\n(pass) beta\n(pass) gamma\n3 pass\n0 fail", 0)
      else yield* record("(pass) alpha\n(fail) beta\n(fail) gamma\n1 pass\n2 fail")
      for (const text of ["Fixed one.", "Still failing."]) yield* server.llm.text(text)
      expect((yield* prompt.loop({ sessionID: session.id })).info).toMatchObject({ finish: "error" })
      const hits = yield* server.llm.hits
      expect(hits).toHaveLength(5)
      expect(JSON.stringify(hits[4].body)).toContain("final repair round")
      yield* user(session.id, "继续")
      yield* record("(pass) alpha\n(pass) beta\n(fail) gamma\n2 pass\n1 fail")
      yield* server.llm.text("Fixed another.")
      expect((yield* prompt.loop({ sessionID: session.id })).info).toMatchObject({ finish: "error" })
      expect(yield* server.llm.calls).toBe(6)
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "the current verification brief preserves the user scope and lets the verifier run the authorized test",
  () => Effect.gen(function* () {
    const instance = yield* TestInstance
    const server = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({ title: "Bound review", permissionMode: "bypassPermissions" })
    const filePath = path.join(instance.directory, "sample.test.ts")
    const request = "添加示例测试。唯一允许的命令是 bun test。\n验收标准：\n- 创建 sample.test.ts\n- 执行 bun test"
    yield* user(session.id, request)
    yield* server.llm.tool("write", { filePath, content: 'import {test,expect} from "bun:test"\ntest("sample",()=>expect(1).toBe(1))' })
    yield* server.llm.text("Ready for review.")
    yield* server.llm.tool("task", { subagent_type: "verification", description: "Check sample", prompt: "VERIFY_CURRENT" })
    yield* server.llm.tool("bash", { command: "bun test", description: "Check sample" })
    yield* server.llm.text("Missing boundary evidence.\nVERDICT: PARTIAL")
    for (let i = 0; i < 3; i++) yield* server.llm.text("The review is incomplete.")
    yield* prompt.loop({ sessionID: session.id })
    const child = (yield* sessions.children(session.id)).find((item) => item.agent === "verification")
    if (!child) throw new Error("No verification worker")
    const parts = (yield* sessions.messages({ sessionID: child.id })).flatMap((message) => message.parts)
    expect(parts.some((part) => part.type === "text" && part.text.includes(request))).toBe(true)
    expect(parts.some((part) => part.type === "tool" && part.tool === "bash" &&
      part.state.status === "completed" && part.state.metadata.exit === 0 && part.state.output.includes("1 pass"))).toBe(true)
  }),
  { git: true },
  60_000,
)

workflow.instance(
  "an edit mismatch refreshes only the affected cached read and deduplication resumes",
  () => Effect.gen(function* () {
    const instance = yield* TestInstance
    const server = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({ title: "Recover edit", permissionMode: "bypassPermissions" })
    const filePath = path.join(instance.directory, "current.txt")
    const other = path.join(instance.directory, "other.txt")
    for (const file of [filePath, other]) {
      yield* Effect.promise(() => Bun.write(file, "actual source"))
      yield* server.llm.tool("read", { filePath: file })
    }
    yield* server.llm.tool("edit", { filePath, oldString: "missing", newString: "updated" })
    for (const file of [other, filePath, filePath]) yield* server.llm.tool("read", { filePath: file })
    yield* server.llm.text("The old text was missing, so no changes were made.")
    yield* user(session.id, "Update the note if the specified text is present.")
    yield* prompt.loop({ sessionID: session.id })
    const parts = (yield* sessions.messages({ sessionID: session.id })).flatMap((message) => message.parts)
    expect(parts.some((part) => part.type === "tool" && part.tool === "edit" &&
      part.state.status === "error" && part.state.error.includes("oldString"))).toBe(true)
    const reads = parts.flatMap((part) => part.type === "tool" && part.tool === "read" && part.state.status === "completed"
      ? [part.state.output.includes("actual source")] : [])
    expect(reads).toEqual([true, true, false, true, false])
  }),
  { git: true },
  60_000,
)

workflow.instance(
  "repeated tool refusals stop a stuck model without marking delivery complete",
  () =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Stuck reads", permissionMode: "bypassPermissions" })
      const filePath = path.join(instance.directory, "missing.txt")
      for (let i = 0; i < 4; i++) {
        yield* server.llm.tool("read", { filePath })
      }
      yield* server.llm.tool("read", { filePath })
      yield* server.llm.text("Recovered after the file became available.")
      yield* user(session.id, "Look up the project note")
      const reply = yield* prompt.loop({ sessionID: session.id })
      expect(reply.info).toMatchObject({ role: "assistant", finish: "error", error: { name: "UnknownError" } })
      expect(yield* server.llm.calls).toBe(4)
      const parts = (yield* sessions.messages({ sessionID: session.id })).flatMap((message) => message.parts)
      expect(parts.filter((part) => part.type === "tool" && part.state.status === "error" &&
        part.state.error.includes("[repeated-tool-failure]"))).toHaveLength(2)
      const state = Database.use((db) => db.select().from(SessionWorkflowPolicyTable)
        .where(eq(SessionWorkflowPolicyTable.session_id, session.id)).get())
      expect(state).toMatchObject({ phase: "blocked", delivery_status: "blocked", verification_status: "failed" })
      yield* Effect.promise(() => Bun.write(filePath, "now-available"))
      yield* user(session.id, "The file now exists. Read it again.")
      yield* prompt.loop({ sessionID: session.id })
      const hits = yield* server.llm.hits
      expect(hits).toHaveLength(6)
      expect(JSON.stringify(hits[5].body)).toContain("now-available")
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "verification with unconfirmed evidence does not launch another full run for unchanged edits",
  () =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Review", permissionMode: "bypassPermissions" })
      yield* user(session.id, "Update the welcome message")
      const child = yield* sessions.create({ parentID: session.id, agent: "verification", title: "Check greeting" })
      const review = yield* seed(child.id, { finish: "stop" })
      yield* sessions.updateMessage({
        ...review.assistant, agent: "verification",
        time: { ...review.assistant.time, completed: Date.now() + 60_000 },
      })
      yield* sessions.updatePart({
        id: PartID.ascending(), sessionID: child.id, messageID: review.assistant.id,
        type: "text", text: "VERDICT: PASS",
      })
      yield* server.llm.tool("write", { filePath: path.join(instance.directory, "welcome.txt"), content: "Hello" })
      yield* server.llm.text("Updated welcome.txt")
      const reply = yield* prompt.loop({ sessionID: session.id })
      expect(reply.info).toMatchObject({ finish: "error", error: { name: "UnknownError" } })
      expect((yield* server.llm.hits)).toHaveLength(2)
      expect(reply.parts.find((part) => part.type === "text")?.text).toContain("Updated welcome.txt")
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "an independent verifier past its time budget reports without more tools",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const parent = yield* sessions.create({ title: "Worker" })
      const child = yield* sessions.create({ parentID: parent.id, agent: "verification", title: "Review" })
      const request = yield* user(child.id, "Review the page")
      if (request.role !== "user") throw new Error("expected user request")
      yield* sessions.updateMessage({ ...request, agent: "verification", time: { created: Date.now() - 181_000 } })
      yield* server.llm.text("VERDICT: PARTIAL")
      yield* prompt.loop({ sessionID: child.id })
      const hits = yield* server.llm.hits
      expect(hits).toHaveLength(1)
      expect(JSON.stringify(hits[0].body)).toContain("Verification budget reached")
      expect(JSON.stringify(hits[0].body.tools ?? [])).not.toContain("browser_snapshot")
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "verifier corrects invalid evidence twice in the same turn without rerunning tools",
  () =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const parent = yield* sessions.create({ title: "Worker" })
      const child = yield* sessions.create({ parentID: parent.id, agent: "verification", title: "Review" })
      const filePath = path.join(instance.directory, "review.txt")
      yield* Effect.promise(() => Bun.write(filePath, "alpha result\nbeta result\ntest(\"edge case\", check)"))
      const criteria = [{ id: "C1-0123456789ab", text: "Check alpha" }]
      const request = yield* user(child.id, "Acceptance list for this review.\n" + JSON.stringify(criteria))
      if (request.role !== "user") throw new Error("expected user request")
      yield* sessions.updateMessage({ ...request, agent: "verification" })
      yield* server.llm.tool("read", { filePath })
      for (let i = 0; i < 3; i++) yield* server.llm.text("VERDICT: PASS")
      const rejected = yield* prompt.loop({ sessionID: child.id })
      const report = rejected.parts.findLast((part) => part.type === "text")
      expect(report?.text).toEndWith("VERDICT: PARTIAL")
      expect(report?.text).not.toContain("VERDICT: PASS")
      const hits = yield* server.llm.hits
      expect(hits).toHaveLength(4)
      expect(JSON.stringify(hits[1].body)).toContain("本轮已有可引用的结果")
      expect(JSON.stringify(hits[1].body)).toContain("测试名称所在行")
      for (const hit of hits.slice(2)) {
        expect(JSON.stringify(hit.body)).toContain("验收报告无法核对")
        expect(JSON.stringify(hit.body)).toContain("Command run: REF-")
        expect(JSON.stringify(hit.body.tools ?? [])).not.toContain("run_verification")
        expect(JSON.stringify(hit.body.tools ?? [])).not.toContain("bash")
      }
      const history = yield* sessions.messages({ sessionID: child.id })
      expect(history.at(-1)?.parts.findLast((part) => part.type === "text")?.text).toContain("VERDICT: PASS")
      expect(history.filter((message) => message.info.role === "user")).toHaveLength(1)
      expect(history.flatMap((message) => message.parts).filter((part) => part.type === "tool")).toHaveLength(1)
      const status = () => Database.use((db) => db.select().from(SessionWorkflowPolicyTable)
        .where(eq(SessionWorkflowPolicyTable.session_id, child.id)).get())
      expect(status()).toMatchObject({ delivery_status: "blocked", verification_status: "unverified" })
      const next = yield* user(child.id, "Acceptance list for this review.\n" + JSON.stringify(criteria))
      if (next.role !== "user") throw new Error("expected verifier request")
      yield* sessions.updateMessage({ ...next, agent: "verification" })
      yield* server.llm.tool("read", { filePath })
      const command = "Command run: read " + JSON.stringify({ filePath })
      yield* server.llm.text([
        "### Check: alpha", "Criterion: C1-0123456789ab", command, "Output observed: alpha result", "Result: PASS",
        "### Adversarial probe: beta", command, "Output observed: beta result", "Result: PASS", "VERDICT: PASS",
      ].join("\n"))
      const accepted = yield* prompt.loop({ sessionID: child.id })
      expect(accepted.parts.findLast((part) => part.type === "text")?.text).toEndWith("VERDICT: PASS")
      expect(status()).toMatchObject({ delivery_status: "completed", verification_status: "passed" })
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "an unknown revision number cannot silently complete and a corrected reference unblocks delivery",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Correct reference", permissionMode: "bypassPermissions" })
      yield* user(session.id, "请完成以下功能：\n1. 导出\n2. 导入")
      yield* user(session.id, "第5项改为搜索")
      yield* server.llm.text("Done.")
      const blocked = yield* prompt.loop({ sessionID: session.id })
      expect(blocked.info).toMatchObject({ finish: "error" })
      expect(JSON.stringify(blocked.info)).toContain("无法确定第 5 项")
      const amended = yield* user(session.id, "第2项改为搜索")
      if (amended.role !== "user") throw new Error("expected user request")
      yield* sessions.updateMessage({ ...amended, tools: { todowrite: false, todoedit: false } })
      yield* server.llm.text("修订后的清单为导出和搜索。")
      const corrected = yield* prompt.loop({ sessionID: session.id })
      expect(corrected.info).toMatchObject({ role: "assistant", finish: "stop" })
      const request = JSON.stringify((yield* server.llm.hits).at(-1)?.body)
      expect(request).not.toContain("未能对应到当前验收清单")
      expect(request).not.toContain("用 todowrite 建立")
      expect(request).toContain('\\"text\\":\\"搜索\\"')
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "compaction restores the amended list without retired checks or stale CLI guidance",
  () => Effect.gen(function* () {
    const server = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const session = yield* sessions.create({ title: "Batch revision", permissionMode: "bypassPermissions" })
    yield* user(session.id, "验收标准：\n1. 请截图验收 390x844\n2. 实现 CLI 去重\n3. 运行 bun test\n4. 保留排序")
    const revised = yield* user(session.id, "取消第一点；第二条改为搜索；第3项改为运行 npm test")
    if (revised.role !== "user") throw new Error("expected user request")
    yield* compactConversation(revised)
    yield* user(session.id, "继续")
    yield* server.llm.text("当前计划是搜索、验证与保留排序。")
    yield* prompt.loop({ sessionID: session.id })
    const body = JSON.stringify((yield* server.llm.hits)[0].body).replaceAll('\\"', '"')
    for (const text of ["搜索", "运行 npm test", "保留排序"]) expect(body).toContain('"text":"' + text + '"')
    // The original user turns are replayed verbatim. Only the current checklist and guidance should change.
    for (const text of ['"text":"请截图验收 390x844"', '"text":"运行 bun test"', '"text":"实现 CLI 去重"', "子进程测试应随项目移动", "核对去重规则时"]) {
      expect(body.includes(text)).toBe(false)
    }
  }),
  { git: true },
  60_000,
)

workflow.instance(
  "a disabled verifier blocks delivery without spending model rounds asking for impossible dispatch",
  () =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Review unavailable", permissionMode: "bypassPermissions" })
      yield* user(session.id, "请完成以下改动：\n- 标题可见\n- 显示旧版横幅")
      yield* user(session.id, "请把第2项要求改为包含欢迎语")
      const request = yield* user(session.id, "继续")
      if (request.role !== "user") throw new Error("expected user request")
      yield* sessions.updateMessage({ ...request, tools: { task: false } })
      yield* server.llm.tool("write", { filePath: path.join(instance.directory, "welcome.txt"), content: "Welcome" })
      yield* server.llm.text("Done.")
      const reply = yield* prompt.loop({ sessionID: session.id })
      expect(reply.info).toMatchObject({ finish: "error", error: { name: "UnknownError" } })
      const hits = yield* server.llm.hits
      expect(hits).toHaveLength(2)
      expect(JSON.stringify(hits[0].body)).toContain("多步骤任务先确认依赖关系")
      expect(JSON.stringify(hits[0].body)).toContain("按验收项 ID 拆分")
      expect(JSON.stringify(hits[0].body)).toContain("标题可见")
      const plan = JSON.stringify(hits[0].body).replaceAll('\\"', '"')
      expect(plan).toContain('"text":"包含欢迎语"')
      expect(plan).not.toContain('"text":"显示旧版横幅"')
      const state = Database.use((db) => db.select().from(SessionWorkflowPolicyTable)
        .where(eq(SessionWorkflowPolicyTable.session_id, session.id)).get())
      expect(state).toMatchObject({ delivery_status: "blocked", verification_status: "unverified" })
    }),
  { git: true },
  60_000,
)

for (const scenario of [
  {
    name: "an explicit acceptance list requires review even after a single ordinary file edit",
    text: "Update the welcome message.\n验收标准：\n- 标题可见\n- 包含欢迎语",
    file: "welcome.txt",
  },
  {
    name: "a direct multi-part request reaches planning and review after a single edit",
    text: "帮我修改欢迎标题，同时保留原有副标题",
    file: "greeting.txt",
  },
  {
    name: "explicit screenshot review blocks a single page edit without an image",
    text: "更新欢迎页面，请截图验收 390x844、1280x900，无横向溢出",
    file: "welcome.html",
  },
]) workflow.instance(
  scenario.name,
  () =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Request criteria", permissionMode: "bypassPermissions" })
      const request = yield* user(session.id, scenario.text)
      const criteria = requestCriteria(request.id, scenario.text)
      yield* server.llm.tool("write", { filePath: path.join(instance.directory, scenario.file), content: "Welcome" })
      for (const answer of ["Done.", "Checking.", "No verifier available."]) yield* server.llm.text(answer)
      const reply = yield* prompt.loop({ sessionID: session.id })
      expect(reply.info).toMatchObject({ finish: "error", error: { name: "UnknownError" } })
      const stored = Array.from(MessageV2.stream(session.id)).find((message) => message.info.id === reply.info.id)
      expect(stored?.info).toMatchObject({ finish: "error", error: { name: "UnknownError" } })
      const hits = yield* server.llm.hits
      expect(hits).toHaveLength(4)
      if (scenario.file === "greeting.txt") {
        expect(criteria).toHaveLength(2)
        for (const item of criteria) expect(JSON.stringify(hits[0].body)).toContain(item.id)
      }
      for (const item of criteria) expect(JSON.stringify(hits[2].body)).toContain(item.id)
      if (scenario.file === "welcome.html") {
        expect(JSON.stringify(hits[2].body)).toContain("required CSS viewport: 390x844, 1280x900")
        expect(JSON.stringify(hits[2].body)).toContain("Confirm measured overflowX=0px")
      }
      const state = Database.use((db) => db.select().from(SessionWorkflowPolicyTable)
        .where(eq(SessionWorkflowPolicyTable.session_id, session.id)).get())
      expect(state).toMatchObject({ delivery_status: "blocked", verification_status: "unverified" })
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "a failed independent review blocks delivery of a single ordinary edit",
  () =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Small edit", permissionMode: "bypassPermissions" })
      yield* user(session.id, "Update the welcome message")
      yield* seedFailedReview(session.id, "PARTIAL")
      yield* server.llm.tool("write", { filePath: path.join(instance.directory, "welcome.txt"), content: "Hello" })
      for (const answer of ["Done.", "Checking.", "Still failing."]) yield* server.llm.text(answer)
      const reply = yield* prompt.loop({ sessionID: session.id })
      expect(reply.parts.find((part) => part.type === "text")?.text).toContain("验收前的草稿")
      expect(reply.info).toMatchObject({ finish: "error", error: { name: "UnknownError" } })
      const hits = yield* server.llm.hits
      expect(hits).toHaveLength(4)
      expect(JSON.stringify(hits[2].body)).toContain("verification subagent reported FAIL")
      expect(JSON.stringify(hits[2].body)).toContain("greeting missing: FAIL")
      const state = Database.use((db) => db.select().from(SessionWorkflowPolicyTable)
        .where(eq(SessionWorkflowPolicyTable.session_id, session.id)).get())
      expect(state).toMatchObject({ delivery_status: "blocked", verification_status: "failed" })
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "verification retry limits survive a new loop and reset only on a revised request",
  () =>
    Effect.gen(function* () {
      const instance = yield* TestInstance
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Verification retries", permissionMode: "bypassPermissions" })
      const original = yield* user(session.id, "Update the package manifest")
      yield* server.llm.tool("write", { filePath: path.join(instance.directory, "package.json"), content: "{}" })
      for (const text of ["Edited.", "Checking.", "Checks unavailable.", "Still unavailable.", "Retry.", "Checking.", "Blocked."]) {
        yield* server.llm.text(text)
      }
      const attempts = () => Array.from(MessageV2.stream(session.id)).flatMap((message) =>
        message.parts.flatMap((part) =>
          part.type === "text" && part.synthetic && part.text.startsWith("<verification-gate>")
            ? [part.metadata?.verificationRevision]
            : [],
        ),
      )
      yield* prompt.loop({ sessionID: session.id })
      expect(attempts()).toEqual([original.id, original.id])
      yield* compactConversation(original)
      const visible = yield* MessageV2.filterCompactedEffect(session.id)
      expect(visible.flatMap((message) => message.parts).some((part) => part.type === "text" && part.metadata?.verificationRevision)).toBe(false)
      yield* user(session.id, "继续")
      yield* prompt.loop({ sessionID: session.id })
      expect(attempts()).toEqual([original.id, original.id])
      expect(yield* server.llm.hits).toHaveLength(5)
      const revised = yield* user(session.id, "请重新验证")
      yield* prompt.loop({ sessionID: session.id })
      expect(attempts()).toEqual([revised.id, revised.id, original.id, original.id])
      expect(yield* server.llm.hits).toHaveLength(8)
    }),
  { git: true },
  60_000,
)

const learning = testEffect(makeHttp({ learning: true }) as any)
learning.instance(
  "resuming a compacted task restores prior assignments and personal defaults without copying worker output",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig((url) => ({
        ...providerCfg(url), memory: { enabled: true, review_enabled: false, embedding_mode: "off" },
        evolution: { enabled: false },
      }))
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const setup = yield* sessions.create({ title: "Preferences" })
      yield* user(setup.id, "以后都用中文回复")
      yield* server.llm.text("好的。")
      yield* prompt.loop({ sessionID: setup.id })
      const session = yield* sessions.create({ title: "Cross-module work" })
      const child = yield* sessions.create({ title: "Audit", parentID: session.id })
      const history = yield* seed(session.id, { finish: "tool-calls" })
      const at = Date.now() - 4 * 60 * 60 * 1000
      yield* sessions.updateMessage({ ...history.user, time: { created: at } })
      yield* sessions.updateMessage({ ...history.assistant, time: { created: at, completed: at } })
      yield* sessions.updatePart({
        id: PartID.ascending(), messageID: history.assistant.id, sessionID: session.id,
        type: "tool", tool: "task", callID: PartID.ascending(),
        state: {
          status: "completed", input: { subagent_type: "general" }, title: "audit-invoice-contract",
          output: "PRIVATE_WORKER_BODY",
          metadata: { parentSessionId: session.id, sessionId: child.id, background: true },
          time: { start: at, end: at },
        },
      })
      Database.use((db) => db.insert(BackgroundJobTable).values({
        id: child.id, type: "task", status: "cancelled", started_at: at, completed_at: at + 1,
        metadata: { parentSessionId: session.id, sessionId: child.id }, error: "PRIVATE_WORKER_ERROR",
      }).run())
      for (let i = 0; i < 9; i++) {
        const other = yield* sessions.create({ parentID: session.id, title: "Other" })
        const metadata = { parentSessionId: session.id, sessionId: other.id, background: i === 0, separateDirectory: i === 0 }
        yield* sessions.updatePart({
          id: PartID.ascending(), messageID: history.assistant.id, sessionID: session.id,
          type: "tool", tool: "task", callID: PartID.ascending(),
          state: { status: "completed", input: { subagent_type: "general" },
            title: i === 0 ? "active-contract-check" : "returned-" + i, output: "PRIVATE_WORKER_BODY",
            metadata, time: { start: at, end: at } },
        })
        if (i === 0) Database.use((db) => db.insert(BackgroundJobTable).values({
          id: other.id, type: "task", status: "running", started_at: at, metadata,
        }).run())
      }
      for (let i = 1; i <= 100; i++) {
        yield* sessions.updateMessage({
          ...history.assistant, id: MessageID.ascending(), time: { created: at + i, completed: at + i },
        })
      }
      yield* compactConversation(history.user)
      yield* user(session.id, "补充要求：核对发票模块")
      yield* user(session.id, "继续")
      yield* server.llm.text("已核对。")
      yield* prompt.loop({ sessionID: session.id })
      const request = JSON.stringify((yield* server.llm.hits).at(-1)?.body)
      expect(request).toContain("audit-invoice-contract")
      expect(request).toContain("active-contract-check")
      expect(request).toContain("子目录的测试通过不能证明主目录已更新")
      expect(request).toContain("本轮共 10 个委派")
      expect(request).not.toContain("returned-1")
      expect(request).toContain("returned-8")
      expect(request).toContain('\\"priorRevision\\":true')
      expect(request).toContain('\\"status\\":\\"cancelled\\"')
      expect(request).not.toContain("PRIVATE_WORKER_ERROR")
      expect(request).toContain(child.id)
      expect(request).not.toContain("PRIVATE_WORKER_BODY")
      expect(request).toContain("以后都用中文回复")
    }),
  { git: true },
  60_000,
)

learning.instance(
  "turn learning persists skill outcomes only for independent parent sessions",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig((url) => ({
        ...providerCfg(url),
        memory: { enabled: false },
        evolution: { enabled: true, review_llm: false },
      }))
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const first = yield* sessions.create({ title: "First" })
      const child = yield* sessions.create({ title: "Delegated", parentID: first.id })
      const second = yield* sessions.create({ title: "Second" })
      const revision = SkillUsage.revision({ content: "fixture" })
      const name = "fix-fixture"
      for (const session of [first, child, second]) {
        const history = yield* seed(session.id, { finish: "tool-calls" })
        yield* Effect.promise(() => SkillUsage.record({ name, revision, directory: session.directory }))
        // A recovery requires a rerun started after the failure finished.
        const at = Date.now() - 3
        for (const [index, call] of [
          { tool: "bash", input: { command: "bun test" }, output: "0 pass\n1 fail", metadata: { exit: 1 } },
          { tool: "skill", input: { name }, output: "loaded", metadata: { name, revision } },
          { tool: "bash", input: { command: "bun test" }, output: "1 pass\n0 fail", metadata: { exit: 0 } },
        ].entries()) {
          yield* sessions.updatePart({
            id: PartID.ascending(), messageID: history.assistant.id, sessionID: session.id,
            type: "tool", tool: call.tool, callID: PartID.ascending(),
            state: {
              status: "completed", input: call.input, title: call.tool, output: call.output,
              metadata: call.metadata, time: { start: at + index, end: at + index + 1 },
            },
          })
        }
        yield* server.llm.text("Done.")
        yield* prompt.loop({ sessionID: session.id })
        const ledger = yield* Effect.promise(() => SkillUsage.read(session.directory))
        expect(ledger[name].observations?.map((entry) => entry.change)).toEqual(
          session === second ? ["recovery", "recovery"] : ["recovery"],
        )
      }
    }),
  { git: true },
  60_000,
)

learning.instance(
  "a compacted preference survives across sessions and delegated prompts cannot overwrite it",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({
        ...providerCfg(url), memory: { enabled: true, review_enabled: false, embedding_mode: "off" },
        evolution: { enabled: false },
      }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const memory = yield* Memory.Service
      const first = yield* sessions.create({ title: "Original preference" })
      const original = yield* user(first.id, "记住：本项目包管理器使用 pnpm")
      yield* compactConversation(original)
      yield* llm.text("Recorded.")
      yield* prompt.loop({ sessionID: first.id })
      const child = yield* sessions.create({ parentID: first.id, title: "Delegated task" })
      yield* user(child.id, "记住：本项目包管理器改为 yarn")
      yield* llm.text("Done.")
      yield* prompt.loop({ sessionID: child.id })
      const facts = yield* memory.list({ projectID: first.projectID })
      expect(facts.filter((item) => item.factKey === "package-manager")).toMatchObject([
        { content: "本项目包管理器使用 pnpm", originMessageID: original.id },
      ])
      const next = yield* sessions.create({ title: "Recall" })
      yield* user(next.id, "本项目包管理器是什么？")
      yield* llm.text("pnpm")
      yield* prompt.loop({ sessionID: next.id })
      const request = JSON.stringify((yield* llm.hits).at(-1)?.body)
      expect(request).toContain("本项目包管理器使用 pnpm")
      expect(request).not.toContain("本项目包管理器改为 yarn")
    }),
  { git: true },
  60_000,
)

workflow.instance(
  "explicit read-only scope survives a compaction that hides the original user turn",
  () =>
    Effect.gen(function* () {
      const { directory } = yield* TestInstance
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Read-only compaction", permissionMode: "bypassPermissions" })
      const original = yield* user(session.id, "先分析，不要修改文件")
      yield* user(session.id, "不能写死，要适配其他协议")
      yield* compactConversation(original)
      const target = path.join(directory, "still-read-only.txt")
      yield* llm.tool("write", { filePath: target, content: "Not allowed" })
      yield* llm.text("Inspection done.")
      yield* prompt.loop({ sessionID: session.id })
      const request = JSON.stringify((yield* llm.hits)[0]?.body)
      expect(request).toContain("先分析，不要修改文件")
      expect(request).toContain("不能写死，要适配其他协议")
      expect(yield* Effect.promise(() => Bun.file(target).exists())).toBe(false)
      expect((yield* sessions.messages({ sessionID: session.id })).flatMap((message) => message.parts)).toContainEqual(
        expect.objectContaining({
          tool: "write",
          state: expect.objectContaining({ status: "error", error: expect.stringContaining("explicitly read-only") }),
        }),
      )
    }),
  { git: true },
  60_000,
)

const writeText = Effect.fn("test.writeText")(function* (file: string, text: string) {
  const fs = yield* AppFileSystem.Service
  yield* fs.writeWithDirs(file, text)
})

const writeBytes = Effect.fn("test.writeBytes")(function* (file: string, bytes: Uint8Array) {
  const fs = yield* AppFileSystem.Service
  yield* fs.ensureDir(path.dirname(file))
  yield* Effect.promise(() => Bun.write(file, bytes))
})

const ensureDir = Effect.fn("test.ensureDir")(function* (dir: string) {
  const fs = yield* AppFileSystem.Service
  yield* fs.ensureDir(dir)
})

async function docxBytes(text: string) {
  const writer = new ZipWriter(new BlobWriter("application/zip"))
  await writer.add(
    "word/document.xml",
    new TextReader(`<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`),
  )
  return new Uint8Array(await (await writer.close()).arrayBuffer())
}

const writeConfig = Effect.fn("test.writeConfig")(function* (dir: string, config: Partial<Config.Info>) {
  yield* writeText(
    path.join(dir, "novaway.json"),
    JSON.stringify({ $schema: "https://novaway.ai/config.json", ...config }),
  )
})

const useServerConfig = Effect.fn("test.useServerConfig")(function* (config: (url: string) => Partial<Config.Info>) {
  const { directory: dir } = yield* TestInstance
  const llm = yield* TestLLMServer
  yield* writeConfig(dir, config(llm.url))
  return { dir, llm }
})

const officeArchive = process.env.NOVAWAY_OFFICE_ARCHIVE
const hasTool = (body: Record<string, unknown>, tool: string) =>
  Array.isArray(body.tools) && body.tools.some((entry) => (entry.function?.name ?? entry.name) === tool)
const officeSpecialists = Effect.fn("test.officeSpecialists")(function* () {
  const { dir, llm } = yield* useServerConfig((url) => ({
    ...providerCfg(url),
    experimental: { background_subagents: true },
    command: {
      "office-inline": { agent: officeCoordinator, template: "检查模板 $ARGUMENTS", subtask: false },
    },
  }))
  const runtime = yield* PluginRuntimeService.Service
  const sessions = yield* Session.Service
  const prompt = yield* SessionPrompt.Service
  yield* Effect.acquireRelease(
    Effect.promise(() => installOfficeSpecialists(officeArchive)),
    () => Effect.promise(removeOfficeArchive),
  )
  const discovered = yield* Effect.promise(() =>
    PluginHost.inspect({
      config: Global.Path.config,
      home: Global.Path.home,
      directory: dir,
      worktree: dir,
      builtin: "",
      cache: Global.Path.cache,
    }),
  )
  const office = discovered.instances.find((item) => item.id === officePluginID)
  if (!office) throw new Error("Office plugin missing")
  expect(office.status, JSON.stringify(office.issues)).toBe("installed")
  yield* Effect.acquireRelease(runtime.setEnabled(office, true), () =>
    runtime.setEnabled(office, false).pipe(Effect.orDie),
  )
  return { dir, llm, sessions, prompt }
})

marketplace.instance(
  "Creova hides Office dispatch for one restricted turn, including queued tasks, then restores it",
  () =>
    Effect.gen(function* () {
      const { llm, sessions, prompt } = yield* officeSpecialists()
      const permission = [{ permission: "edit", pattern: "private/*", action: "deny" as const }]
      const chat = yield* sessions.create({ title: "临时关闭委派", permissionMode: "bypassPermissions", permission })
      const agent = "office-suite_document"
      yield* llm.tool("tool_search", { query: "agent:DOCX" })
      yield* llm.text("本轮未开放任务委派。")
      yield* prompt.prompt({
        sessionID: chat.id,
        model: ref,
        tools: { task: false },
        parts: [
          { type: "text", text: "查询 Word 能力。" },
          { type: "subtask", agent, prompt: "草拟纪要", description: "整理 Word 文档" },
        ],
      })
      expect((yield* sessions.get(chat.id)).permission).toEqual(permission)
      const first = (yield* llm.hits)[0]!.body
      expect(hasTool(first, "task")).toBe(false)
      expect(hasTool(first, "tool_search")).toBe(true)
      expect(JSON.stringify(first)).not.toContain("Marketplace capability")
      const calls = (yield* sessions.messages({ sessionID: chat.id })).flatMap((msg) => msg.parts)
      expect(calls.find((part) => part.type === "tool" && part.tool === "task")).toMatchObject({
        state: { status: "error", error: expect.stringContaining("本轮未开放任务委派") },
      })
      expect(calls.find((part) => part.type === "tool" && part.tool === "tool_search")).toMatchObject({
        state: {
          status: "completed",
          metadata: { matches: [], total: 0 },
          output: expect.stringContaining("本轮未开放任务委派"),
        },
      })
      expect(yield* sessions.children(chat.id)).toEqual([])

      const continuation = yield* llm.calls
      yield* llm.tool("tool_search", { query: "agent:DOCX" })
      yield* llm.text("自动续跑仍未开放任务委派。")
      yield* prompt.prompt({
        sessionID: chat.id,
        model: ref,
        parts: [{ type: "text", synthetic: true, text: "后台检查已结束，继续整理本轮结果。" }],
      })
      const resumed = (yield* llm.hits).slice(continuation)
      expect(resumed).toHaveLength(2)
      expect(resumed.every((hit) => !hasTool(hit.body, "task"))).toBe(true)
      expect(JSON.stringify(resumed.at(-1)?.body.messages)).not.toContain("Marketplace capability specialist")

      const start = yield* llm.calls
      yield* llm.tool("tool_search", { query: "agent:DOCX" })
      yield* llm.text("已找到 Word 文档能力。")
      yield* prompt.prompt({ sessionID: chat.id, model: ref, parts: [{ type: "text", text: "再次查询 Word 能力。" }] })
      const next = (yield* llm.hits)[start]!.body
      expect(hasTool(next, "task")).toBe(true)
      expect(JSON.stringify(next)).toContain("Marketplace capability specialist")
      const search = (yield* sessions.messages({ sessionID: chat.id }))
        .flatMap((msg) => msg.parts)
        .findLast((part) => part.type === "tool" && part.tool === "tool_search")
      expect(search).toMatchObject({ state: { metadata: { matches: expect.arrayContaining([agent]) } } })

      const denied = [...permission, { permission: "task", pattern: "*", action: "deny" as const }]
      yield* sessions.setPermission({ sessionID: chat.id, permission: denied })
      yield* llm.text("会话未授权委派。")
      yield* prompt.prompt({
        sessionID: chat.id,
        model: ref,
        tools: { task: true },
        parts: [{ type: "text", text: "检查会话允许的委派能力。" }],
      })
      expect(hasTool((yield* llm.hits).at(-1)!.body, "task")).toBe(false)
      expect((yield* sessions.get(chat.id)).permission).toEqual(denied)
    }),
  { git: true },
  60_000,
)

marketplace.instance(
  "Creova enforces path denials on new and resumed Office jobs and reports only this dispatch's successful writes",
  () =>
    Effect.gen(function* () {
      const { dir, llm, sessions, prompt } = yield* officeSpecialists()
      const parent = yield* sessions.create({ title: "受限的办公任务", permissionMode: "acceptEdits" })
      for (const folder of ["protected", "locked"]) {
        const child = (yield* sessions.children(parent.id))[0]
        yield* sessions.setPermission({
          sessionID: parent.id,
          permission: [
            { permission: "task", pattern: "*", action: "allow" },
            { permission: "edit", pattern: folder + "/*", action: "deny" },
          ],
        })
        const blocked = folder + "/draft.docx"
        const allowed = folder + "-public.docx"
        yield* llm.tool("task", {
          description: "生成草稿",
          prompt: "保存授权范围内的文档",
          subagent_type: "office-suite_document",
          background: false,
          ...(child && { task_id: child.id }),
        })
        for (const filePath of [blocked, allowed]) {
          yield* llm.tool("office_document_create", {
            filePath,
            title: "草稿",
            sections: [{ heading: "会议", text: "正文" }],
          })
        }
        yield* llm.text("仅写入允许位置。")
        yield* llm.text("已整理草稿。")
        yield* prompt.prompt({
          sessionID: parent.id,
          model: ref,
          parts: [{ type: "text", text: "整理 " + folder + " 的会议纪要为 Word 草稿。" }],
        })
        const workers = yield* sessions.children(parent.id)
        expect(workers).toHaveLength(1)
        if (child) expect(workers[0]?.id).toBe(child.id)
        const calls = (yield* sessions.messages({ sessionID: workers[0]!.id }))
          .flatMap((msg) => msg.parts)
          .filter((part) => part.type === "tool" && part.tool === "office_document_create")
        expect(calls.slice(-2)).toMatchObject([
          { state: { status: "error", input: { filePath: blocked } } },
          { state: { status: "completed", input: { filePath: allowed } } },
        ])
        expect(yield* Effect.promise(() => Bun.file(path.join(dir, blocked)).exists())).toBe(false)
        expect(yield* Effect.promise(() => Bun.file(path.join(dir, allowed)).exists())).toBe(true)
        const task = (yield* sessions.messages({ sessionID: parent.id }))
          .flatMap((msg) => msg.parts)
          .findLast((part) => part.type === "tool" && part.tool === "task")
        expect(task).toMatchObject({ state: { metadata: { writtenFiles: [allowed] } } })
      }
    }),
  { git: true },
  60_000,
)

marketplace.instance(
  "Creova returns background Office writes to the originating task and conversation",
  () =>
    Effect.gen(function* () {
      const { dir, llm, sessions, prompt } = yield* officeSpecialists()
      const jobs = yield* BackgroundJob.Service
      const parent = yield* sessions.create({ title: "后台草稿", permissionMode: "bypassPermissions" })
      const filePath = "background.docx"
      yield* llm.tool("task", {
        description: "整理纪要",
        prompt: "生成纪要并核对",
        subagent_type: "office-suite_document",
        background: true,
      })
      yield* llm.toolMatch((hit) => !hasTool(hit.body, "task"), "office_document_create", {
        filePath,
        title: "会议纪要",
        sections: [{ heading: "安排", text: "周二复盘" }],
      })
      yield* llm.textMatch((hit) => !hasTool(hit.body, "task"), "已完成后台纪要。")
      yield* llm.text("已安排后台整理。")
      yield* llm.text("后台草稿已交付。")
      yield* prompt.prompt({
        sessionID: parent.id,
        model: ref,
        parts: [{ type: "text", text: "后台生成周二复盘的 Word 纪要。" }],
      })
      const [worker] = yield* sessions.children(parent.id)
      if (!worker) throw new Error("Missing background specialist")
      const done = yield* jobs.wait({ id: worker.id, timeout: 20_000 })
      expect(done.info?.status).toBe("completed")
      expect(yield* Effect.promise(() => Bun.file(path.join(dir, filePath)).exists())).toBe(true)
      const parts = (yield* sessions.messages({ sessionID: parent.id })).flatMap((msg) => msg.parts)
      expect(parts.find((part) => part.type === "tool" && part.tool === "task")).toMatchObject({
        sessionID: parent.id,
        state: {
          status: "completed",
          output: expect.stringContaining("state: completed"),
          metadata: {
            sessionId: worker.id,
            background: true,
            writtenFiles: [filePath],
          },
        },
      })
      expect(
        parts.some(
          (part) =>
            part.type === "text" &&
            part.synthetic &&
            part.text.includes("<task-id>" + worker.id + "</task-id>") &&
            part.text.includes(filePath),
        ),
      ).toBe(true)
    }),
  { git: true },
  60_000,
)

marketplace.instance(
  "Creova records a failed background Office request on the original task and notifies the same conversation once",
  () =>
    Effect.gen(function* () {
      const { llm, sessions, prompt } = yield* officeSpecialists()
      const jobs = yield* BackgroundJob.Service
      const parent = yield* sessions.create({ title: "后台失败", permissionMode: "bypassPermissions" })
      yield* llm.tool("task", {
        description: "整理纪要",
        prompt: "生成会议纪要",
        subagent_type: "office-suite_document",
        background: true,
      })
      yield* llm.pushMatch(
        (hit) => hit.headers["x-session-affinity"] !== parent.id,
        httpError(400, { error: { message: "Office request rejected" } }),
      )
      yield* llm.text("已安排后台整理。")
      yield* llm.text("后台生成失败，没有交付文件。")
      yield* prompt.prompt({
        sessionID: parent.id,
        model: ref,
        parts: [{ type: "text", text: "后台生成会议纪要 Word 文档。" }],
      })
      const [worker] = yield* sessions.children(parent.id)
      if (!worker) throw new Error("Missing background specialist")
      const done = yield* jobs.wait({ id: worker.id, timeout: 20_000 })
      expect(done.info).toMatchObject({ status: "error", error: expect.stringContaining("HTTP 400") })
      const parts = (yield* sessions.messages({ sessionID: parent.id })).flatMap((msg) => msg.parts)
      const notifications = parts.filter(
        (part) => part.type === "text" && part.synthetic && part.text.includes("<task-id>" + worker.id + "</task-id>"),
      )
      expect(notifications).toMatchObject([{ text: expect.stringContaining("<status>failed</status>") }])
      const task = parts.find((part) => part.type === "tool" && part.tool === "task")
      expect(task).toMatchObject({
        state: {
          status: "error",
          error: expect.stringContaining("HTTP 400"),
          metadata: { background: true, sessionId: worker.id, parentSessionId: parent.id, jobId: worker.id },
        },
      })
      expect(task).not.toHaveProperty("state.metadata.writtenFiles")
      expect(task).not.toHaveProperty("state.output")
    }),
  { git: true },
  60_000,
)

marketplace.instance(
  "Creova routes Word, Excel and PPT to specialists and records only verified project writes on the parent task",
  () =>
    Effect.gen(function* () {
      const { dir, llm, sessions, prompt } = yield* officeSpecialists()
      const chat = yield* sessions.create({ title: "经营复盘", permissionMode: "bypassPermissions" })
      const jobs = [
        {
          id: "document",
          format: "DOCX",
          filePath: "纪要.docx",
          content: { sections: [{ heading: "业务回顾", text: "合计 212 万元。" }] },
        },
        {
          id: "spreadsheet",
          format: "XLSX",
          filePath: "明细.xlsx",
          content: {
            sheets: [
              {
                name: "销售",
                rows: [
                  ["区域", "金额"],
                  ["华北", 100],
                  ["华南", 112],
                  ["合计", { formula: "=SUM(B2:B3)" }],
                ],
              },
            ],
          },
        },
        {
          id: "presentation",
          format: "PPTX",
          filePath: "汇报.pptx",
          content: {
            slides: [
              { title: "销售汇报", lines: ["合计 212 万元"] },
              { title: "分区", lines: ["华北 100 万元", "华南 112 万元"] },
            ],
          },
        },
      ]
      for (const job of jobs) {
        const agent = officePluginID + "_" + job.id
        const text = "生成可编辑的 " + job.format + "。材料为华北 100 万元、华南 112 万元。"
        const read = job.id === "presentation" ? "office_pptx_read" : "office_document_read"
        const start = yield* llm.calls
        yield* llm.tool("tool_search", { query: "agent:" + job.format })
        yield* llm.tool("task", {
          description: job.format,
          prompt: "整理、合计并核对材料。",
          subagent_type: agent,
          background: false,
        })
        yield* llm.tool("skill", { name: "office-suite_office-copilot" })
        yield* llm.tool("office_document_create", { filePath: job.filePath, title: "销售汇报", ...job.content })
        yield* llm.tool(read, { filePath: job.filePath })
        // Neither answer supplies the path. The receipt must originate in completed write calls.
        yield* llm.text("已回读并核对合计 212 万元。")
        yield* llm.text("已核对，合计 212 万元。")
        const response = yield* prompt.prompt({ sessionID: chat.id, model: ref, parts: [{ type: "text", text }] })
        expect(response.info).toMatchObject({ agent: "creova", sessionID: chat.id })
        const hits = (yield* llm.hits).slice(start)
        expect(JSON.stringify(hits[0]?.body).includes("Marketplace capability specialist")).toBe(true)
        expect(JSON.stringify(hits[2]?.body.messages).includes(text)).toBe(true)
        expect(JSON.stringify(hits.at(-1)?.body.messages).includes(job.filePath)).toBe(true)
        const child = (yield* sessions.children(chat.id)).find((item) => item.agent === agent)
        expect(child).toMatchObject({ parentID: chat.id, directory: dir })
        if (!child) throw new Error("No worker for " + agent)
        const calls = (yield* sessions.messages({ sessionID: child.id }))
          .flatMap((msg) => msg.parts)
          .flatMap((part) =>
            part.type === "tool"
              ? [[part.tool, part.state.status, part.state.status === "error" ? part.state.error : ""]]
              : [],
          )
        expect(calls).toEqual(["skill", "office_document_create", read].map((tool) => [tool, "completed", ""]))
        const parts = (yield* sessions.messages({ sessionID: chat.id })).flatMap((msg) => msg.parts)
        const search = parts.findLast((part) => part.type === "tool" && part.tool === "tool_search")
        expect(search).toMatchObject({
          state: { status: "completed", metadata: { matches: expect.arrayContaining([agent]) } },
        })
        const task = parts.findLast((part) => part.type === "tool" && part.tool === "task")
        expect(task).toMatchObject({
          sessionID: chat.id,
          state: {
            status: "completed",
            metadata: {
              parentSessionId: chat.id,
              sessionId: child.id,
              businessCapability: { id: job.id, group: "office" },
              writtenFiles: [job.filePath],
            },
          },
        })
      }
      expect(yield* sessions.children(chat.id)).toHaveLength(3)
      const proof = yield* Effect.promise(async () => {
        const bytes = (name: string) => Bun.file(path.join(dir, name)).bytes()
        const doc = await engineFor("docx")!.open(await bytes("纪要.docx"))
        const sheet = await readZip(await bytes("明细.xlsx"))
        const xml = sheet.entries.find((entry) => entry.name === "xl/worksheets/sheet1.xml")
        const data = xml ? new TextDecoder().decode(await entryData(sheet.bytes, xml)) : ""
        return { doc, data, deck: await readPptxDocument(await bytes("汇报.pptx")) }
      })
      expect(proof.doc.ok).toBe(true)
      expect(JSON.stringify(proof.doc)).toContain("合计 212 万元")
      expect(proof.data).toContain("<f>SUM(B2:B3)</f>")
      expect(proof.data).toContain("<v>112</v>")
      expect(proof.deck.slideCount).toBe(2)
      expect(proof.deck.nodes.flatMap((node) => node.paragraphs)).toContain("合计 212 万元")
      const denied = yield* sessions.create({
        title: "禁用办公技能",
        permissionMode: "bypassPermissions",
        permission: [{ permission: "skill", pattern: "office-suite_office-copilot", action: "deny" }],
      })
      const agent = "office-suite_document"
      yield* llm.tool("tool_search", { query: "agent:请整理成一份可编辑的 ＤＯＣＸ" })
      yield* llm.tool("tool_search", { query: "agent:" + agent })
      yield* llm.tool("task", { description: "生成文档", prompt: "整理草稿", subagent_type: agent, background: false })
      yield* llm.text("当前会话未授权办公技能。")
      yield* prompt.prompt({ sessionID: denied.id, model: ref, parts: [{ type: "text", text: "写一份 Word 草稿。" }] })
      const parts = (yield* sessions.messages({ sessionID: denied.id })).flatMap((msg) => msg.parts)
      const searches = parts.filter((part) => part.type === "tool" && part.tool === "tool_search")
      expect(searches).toHaveLength(2)
      for (const search of searches) {
        expect(search).toMatchObject({
          state: {
            status: "completed",
            metadata: { matches: [], total: 0 },
            output: expect.stringContaining("技能 office-suite_office-copilot 未获授权"),
          },
        })
      }
      expect(parts.find((part) => part.type === "tool" && part.tool === "task")).toMatchObject({
        state: { status: "error", error: expect.stringContaining("技能 office-suite_office-copilot") },
      })
      expect(yield* sessions.children(denied.id)).toEqual([])
    }),
  { git: true },
  90_000,
)
;(officeArchive ? marketplace.instance : marketplace.instance.skip)(
  "Creova keeps the root conversation when an Office slash command names a primary coordinator",
  () =>
    Effect.gen(function* () {
      const { dir, llm, sessions, prompt } = yield* officeSpecialists()
      const commands = yield* Command.Service
      const command = "office-suite_office-workbench-check"
      // A global toggle from a second project must reach command lookup before any Agent lookup.
      PluginStorage.setEnabled(officePluginID, "global", false)
      expect(yield* commands.get(command)).toBeUndefined()
      PluginStorage.setEnabled(officePluginID, "global", true)
      expect(yield* commands.get(command)).toMatchObject({ agent: officeCoordinator })
      const chat = yield* sessions.create({ title: "办公命令", permissionMode: "bypassPermissions" })
      yield* Effect.promise(() => Bun.write(path.join(dir, "minutes.md"), "纪要模板编号 NW-0463"))
      const input = {
        sessionID: chat.id,
        agent: "creova",
        command,
        arguments: "检查纪要模板 @minutes.md",
        model: "test/test-model",
        parts: [
          {
            type: "file" as const,
            mime: "text/plain",
            filename: "note.txt",
            url: "data:text/plain;base64,bm90ZSBjb250ZW50",
          },
        ],
      }
      yield* llm.text("办公助手已核对纪要模板。")
      yield* llm.text("已收到模板检查结果。")
      const response = yield* prompt.command(input)
      expect(response.info).toMatchObject({ sessionID: chat.id, agent: "creova" })
      expect((yield* sessions.get(chat.id)).agent).toBe("creova")
      const workers = yield* sessions.children(chat.id)
      expect(workers).toMatchObject([{ directory: dir, agent: officeCoordinator, parentID: chat.id }])
      const hits = yield* llm.hits
      expect(hits.map((hit) => hit.headers["x-session-affinity"])).toEqual([workers[0]!.id, chat.id])
      expect(JSON.stringify(hits[0]!.body.messages)).toContain(input.arguments)
      expect(JSON.stringify(hits[0]!.body.messages).match(/纪要模板编号 NW-0463/g)).toHaveLength(1)
      expect(JSON.stringify(hits[0]!.body.messages)).toContain("note content")
      expect(JSON.stringify(hits[1]!.body.messages)).toContain("办公助手已核对纪要模板")
      yield* sessions.setPermission({
        sessionID: chat.id,
        permission: [{ permission: "task", pattern: officeCoordinator, action: "deny" }],
      })
      for (const [name, agent] of [[command, "creova"], [command, "build"], ["office-inline", "plan"]] as const) {
        yield* llm.text("此会话未授权调用办公助手。")
        const result = yield* prompt.command({ ...input, command: name, agent })
        expect(result.info).toMatchObject({ sessionID: chat.id, agent: "creova" })
        expect(yield* sessions.children(chat.id)).toHaveLength(1)
        const task = (yield* sessions.messages({ sessionID: chat.id }))
          .flatMap((msg) => msg.parts)
          .findLast((part) => part.type === "tool" && part.tool === "task")
        expect(task).toMatchObject({
          state: { status: "error", input: { command: name }, error: expect.stringContaining("未授权此业务能力") },
        })
        expect((yield* sessions.get(chat.id)).agent).toBe("creova")
      }
    }),
  { git: true },
  60_000,
)

;(officeArchive ? marketplace.instance : marketplace.instance.skip)(
  "Creova delegates to the enabled Office marketplace coordinator and delivers its document in the original session",
  () =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig(providerCfg)
      const runtime = yield* PluginRuntimeService.Service
      const agents = yield* AgentSvc.Service
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      yield* Effect.acquireRelease(
        Effect.promise(() => installOfficeArchive(officeArchive!)),
        () => Effect.promise(removeOfficeArchive),
      )
      const discovered = yield* Effect.promise(() =>
        PluginHost.inspect({
          config: Global.Path.config,
          home: Global.Path.home,
          directory: dir,
          worktree: dir,
          builtin: "",
          cache: Global.Path.cache,
        }),
      )
      const office = discovered.instances.find((item) => item.id === officePluginID)
      expect(office?.status).toBe("installed")
      if (!office) throw new Error("Office archive was not discovered")
      expect(yield* agents.get(officeCoordinator)).toBeUndefined()
      yield* runtime.setEnabled(office, true)
      expect(yield* agents.get(officeCoordinator)).toMatchObject({
        mode: "primary",
        options: { officeCoordinator: true },
      })

      const chat = yield* sessions.create({ title: "Creova Office", permissionMode: "bypassPermissions" })
      const userText = "把季度记录整理成可编辑的 Word 纪要"
      const sourceText = "材料：季度营收增长 12%。"
      const task = {
        description: "整理季度纪要",
        prompt: "用本轮材料制作记录。",
        subagent_type: officeCoordinator,
        background: false,
      }
      yield* llm.tool("task", task)
      yield* llm.tool("office_document_create", {
        filePath: "quarterly.docx",
        title: "季度纪要",
        sections: [{ heading: "经营情况", text: "季度营收增长 12%。" }],
      })
      yield* llm.tool("office_document_read", { filePath: "quarterly.docx" })
      yield* llm.text("已读取并核对季度营收增长 12%。:nova-file-citation{path=quarterly.docx}")
      yield* llm.text("季度纪要已整理并核对。:nova-file-citation{path=quarterly.docx}")
      const delivered = yield* prompt.prompt({
        sessionID: chat.id,
        agent: "creova",
        model: ref,
        parts: [
          { type: "text", text: userText },
          { type: "text", text: sourceText, synthetic: true },
        ],
      })
      const delegation = (yield* sessions.messages({ sessionID: chat.id }))
        .flatMap((entry) => entry.parts)
        .find((part) => part.type === "tool" && part.tool === "task")
      expect(delegation).toMatchObject({
        state: { status: "completed", metadata: { writtenFiles: ["quarterly.docx"] } },
      })
      expect(delivered.info).toMatchObject({ sessionID: chat.id, agent: "creova" })
      expect(delivered.parts.some((part) => part.type === "text" && part.text.includes("quarterly.docx"))).toBe(true)
      const hits = yield* llm.hits
      expect(JSON.stringify(hits[0].body)).toContain("Marketplace capability coordinator")
      expect(JSON.stringify(hits[0].body)).toContain(officeCoordinator)
      expect(JSON.stringify(hits[1].body)).toContain(userText)
      expect(JSON.stringify(hits[1].body)).toContain(sourceText)
      expect(hasTool(hits[1].body, "office_document_create")).toBe(true)
      expect(JSON.stringify(hits.at(-1)?.body)).toContain("已读取并核对季度营收增长 12%")
      const doc = yield* Effect.promise(async () =>
        engineFor("docx")!.open(await Bun.file(path.join(dir, "quarterly.docx")).bytes()),
      )
      expect(doc.ok).toBe(true)
      expect(JSON.stringify(doc)).toContain("季度营收增长 12%")
      const children = yield* sessions.children(chat.id)
      expect(children).toHaveLength(1)
      expect(children[0].agent).toBe(officeCoordinator)
      const resume = { ...task, task_id: children[0].id, prompt: "再次核对已生成的季度纪要。" }
      yield* llm.tool("task", resume)
      yield* llm.text("原办公任务继续核对 quarterly.docx。")
      yield* llm.text("已在原会话确认季度纪要。")
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "creova",
        model: ref,
        parts: [{ type: "text", text: "再核对一次纪要。" }],
      })
      expect((yield* sessions.children(chat.id)).map((item) => item.id)).toEqual([children[0].id])
      const continued = (yield* sessions.messages({ sessionID: chat.id }))
        .flatMap((entry) => entry.parts)
        .findLast((part) => part.type === "tool" && part.tool === "task")
      expect(continued).toMatchObject({ state: { status: "completed", metadata: { writtenFiles: [] } } })
      expect(
        (yield* sessions.messages({ sessionID: children[0].id })).some((message) =>
          message.parts.some((part) => part.type === "text" && part.text.includes("原办公任务继续核对")),
        ),
      ).toBe(true)
      yield* llm.tool("task", { ...resume, subagent_type: "general" })
      yield* llm.text("保持原任务的业务协调者。")
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "creova",
        model: ref,
        parts: [{ type: "text", text: "继续核对纪要。" }],
      })
      expect(
        (yield* sessions.messages({ sessionID: chat.id })).some((message) =>
          message.parts.some(
            (part) =>
              part.type === "tool" &&
              part.state.status === "error" &&
              part.state.error.includes("can only resume with that agent"),
          ),
        ),
      ).toBe(true)

      const templateID = "pptx-swiss-grid"
      yield* llm.tool("task", {
        ...task,
        description: "制作经营汇报",
        prompt: "根据用户材料制作 PPTX，保留用户选择的模板。",
      })
      yield* llm.tool("office_document_create", {
        filePath: "quarterly.pptx",
        title: "经营季度汇报",
        slides: [
          { title: "经营季度汇报", lines: ["季度营收增长 12%"], notes: "按季度核对" },
          {
            title: "季度营收对比",
            chart: { categories: ["上季", "本季"], series: [{ name: "营收", values: [100, 112] }] },
          },
          {
            title: "数字验证",
            table: [
              ["指标", "结果"],
              ["增长", "12%"],
            ],
          },
        ],
      })
      yield* llm.tool("office_pptx_read", { filePath: "quarterly.pptx" })
      yield* llm.text("已套用瑞士网格母版并核对。:nova-file-citation{path=quarterly.pptx}")
      yield* llm.text("可编辑汇报已完成。:nova-file-citation{path=quarterly.pptx}")
      const presentation = yield* prompt.prompt({
        sessionID: chat.id,
        agent: "creova",
        model: ref,
        parts: [
          { type: "text", text: "用季度记录做可编辑 PPT。" },
          {
            type: "text",
            text: "新建 PPTX 时将 pptxTemplate 参数设为 " + templateID,
            synthetic: true,
            metadata: { pptxTemplate: templateID },
          },
        ],
      })
      expect(presentation.info).toMatchObject({ sessionID: chat.id, agent: "creova" })
      expect(presentation.parts.some((part) => part.type === "text" && part.text.includes("quarterly.pptx"))).toBe(true)
      expect(
        (yield* llm.hits).some(
          (hit) =>
            hasTool(hit.body, "office_document_create") &&
            JSON.stringify(hit.body.messages).includes("新建 PPTX 时将 pptxTemplate 参数设为 " + templateID),
        ),
      ).toBe(true)
      const proof = yield* Effect.promise(async () => {
        const bytes = await Bun.file(path.join(dir, "quarterly.pptx")).bytes()
        const actual = await readZip(bytes)
        const template = await readZip((await loadPptxTemplate(templateID)).bytes)
        const masters = template.entries.filter(
          (item) => item.name.startsWith("ppt/slideMasters/") && item.name.endsWith(".xml"),
        )
        const preserved = await Promise.all(
          masters.map(async (entry) => {
            const saved = actual.entries.find((item) => item.name === entry.name)
            return (
              saved && Buffer.from(await entryData(actual.bytes, saved)).equals(await entryData(template.bytes, entry))
            )
          }),
        )
        return { doc: await readPptxDocument(bytes), charts: await readSlideCharts(bytes), preserved }
      })
      expect(proof.preserved.length).toBeGreaterThan(0)
      expect(proof.preserved.every(Boolean)).toBe(true)
      expect(proof.doc.slideCount).toBe(3)
      expect(proof.doc.nodes.flatMap((node) => node.paragraphs)).toContain("3 / 3")
      expect(proof.doc.nodes.flatMap((node) => node.paragraphs)).not.toContain("4 / 6")
      expect(proof.doc.slides[0]?.notes).toBe("按季度核对")
      expect(proof.doc.nodes.some((node) => node.paragraphs.includes("季度营收增长 12%"))).toBe(true)
      expect(proof.doc.nodes.flatMap((node) => node.cells ?? []).some((cell) => cell.paragraphs.includes("12%"))).toBe(
        true,
      )
      expect(proof.charts[0]?.series[0]).toMatchObject({
        name: "营收",
        points: [
          { label: "上季", value: 100 },
          { label: "本季", value: 112 },
        ],
      })

      const denied = yield* sessions.create({
        title: "Office dispatch denied",
        permissionMode: "bypassPermissions",
        permission: [{ permission: "task", pattern: officeCoordinator, action: "deny" }],
      })
      const calls = yield* llm.calls
      yield* llm.tool("task", task)
      yield* llm.text("此会话未授权调用办公扩展。")
      yield* prompt.prompt({
        sessionID: denied.id,
        agent: "creova",
        model: ref,
        parts: [{ type: "text", text: userText }],
      })
      const deniedHits = (yield* llm.hits).slice(calls).filter((hit) => hasTool(hit.body, "task"))
      expect(deniedHits.length).toBeGreaterThanOrEqual(2)
      expect(JSON.stringify(deniedHits[0].body)).not.toContain(officeCoordinator)
      expect(
        deniedHits.some((hit) => JSON.stringify(hit.body.messages).includes("Task permission denies dispatch")),
      ).toBe(true)
      expect(yield* sessions.children(denied.id)).toEqual([])

      yield* runtime.setEnabled(office, false)
      expect(yield* agents.get(officeCoordinator)).toBeUndefined()
      yield* llm.tool("tool_search", { query: "agent:" + officeCoordinator })
      yield* llm.text("当前没有可调用的 Office 扩展。")
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "creova",
        model: ref,
        parts: [{ type: "text", text: "现在还能调用办公扩展吗？" }],
      })
      const found = (yield* sessions.messages({ sessionID: chat.id }))
        .flatMap((message) => message.parts)
        .find((part) => part.type === "tool" && part.tool === "tool_search")
      expect(found).toMatchObject({
        state: { status: "completed", output: expect.stringContaining("当前项目没有匹配且可派发的能力") },
      })
      yield* llm.tool("task", resume)
      yield* llm.text("已停用办公扩展，原有文件仍然可用。")
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "creova",
        model: ref,
        parts: [{ type: "text", text: "继续原办公任务。" }],
      })
      expect(
        (yield* sessions.messages({ sessionID: chat.id })).some((message) =>
          message.parts.some(
            (part) =>
              part.type === "tool" && part.state.status === "error" && part.state.error.includes("Unknown agent type"),
          ),
        ),
      ).toBe(true)
      // A different directory can update the shared ledger without this client reloading.
      PluginStorage.setEnabled(officePluginID, "global", true)
      expect(yield* agents.get(officeCoordinator)).toMatchObject({ mode: "primary" })
      PluginStorage.setEnabled(officePluginID, "global", false)
      expect(yield* agents.get(officeCoordinator)).toBeUndefined()
      expect((yield* runtime.get).state(officePluginID, "global")?.status).toBe("disabled")
      yield* runtime.setEnabled(office, true)
      yield* Effect.promise(removeOfficeArchive)
      expect(yield* agents.get(officeCoordinator)).toBeUndefined()
      expect((yield* sessions.children(chat.id)).some((item) => item.id === children[0].id)).toBe(true)
      expect(yield* Effect.promise(() => Bun.file(path.join(dir, "quarterly.docx")).exists())).toBe(true)
    }),
  { git: true },
  90_000,
)

const operationsArchive = process.env.NOVAWAY_OPERATIONS_ARCHIVE
;(operationsArchive && officeArchive ? marketplace.instance : marketplace.instance.skip)(
  "Creova dispatches Office and operations requests in one project conversation",
  () =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig(providerCfg)
      const runtime = yield* PluginRuntimeService.Service
      const agents = yield* AgentSvc.Service
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const operations = "com.novaway.operations-suite"
      const coordinator = "operations-suite_pulse-orchestrator"
      yield* Effect.acquireRelease(
        Effect.promise(() => installOfficeArchive(officeArchive!)),
        () => Effect.promise(removeOfficeArchive),
      )
      yield* Effect.acquireRelease(
        Effect.promise(() => installWorkbenchArchive(operationsArchive!, operations)),
        () => Effect.promise(() => removeWorkbenchArchive(operations)),
      )
      const discovered = yield* Effect.promise(() =>
        PluginHost.inspect({
          config: Global.Path.config,
          home: Global.Path.home,
          directory: dir,
          worktree: dir,
          builtin: "",
          cache: Global.Path.cache,
        }),
      )
      for (const id of [officePluginID, "operations-suite"]) {
        const item = discovered.instances.find((instance) => instance.id === id)
        if (!item) throw new Error("Missing workbench " + id)
        expect(item.status, JSON.stringify(item.issues)).toBe("installed")
        yield* runtime.setEnabled(item, true)
      }
      expect(yield* agents.get(coordinator)).toMatchObject({ mode: "primary", options: { modeGroup: "operations" } })
      const parent = yield* sessions.create({ title: "季度经营", permissionMode: "bypassPermissions" })
      const work = [
        { agent: officeCoordinator, text: "把季度记录整理为会议纪要草稿", result: "季度纪要草稿已整理" },
        { agent: coordinator, text: "为这次季度复盘规划公众号选题，不发布", result: "运营建议为季度复盘专题" },
      ]
      for (const turn of work) {
        const start = yield* llm.calls
        yield* llm.tool("task", {
          description: turn.text,
          prompt: "仅提供草稿，禁止对外发布。",
          subagent_type: turn.agent,
          background: false,
        })
        yield* llm.text(turn.result)
        yield* llm.text("已核对。" + turn.result)
        const response = yield* prompt.prompt({
          sessionID: parent.id,
          agent: "creova",
          model: ref,
          parts: [{ type: "text", text: turn.text }],
        })
        expect(response.info).toMatchObject({ sessionID: parent.id, agent: "creova" })
        const hits = (yield* llm.hits).slice(start)
        expect(JSON.stringify(hits[0]?.body)).toContain(officeCoordinator)
        expect(JSON.stringify(hits[0]?.body)).toContain(coordinator)
        expect(JSON.stringify(hits[1]?.body.messages)).toContain(turn.text)
        expect(JSON.stringify(hits.at(-1)?.body.messages)).toContain(turn.result)
        const child = (yield* sessions.children(parent.id)).find((item) => item.agent === turn.agent)
        expect(child).toMatchObject({ parentID: parent.id, directory: dir })
      }
      expect(yield* sessions.children(parent.id)).toHaveLength(2)
      // A single request, two dependent business actions. An older package without a specialist
      // declaration is already covered by the two legacy coordinator turns above.
      const writer = "office-suite_document"
      if (!(yield* agents.get(writer))?.options.businessCapability) return
      const project = yield* sessions.create({ title: "经营结果与运营初稿", permissionMode: "bypassPermissions" })
      const start = yield* llm.calls
      const material = "华北 100 万元、华南 112 万元。先汇总到 Word，再按核对后的数据起草公众号选题，不发布。"
      const checked = "已核对总额为 212 万元"
      const file = "季度 经营复盘.docx"
      const handoff = "根据核对结果（" + checked + "，见 " + file + "）仅拟一个公众号选题，禁止发布。"
      yield* llm.tool("task", {
        description: "整理 Word",
        prompt: "汇总本轮材料并回读核对",
        subagent_type: writer,
        background: false,
      })
      yield* llm.tool("office_document_create", {
        filePath: file,
        title: "经营汇总",
        sections: [{ heading: "销售", text: "华北 100 万元、华南 112 万元，合计 212 万元。" }],
      })
      yield* llm.tool("office_document_read", { filePath: file })
      yield* llm.text(checked)
      yield* llm.tool("task", {
        description: "公众号初稿",
        prompt: handoff,
        subagent_type: coordinator,
        background: false,
      })
      yield* llm.tool("skill", { name: "operations-suite_media-ops" })
      yield* llm.tool("operations-suite_workbench-status", {})
      yield* llm.text("选题草稿《212 万元背后的两地协作》，未发布。")
      yield* llm.text("已核对经营汇总及选题草稿，未发布。")
      const response = yield* prompt.prompt({
        sessionID: project.id,
        model: ref,
        parts: [
          { type: "text", text: material },
          { type: "text", synthetic: true, text: "仅此轮使用的资料编号 NW-7128" },
        ],
      })
      expect(response.info).toMatchObject({ sessionID: project.id, agent: "creova" })
      const hits = (yield* llm.hits).slice(start)
      expect(JSON.stringify(hits[4]?.body.messages).includes(checked)).toBe(true)
      expect(JSON.stringify(hits[4]?.body.messages).includes(file)).toBe(true)
      expect(JSON.stringify(hits[5]?.body.messages).includes(handoff)).toBe(true)
      expect(JSON.stringify(hits.at(-1)?.body.messages).includes("212 万元背后的两地协作")).toBe(true)
      const tasks = (yield* sessions.messages({ sessionID: project.id }))
        .flatMap((item) => item.parts)
        .filter((part) => part.type === "tool" && part.tool === "task")
      expect(tasks).toMatchObject([
        { state: { status: "completed", metadata: { businessCapability: { group: "office" }, writtenFiles: [file] } } },
        { state: { status: "completed", metadata: { businessCapability: { group: "operations" }, writtenFiles: [] } } },
      ])
      const workers = yield* sessions.children(project.id)
      expect(workers.map((item) => item.agent).sort()).toEqual([writer, coordinator])
      expect(workers.every((item) => item.directory === dir)).toBe(true)
      const operationsWorker = workers.find((item) => item.agent === coordinator)!
      const tools = (yield* sessions.messages({ sessionID: operationsWorker.id }))
        .flatMap((item) => item.parts)
        .flatMap((part) =>
          part.type === "tool"
            ? [[part.tool, part.state.status, part.state.status === "error" ? part.state.error : ""]]
            : [],
        )
      expect(tools).toEqual([
        ["skill", "completed", ""],
        ["operations-suite_workbench-status", "completed", ""],
      ])

      // A fresh operations worker on the next turn gets the referenced Word file,
      // without the previous turn's attachments or other restricted project files.
      yield* Effect.promise(() => Bun.write(path.join(dir, "private.txt"), "受限附件编号 NW-3694"))
      yield* sessions.setPermission({
        sessionID: project.id,
        permission: [{ permission: "read", pattern: "private.txt", action: "deny" }],
      })
      const followUp = yield* llm.calls
      yield* llm.tool("task", {
        description: "从上轮文档起草导语",
        prompt: '仅按获准材料写导语，参考 @"' + file + '"、@private.txt。',
        subagent_type: coordinator,
        background: false,
      })
      yield* llm.text("导语草稿已完成，未发布。")
      yield* llm.text("已收到导语草稿。")
      const next = yield* prompt.prompt({
        sessionID: project.id,
        model: ref,
        parts: [{ type: "text", text: "用上轮 Word 的数字为公众号写导语，不发布。" }],
      })
      expect(next.info).toMatchObject({ sessionID: project.id, agent: "creova" })
      const resumed = (yield* llm.hits).slice(followUp)
      expect(resumed).toHaveLength(3)
      expect(JSON.stringify(resumed[0]?.body.messages)).toContain(file)
      const worker = JSON.stringify(resumed[1]?.body.messages)
      expect(worker).toContain("office:docx")
      expect(worker).toContain("华北 100 万元、华南 112 万元，合计 212 万元。")
      expect(worker).not.toContain("NW-7128")
      expect(worker).not.toContain("NW-3694")
      expect(worker).toContain("未附加项目文件")
      expect(resumed[1]?.headers["x-session-affinity"]).not.toBe(operationsWorker.id)
      expect(JSON.stringify(resumed[2]?.body.messages)).toContain("导语草稿已完成")
    }),
  { git: true },
  90_000,
)

// Wait for a session's runner to enter a busy state. SessionStatus is flipped to
// "busy" inside Runner.startShell's modifyEffect at the same moment the runner
// is registered, so this is a deterministic readiness signal — cancel can't
// no-op once we observe it.
const waitForBusy = (sessionID: SessionID, duration: Duration.Input = "2 seconds") =>
  pollWithTimeout(
    Effect.gen(function* () {
      const status = yield* SessionStatus.Service
      const s = yield* status.get(sessionID)
      return s.type === "busy" ? (true as const) : undefined
    }),
    `session ${sessionID} never became busy`,
    duration,
  )

const hasBash = Effect.sync(() => Bun.which("bash") !== null)

const deferredAsPromise = <A>(deferred: Deferred.Deferred<A>): PromiseLike<A> => ({
  then: (onfulfilled, onrejected) => {
    Effect.runFork(
      Deferred.await(deferred).pipe(
        Effect.match({
          onFailure: (error) => {
            onrejected?.(error)
          },
          onSuccess: (value) => {
            onfulfilled?.(value)
          },
        }),
      ),
    )
    return deferredAsPromise(deferred) as PromiseLike<never>
  },
})

function defer<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const succeedVoid = (deferred: Deferred.Deferred<void>) => {
  Effect.runSync(Deferred.succeed(deferred, void 0).pipe(Effect.ignore))
}

const user = Effect.fn("test.user")(function* (sessionID: SessionID, text: string) {
  const session = yield* Session.Service
  const msg = yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "user",
    sessionID,
    agent: "build",
    model: ref,
    time: { created: Date.now() },
  })
  yield* session.updatePart({
    id: PartID.ascending(),
    messageID: msg.id,
    sessionID,
    type: "text",
    text,
  })
  return msg
})

const seed = Effect.fn("test.seed")(function* (sessionID: SessionID, opts?: { finish?: string }) {
  const session = yield* Session.Service
  const msg = yield* user(sessionID, "hello")
  const assistant: MessageV2.Assistant = {
    id: MessageID.ascending(),
    role: "assistant",
    parentID: msg.id,
    sessionID,
    mode: "build",
    agent: "build",
    cost: 0,
    path: { cwd: "/tmp", root: "/tmp" },
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ref.modelID,
    providerID: ref.providerID,
    time: { created: Date.now() },
    ...(opts?.finish ? { finish: opts.finish } : {}),
  }
  yield* session.updateMessage(assistant)
  yield* session.updatePart({
    id: PartID.ascending(),
    messageID: assistant.id,
    sessionID,
    type: "text",
    text: "hi there",
  })
  return { user: msg, assistant }
})

const seedFailedReview = Effect.fn("test.seedFailedReview")(function* (parentID: SessionID, verdict: "PARTIAL" | "FAIL") {
  const sessions = yield* Session.Service
  // Simulate a verifier finishing after the worker writes its file.
  const child = yield* sessions.create({ parentID, agent: "verification", title: "Check welcome message" })
  const review = yield* seed(child.id, { finish: "stop" })
  yield* sessions.updateMessage({
    ...review.assistant,
    agent: "verification",
    time: { ...review.assistant.time, completed: Date.now() + 60_000 },
  })
  yield* sessions.updatePart({
    id: PartID.ascending(),
    sessionID: child.id,
    messageID: review.assistant.id,
    type: "text",
    text: "### Check: greeting missing\nResult: FAIL\nVERDICT: " + verdict,
  })
})

const addSubtask = (sessionID: SessionID, messageID: MessageID, model = ref) =>
  Effect.gen(function* () {
    const session = yield* Session.Service
    yield* session.updatePart({
      id: PartID.ascending(),
      messageID,
      sessionID,
      type: "subtask",
      prompt: "look into the cache key path",
      description: "inspect bug",
      agent: "general",
      model,
    })
  })

const boot = Effect.fn("test.boot")(function* (input?: { title?: string }) {
  const config = yield* Config.Service
  const prompt = yield* SessionPrompt.Service
  const run = yield* SessionRunState.Service
  const sessions = yield* Session.Service
  yield* config.get()
  const chat = yield* sessions.create(input ?? { title: "Pinned" })
  return { prompt, run, sessions, chat }
})

test("workflow turn anchor ignores synthetic user continuation messages", () => {
  const sessionID = SessionID.make("ses_turn_anchor")
  const message = (id: string, synthetic: boolean): MessageV2.WithParts => ({
    info: {
      id: MessageID.make(id),
      sessionID,
      role: "user",
      time: { created: Date.now() },
      agent: "build",
      model: ref,
    },
    parts: [
      {
        id: PartID.ascending(),
        sessionID,
        messageID: MessageID.make(id),
        type: "text",
        text: id,
        synthetic,
      },
    ],
  })
  const actual = message("msg_actual", false)
  const continuation = message("msg_synthetic", true)
  expect(SessionTurn.latestUser([actual, continuation])?.info.id).toBe(actual.info.id)
  expect(SessionTurn.latestUser([continuation])).toBeUndefined()
})

test("empty plan reply guard only catches short plan-only responses", () => {
  expect(SessionPrompt.isEmptyPlanReply("我会先按区域梳理现有实现，然后给出优化方案。")).toBe(true)
  expect(
    SessionPrompt.isEmptyPlanReply("I'll first inspect the implementation and then report the concrete findings."),
  ).toBe(true)
  expect(SessionPrompt.isEmptyPlanReply("我会先检查当前实现。建议统一使用同一套 provider 请求构造。")).toBe(false)
  expect(SessionPrompt.isEmptyPlanReply("你更希望我优先处理桌面版还是 Web 版？")).toBe(false)
  expect(SessionPrompt.isEmptyPlanReply("建议先对比已安装版与开发版的 API 请求地址。")).toBe(false)
})

// Loop semantics

it.instance(
  "loop exits immediately when last assistant has stop finish",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      yield* seed(chat.id, { finish: "stop" })

      const result = yield* prompt.loop({ sessionID: chat.id })
      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") expect(result.info.finish).toBe("stop")
      expect(yield* llm.calls).toBe(0)
    }),
  { git: true },
)

for (const mode of ["before", "rewrite", "replace", "delete", "unrelated", "restored", "legacy", "tail"] as const) it.instance(
  "goal review detects external file changes: " + mode,
  () => Effect.gen(function* () {
    const server = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const goal = yield* Goal.Service
    const chat = yield* sessions.create({ title: "File review", permissionMode: "bypassPermissions" })
    const created = yield* goal.create({ sessionId: chat.id, status: "in_progress", title: "Read greeting" })
    const filePath = path.join(server.dir, "greeting.txt")
    const other = path.join(server.dir, "second.txt")
    const time = new Date(1700000000000)
    const padding = mode === "tail" ? ("x".repeat(500) + "\n").repeat(2000) : ""
    yield* Effect.promise(() => Bun.write(filePath, padding + "alpha"))
    yield* Effect.promise(() => utimes(filePath, time, time))
    const gate = defer<void>()
    const report = {
      id: "chatcmpl-files", object: "chat.completion", model: "test-model", created: Math.floor(Date.now() / 1000),
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify({
        goalMet: true, reasoning: "Checked greeting", completedGoalIds: [created.id],
      }) } }],
    }
    yield* server.llm.tool("read", { filePath })
    const recovered = mode === "restored" || mode === "legacy" || mode === "tail"
    const early = mode === "before" || recovered
    if (early) yield* server.llm.hold("The greeting is alpha.", gate.promise)
    if (!early) {
      yield* server.llm.text("The greeting is alpha.")
      yield* server.llm.pushMatch((hit) => hit.body.response_format !== undefined, {
        type: "json", wait: gate.promise, body: report,
      })
    }
    if (mode === "delete") yield* server.llm.text("Still alpha.")
    if (mode === "replace" || mode === "rewrite" || early) {
      yield* server.llm.tool("read", mode === "tail" ? { filePath, offset: 2001 } : { filePath })
      yield* server.llm.text("The greeting is bravo.")
      yield* server.llm.jsonMatch((hit) => hit.body.response_format !== undefined, report)
    }
    const running = yield* prompt.prompt({
      sessionID: chat.id, agent: "build", goalExecution: { goalId: created.id, maxIterations: 1 },
      parts: [{ type: "text", text: "Read greeting.txt and report the current greeting." }],
    }).pipe(Effect.forkChild)
    const initial = early ? 2 : 3
    yield* awaitWithTimeout(server.llm.wait(initial), "held request did not start", "15 seconds")
    if (mode === "delete") yield* Effect.promise(() => unlink(filePath))
    if (mode === "rewrite" || early) yield* Effect.promise(() => Bun.write(filePath, padding + "bravo"))
    if (mode === "legacy") {
      const messages = yield* sessions.messages({ sessionID: chat.id })
      const part = messages.flatMap((message) => message.parts).find((part) => part.type === "tool" && part.tool === "read")
      if (part?.type !== "tool" || part.state.status !== "completed") throw new Error("missing read")
      yield* sessions.updatePart({ ...part, state: { ...part.state, metadata: {} } })
    }
    if (mode === "rewrite" || recovered) yield* Effect.promise(() => utimes(filePath, time, time))
    if (recovered) yield* (yield* ReadState.Service).clear(chat.id)
    if (mode === "unrelated" || mode === "replace") yield* Effect.promise(() => Bun.write(other, "bravo"))
    if (mode === "replace") {
      yield* Effect.promise(() => utimes(other, time, time))
      yield* Effect.promise(() => rename(other, filePath))
    }
    gate.resolve(undefined)
    yield* Fiber.join(running)
    const hits = yield* server.llm.hits
    const saved = yield* goal.get({ sessionId: chat.id, goalId: created.id })
    expect(saved?.status).toBe(mode === "delete" ? "paused" : "completed")
    expect(hits).toHaveLength(initial + (mode === "unrelated" ? 0 : mode === "delete" ? 1 : 3))
    if (mode !== "unrelated") expect(JSON.stringify(hits[initial].body)).toContain("验收时发现文件已变化")
    if (hits.length === initial + 3) {
      if (mode === "tail") expect(JSON.stringify(hits[initial + 1].body)).toContain("2001: bravo")
      expect(JSON.stringify(hits.at(-1)!.body)).toContain("bravo")
      expect(JSON.stringify(hits.at(-1)!.body)).not.toContain("alpha")
    }
    if (mode === "delete") {
      yield* server.llm.tool("read", { filePath: server.dir })
      yield* server.llm.text("The greeting file is now missing.")
      yield* server.llm.jsonMatch((hit) => hit.body.response_format !== undefined, report)
      yield* prompt.prompt({
        sessionID: chat.id, goalExecution: { goalId: created.id, maxIterations: 1 }, goalResumeOnly: true, parts: [],
      })
      const resumed = yield* server.llm.hits
      expect(resumed).toHaveLength(7)
      expect(JSON.stringify(resumed[4].body)).toContain("验收时发现文件已变化")
      expect(JSON.stringify(resumed[6].body)).not.toContain("alpha")
      expect((yield* goal.get({ sessionId: chat.id, goalId: created.id }))?.status).toBe("completed")
    }
  }),
  { git: true },
  60_000,
)

for (const mode of [
  "failed", "repaired", "unrelated", "churn", "revised-pass", "revised-repair", "added-pass", "added-repair",
] as const) it.instance(
  "goal review handles concurrent evidence changes: " + mode,
  () => Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const goal = yield* Goal.Service
    const chat = yield* sessions.create({ title: "Review race" })
    const created = yield* goal.create({ sessionId: chat.id, title: "Review greeting", status: "in_progress" })
    const child = yield* sessions.create({ parentID: mode === "unrelated" ? undefined : chat.id, title: "Worker" })
    const worker = yield* sessions.create({ parentID: child.id, title: "Nested worker" })
    const message = yield* seed(worker.id, { finish: "stop" })
    const part = { id: PartID.ascending(), messageID: message.assistant.id, sessionID: worker.id }
    yield* sessions.updatePart({ ...part, type: "text", text: "original" })
    yield* llm.text("The greeting is ready.")
    const revised = mode === "revised-pass" || mode === "revised-repair"
    const added = mode === "added-pass" || mode === "added-repair"
    const todo = yield* Todo.Service
    const resume = defer<void>()
    if (added) yield* llm.pushMatch((hit) => hit.body.response_format === undefined,
      reply().wait(resume.promise).text("Checked the new item.").stop())
    const gates = Array.from({ length: mode === "churn" ? 3 : mode === "repaired" || revised || added ? 2 : 1 }, () => defer<void>())
    for (const [index, gate] of gates.entries()) {
      const pass = (mode !== "repaired" && mode !== "revised-repair" && mode !== "added-repair") || index > 0
      yield* llm.pushMatch((hit) => hit.body.response_format !== undefined, {
        type: "json", wait: gate.promise,
        body: {
          id: "chatcmpl-judge-" + index, object: "chat.completion", model: "test-model",
          created: Math.floor(Date.now() / 1000),
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify({
            goalMet: pass, reasoning: "Reviewed", completedGoalIds: pass ? [created.id] : [],
            nextAction: pass ? undefined : "Rewrite greeting",
          }) } }],
        },
      })
    }
    const running = yield* prompt.prompt({
      sessionID: chat.id, agent: "build", goalExecution: { goalId: created.id, maxIterations: 1 },
      parts: [{ type: "text", text: "Review greeting" }],
    }).pipe(Effect.forkChild)
    for (const [index, gate] of gates.entries()) {
      yield* awaitWithTimeout(llm.wait(index + 2 + (added ? index : 0)), "judge did not start", "15 seconds")
      if (added) {
        if (!index) {
          yield* todo.add({ sessionID: chat.id, goalId: created.id, content: "Check greeting punctuation" })
          gate.resolve(undefined)
          yield* awaitWithTimeout(llm.wait(3), "new work did not start", "15 seconds")
          yield* todo.updateSingle({ sessionID: chat.id, position: 0, status: "completed" })
          resume.resolve(undefined)
          continue
        }
      } else if (revised) {
        if (!index) yield* goal.update({
          sessionId: chat.id, goalId: created.id, description: "Keep the existing greeting unchanged",
        })
      } else if (mode === "failed") {
        const at = Date.now()
        for (const call of [
          { tool: "write", input: { filePath: "welcome.txt" }, output: "written" },
          { tool: "bash", input: { command: "bun test" }, output: "0 pass\n1 fail" },
        ]) yield* sessions.updatePart({
          ...part, id: PartID.ascending(), type: "tool", tool: call.tool, callID: PartID.ascending(),
          state: { status: "completed", input: call.input, title: call.tool, output: call.output,
            metadata: { exit: 0 }, time: { start: at, end: at } },
        })
      } else if (mode !== "repaired" || !index) {
        yield* sessions.updatePart({ ...part, type: "text", text: "updated " + index })
      }
      gate.resolve(undefined)
    }
    yield* Fiber.join(running)
    const saved = yield* goal.get({ sessionId: chat.id, goalId: created.id })
    expect(saved?.status).toBe(mode === "failed" ? "paused" : mode === "churn" ? "blocked" : "completed")
    if (mode === "failed") expect(saved?.stop?.detail).toContain("复测")
    if (mode === "churn") expect(saved?.stop?.detail).toContain("持续变化")
    const hits = yield* llm.hits
    expect(hits).toHaveLength(gates.length + (added ? 2 : 1))
    expect(hits.filter((hit) => hit.body.response_format === undefined)).toHaveLength(added ? 2 : 1)
    if (added) {
      expect(JSON.stringify(hits[2].body)).toContain("Check greeting punctuation")
      expect(JSON.stringify(hits)).not.toContain("Rewrite greeting")
    }
    if (revised) {
      expect(JSON.stringify(hits.at(-1)?.body)).toContain("Keep the existing greeting unchanged")
      expect(JSON.stringify(hits)).not.toContain("Rewrite greeting")
    }
  }),
  { git: true },
  60_000,
)

it.instance(
  "progress inquiry cannot finish or advance an automatic goal",
  () => Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => ({
      ...providerCfg(url), goal: { enabled: true, max_iterations: 1 },
    }))
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const goal = yield* Goal.Service
    const todo = yield* Todo.Service
    const chat = yield* sessions.create({ title: "Goal status" })
    const active = yield* goal.create({
      sessionId: chat.id, title: "Verify exports", status: "in_progress", successCriteria: ["Export works"],
    })
    yield* todo.add({ sessionID: chat.id, goalId: active.id, content: "Inspect export result" })
    yield* llm.text("Export is pending.")
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "进度如何？" }] })
    expect(yield* llm.calls).toBe(1)
    expect(JSON.stringify((yield* llm.hits)[0].body)).toContain("Inspect export result")
    expect((yield* goal.get({ goalId: active.id, sessionId: chat.id }))?.status).toBe("in_progress")
  }),
  { git: true },
  30_000,
)

it.instance(
  "automatic goal execution claims and releases a lease without an explicit goalExecution input",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({
        ...providerCfg(url),
        goal: { enabled: true, max_iterations: 1 },
      }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const chat = yield* sessions.create({ title: "Automatic goal lease" })
      const unrelated = yield* goal.create({
        sessionId: chat.id, title: "Unrelated queued objective", successCriteria: ["Foreign acceptance rule"],
      })
      const todo = yield* Todo.Service
      yield* todo.add({ sessionID: chat.id, goalId: unrelated.id, content: "Foreign checklist item" })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Verify the automatic goal lease",
        status: "in_progress",
        successCriteria: ["The goal is verified"],
      })
      yield* llm.textMatch((hit) => hit.body.response_format === undefined, "The goal is verified with evidence.")
      yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
        id: "chatcmpl-auto-goal-judge",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "test-model",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({
                goalMet: true,
                reasoning: "The evidence verifies the success criterion.",
                checks: [{ criterion: goalCriteria(created)[0].id, quote: "verified with evidence" }],
                completedGoalIds: [created.id],
              }),
            },
            finish_reason: "stop",
          },
        ],
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        parts: [{ type: "text", text: "Verify the goal" }],
      })

      expect(yield* llm.calls).toBe(2)
      const first = JSON.stringify((yield* llm.hits)[0].body)
      expect(first).toContain(goalCriteria(created)[0].id)
      expect(first).not.toContain("Unrelated queued objective")
      expect(first).not.toContain("Foreign acceptance rule")
      expect(first).not.toContain("Foreign checklist item")
      expect((yield* goal.get({ goalId: unrelated.id, sessionId: chat.id }))?.status).toBe("pending")
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("completed")
      expect(Database.use((db) => db.select({ owner: GoalTable.run_owner }).from(GoalTable)
        .where(eq(GoalTable.id, created.id)).get())?.owner).toBeNull()
    }),
  { git: true },
  30_000,
)

it.instance(
  "goal execution accepts verified completion on the last allowed continuation",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const chat = yield* sessions.create({
        title: "Goal iteration",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* goal.create({ sessionId: chat.id, title: "Unrelated pending objective" })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Complete the task",
        status: "in_progress",
        description: "Verify archived exports",
        successCriteria: ["The task is verified"],
      })

      yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
        id: "chatcmpl-judge",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "test-model",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({
                goalMet: false,
                reasoning: "The first response does not verify the success criterion.",
                nextAction: "Verify the task with a concrete check.",
                completedGoalIds: [],
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 30, total_tokens: 40 },
      })
      for (let attempt = 0; attempt < 3; attempt++) {
        yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
          id: "chatcmpl-judge",
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: "test-model",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: JSON.stringify({
                  goalMet: true,
                  reasoning: "The follow-up verifies the success criterion.",
                  checks: [{ criterion: goalCriteria(created)[0].id, quote: "Verification passed" }],
                  completedGoalIds: [created.id],
                }),
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 30, total_tokens: 40 },
        })
      }
      yield* llm.textMatch((hit) => hit.body.response_format === undefined, "First attempt; no verification yet")
      yield* llm.textMatch((hit) => hit.body.response_format === undefined, "Verification passed")
      const result = yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        goalExecution: { goalId: created.id, maxIterations: 1 },
        parts: [{ type: "text", text: "Complete the task" }],
      })

      const hits = yield* llm.hits
      expect(hits.filter((hit) => hit.body.response_format !== undefined)).toHaveLength(2)
      for (const hit of hits) {
        expect(JSON.stringify(hit.body)).toContain("Verify archived exports")
        expect(JSON.stringify(hit.body)).not.toContain("Unrelated pending objective")
      }
      expect(result.info.role).toBe("assistant")
      const messages = yield* sessions.messages({ sessionID: chat.id })
      expect(messages.filter((message) => message.info.role === "user")).toHaveLength(1)
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("completed")
    }),
  { git: true },
  30_000,
)

it.instance(
  "goal execution stops at the iteration budget when the judge keeps the goal incomplete",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const chat = yield* sessions.create({
        title: "Goal iteration budget",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Complete the task",
        status: "in_progress",
        successCriteria: ["The task is verified"],
      })
      for (let index = 0; index < 6; index++) {
        yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
          id: "chatcmpl-judge",
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: "test-model",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: JSON.stringify({
                  goalMet: false,
                  reasoning: "The evidence does not verify the success criterion.",
                  nextAction: "Perform a verifiable check.",
                  completedGoalIds: [created.id],
                }),
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 30, total_tokens: 40 },
        })
      }
      for (let index = 0; index < 3; index++) {
        yield* llm.textMatch((hit) => hit.body.response_format === undefined, `Attempt ${index + 1}`)
      }

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        goalExecution: { goalId: created.id, maxIterations: 2 },
        parts: [{ type: "text", text: "Complete the task" }],
      })

      expect(yield* llm.calls).toBe(6)
      expect(yield* llm.pending).toBe(3)
      expect(
        (yield* sessions.messages({ sessionID: chat.id })).filter((message) => message.info.role === "user"),
      ).toHaveLength(1)
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("paused")
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.stop?.reason).toBe("iteration_limit")
      yield* goal.update({ goalId: created.id, sessionId: chat.id, status: "in_progress" })
      expect(yield* goal.claimRun({ goalId: created.id, sessionId: chat.id, owner: "next-run" })).toBe(true)
    }),
  { git: true },
  30_000,
)

it.instance(
  "interactive Goal survives a bounded multi-round continuation soak with stable accounting",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({
        ...providerCfg(url),
        memory: { enabled: false },
        evolution: { enabled: false },
      }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const chat = yield* sessions.create({ title: "Interactive Goal bounded soak" })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Complete twelve verification rounds",
        status: "in_progress",
        successCriteria: ["The loop remains bounded and every continuation is accounted"],
      })
      const rounds = 12
      for (let round = 0; round <= rounds; round++) {
        yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
          id: `chatcmpl-goal-soak-judge-${round}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: "test-model",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: JSON.stringify({
                  goalMet: false,
                  reasoning: `Verification round ${round + 1} still needs one more check.`,
                  nextAction: `Perform verification round ${round + 1}.`,
                  completedGoalIds: [],
                }),
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
        })
      }
      for (let attempt = 0; attempt <= rounds; attempt++) {
        yield* llm.textMatch((hit) => hit.body.response_format === undefined, `Checkpoint response ${attempt}`, {
          usage: { input: 20, output: 10 },
        })
      }

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        goalExecution: { goalId: created.id, maxIterations: rounds, maxTokens: 100_000, maxActiveMs: 60 * 60 * 1_000 },
        parts: [{ type: "text", text: "Complete the twelve-round verification soak." }],
      })

      expect(yield* llm.calls).toBe(rounds * 2 + 2)
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("paused")
      expect(Database.use((db) => db.select({ owner: GoalTable.run_owner }).from(GoalTable)
        .where(eq(GoalTable.id, created.id)).get()?.owner)).toBeNull()

      const userMessages = (yield* sessions.messages({ sessionID: chat.id })).filter(
        (message) => message.info.role === "user",
      )
      expect(userMessages).toHaveLength(1)
      const turns = (yield* llm.hits).filter((hit) => hit.body.response_format === undefined)
      for (let round = 0; round < rounds; round++) {
        expect(JSON.stringify(turns[round + 1]?.body)).toContain(`Perform verification round ${round + 1}.`)
      }
      const budget = Database.use((db) => db.select().from(GoalBudgetTable).all()).find(
        (row) => row.goal_id === created.id,
      )
      expect(budget?.turns).toBe(rounds)
      expect(budget?.tokens).toBeGreaterThanOrEqual(rounds * 30)
    }),
  { git: true },
  90_000,
)

it.instance(
  "goal blocks only after three consecutive identical obstacles and starts fresh after resume",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const chat = yield* sessions.create({ title: "Blocked goal" })
      const created = yield* goal.create({ sessionId: chat.id, title: "Check export", status: "in_progress" })
      const key = { sessionId: chat.id, goalId: created.id }
      const goalExecution = { goalId: created.id, maxIterations: 8, maxTokens: 100000 }
      for (const [index, blocker] of [
        "waiting",
        "waiting",
        undefined,
        "offline",
        "offline",
        "offline",
        "offline",
        undefined,
      ].entries()) {
        const done = index === 7
        yield* llm.textMatch((hit) => hit.body.response_format === undefined, done ? "Verified" : "Checked export")
        yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
          id: "chatcmpl-blocked",
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: "test-model",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: JSON.stringify({
                  goalMet: done,
                  reasoning: "Checked",
                  nextAction: "Check again",
                  blocker,
                  completedGoalIds: done ? [created.id] : [],
                }),
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        })
      }
      yield* prompt.prompt({ sessionID: chat.id, goalExecution, parts: [{ type: "text", text: "Check export" }] })
      expect(yield* llm.calls).toBe(12)
      expect(yield* goal.get(key)).toMatchObject({ status: "blocked", stop: { reason: "blocked", detail: "offline" } })
      const work = (yield* llm.hits).filter((hit) => hit.body.response_format === undefined)
      expect(work.map((hit) => JSON.stringify(hit.body).includes("The same obstacle was reported twice.")))
        .toEqual([false, false, true, false, false, true])
      expect((yield* goal.get(key))?.usage).toMatchObject({ turns: 5, maxTokens: 100000 })
      yield* prompt.prompt({ sessionID: chat.id, goalExecution, goalResumeOnly: true, parts: [] })
      expect((yield* goal.get(key))?.status).toBe("completed")
      expect((yield* goal.get(key))?.stop).toBeUndefined()
      expect(
        (yield* sessions.messages({ sessionID: chat.id })).filter((item) => item.info.role === "user"),
      ).toHaveLength(1)
    }),
  { git: true },
  60000,
)

it.instance(
  "goal execution pauses when the initial assistant turn fails",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const chat = yield* sessions.create({
        title: "Goal execution failure",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Complete the task",
        status: "in_progress",
        successCriteria: ["The task is verified"],
      })
      yield* llm.pushMatch((hit) => hit.body.response_format === undefined, {
        type: "http-error",
        status: 500,
        body: { error: { message: "provider unavailable" } },
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        goalExecution: { goalId: created.id, maxIterations: 3 },
        parts: [{ type: "text", text: "Complete the task" }],
      })

      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("paused")
      expect(yield* llm.pending).toBe(0)
    }),
  { git: true },
  30_000,
)

it.instance(
  "goal execution does not continue when the judge request fails",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const chat = yield* sessions.create({
        title: "Goal judge failure",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Complete the task",
        status: "in_progress",
        successCriteria: ["The task is verified"],
      })
      yield* llm.pushMatch(
        (hit) => hit.body.response_format !== undefined,
        { type: "http-error", status: 500, body: { error: { message: "judge unavailable" } } },
        { type: "http-error", status: 500, body: { error: { message: "judge unavailable" } } },
        { type: "http-error", status: 500, body: { error: { message: "judge unavailable" } } },
      )
      yield* llm.textMatch((hit) => hit.body.response_format === undefined, "First attempt")

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        goalExecution: { goalId: created.id, maxIterations: 3 },
        parts: [{ type: "text", text: "Complete the task" }],
      })

      expect(yield* llm.calls).toBe(4)
      expect(yield* llm.pending).toBe(0)
      expect((yield* llm.hits).filter((hit) => hit.body.response_format !== undefined)).toHaveLength(3)
      expect(
        (yield* sessions.messages({ sessionID: chat.id })).filter((message) => message.info.role === "user"),
      ).toHaveLength(1)
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.stop?.reason).toBe("error")
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("paused")
    }),
  { git: true },
  30_000,
)

it.instance(
  "goal execution preserves a cancelled goal when judging reports completion",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const chat = yield* sessions.create({
        title: "Goal cancellation race",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Complete the task",
        status: "in_progress",
        successCriteria: ["The task is verified"],
      })
      yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
        id: "chatcmpl-judge",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "test-model",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({
                goalMet: true,
                reasoning: "The criterion is reported as complete.",
                checks: [{ criterion: goalCriteria(created)[0].id, quote: "Initial attempt" }],
                completedGoalIds: [created.id],
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 30, total_tokens: 40 },
      })
      yield* llm.textMatch((hit) => hit.body.response_format === undefined, "Initial attempt")
      const running = yield* prompt
        .prompt({
          sessionID: chat.id,
          agent: "build",
          goalExecution: { goalId: created.id, maxIterations: 2 },
          parts: [{ type: "text", text: "Complete the task" }],
        })
        .pipe(Effect.forkChild)
      yield* llm.wait(2)
      yield* goal.update({ goalId: created.id, sessionId: chat.id, status: "cancelled" })
      yield* prompt.cancel(chat.id)
      yield* Fiber.await(running)

      expect(yield* llm.calls).toBe(2)
      expect(yield* llm.pending).toBe(0)
      expect((yield* llm.hits).filter((hit) => hit.body.response_format === undefined)).toHaveLength(1)
      expect((yield* llm.hits).filter((hit) => hit.body.response_format !== undefined)).toHaveLength(1)
      expect(
        (yield* sessions.messages({ sessionID: chat.id })).filter((message) => message.info.role === "user"),
      ).toHaveLength(1)
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("cancelled")
    }),
  { git: true },
  30_000,
)

it.instance(
  "goal execution stops and pauses the goal when the token budget is exhausted",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({
        ...providerCfg(url),
        goal: { enabled: true, max_iterations: 5, max_tokens: 10000 },
      }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const chat = yield* sessions.create({
        title: "Goal token budget",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Complete the task",
        status: "in_progress",
        successCriteria: ["The task is verified"],
      })

      yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
        id: "chatcmpl-judge",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "test-model",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({
                goalMet: false,
                reasoning: "Not verified yet.",
                nextAction: "Keep working.",
                completedGoalIds: [],
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 30, total_tokens: 40 },
      })
      yield* llm.textMatch((hit) => hit.body.response_format === undefined, "First attempt")
      yield* llm.textMatch((hit) => hit.body.response_format === undefined, "Second attempt", {
        usage: { input: 100, output: 50 },
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        goalExecution: { goalId: created.id, maxIterations: 5, maxTokens: 10 },
        parts: [{ type: "text", text: "Complete the task" }],
      })

      // 裁判用量已耗尽预算，不再启动续跑。
      expect(yield* llm.calls).toBe(2)
      expect(
        (yield* sessions.messages({ sessionID: chat.id })).filter((message) => message.info.role === "user"),
      ).toHaveLength(1)
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.stop?.reason).toBe("max_tokens")
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("paused")
      const budget = Database.use((db) => db.select().from(GoalBudgetTable).all()).find(
        (row) => row.goal_id === created.id,
      )
      expect(budget?.max_tokens).toBe(10)
      expect(budget?.turns).toBe(0)
      expect(budget?.tokens ?? 0).toBeGreaterThanOrEqual(40)
      yield* prompt.prompt({
        sessionID: chat.id,
        goalResumeOnly: true,
        goalExecution: { goalId: created.id, maxIterations: 5 },
        parts: [],
      })
      expect(yield* llm.calls).toBe(2)
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.stop?.reason).toBe("max_tokens")
    }),
  { git: true },
  30_000,
)

it.instance(
  "goal pause persistence failure is reported without claiming the goal was paused",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const bus = yield* Bus.Service
      const chat = yield* sessions.create({ title: "Goal pause persistence failure" })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Persist a recoverable pause",
        status: "in_progress",
        successCriteria: ["The pause state is persisted"],
      })
      Database.use((db) =>
        db.run(`
          CREATE TRIGGER reject_goal_pause
          BEFORE UPDATE OF status ON goal
          WHEN NEW.id = '${created.id}' AND NEW.status = 'paused'
          BEGIN SELECT RAISE(ABORT, 'pause denied'); END
        `),
      )
      const pauseFailure = defer<string>()
      yield* bus.subscribeCallback(Session.Event.Error, (event) => {
        if (event.properties.sessionID === chat.id) pauseFailure.resolve(JSON.stringify(event.properties.error))
      })
      yield* llm.textMatch((hit) => hit.body.response_format === undefined, "Initial attempt")

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        goalExecution: { goalId: created.id, maxIterations: 1, maxTokens: 0 },
        parts: [{ type: "text", text: "Persist a recoverable pause" }],
      })

      expect(
        yield* awaitWithTimeout(
          Effect.promise(() => pauseFailure.promise),
          "pause failure event was not published",
        ),
      ).toContain("暂停状态未能持久化")
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("in_progress")
      expect(yield* llm.calls).toBe(1)
      Database.use((db) => db.run("DROP TRIGGER reject_goal_pause"))
    }),
  { git: true },
  30_000,
)

it.instance(
  "goal completion persistence failure can be recovered without losing the checkpoint",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({
        ...providerCfg(url),
        goal: { enabled: true, max_iterations: 3 },
      }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const bus = yield* Bus.Service
      const chat = yield* sessions.create({ title: "Goal completion persistence failure" })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Persist verified completion",
        status: "in_progress",
        successCriteria: ["The goal completion is persisted"],
      })
      Database.use((db) =>
        db.run(`
          CREATE TRIGGER reject_goal_completion
          BEFORE UPDATE OF status ON goal
          WHEN NEW.id = '${created.id}' AND NEW.status = 'completed'
          BEGIN SELECT RAISE(ABORT, 'completion denied'); END
        `),
      )
      const persistenceError = defer<string>()
      yield* bus.subscribeCallback(Session.Event.Error, (event) => {
        if (event.properties.sessionID === chat.id) persistenceError.resolve(JSON.stringify(event.properties.error))
      })
      yield* llm.textMatch((hit) => hit.body.response_format === undefined, "The work is complete")
      yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
        id: "chatcmpl-goal-completion-persistence-failure",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "test-model",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({
                goalMet: true,
                reasoning: "The acceptance criterion is satisfied.",
                checks: [{ criterion: goalCriteria(created)[0].id, quote: "The work is complete" }],
                completedGoalIds: [created.id],
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        goalExecution: { goalId: created.id, maxIterations: 3 },
        parts: [{ type: "text", text: "Complete the task" }],
      })

      expect(
        yield* awaitWithTimeout(
          Effect.promise(() => persistenceError.promise),
          "goal completion persistence error was not published",
        ),
      ).toContain("完成状态无法持久化")
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("in_progress")
      expect(yield* llm.calls).toBe(2)
      Database.use((db) => db.run("DROP TRIGGER reject_goal_completion"))
      yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
        id: "chatcmpl-goal-completion-recovery",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "test-model",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({
                goalMet: true,
                reasoning: "The persisted checkpoint contains sufficient completion evidence.",
                checks: [{ criterion: goalCriteria(created)[0].id, quote: "The work is complete" }],
                completedGoalIds: [created.id],
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        goalResumeOnly: true,
        goalExecution: { goalId: created.id, maxIterations: 3 },
        parts: [],
      })

      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("completed")
      expect(yield* llm.calls).toBe(3)
      expect(
        (yield* sessions.messages({ sessionID: chat.id })).filter((message) => message.info.role === "user"),
      ).toHaveLength(1)
    }),
  { git: true },
  30_000,
)

it.instance(
  "goal lease heartbeat renews ownership during a long-running assistant request",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const chat = yield* sessions.create({ title: "Goal lease heartbeat" })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Keep ownership while working",
        status: "in_progress",
        successCriteria: ["Finish without losing the lease"],
      })
      const releaseRequest = defer<void>()
      yield* llm.hold("The work is now verifiable.", releaseRequest.promise)
      yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
        id: "chatcmpl-goal-heartbeat-judge",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "test-model",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({
                goalMet: true,
                reasoning: "The completed work satisfies the criterion.",
                checks: [{ criterion: goalCriteria(created)[0].id, quote: "The work is now verifiable." }],
                completedGoalIds: [created.id],
              }),
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      })

      const running = yield* prompt
        .prompt({
          sessionID: chat.id,
          goalExecution: { goalId: created.id, maxIterations: 2 },
          parts: [{ type: "text", text: "Keep working until the criterion is met." }],
        })
        .pipe(Effect.forkChild)
      yield* awaitWithTimeout(
        llm.wait(1),
        "goal assistant request did not start",
        "10 seconds",
      )
      const initialLeaseUntil = Database.use((db) =>
        db
          .select({ run_lease_until: GoalTable.run_lease_until })
          .from(GoalTable)
          .where(eq(GoalTable.id, created.id))
          .get()
          ?.run_lease_until?.getTime(),
      )
      if (initialLeaseUntil === undefined || initialLeaseUntil <= Date.now()) {
        throw new Error("goal run did not acquire a lease before starting the assistant request")
      }

      const renewedLease = yield* pollWithTimeout(
        Effect.sync(() => {
          const current = Database.use((db) =>
            db
              .select({ run_owner: GoalTable.run_owner, run_lease_until: GoalTable.run_lease_until })
              .from(GoalTable)
              .where(eq(GoalTable.id, created.id))
              .get(),
          )
          if (!current?.run_owner || !current.run_lease_until) return undefined
          return current.run_lease_until.getTime() > initialLeaseUntil + 10_000
            ? current.run_lease_until.getTime()
            : undefined
        }),
        "goal lease heartbeat did not extend the active lease",
        "50 seconds",
      )
      expect(renewedLease).toBeGreaterThan(initialLeaseUntil + 10_000)
      releaseRequest.resolve(undefined)
      yield* awaitWithTimeout(
        Fiber.await(running),
        "goal did not finish after the held request was released",
        "30 seconds",
      )

      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("completed")
      expect(
        (yield* sessions.messages({ sessionID: chat.id })).filter((message) => message.info.role === "user"),
      ).toHaveLength(1)
      expect(Database.use((db) => db.select({ owner: GoalTable.run_owner }).from(GoalTable)
        .where(eq(GoalTable.id, created.id)).get()?.owner)).toBeNull()
    }),
  { git: true },
  90_000,
)

it.instance(
  "goal lease takeover cancels an in-flight assistant request before it can judge or continue",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const bus = yield* Bus.Service
      const chat = yield* sessions.create({
        title: "Goal lease loss",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Complete the task",
        status: "in_progress",
        successCriteria: ["The task is verified"],
      })
      const requestStarted = defer<void>()
      const leaseError = defer<string>()
      yield* bus.subscribeCallback(Session.Event.Error, (event) => {
        if (event.properties.sessionID === chat.id) leaseError.resolve(JSON.stringify(event.properties.error))
      })
      const neverRespond = defer<void>()
      yield* llm.pushMatch((hit) => hit.body.response_format === undefined, {
        type: "json",
        body: {
          id: "chatcmpl-held-goal-turn",
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: "test-model",
          choices: [{ index: 0, message: { role: "assistant", content: "started" }, finish_reason: "stop" }],
        },
        wait: {
          then: (resolve) => {
            requestStarted.resolve(undefined)
            return neverRespond.promise.then(resolve)
          },
        },
        started: () => requestStarted.resolve(undefined),
      })

      const running = yield* prompt
        .prompt({
          sessionID: chat.id,
          agent: "build",
          goalExecution: { goalId: created.id, maxIterations: 3 },
          parts: [{ type: "text", text: "Complete the task" }],
        })
        .pipe(Effect.forkChild)
      yield* awaitWithTimeout(
        Effect.promise(() => requestStarted.promise),
        "assistant request did not start",
        "10 seconds",
      )
      const takenOver = yield* goal.claimRun({
        goalId: created.id,
        sessionId: chat.id,
        owner: "replacement-worker",
        now: Date.now() + 10 * 60_000,
      })
      expect(takenOver).toBe(true)

      yield* awaitWithTimeout(
        Fiber.await(running),
        "lease loss did not interrupt the in-flight assistant request",
        "90 seconds",
      )
      expect(yield* llm.calls).toBe(1)
      const message = yield* awaitWithTimeout(
        Effect.promise(() => leaseError.promise),
        "lease loss error was not reported",
        "1 second",
      )
      expect(message).toContain("目标执行租约已丢失")
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("in_progress")
    }),
  { git: true },
  90_000,
)
it.instance(
  "goal-only recovery resumes the existing conversation without adding a synthetic restart message",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const chat = yield* sessions.create({ title: "Goal recovery" })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Continue the task",
        status: "in_progress",
        successCriteria: ["The task is verified"],
      })
      Database.use((db) =>
        db
          .update(GoalTable)
          .set({ created_at: new Date(Date.now() - 24 * 60 * 60 * 1_000) })
          .where(Database.eq(GoalTable.id, created.id))
          .run(),
      )
      yield* seed(chat.id)
      yield* goal.update({ goalId: created.id, sessionId: chat.id, status: "paused" })
      yield* llm.textMatch((hit) => hit.body.response_format === undefined, "Continue from the previous work")
      for (let attempt = 0; attempt < 2; attempt++) {
        yield* llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
          id: "chatcmpl-recovery-judge",
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: "test-model",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: JSON.stringify({
                  goalMet: false,
                  reasoning: "The existing evidence does not prove completion.",
                  nextAction: "Continue with a verifiable check.",
                  completedGoalIds: [],
                }),
              },
              finish_reason: "stop",
            },
          ],
        })
      }
      yield* llm.textMatch((hit) => hit.body.response_format === undefined, "A follow-up verification attempt")

      yield* prompt.prompt({
        sessionID: chat.id,
        goalResumeOnly: true,
        goalExecution: { goalId: created.id, maxIterations: 1, maxActiveMs: 60 * 60 * 1_000 },
        parts: [],
      })

      expect(yield* llm.calls).toBe(4)
      const userMessages = (yield* sessions.messages({ sessionID: chat.id })).filter(
        (message) => message.info.role === "user",
      )
      expect(userMessages).toHaveLength(1)
      expect(JSON.stringify((yield* llm.hits)[2]?.body)).toContain("Continue with a verifiable check.")
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("paused")
      const budget = Database.use((db) => db.select().from(GoalBudgetTable).all()).find(
        (row) => row.goal_id === created.id,
      )
      expect(budget?.started_at?.getTime()).toBeGreaterThan(Date.now() - 60 * 60 * 1_000)
    }),
  { git: true },
  30_000,
)

it.instance(
  "goal-only recovery does not append a duplicate user message when a prior lease is still live",
  () =>
    Effect.gen(function* () {
      yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const chat = yield* sessions.create({ title: "Goal recovery lease collision" })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Continue the task",
        status: "in_progress",
        successCriteria: ["The task is verified"],
      })
      yield* goal.update({ goalId: created.id, sessionId: chat.id, status: "paused" })
      yield* seed(chat.id)
      expect(
        yield* goal.claimRun({
          goalId: created.id,
          sessionId: chat.id,
          owner: "previous-process",
          allowPaused: true,
        }),
      ).toBe(true)

      const exit = yield* prompt
        .prompt({
          sessionID: chat.id,
          goalResumeOnly: true,
          goalExecution: { goalId: created.id, maxIterations: 3 },
          parts: [],
        })
        .pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("paused")
      expect(
        (yield* sessions.messages({ sessionID: chat.id })).filter((message) => message.info.role === "user"),
      ).toHaveLength(1)

      const manualResume = yield* prompt
        .prompt({
          sessionID: chat.id,
          goalExecution: { goalId: created.id, maxIterations: 3 },
          parts: [{ type: "text", text: "Continue this paused goal" }],
        })
        .pipe(Effect.exit)
      expect(Exit.isFailure(manualResume)).toBe(true)
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("paused")
    }),
  { git: true },
  30_000,
)

for (const single of [false, true]) it.instance(
  single ? "a single criterion requires observed evidence before goal completion"
    : "a multi-criterion judge cannot finish with missing or invented evidence",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const chat = yield* sessions.create({ title: "Criterion coverage", permissionMode: "bypassPermissions" })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Review settings",
        status: "in_progress",
        successCriteria: single ? ["Confirm font size"] : ["Confirm editor language", "Confirm font size"],
      })
      const criteria = goalCriteria(created)
      const filePath = path.join(server.dir, "settings.txt")
      yield* Effect.promise(() => Bun.write(filePath, "language=zh\nfontSize=14"))
      yield* server.llm.tool("read", { filePath })
      const language = { criterion: criteria[0].id, quote: "language=zh" }
      const size = { criterion: criteria.at(-1)!.id, quote: "fontSize=14" }
      const other = single ? [] : [language]
      for (const checks of [other, [...other, { ...size, quote: "fontSize=99" }], [...other, size]]) {
        yield* server.llm.textMatch((hit) => hit.body.response_format === undefined,
          checks.includes(size) ? "Confirmed language=zh and fontSize=14." : "Checked. fontSize=99")
        yield* server.llm.jsonMatch((hit) => hit.body.response_format !== undefined, {
          id: "chatcmpl-criteria",
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: "test-model",
          choices: [{
            index: 0,
            message: { role: "assistant", content: JSON.stringify({
              goalMet: true, reasoning: "All checked", completedGoalIds: [created.id], checks,
            }) },
            finish_reason: "stop",
          }],
        })
      }
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        goalExecution: { goalId: created.id, maxIterations: 3, verifier: "judge" },
        parts: [{ type: "text", text: "Read and verify settings" }],
      })
      const hits = yield* server.llm.hits
      expect(hits).toHaveLength(7)
      for (const i of [3, 5]) {
        expect(JSON.stringify(hits[i].body)).toContain(size.criterion + " needs a distinct observed result")
      }
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("completed")
    }),
  { git: true },
  60_000,
)

for (const scenario of ["automatic", "disabled", "explicit", "denied"] as const) it.instance(
  scenario === "automatic" ? "goal execution cannot judge away a failed review of one ordinary file"
    : scenario === "disabled" ? "disabled automatic verification preserves a failed review"
    : scenario === "denied" ? "a goal blocks without spending a continuation on denied review"
    : "explicit agent verification requires review even for a single small edit",
  () =>
    Effect.gen(function* () {
      const server = yield* useServerConfig((url) => ({
        ...providerCfg(url),
        goal: { enabled: true, max_iterations: 1, verifier: "judge" },
        experimental: { verification_agent: scenario === "automatic" },
      }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const chat = yield* sessions.create({ title: "Review before judge", permissionMode: "bypassPermissions" })
      const created = yield* goal.create({ sessionId: chat.id, title: "Update greeting", status: "in_progress" })
      const independent = scenario === "explicit" || scenario === "denied"
      if (!independent) yield* seedFailedReview(chat.id, "FAIL")
      yield* server.llm.tool("write", { filePath: path.join(server.dir, "welcome.txt"), content: "Hello" })
      for (let i = 0; i < 6; i++) yield* server.llm.text("Done.")
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        tools: scenario === "denied" ? { task: false } : undefined,
        goalExecution: { goalId: created.id, maxIterations: 1, verifier: independent ? "agent" : "judge" },
        parts: [{ type: "text", text: "Update greeting" }],
      })
      const hits = yield* server.llm.hits
      expect(hits.every((hit) => hit.body.response_format === undefined)).toBe(true)
      const saved = yield* goal.get({ goalId: created.id, sessionId: chat.id })
      if (scenario === "denied") {
        expect(saved?.status).toBe("blocked")
        expect(saved?.stop?.reason).toBe("blocked")
        expect(hits).toHaveLength(2)
        return
      }
      const feedback = independent ? "Spawn the verification subagent" : "greeting missing: FAIL"
      expect(saved?.status).toBe("paused")
      expect(hits.some((hit) => JSON.stringify(hit.body).includes(feedback))).toBe(true)
      expect(saved?.stop?.reason).toBe("iteration_limit")
    }),
  { git: true },
  60_000,
)

for (const compacted of [false, true]) it.instance(
  "goal execution completes on an independent verification PASS" + (compacted ? " after verifier compaction" : ""),
  () =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig((url) => ({
        ...providerCfg(url),
        goal: { enabled: true, max_iterations: 3, verifier: "agent" },
        experimental: { verification_agent: false },
      }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goal = yield* Goal.Service
      const chat = yield* sessions.create({
        title: "Goal independent verification",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const created = yield* goal.create({
        sessionId: chat.id,
        title: "Write the manifest",
        status: "in_progress",
        successCriteria: ["package.json is valid JSON"],
      })
      const verifier = yield* sessions.create({
        parentID: chat.id,
        agent: "verification",
        title: "Verify the manifest",
      })
      const check = "bun -e \"JSON.parse(require('fs').readFileSync('package.json','utf8')); console.log('valid JSON')\""
      const probe = "bun -e \"require('assert').throws(() => JSON.parse('{')); console.log('invalid JSON rejected')\""
      const report = [
        "### Check: package.json parses",
        "Criterion: " + goalCriteria(created)[0].id,
        "Command run: " + check,
        "Output observed: valid JSON",
        "Result: PASS",
        "",
        "### Adversarial probe: broken input is rejected",
        "Command run: " + probe,
        "Output observed: invalid JSON rejected",
        "Result: PASS",
        "",
        "VERDICT: PASS",
      ].join("\n")
      const request = yield* user(verifier.id, "Verify the manifest")
      const messageID = MessageID.ascending()
      const now = Date.now()
      const execution = yield* sessions.updateMessage({
        id: messageID,
        sessionID: verifier.id,
        role: "assistant",
        parentID: request.id,
        modelID: ModelID.make("test-model"),
        providerID: ProviderID.make("test"),
        mode: "build",
        agent: "verification",
        path: { cwd: verifier.directory, root: verifier.directory },
        // 时间戳落在工作轮编辑之后,模拟子代理「先收到改动、再完成验证」的时序。
        time: { created: now, completed: now + 52_000 },
        cost: 0,
        tokens: { input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      for (const [command, output] of [
        [check, "valid JSON"],
        [probe, "invalid JSON rejected"],
      ] as const) {
        yield* sessions.updatePart({
          id: PartID.ascending(),
          messageID,
          sessionID: verifier.id,
          type: "tool",
          tool: "bash",
          callID: PartID.ascending(),
          state: {
            status: "completed",
            input: { command },
            output,
            title: "Verification",
            metadata: { exit: 0 },
            time: { start: now + 50_000, end: now + 51_000 },
          },
        })
      }
      const continuation = compacted ? yield* compactConversation(request, now + 53_000) : undefined
      const final = continuation
        ? yield* sessions.updateMessage({
            ...execution, id: MessageID.ascending(), finish: "stop",
            time: { created: now + 54_000, completed: now + 60_000 },
            parentID: continuation.id,
          })
        : execution
      yield* sessions.updatePart({
        id: PartID.ascending(), messageID: final.id, sessionID: verifier.id, type: "text", text: report,
      })

      const target = path.join(dir, "package.json").replaceAll("\\", "/")
      yield* llm.toolMatch((hit) => JSON.stringify(hit.body).includes("write the manifest"), "write", {
        filePath: target,
        content: '{"name":"fixture"}',
      })
      yield* llm.textMatch((hit) => JSON.stringify(hit.body).includes("write the manifest"), "done")

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        goalExecution: { goalId: created.id, maxIterations: 3 },
        parts: [{ type: "text", text: "write the manifest" }],
      })

      // 工作轮两次调用(写文件 + 收尾),之后直接采用验证子代理的 PASS,不再调用裁判。
      expect(yield* llm.calls).toBe(2)
      expect((yield* llm.hits).every((hit) => hit.body.response_format === undefined)).toBe(true)
      expect((yield* goal.get({ goalId: created.id, sessionId: chat.id }))?.status).toBe("completed")
    }),
  { git: true },
  30_000,
)

it.instance(
  "loop calls LLM and returns assistant message",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello" }],
      })
      yield* llm.text("world")

      const result = yield* prompt.loop({ sessionID: chat.id })
      expect(result.info.role).toBe("assistant")
      const parts = result.parts.filter((p) => p.type === "text")
      expect(parts.some((p) => p.type === "text" && p.text === "world")).toBe(true)
      expect(yield* llm.hits).toHaveLength(1)
    }),
  { git: true },
  20_000,
)

it.instance(
  "blocking Stop hook feeds its reason back and continues the turn",
  () =>
    Effect.gen(function* () {
      const hook = `${JSON.stringify(process.execPath)} -e "process.stderr.write('lint failed');process.exit(2)"`
      const { dir, llm } = yield* useServerConfig(providerCfg)
      yield* writeText(
        path.join(dir, "hooks.json"),
        JSON.stringify({ Stop: [{ hooks: [{ type: "command", command: hook }] }] }),
      )
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "run the check" }],
      })
      for (let i = 0; i < 4; i++) yield* llm.text(`attempt-${i}`)

      const result = yield* prompt.loop({ sessionID: chat.id })
      expect(result.info.role).toBe("assistant")

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const feedback = msgs
        .flatMap((msg) => msg.parts)
        .filter((part): part is MessageV2.TextPart => part.type === "text" && part.text.includes("Stop hook feedback:"))
      // Three bounded continuations, then the loop gives up instead of spinning.
      expect(feedback).toHaveLength(3)
      expect(result.info).toMatchObject({ finish: "error", error: { name: "UnknownError" } })
      expect(feedback[0]!.text).toContain("lint failed")

      const hits = yield* llm.hits
      expect(hits.some((hit) => JSON.stringify(hit.body).includes("Stop hook feedback:"))).toBe(true)
    }),
  { git: true },
  30_000,
)

it.instance(
  "announces each completed background command exactly once",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const background = yield* BackgroundJob.Service
      const chat = yield* sessions.create({
        title: "Background",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      resetBackgroundNotifications(chat.id)

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "start the dev server" }],
      })
      const job = yield* background.start({
        type: "shell",
        title: "dev server",
        metadata: { sessionId: chat.id, parentSessionId: chat.id, tool: "shell", background: true },
        run: Effect.succeed("listening on :3000"),
      })
      yield* background
        .wait({ id: job.id, timeout: 5_000 })
        .pipe(Effect.catch(() => Effect.succeed({ timedOut: true as const })))
      yield* llm.text("started")
      yield* prompt.loop({ sessionID: chat.id })

      // The notification rides on the *next* user turn, like CC's attachment.
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "keep going" }],
      })
      yield* llm.text("ok")
      yield* prompt.loop({ sessionID: chat.id })

      const find = (msgs: MessageV2.WithParts[]) =>
        msgs
          .flatMap((msg) => msg.parts)
          .filter(
            (part): part is MessageV2.TextPart =>
              part.type === "text" && part.synthetic === true && part.text.includes("<task-notification>"),
          )
      const first = find(yield* MessageV2.filterCompactedEffect(chat.id))
      expect(first).toHaveLength(1)
      expect(first[0]!.text).toContain(`<task-id>${job.id}</task-id>`)
      expect(first[0]!.text).toContain("dev server")
      expect(first[0]!.text).toContain("<status>completed</status>")

      // A third turn must not repeat it.
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "anything else?" }],
      })
      yield* llm.text("no")
      yield* prompt.loop({ sessionID: chat.id })
      expect(find(yield* MessageV2.filterCompactedEffect(chat.id))).toHaveLength(1)
    }),
  { git: true },
  30_000,
)

const teamRunRows: TeamRun[] = []
const teamRunReminders = testEffect(makeHttp({ teamRuns: () => teamRunRows }) as any)

teamRunReminders.instance(
  "delivers a detached team run state to the next main-session turn without inventing an assistant reply",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Team run reminder",
        teamMode: "auto",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "start a background team run" }],
      })
      yield* llm.text("The team run has started.")
      yield* prompt.loop({ sessionID: chat.id })

      const previous = (yield* MessageV2.filterCompactedEffect(chat.id)).findLast(
        (message) => message.info.role === "assistant" && message.info.time.completed !== undefined,
      )
      expect(previous?.info.role).toBe("assistant")
      if (previous?.info.role !== "assistant") return
      const completedAt = previous.info.time.completed
      expect(completedAt).toBeDefined()
      if (completedAt === undefined) return
      teamRunRows.push({
        id: "run_detached_1",
        sessionID: chat.id,
        directory: chat.directory,
        mode: "auto",
        goal: "Review the release plan",
        planVersion: 1,
        state: "done",
        roundMain: 0,
        attempts: { business: 0, formatRetry: 0 },
        mergeState: "unmerged",
        createdAt: completedAt,
        updatedAt: completedAt + 1,
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "what changed? <team-run-notification>" }],
      })
      yield* llm.textMatch(
        (hit) => JSON.stringify(hit.body).includes("<run-id>run_detached_1</run-id>"),
        "I will check the relevant run before answering.",
      )
      yield* prompt.loop({ sessionID: chat.id })

      const messages = yield* MessageV2.filterCompactedEffect(chat.id)
      const reminderMessages = messages.filter((message) =>
        message.parts.some(
          (part) => part.type === "text" && part.synthetic === true && part.text.includes("<team-run-notification>"),
        ),
      )
      expect(reminderMessages).toHaveLength(1)
      expect(reminderMessages[0]!.info.role).toBe("user")
      const reminder = reminderMessages[0]!.parts.find(
        (part): part is MessageV2.TextPart =>
          part.type === "text" && part.synthetic === true && part.text.includes("<team-run-notification>"),
      )
      expect(reminder?.text).toContain("<run-id>run_detached_1</run-id>")
      expect(reminder?.text).toContain("team_run_status")
      expect(
        messages.some(
          (message) =>
            message.info.role === "assistant" &&
            message.parts.some((part) => part.type === "text" && part.text.includes("<team-run-notification>")),
        ),
      ).toBe(false)
    }),
  { git: true },
  30_000,
)

const teamRunLookupFailure = testEffect(makeHttp({ failTeamRunLookup: true }) as any)

teamRunLookupFailure.instance(
  "does not silently drop the background handoff when TeamRun lookup fails",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Team run lookup failure",
        teamMode: "auto",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "start a background team run" }],
      })
      yield* llm.text("The team run has started.")
      yield* prompt.loop({ sessionID: chat.id })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "what happened?" }],
      })
      yield* llm.textMatch(
        (hit) => JSON.stringify(hit.body).includes("<team-run-lookup-unavailable>"),
        "I will inspect the latest run before reporting its status.",
      )
      yield* prompt.loop({ sessionID: chat.id })

      const messages = yield* MessageV2.filterCompactedEffect(chat.id)
      const fallbackMessages = messages.filter((message) =>
        message.parts.some(
          (part) =>
            part.type === "text" && part.synthetic === true && part.text.includes("<team-run-lookup-unavailable>"),
        ),
      )
      expect(fallbackMessages).toHaveLength(1)
      expect(fallbackMessages[0]!.info.role).toBe("user")
      expect(
        messages.some(
          (message) =>
            message.info.role === "assistant" &&
            message.parts.some((part) => part.type === "text" && part.text.includes("<team-run-lookup-unavailable>")),
        ),
      ).toBe(false)
    }),
  { git: true },
  30_000,
)

const teamRunLookupInterrupt = testEffect(makeHttp({ blockTeamRunLookup: true }) as any)

teamRunLookupInterrupt.instance(
  "preserves cancellation while checking for detached team runs",
  () =>
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>()
      const server = yield* useServerConfig(providerCfg)
      teamRunLookupStarted.push(() => succeedVoid(ready))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Team run lookup interruption",
        teamMode: "auto",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "first request" }],
      })
      yield* server.llm.text("First response.")
      yield* prompt.loop({ sessionID: chat.id })
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "second request" }],
      })

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(ready), "team run lookup did not start", "10 seconds")
      // The runner owns the lookup in its own scope. Interrupting a waiter alone
      // must not cancel work shared by other callers.
      yield* prompt.cancel(chat.id)
      yield* Fiber.interrupt(fiber)

      const messages = yield* MessageV2.filterCompactedEffect(chat.id)
      expect(
        messages.some((message) =>
          message.parts.some((part) => part.type === "text" && part.text.includes("<team-run-lookup-unavailable>")),
        ),
      ).toBe(false)
    }),
  { git: true },
  30_000,
)

it.instance(
  "a scoped tool call replays instead of running its side effect twice",
  () =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const ops = yield* TeamOpLogService
      const chat = yield* sessions.create({
        title: "Scoped",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const file = path.join(dir, "scoped.txt")
      // 模拟编排派发的子会话：登记坐标后，写操作会落操作日志。
      yield* ops.scope({ sessionID: chat.id, runID: "run_scoped", taskID: "team_a", attempt: 1, readOnly: false })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "write the file" }],
      })
      yield* llm.tool("write", { filePath: file, content: "hello" })
      yield* llm.text("wrote it")
      yield* prompt.loop({ sessionID: chat.id })
      expect(yield* Effect.promise(() => Bun.file(file).text())).toBe("hello")

      // 模拟崩溃后同一次尝试重放：文件已不在磁盘上，如果工具再执行一次就会把它写回来。
      yield* Effect.promise(() => Bun.file(file).delete())
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "write it again" }],
      })
      yield* llm.tool("write", { filePath: file, content: "hello" })
      yield* llm.text("ok")
      yield* prompt.loop({ sessionID: chat.id })

      expect(yield* Effect.promise(() => Bun.file(file).exists())).toBe(false)
      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const output = msgs
        .flatMap((msg) => msg.parts)
        .filter((part): part is MessageV2.ToolPart => part.type === "tool" && part.tool === "write")
        .map((part) => (part.state.status === "completed" ? part.state.output : ""))
        .join("\n")
      expect(output).toContain("already executed")
    }),
  { git: true },
  30_000,
)

it.instance(
  "warns the model when a file it read changed on disk",
  () =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const file = path.join(dir, "watched.ts")
      yield* writeText(file, "export const a = 1\n")

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "read watched.ts" }],
      })
      yield* llm.tool("read", { filePath: file })
      yield* llm.text("read it")
      yield* prompt.loop({ sessionID: chat.id })

      // Someone else rewrites the file between turns.
      yield* writeText(file, "export const a = 2\nexport const b = 3\n")
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "keep going" }],
      })
      yield* llm.text("done")
      yield* prompt.loop({ sessionID: chat.id })

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const notice = msgs
        .flatMap((msg) => msg.parts)
        .filter(
          (part): part is MessageV2.TextPart =>
            part.type === "text" && part.synthetic === true && part.text.includes("changed on disk"),
        )
      expect(notice).toHaveLength(1)
      expect(notice[0]!.text).toContain(file)
      expect(notice[0]!.text).toContain("Read each one again")
    }),
  { git: true },
  30_000,
)

it.instance(
  "injects UserPromptSubmit hook context into the user message",
  () =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig(providerCfg)
      const script = path.join(dir, "hook.cjs")
      yield* writeText(
        script,
        `process.stdout.write(JSON.stringify({hookSpecificOutput:{additionalContext:"REPO RULES: indent with tabs"}}))`,
      )
      const hook = `"${process.execPath}" "${script}"`
      yield* writeText(
        path.join(dir, "hooks.json"),
        JSON.stringify({ UserPromptSubmit: [{ hooks: [{ type: "command", command: hook }] }] }),
      )
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello" }],
      })
      yield* llm.text("ok")
      yield* prompt.loop({ sessionID: chat.id })

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const context = msgs
        .flatMap((msg) => msg.parts)
        .filter(
          (part): part is MessageV2.TextPart =>
            part.type === "text" && part.synthetic === true && part.text.includes("REPO RULES"),
        )
      expect(context).toHaveLength(1)
      expect(context[0]!.text.startsWith("<hook-context>")).toBe(true)
    }),
  { git: true },
  30_000,
)

it.instance(
  "appends PostToolUse hook context to the tool result the model sees",
  () =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig(providerCfg)
      const script = path.join(dir, "post.cjs")
      yield* writeText(
        script,
        `process.stdout.write(JSON.stringify({hookSpecificOutput:{additionalContext:"LINT: unused variable a"}}))`,
      )
      const hook = `"${process.execPath}" "${script}"`
      yield* writeText(
        path.join(dir, "hooks.json"),
        JSON.stringify({ PostToolUse: [{ matcher: "read", hooks: [{ type: "command", command: hook }] }] }),
      )
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const file = path.join(dir, "linted.ts")
      yield* writeText(file, "const a = 1\n")

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "read it" }],
      })
      yield* llm.tool("read", { filePath: file })
      yield* llm.text("done")
      yield* prompt.loop({ sessionID: chat.id })

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const part = msgs
        .flatMap((msg) => msg.parts)
        .find((part): part is MessageV2.ToolPart => part.type === "tool" && part.tool === "read")
      expect(part?.state.status).toBe("completed")
      if (part?.state.status !== "completed") return
      // Stored on the result so the very next request carries it.
      expect(part.state.output).toContain("LINT: unused variable a")
      expect(part.state.output).toContain("<system-reminder>")
      const hits = yield* llm.hits
      expect(hits.some((hit) => JSON.stringify(hit.body).includes("LINT: unused variable a"))).toBe(true)
    }),
  { git: true },
  30_000,
)

it.instance(
  "surfaces a blocked PostToolUse reason on the tool result",
  () =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig(providerCfg)
      const script = path.join(dir, "blocked.cjs")
      yield* writeText(script, `process.stderr.write("MUST FIX: file uses tabs");process.exit(2)`)
      const hook = `"${process.execPath}" "${script}"`
      yield* writeText(
        path.join(dir, "hooks.json"),
        JSON.stringify({ PostToolUse: [{ matcher: "read", hooks: [{ type: "command", command: hook }] }] }),
      )
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const file = path.join(dir, "tabs.ts")
      yield* writeText(file, "const a = 1\n")

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "read it" }],
      })
      yield* llm.tool("read", { filePath: file })
      yield* llm.text("done")
      yield* prompt.loop({ sessionID: chat.id })

      const part = (yield* MessageV2.filterCompactedEffect(chat.id))
        .flatMap((msg) => msg.parts)
        .find((part): part is MessageV2.ToolPart => part.type === "tool" && part.tool === "read")
      expect(part?.state.status).toBe("completed")
      if (part?.state.status !== "completed") return
      expect(part.state.output).toContain("MUST FIX: file uses tabs")
    }),
  { git: true },
  30_000,
)

it.instance(
  "does not leak stderr from a PostToolUse hook that merely failed",
  () =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig(providerCfg)
      const script = path.join(dir, "noisy.cjs")
      // Exit code 3 is a hook failure, not a block: the model should not be
      // told about it as if the tool had an opinion to report.
      yield* writeText(script, `process.stderr.write("DEBUG NOISE: formatter crashed");process.exit(3)`)
      const hook = `"${process.execPath}" "${script}"`
      yield* writeText(
        path.join(dir, "hooks.json"),
        JSON.stringify({ PostToolUse: [{ matcher: "read", hooks: [{ type: "command", command: hook }] }] }),
      )
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const file = path.join(dir, "quiet.ts")
      yield* writeText(file, "const a = 1\n")

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "read it" }],
      })
      yield* llm.tool("read", { filePath: file })
      yield* llm.text("done")
      yield* prompt.loop({ sessionID: chat.id })

      const part = (yield* MessageV2.filterCompactedEffect(chat.id))
        .flatMap((msg) => msg.parts)
        .find((part): part is MessageV2.ToolPart => part.type === "tool" && part.tool === "read")
      expect(part?.state.status).toBe("completed")
      if (part?.state.status !== "completed") return
      expect(part.state.output).not.toContain("DEBUG NOISE")
    }),
  { git: true },
  30_000,
)

it.instance(
  "delivers PostToolUseFailure hook feedback on the next request",
  () =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig(providerCfg)
      const script = path.join(dir, "fail.cjs")
      // Exit code 2 marks the hook as blocking; its stderr is the message.
      yield* writeText(script, `process.stderr.write("the interface file moved to src/api.ts");process.exit(2)`)
      const hook = `"${process.execPath}" "${script}"`
      yield* writeText(
        path.join(dir, "hooks.json"),
        JSON.stringify({
          PostToolUseFailure: [{ matcher: "read", hooks: [{ type: "command", command: hook }] }],
        }),
      )
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "read the missing file" }],
      })
      yield* llm.tool("read", { filePath: path.join(dir, "missing.ts") })
      yield* llm.text("done")
      yield* prompt.loop({ sessionID: chat.id })

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const note = msgs
        .flatMap((msg) => msg.parts)
        .filter(
          (part): part is MessageV2.TextPart =>
            part.type === "text" && part.synthetic === true && part.text.includes("the interface file moved"),
        )
      expect(note).toHaveLength(1)
      expect(note[0]!.text).toContain("[read]")
      expect(note[0]!.text).toContain("<system-reminder>")

      const hits = yield* llm.hits
      const last = JSON.stringify(hits.at(-1)!.body)
      // The hook's note and the original tool error both reach the model.
      expect(last).toContain("the interface file moved")
      expect(last).toContain("File not found")
    }),
  { git: true },
  30_000,
)

it.instance(
  "prompt emits v2 prompted and synthetic events",
  () =>
    Effect.gen(function* () {
      yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [
          { type: "text", text: "hello v2" },
          {
            type: "file",
            mime: "text/plain",
            filename: "note.txt",
            url: "data:text/plain;base64,bm90ZSBjb250ZW50",
          },
        ],
      })

      const messages = yield* SessionV2.Service.use((session) => session.messages({ sessionID: chat.id })).pipe(
        Effect.provide(SessionV2.layer),
      )
      const row = Database.use((db) =>
        db.select().from(SessionMessageTable).where(Database.eq(SessionMessageTable.session_id, chat.id)).get(),
      )
      expect(messages.find((message) => message.type === "user")).toMatchObject({ type: "user", text: "hello v2" })
      expect(typeof row?.data.time.created).toBe("number")
      expect(messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "synthetic", text: expect.stringContaining("Called the Read tool") }),
          expect.objectContaining({ type: "synthetic", text: "note content" }),
        ]),
      )
    }),
  { git: true },
)

it.instance(
  "static loop returns assistant text through local provider",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Prompt provider",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello" }],
      })

      yield* llm.text("world")

      const result = yield* prompt.loop({ sessionID: session.id })
      expect(result.info.role).toBe("assistant")
      expect(result.parts.some((part) => part.type === "text" && part.text === "world")).toBe(true)
      expect(yield* llm.hits).toHaveLength(1)
      expect(yield* llm.pending).toBe(0)
    }),
  { git: true },
)

it.instance(
  "static loop consumes queued replies across turns",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Prompt provider turns",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello one" }],
      })

      yield* llm.text("world one")

      const first = yield* prompt.loop({ sessionID: session.id })
      expect(first.info.role).toBe("assistant")
      expect(first.parts.some((part) => part.type === "text" && part.text === "world one")).toBe(true)

      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello two" }],
      })

      yield* llm.text("world two")

      const second = yield* prompt.loop({ sessionID: session.id })
      expect(second.info.role).toBe("assistant")
      expect(second.parts.some((part) => part.type === "text" && part.text === "world two")).toBe(true)

      expect(yield* llm.hits).toHaveLength(2)
      expect(yield* llm.pending).toBe(0)
    }),
  { git: true },
)

it.instance(
  "loop continues when finish is tool-calls",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello" }],
      })
      yield* llm.tool("first", { value: "first" })
      yield* llm.text("second")

      const result = yield* prompt.loop({ sessionID: session.id })
      expect(yield* llm.calls).toBe(2)
      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") {
        expect(result.parts.some((part) => part.type === "text" && part.text === "second")).toBe(true)
        expect(result.info.finish).toBe("stop")
      }
    }),
  { git: true },
)

it.instance(
  "glob tool keeps instance context during prompt runs",
  () =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Glob context",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const file = path.join(dir, "probe.txt")
      yield* writeText(file, "probe")

      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "find text files" }],
      })
      yield* llm.tool("glob", { pattern: "**/*.txt" })
      yield* llm.text("done")

      const result = yield* prompt.loop({ sessionID: session.id })
      expect(result.info.role).toBe("assistant")

      const msgs = yield* MessageV2.filterCompactedEffect(session.id)
      const tool = msgs
        .flatMap((msg) => msg.parts)
        .find(
          (part): part is CompletedToolPart =>
            part.type === "tool" && part.tool === "glob" && part.state.status === "completed",
        )
      if (!tool) return

      expect(tool.state.output).toContain(file)
      expect(tool.state.output).not.toContain("No context found for instance")
      expect(result.parts.some((part) => part.type === "text" && part.text === "done")).toBe(true)
    }),
  { git: true },
  15_000,
)

it.instance(
  "loop continues when finish is stop but assistant has tool parts",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello" }],
      })
      yield* llm.push(reply().tool("first", { value: "first" }).stop())
      yield* llm.text("second")

      const result = yield* prompt.loop({ sessionID: session.id })
      expect(yield* llm.calls).toBe(2)
      expect(result.info.role).toBe("assistant")
      if (result.info.role === "assistant") {
        expect(result.parts.some((part) => part.type === "text" && part.text === "second")).toBe(true)
        expect(result.info.finish).toBe("stop")
      }
    }),
  { git: true },
)

it.instance(
  "a firewall 403 preserves the child model and request ID without replaying the subtask",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Subagent provider failure" })
      yield* llm.tool("task", {
        description: "inspect provider failure",
        prompt: "inspect the issue",
        subagent_type: "general",
      })
      yield* llm.push({
        type: "http-error",
        status: 403,
        body: "<!doctype html><html><body>Your request was blocked by this site's web application firewall.</body></html>",
        contentType: "text/html",
        headers: { "cf-ray": "fixture-ray-LAX" },
      })
      yield* llm.text("The worker request failed; I will report the blocker.")
      const msg = yield* user(chat.id, "Ask a worker to inspect this")
      yield* addSubtask(chat.id, msg.id)

      yield* prompt.loop({ sessionID: chat.id })

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
      expect(taskMsg?.info.role).toBe("assistant")
      if (!taskMsg || taskMsg.info.role !== "assistant") return
      const tool = errorTool(taskMsg.parts)
      expect(tool?.state.status).toBe("error")
      if (!tool || tool.state.status !== "error") return
      expect(tool.state.error).toContain("HTTP 403")
      expect(tool.state.error).toContain("web application firewall")
      expect(tool.state.error).toContain("fixture-ray-LAX")
      expect(tool.state.error).toContain("test/test-model")
      expect(tool.state.error).toContain("endpoint")
      expect(tool.state.metadata?.model).toEqual({
        providerID: ProviderID.make("test"),
        modelID: ModelID.make("test-model"),
      })
      expect(yield* llm.calls).toBe(3)
    }),
  { git: true },
  20_000,
)

it.instance(
  "child task matches the parent gateway contract and returns its result",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Subagent wire contract" })
      yield* llm.pushMatch((hit) => Boolean(hit.headers["x-parent-session-id"]), {
        type: "http-error",
        status: 403,
        body: "gateway rejects internal parent-session header",
        contentType: "text/plain",
      })
      yield* llm.tool("task", {
        description: "inspect provider path",
        prompt: "Return the exact phrase child-result-ok",
        subagent_type: "general",
      })
      yield* llm.text("child-result-ok")
      yield* llm.text("Parent received child-result-ok and completed the task.")
      const msg = yield* user(chat.id, "Ask a worker to inspect the provider path")
      yield* addSubtask(chat.id, msg.id)

      yield* prompt.loop({ sessionID: chat.id })

      const hits = yield* llm.hits
      expect(hits).toHaveLength(3)
      expect(hits.map((hit) => hit.url.pathname)).toEqual([
        "/v1/chat/completions",
        "/v1/chat/completions",
        "/v1/chat/completions",
      ])
      expect(hits.map((hit) => hit.body.model)).toEqual(["test-model", "test-model", "test-model"])
      const messages = yield* sessions.messages({ sessionID: chat.id })
      const task = messages
        .flatMap((message) => message.parts)
        .find((part): part is MessageV2.ToolPart => part.type === "tool" && part.tool === "task")
      expect(task?.state.status).toBe("completed")
      expect(task?.state.status === "completed" ? task.state.output : "").toContain("child-result-ok")
      const childSessionID = task?.state.status === "completed" ? task.state.metadata.sessionId : undefined
      expect(typeof childSessionID).toBe("string")
      expect(childSessionID !== chat.id).toBe(true)
      const parentRequest = hits.find((hit) => hit.headers["x-session-affinity"] === chat.id)
      const childRequest = hits.find((hit) => hit.headers["x-session-affinity"] === childSessionID)
      expect(parentRequest).toBeDefined()
      expect(childRequest).toBeDefined()
      expect(childRequest?.body.messages).toBeArray()
      expect(childRequest?.headers["x-session-affinity"]).toBe(childSessionID)
      expect(childRequest?.headers["x-parent-session-id"]).toBeUndefined()
      expect(parentRequest?.body.stream).toBe(childRequest?.body.stream)
      expect(typeof childRequest?.headers.authorization).toBe("string")
      expect(parentRequest?.url.origin === childRequest?.url.origin).toBe(true)
      expect(parentRequest?.headers.authorization === childRequest?.headers.authorization).toBe(true)
      expect(parentRequest?.headers["content-type"] === childRequest?.headers["content-type"]).toBe(true)
      expect(parentRequest?.headers["user-agent"] === childRequest?.headers["user-agent"]).toBe(true)
      expect(childRequest?.body.model).toBe(parentRequest?.body.model)
      expect(childRequest?.body.stream).toBe(true)
      expect(childRequest?.body.tools).toBeArray()
    }),
  { git: true },
  20_000,
)

it.instance(
  "running subtask preserves metadata after tool-call transition",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      yield* llm.hang
      const msg = yield* user(chat.id, "hello")
      yield* addSubtask(chat.id, msg.id)

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)

      const tool = yield* pollWithTimeout(
        Effect.gen(function* () {
          const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
          const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
          const tool = taskMsg?.parts.find((part): part is MessageV2.ToolPart => part.type === "tool")
          if (tool?.state.status === "running" && tool.state.metadata?.sessionId) return tool
        }),
        "timed out waiting for running subtask metadata",
      )

      if (tool.state.status !== "running") return
      expect(typeof tool.state.metadata?.sessionId).toBe("string")
      expect(tool.state.title).toBeDefined()
      expect(tool.state.metadata?.model).toBeDefined()

      yield* prompt.cancel(chat.id)
      yield* Fiber.await(fiber)
    }),
  { git: true },
  5_000,
)

it.instance(
  "running task tool preserves metadata after tool-call transition",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.tool("task", {
        description: "inspect bug",
        prompt: "look into the cache key path",
        subagent_type: "general",
      })
      yield* llm.hang
      yield* user(chat.id, "hello")

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)

      const tool = yield* pollWithTimeout(
        Effect.gen(function* () {
          const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
          const assistant = msgs.findLast((item) => item.info.role === "assistant" && item.info.agent === "build")
          const tool = assistant?.parts.find(
            (part): part is MessageV2.ToolPart => part.type === "tool" && part.tool === "task",
          )
          if (tool?.state.status === "running" && tool.state.metadata?.sessionId) return tool
        }),
        "timed out waiting for running task metadata",
      )

      if (tool.state.status !== "running") return
      expect(typeof tool.state.metadata?.sessionId).toBe("string")
      expect(tool.state.title).toBe("inspect bug")
      expect(tool.state.metadata?.model).toBeDefined()

      yield* prompt.cancel(chat.id)
      yield* Fiber.await(fiber)
    }),
  { git: true },
  10_000,
)

it.instance(
  "loop sets status to busy then idle",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const status = yield* SessionStatus.Service

      yield* llm.hang

      const chat = yield* sessions.create({})
      yield* user(chat.id, "hi")

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* llm.wait(1)
      expect((yield* status.get(chat.id)).type).toBe("busy")
      yield* prompt.cancel(chat.id)
      yield* Fiber.await(fiber)
      expect((yield* status.get(chat.id)).type).toBe("idle")
    }),
  { git: true },
  15_000,
)

// Cancel semantics

it.instance(
  "cancel interrupts loop and resolves with an assistant message",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      yield* seed(chat.id)

      yield* llm.hang

      yield* user(chat.id, "more")

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* llm.wait(1)
      yield* prompt.cancel(chat.id)
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isSuccess(exit)).toBe(true)
      if (Exit.isSuccess(exit)) {
        expect(exit.value.info.role).toBe("assistant")
      }
    }),
  { git: true },
  15_000,
)

it.instance(
  "interrupting a goal during judging cancels the judge and releases the lease for immediate resume",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goals = yield* Goal.Service
      const chat = yield* sessions.create({ title: "Interrupt judge" })
      const created = yield* goals.create({ sessionId: chat.id, title: "Check", status: "in_progress" })
      const key = { sessionId: chat.id, goalId: created.id }
      yield* llm.text("Initial evidence")
      yield* llm.hang
      const fiber = yield* prompt
        .prompt({
          sessionID: chat.id,
          parts: [{ type: "text", text: "Check the result" }],
          goalExecution: { goalId: created.id, maxIterations: 2 },
        })
        .pipe(Effect.forkChild)
      yield* llm.wait(2)
      yield* prompt.cancel(chat.id)
      yield* awaitWithTimeout(Fiber.join(fiber), "Judge did not stop after cancellation")
      expect(yield* goals.get(key)).toMatchObject({
        status: "paused",
        stop: { reason: "interrupted" },
        runLeaseUntil: null,
      })
      expect(yield* llm.calls).toBe(2)
      expect(yield* goals.claimRun({ ...key, owner: "resume", allowPaused: true })).toBe(true)
    }),
  { git: true },
  30_000,
)

it.instance(
  "interrupting a goal pauses only its owner and freezes the active clock",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const goals = yield* Goal.Service
      const chat = yield* sessions.create({ title: "Interrupted goal" })
      const other = yield* goals.create({ sessionId: chat.id, title: "Unrelated", status: "in_progress" })
      const created = yield* goals.create({ sessionId: chat.id, title: "Current", status: "in_progress" })
      const key = { sessionId: chat.id, goalId: created.id }
      yield* llm.hang
      const fiber = yield* prompt.prompt({
        sessionID: chat.id,
        parts: [{ type: "text", text: "Check export" }],
        goalExecution: { goalId: created.id, maxIterations: 2 },
      }).pipe(Effect.forkChild)
      yield* llm.wait(1)
      yield* prompt.cancel(chat.id)
      const paused = yield* goals.get(key)
      expect(paused).toMatchObject({ status: "paused", stop: { reason: "interrupted" } })
      expect(paused?.usage?.activeMs).toBeNumber()
      yield* Fiber.join(fiber)
      const released = yield* goals.get(key)
      expect(released?.runLeaseUntil).toBeNull()
      expect(released?.usage?.activeMs).toBe(paused?.usage?.activeMs)
      expect((yield* goals.get({ sessionId: chat.id, goalId: other.id }))?.status).toBe("in_progress")
    }),
  { git: true },
  30_000,
)

it.instance(
  "cancel records MessageAbortedError on interrupted process",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      yield* llm.hang
      yield* user(chat.id, "hello")

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* llm.wait(1)
      yield* prompt.cancel(chat.id)
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isSuccess(exit)).toBe(true)
      if (Exit.isSuccess(exit)) {
        const info = exit.value.info
        if (info.role === "assistant") {
          expect(info.error?.name).toBe("MessageAbortedError")
        }
      }
    }),
  { git: true },
  15_000,
)

race.instance(
  "finalizes assistant when cancelled before processor creation completes",
  () =>
    Effect.gen(function* () {
      yield* useServerConfig(providerCfg)
      processorCreateStarted.length = 0
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          processorCreateStarted.length = 0
        }),
      )

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Processor creation race" })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "first" }],
      })

      const firstCreate = defer<void>()
      processorCreateStarted.push(firstCreate.resolve)
      const first = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* Effect.promise(() => firstCreate.promise)

      yield* prompt.cancel(chat.id)
      const firstExit = yield* Fiber.await(first)
      expect(Exit.isSuccess(firstExit)).toBe(true)

      let messages = yield* sessions.messages({ sessionID: chat.id })
      const firstInterrupted = messages.at(-1)
      expect(firstInterrupted?.info.role).toBe("assistant")
      expect(firstInterrupted?.parts).toHaveLength(0)
      if (firstInterrupted?.info.role === "assistant") {
        expect(firstInterrupted.info.finish).toBeUndefined()
        expect(firstInterrupted.info.time.completed).toBeNumber()
        expect(firstInterrupted.info.error?.name).toBe("MessageAbortedError")
      }

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "second" }],
      })

      const secondCreate = defer<void>()
      processorCreateStarted.push(secondCreate.resolve)
      const second = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* Effect.promise(() => secondCreate.promise)

      yield* prompt.cancel(chat.id)
      const secondExit = yield* Fiber.await(second)
      expect(Exit.isSuccess(secondExit)).toBe(true)

      messages = yield* sessions.messages({ sessionID: chat.id })
      const poisonMessages = messages.filter(
        (message) =>
          message.info.role === "assistant" &&
          message.parts.length === 0 &&
          !message.info.finish &&
          !message.info.time.completed &&
          !message.info.error,
      )
      expect(poisonMessages).toHaveLength(0)

      const interruptedMessages = messages.filter(
        (message) =>
          message.info.role === "assistant" &&
          message.parts.length === 0 &&
          message.info.time.completed &&
          message.info.error?.name === "MessageAbortedError",
      )
      expect(interruptedMessages).toHaveLength(2)

      const lastUser = messages.at(-2)
      const lastAssistant = messages.at(-1)
      expect(lastUser?.info.role).toBe("user")
      expect(lastAssistant?.info.role).toBe("assistant")
      if (lastUser?.info.role === "user" && lastAssistant?.info.role === "assistant") {
        expect(lastAssistant.info.parentID).toBe(lastUser?.info.id)
      }
    }),
  { git: true },
  15_000,
)

it.instance(
  "cancel finalizes subtask tool state",
  () =>
    Effect.gen(function* () {
      const ready = yield* Deferred.make<void>()
      const aborted = yield* Deferred.make<void>()
      const registry = yield* ToolRegistry.Service
      const { task } = yield* registry.named()
      const original = task.execute
      task.execute = (_args, ctx) =>
        Effect.callback<never>((_resume) => {
          ctx.abort.addEventListener("abort", () => succeedVoid(aborted), { once: true })
          if (ctx.abort.aborted) succeedVoid(aborted)
          succeedVoid(ready)
          return Effect.sync(() => succeedVoid(aborted))
        })
      yield* Effect.addFinalizer(() => Effect.sync(() => void (task.execute = original)))

      const { prompt, chat } = yield* boot()
      const msg = yield* user(chat.id, "hello")
      yield* addSubtask(chat.id, msg.id)

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* awaitWithTimeout(Deferred.await(ready), "timed out waiting for task tool to start", "10 seconds")
      yield* prompt.cancel(chat.id)

      const exit = yield* Fiber.await(fiber)
      expect(Exit.isSuccess(exit)).toBe(true)
      yield* awaitWithTimeout(Deferred.await(aborted), "timed out waiting for task tool abort", "10 seconds")

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
      expect(taskMsg?.info.role).toBe("assistant")
      if (!taskMsg || taskMsg.info.role !== "assistant") return

      const tool = toolPart(taskMsg.parts)
      expect(tool?.type).toBe("tool")
      if (!tool) return

      expect(tool.state.status).not.toBe("running")
      expect(taskMsg.info.time.completed).toBeDefined()
      expect(taskMsg.info.finish).toBeDefined()
    }),
  { git: true, config: cfg },
  30_000,
)

it.instance(
  "cancel propagates from slash command subtask to child session",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const status = yield* SessionStatus.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      yield* llm.hang
      const msg = yield* user(chat.id, "hello")
      yield* addSubtask(chat.id, msg.id)

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* llm.wait(1)

      const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
      const taskMsg = msgs.find((item) => item.info.role === "assistant" && item.info.agent === "general")
      const tool = taskMsg ? toolPart(taskMsg.parts) : undefined
      const sessionID = tool?.state.status === "running" ? tool.state.metadata?.sessionId : undefined
      expect(typeof sessionID).toBe("string")
      if (typeof sessionID !== "string") throw new Error("missing child session id")
      const childID = SessionID.make(sessionID)
      expect((yield* status.get(childID)).type).toBe("busy")

      yield* prompt.cancel(chat.id)
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isSuccess(exit)).toBe(true)

      expect((yield* status.get(chat.id)).type).toBe("idle")
      expect((yield* status.get(childID)).type).toBe("idle")
    }),
  { git: true },
  10_000,
)

it.instance(
  "cancel with queued callers resolves all cleanly",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      yield* llm.hang
      yield* user(chat.id, "hello")

      const a = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* llm.wait(1)
      const b = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* Effect.sleep(50)

      yield* prompt.cancel(chat.id)
      const [exitA, exitB] = yield* Effect.all([Fiber.await(a), Fiber.await(b)])
      expect(Exit.isSuccess(exitA)).toBe(true)
      expect(Exit.isSuccess(exitB)).toBe(true)
      if (Exit.isSuccess(exitA) && Exit.isSuccess(exitB)) {
        expect(exitA.value.info.id).toBe(exitB.value.info.id)
      }
    }),
  { git: true },
  15_000,
)

// Queue semantics

it.instance(
  "concurrent loop callers get same result",
  () =>
    Effect.gen(function* () {
      const { prompt, run, chat } = yield* boot()
      yield* seed(chat.id, { finish: "stop" })

      const [a, b] = yield* Effect.all([prompt.loop({ sessionID: chat.id }), prompt.loop({ sessionID: chat.id })], {
        concurrency: "unbounded",
      })

      expect(a.info.id).toBe(b.info.id)
      expect(a.info.role).toBe("assistant")
      yield* run.assertNotBusy(chat.id)
    }),
  { git: true },
)

it.instance(
  "concurrent loop callers all receive same error result",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })

      yield* llm.fail("boom")
      yield* user(chat.id, "hello")

      const [a, b] = yield* Effect.all([prompt.loop({ sessionID: chat.id }), prompt.loop({ sessionID: chat.id })], {
        concurrency: "unbounded",
      })
      expect(a.info.id).toBe(b.info.id)
      expect(a.info.role).toBe("assistant")
    }),
  { git: true },
  15_000,
)

it.instance(
  "prompt submitted during an active run is included in the next LLM input",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const gate = yield* Deferred.make<void>()
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })

      yield* llm.hold("first", deferredAsPromise(gate))
      yield* llm.text("second")

      const a = yield* prompt
        .prompt({
          sessionID: chat.id,
          agent: "build",
          model: ref,
          parts: [{ type: "text", text: "first" }],
        })
        .pipe(Effect.forkChild)

      yield* llm.wait(1)

      const id = MessageID.ascending()
      const b = yield* prompt
        .prompt({
          sessionID: chat.id,
          messageID: id,
          agent: "build",
          model: ref,
          parts: [{ type: "text", text: "second" }],
        })
        .pipe(Effect.forkChild)

      yield* pollWithTimeout(
        sessions
          .messages({ sessionID: chat.id })
          .pipe(
            Effect.map((msgs) =>
              msgs.some((msg) => msg.info.role === "user" && msg.info.id === id) ? true : undefined,
            ),
          ),
        "timed out waiting for second prompt to save",
      )

      yield* Deferred.succeed(gate, void 0)

      const [ea, eb] = yield* Effect.all([Fiber.await(a), Fiber.await(b)])
      expect(Exit.isSuccess(ea)).toBe(true)
      expect(Exit.isSuccess(eb)).toBe(true)
      expect(yield* llm.calls).toBe(2)

      const msgs = yield* sessions.messages({ sessionID: chat.id })
      const assistants = msgs.filter((msg) => msg.info.role === "assistant")
      expect(assistants).toHaveLength(2)
      const last = assistants.at(-1)
      if (!last || last.info.role !== "assistant") throw new Error("expected second assistant")
      expect(last.info.parentID).toBe(id)
      expect(last.parts.some((part) => part.type === "text" && part.text === "second")).toBe(true)

      const inputs = yield* llm.inputs
      expect(inputs).toHaveLength(2)
      expect(JSON.stringify(inputs.at(-1)?.messages)).toContain("second")
    }),
  { git: true },
  15_000,
)

it.instance(
  "assertNotBusy fails with BusyError when loop running",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const run = yield* SessionRunState.Service
      const sessions = yield* Session.Service
      yield* llm.hang

      const chat = yield* sessions.create({})
      yield* user(chat.id, "hi")

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* llm.wait(1)

      const exit = yield* run.assertNotBusy(chat.id).pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        expect(Cause.squash(exit.cause)).toBeInstanceOf(Session.BusyError)
        expect(Cause.squash(exit.cause)).toMatchObject({ _tag: "SessionBusyError", sessionID: chat.id })
      }

      yield* prompt.cancel(chat.id)
      yield* Fiber.await(fiber)
    }),
  { git: true },
  15_000,
)

it.instance(
  "assertNotBusy succeeds when idle",
  () =>
    Effect.gen(function* () {
      const run = yield* SessionRunState.Service
      const sessions = yield* Session.Service

      const chat = yield* sessions.create({})
      const exit = yield* run.assertNotBusy(chat.id).pipe(Effect.exit)
      expect(Exit.isSuccess(exit)).toBe(true)
    }),
  { git: true },
)

// Shell semantics

it.instance(
  "direct shell records nonzero exit even when output claims success",
  () =>
    Effect.gen(function* () {
      const { prompt, run, chat } = yield* boot()
      const result = yield* prompt.shell({
        sessionID: chat.id,
        agent: "build",
        command: "echo PASS; exit 7",
      })
      expect(completedTool(result.parts)?.state.metadata).toMatchObject({
        output: expect.stringContaining("PASS"),
        exit: 7,
        ok: false,
        cancelled: false,
      })
      yield* run.assertNotBusy(chat.id)
    }),
  { git: true, config: cfg },
)

it.instance(
  "direct shell refuses unavailable isolation before creating a command or touching the workspace",
  () =>
    Effect.gen(function* () {
      const { directory } = yield* TestInstance
      const { prompt, run, chat, sessions } = yield* boot()
      const exit = yield* prompt.shell({
        sessionID: chat.id,
        agent: "build",
        command: "echo unexpected > sandbox-denial-marker.txt",
      }).pipe(Effect.exit)
      expect(yield* Effect.promise(() => Bun.file(path.join(directory, "sandbox-denial-marker.txt")).exists())).toBe(false)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) expect(String(Cause.squash(exit.cause))).toContain("Sandbox backend")
      expect(yield* sessions.messages({ sessionID: chat.id })).toHaveLength(0)
      yield* run.assertNotBusy(chat.id)
    }),
  { git: true, config: { ...cfg, sandbox: { enabled: true, backend: process.platform === "win32" ? "auto" : "landlock" } } },
)

it.instance(
  "shell rejects with BusyError when loop running",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })
      yield* llm.hang
      yield* user(chat.id, "hi")

      const fiber = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* llm.wait(1)

      const exit = yield* prompt.shell({ sessionID: chat.id, agent: "build", command: "echo hi" }).pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        expect(Cause.squash(exit.cause)).toBeInstanceOf(Session.BusyError)
        expect(Cause.squash(exit.cause)).toMatchObject({ _tag: "SessionBusyError", sessionID: chat.id })
      }

      yield* prompt.cancel(chat.id)
      yield* Fiber.await(fiber)
    }),
  { git: true },
  15_000,
)

unix(
  "shell captures stdout and stderr in completed tool output",
  () =>
    Effect.gen(function* () {
      const { prompt, run, chat } = yield* boot()
      const result = yield* prompt.shell({
        sessionID: chat.id,
        agent: "build",
        command: "printf out && printf err >&2",
      })

      expect(result.info.role).toBe("assistant")
      const tool = completedTool(result.parts)
      if (!tool) return

      expect(tool.state.output).toContain("out")
      expect(tool.state.output).toContain("err")
      expect(tool.state.metadata.output).toContain("out")
      expect(tool.state.metadata.output).toContain("err")
      yield* run.assertNotBusy(chat.id)
    }),
  { git: true, config: cfg },
)

unix(
  "shell completes a fast command on the preferred shell",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const { prompt, run, chat } = yield* boot()
      const result = yield* prompt.shell({
        sessionID: chat.id,
        agent: "build",
        command: "pwd",
      })

      expect(result.info.role).toBe("assistant")
      const tool = completedTool(result.parts)
      if (!tool) return

      expect(tool.state.input.command).toBe("pwd")
      expect(tool.state.output).toContain(dir)
      expect(tool.state.metadata.output).toContain(dir)
      yield* run.assertNotBusy(chat.id)
    }),
  { git: true, config: cfg },
)

unix(
  "shell uses configured shell over env shell",
  () =>
    withSh(() =>
      Effect.gen(function* () {
        if (!(yield* hasBash)) return

        const { prompt, chat } = yield* boot()
        const result = yield* prompt.shell({
          sessionID: chat.id,
          agent: "build",
          command: "[[ 1 -eq 1 ]] && printf configured",
        })

        const tool = completedTool(result.parts)
        if (!tool) return
        expect(tool.state.output).toContain("configured")
      }),
    ),
  { git: true, config: { ...cfg, shell: "bash" } },
  30_000,
)

unix(
  "shell commands can change directory after startup",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const { prompt, run, chat } = yield* boot()
      const parent = path.dirname(dir)
      const result = yield* prompt.shell({
        sessionID: chat.id,
        agent: "build",
        command: "cd .. && pwd",
      })

      expect(result.info.role).toBe("assistant")
      const tool = completedTool(result.parts)
      if (!tool) return

      expect(tool.state.output).toContain(parent)
      expect(tool.state.metadata.output).toContain(parent)
      yield* run.assertNotBusy(chat.id)
    }),
  { git: true, config: cfg },
)

unix(
  "shell lists files from the project directory",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const { prompt, run, chat } = yield* boot()
      yield* writeText(path.join(dir, "README.md"), "# e2e\n")

      const result = yield* prompt.shell({
        sessionID: chat.id,
        agent: "build",
        command: "command ls",
      })

      expect(result.info.role).toBe("assistant")
      const tool = completedTool(result.parts)
      if (!tool) return

      expect(tool.state.input.command).toBe("command ls")
      expect(tool.state.output).toContain("README.md")
      expect(tool.state.metadata.output).toContain("README.md")
      yield* run.assertNotBusy(chat.id)
    }),
  { git: true, config: cfg },
)

unix(
  "shell captures stderr from a failing command",
  () =>
    Effect.gen(function* () {
      const { prompt, run, chat } = yield* boot()
      const result = yield* prompt.shell({
        sessionID: chat.id,
        agent: "build",
        command: "command -v __nonexistent_cmd_e2e__ || echo 'not found' >&2; exit 1",
      })

      expect(result.info.role).toBe("assistant")
      const tool = completedTool(result.parts)
      if (!tool) return

      expect(tool.state.output).toContain("not found")
      expect(tool.state.metadata.output).toContain("not found")
      yield* run.assertNotBusy(chat.id)
    }),
  { git: true, config: cfg },
)

unix(
  "shell updates running metadata before process exit",
  () =>
    withSh(() =>
      Effect.gen(function* () {
        const { prompt, chat } = yield* boot()

        const fiber = yield* prompt
          .shell({ sessionID: chat.id, agent: "build", command: "printf first && sleep 0.2 && printf second" })
          .pipe(Effect.forkChild)

        yield* pollWithTimeout(
          Effect.gen(function* () {
            const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
            const taskMsg = msgs.find((item) => item.info.role === "assistant")
            const tool = taskMsg ? toolPart(taskMsg.parts) : undefined
            if (tool?.state.status === "running" && tool.state.metadata?.output.includes("first")) return true
          }),
          "timed out waiting for running shell metadata",
        )

        const exit = yield* Fiber.await(fiber)
        expect(Exit.isSuccess(exit)).toBe(true)
      }),
    ),
  { git: true, config: cfg },
  30_000,
)

it.instance(
  "loop waits while shell runs and starts after shell exits",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.text("after-shell")

      const sh = yield* prompt
        .shell({ sessionID: chat.id, agent: "build", command: "sleep 0.2" })
        .pipe(Effect.forkChild)
      yield* waitForBusy(chat.id)

      const loop = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* Effect.sleep(50)

      expect(yield* llm.calls).toBe(0)

      yield* Fiber.await(sh)
      const exit = yield* Fiber.await(loop)

      expect(Exit.isSuccess(exit)).toBe(true)
      if (Exit.isSuccess(exit)) {
        expect(exit.value.info.role).toBe("assistant")
        expect(exit.value.parts.some((part) => part.type === "text" && part.text === "after-shell")).toBe(true)
      }
      expect(yield* llm.calls).toBe(1)
    }),
  { git: true },
  15_000,
)

it.instance(
  "shell completion resumes queued loop callers",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Pinned",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* llm.text("done")

      const sh = yield* prompt
        .shell({ sessionID: chat.id, agent: "build", command: "sleep 0.2" })
        .pipe(Effect.forkChild)
      yield* waitForBusy(chat.id)

      const a = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      const b = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* Effect.sleep(50)

      expect(yield* llm.calls).toBe(0)

      yield* Fiber.await(sh)
      const [ea, eb] = yield* Effect.all([Fiber.await(a), Fiber.await(b)])

      expect(Exit.isSuccess(ea)).toBe(true)
      expect(Exit.isSuccess(eb)).toBe(true)
      if (Exit.isSuccess(ea) && Exit.isSuccess(eb)) {
        expect(ea.value.info.id).toBe(eb.value.info.id)
        expect(ea.value.info.role).toBe("assistant")
      }
      expect(yield* llm.calls).toBe(1)
    }),
  { git: true },
  15_000,
)

unix(
  "command ! expansion uses configured shell over env shell",
  () =>
    withSh(() =>
      Effect.gen(function* () {
        if (!(yield* hasBash)) return
        const { llm } = yield* useServerConfig((url) => ({
          ...providerCfg(url),
          shell: "bash",
          command: {
            probe: {
              template: "Probe: !`[[ 1 -eq 1 ]] && printf configured`",
            },
          },
        }))

        const { prompt, chat } = yield* boot()
        yield* llm.text("done")

        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "probe",
          arguments: "",
        })

        expect(result.info.role).toBe("assistant")
        const inputs = yield* llm.inputs
        expect(JSON.stringify(inputs.at(-1)?.messages)).toContain("configured")
      }),
    ),
  { git: true },
  30_000,
)

unix(
  "cancel interrupts shell and resolves cleanly",
  () =>
    withSh(() =>
      Effect.gen(function* () {
        const { prompt, run, chat } = yield* boot()

        const sh = yield* prompt
          .shell({ sessionID: chat.id, agent: "build", command: "sleep 30" })
          .pipe(Effect.forkChild)
        yield* waitForBusy(chat.id)

        yield* prompt.cancel(chat.id)

        const status = yield* SessionStatus.Service
        expect((yield* status.get(chat.id)).type).toBe("idle")
        const busy = yield* run.assertNotBusy(chat.id).pipe(Effect.exit)
        expect(Exit.isSuccess(busy)).toBe(true)

        const exit = yield* Fiber.await(sh)
        expect(Exit.isSuccess(exit)).toBe(true)
        if (Exit.isSuccess(exit)) {
          expect(exit.value.info.role).toBe("assistant")
          const tool = completedTool(exit.value.parts)
          if (tool) {
            expect(tool.state.output).toContain("User aborted the command")
          }
        }
      }),
    ),
  { git: true, config: cfg },
  30_000,
)

unix(
  "cancel persists aborted shell result when shell ignores TERM",
  () =>
    withSh(() =>
      Effect.gen(function* () {
        const { prompt, chat } = yield* boot()
        const { directory: dir } = yield* TestInstance
        const afs = yield* AppFileSystem.Service
        const ready = path.join(dir, ".trap-ready")

        const sh = yield* prompt
          .shell({
            sessionID: chat.id,
            agent: "build",
            // Touch marker AFTER trap installs so the test waits for the actual
            // ignore-TERM state before cancelling; otherwise SIGTERM can arrive
            // before `trap` runs and the escalation path is never exercised.
            command: `trap '' TERM; touch "${ready}"; sleep 30`,
          })
          .pipe(Effect.forkChild)

        yield* Effect.gen(function* () {
          while (!(yield* afs.existsSafe(ready))) {
            yield* Effect.sleep(Duration.millis(10))
          }
        }).pipe(Effect.timeout(Duration.seconds(5)))

        yield* prompt.cancel(chat.id)

        const exit = yield* Fiber.await(sh)
        expect(Exit.isSuccess(exit)).toBe(true)
        if (Exit.isSuccess(exit)) {
          expect(exit.value.info.role).toBe("assistant")
          const tool = completedTool(exit.value.parts)
          if (tool) {
            expect(tool.state.output).toContain("User aborted the command")
          }
        }
      }),
    ),
  { git: true, config: cfg },
  30_000,
)

unix(
  "cancel finalizes interrupted bash tool output through normal truncation",
  () =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({
        title: "Interrupted bash truncation",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "run bash" }],
      })

      yield* llm.tool("bash", {
        command:
          'i=0; while [ "$i" -lt 4000 ]; do printf "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx %05d\\n" "$i"; i=$((i + 1)); done; sleep 30',
        description: "Print many lines",
        timeout: 30_000,
        workdir: path.resolve(dir),
      })

      const run = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* llm.wait(1)
      yield* Effect.sleep(150)
      yield* prompt.cancel(chat.id)

      const exit = yield* Fiber.await(run)
      expect(Exit.isSuccess(exit)).toBe(true)
      if (Exit.isFailure(exit)) return

      const tool = completedTool(exit.value.parts)
      if (!tool) return

      expect(tool.state.metadata.truncated).toBe(true)
      expect(typeof tool.state.metadata.outputPath).toBe("string")
      expect(tool.state.output).toMatch(/\.\.\.output truncated\.\.\./)
      expect(tool.state.output).toMatch(/Full output saved to:\s+\S+/)
      expect(tool.state.output).not.toContain("Tool execution aborted")
    }),
  { git: true },
  30_000,
)

unix(
  "cancel interrupts loop queued behind shell",
  () =>
    Effect.gen(function* () {
      const { prompt, chat } = yield* boot()

      const sh = yield* prompt.shell({ sessionID: chat.id, agent: "build", command: "sleep 30" }).pipe(Effect.forkChild)
      yield* waitForBusy(chat.id)

      const loop = yield* prompt.loop({ sessionID: chat.id }).pipe(Effect.forkChild)
      yield* Effect.sleep(50)

      yield* prompt.cancel(chat.id)

      const exit = yield* Fiber.await(loop)
      expect(Exit.isSuccess(exit)).toBe(true)
      if (Exit.isSuccess(exit)) {
        const tool = completedTool(exit.value.parts)
        expect(tool?.state.output).toContain("User aborted the command")
      }

      yield* Fiber.await(sh)
    }),
  { git: true, config: cfg },
  30_000,
)

unix(
  "shell rejects when another shell is already running",
  () =>
    withSh(() =>
      Effect.gen(function* () {
        const { prompt, chat } = yield* boot()

        const a = yield* prompt
          .shell({ sessionID: chat.id, agent: "build", command: "sleep 30" })
          .pipe(Effect.forkChild)
        yield* waitForBusy(chat.id)

        const exit = yield* prompt.shell({ sessionID: chat.id, agent: "build", command: "echo hi" }).pipe(Effect.exit)
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          expect(Cause.squash(exit.cause)).toBeInstanceOf(Session.BusyError)
        }

        yield* prompt.cancel(chat.id)
        yield* Fiber.await(a)
      }),
    ),
  { git: true, config: cfg },
  30_000,
)

// Abort signal propagation tests for inline tool execution

function hangUntilAborted(tool: { execute: (...args: any[]) => any }) {
  return Effect.gen(function* () {
    const ready = yield* Deferred.make<void>()
    const aborted = yield* Deferred.make<void>()
    const original = tool.execute
    tool.execute = (_args: any, ctx: any) => {
      ctx.abort.addEventListener("abort", () => succeedVoid(aborted), { once: true })
      if (ctx.abort.aborted) succeedVoid(aborted)
      succeedVoid(ready)
      return Effect.callback<never>(() => Effect.sync(() => succeedVoid(aborted)))
    }
    const restore = Effect.addFinalizer(() => Effect.sync(() => void (tool.execute = original)))
    return { ready, aborted, restore }
  })
}

it.instance(
  "interrupt propagates abort signal to read tool via file part (text/plain)",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const registry = yield* ToolRegistry.Service
      const { read } = yield* registry.named()
      const { ready, restore } = yield* hangUntilAborted(read)
      yield* restore

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Abort Test" })

      const testFile = path.join(dir, "test.txt")
      yield* writeText(testFile, "hello world")

      const fiber = yield* prompt
        .prompt({
          sessionID: chat.id,
          agent: "build",
          parts: [
            { type: "text", text: "read this" },
            { type: "file", url: `file://${testFile}`, filename: "test.txt", mime: "text/plain" },
          ],
        })
        .pipe(Effect.forkChild)

      yield* awaitWithTimeout(Deferred.await(ready), "timed out waiting for read tool to start", "10 seconds")
      yield* prompt.cancel(chat.id)
      yield* Fiber.interrupt(fiber)
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit)).toBe(true)
    }),
  { git: true, config: cfg },
  30_000,
)

it.instance(
  "interrupt propagates abort signal to read tool via file part (directory)",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const registry = yield* ToolRegistry.Service
      const { read } = yield* registry.named()
      const { ready, restore } = yield* hangUntilAborted(read)
      yield* restore

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Abort Test" })

      const fiber = yield* prompt
        .prompt({
          sessionID: chat.id,
          agent: "build",
          parts: [
            { type: "text", text: "read this" },
            { type: "file", url: `file://${dir}`, filename: "dir", mime: "application/x-directory" },
          ],
        })
        .pipe(Effect.forkChild)

      yield* awaitWithTimeout(Deferred.await(ready), "timed out waiting for read tool to start", "10 seconds")
      yield* prompt.cancel(chat.id)
      yield* Fiber.interrupt(fiber)
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit)).toBe(true)
    }),
  { git: true, config: cfg },
  30_000,
)

// Missing file handling

it.instance(
  "does not fail the prompt when a file part is missing",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})

      const missing = path.join(dir, "does-not-exist.ts")
      const msg = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [
          { type: "text", text: "please review @does-not-exist.ts" },
          {
            type: "file",
            mime: "text/plain",
            url: `file://${missing}`,
            filename: "does-not-exist.ts",
          },
        ],
      })

      if (msg.info.role !== "user") throw new Error("expected user message")
      const hasFailure = msg.parts.some(
        (part) => part.type === "text" && part.synthetic && part.text.includes("Read tool failed to read"),
      )
      expect(hasFailure).toBe(true)

      yield* sessions.remove(session.id)
    }),
  { git: true, config: cfg },
)

it.instance(
  "converts uploaded office attachments into text-only prompt context",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})
      const bytes = yield* Effect.promise(() => docxBytes("Quarterly plan summary"))

      const msg = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [
          { type: "text", text: "Create a presentation from this document" },
          {
            type: "file",
            mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            url: `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${Buffer.from(bytes).toString("base64")}`,
            filename: "plan.docx",
          },
        ],
      })

      if (msg.info.role !== "user") throw new Error("expected user message")

      const stored = yield* MessageV2.get({
        sessionID: session.id,
        messageID: msg.info.id,
      })
      const text = stored.parts.filter((part) => part.type === "text").map((part) => part.text)

      expect(text.some((part) => part.includes("Extracted Office attachment text from plan.docx"))).toBe(true)
      expect(text.some((part) => part.includes("Quarterly plan summary"))).toBe(true)
      expect(stored.parts.some((part) => part.type === "file")).toBe(false)

      yield* sessions.remove(session.id)
    }),
  { git: true, config: cfg },
)

it.instance(
  "routes image recognition to a vision model when the main model is text-only",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({
        provider: {
          test: {
            name: "Test",
            id: "test",
            env: [],
            npm: "@ai-sdk/openai-compatible",
            models: {
              "test-model": {
                id: "test-model",
                name: "Test Model",
                attachment: false,
                reasoning: false,
                temperature: false,
                tool_call: true,
                release_date: "2025-01-01",
                limit: { context: 100000, output: 10000 },
                cost: { input: 0, output: 0 },
                options: {},
              },
              "test-vision": {
                id: "test-vision",
                name: "Test Vision",
                attachment: true,
                reasoning: false,
                temperature: false,
                tool_call: true,
                release_date: "2025-01-01",
                limit: { context: 200000, output: 10000 },
                cost: { input: 0, output: 0 },
                modalities: { input: ["text", "image"], output: ["text"] },
                options: {},
              },
            },
            options: { apiKey: "test-key", baseURL: url },
          },
        },
        agent: {
          build: {
            model: "test/test-model",
          },
        },
      }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Vision routing",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* llm.text("图片中有一个红色苹果")
      yield* llm.text("好的，我已经看到了")

      const result = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        parts: [
          { type: "text", text: "图片里有什么？" },
          {
            type: "file",
            mime: "image/png",
            filename: "apple.png",
            url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          },
        ],
      })

      expect(result.info.role).toBe("assistant")
      const replyText = result.parts.filter((p) => p.type === "text").map((p) => p.text)
      expect(replyText.includes("好的，我已经看到了")).toBe(true)

      const storedMessages = yield* sessions.messages({ sessionID: session.id })
      const userMsg = storedMessages.find((m) => m.info.role === "user")
      expect(userMsg).toBeDefined()
      const stored = yield* MessageV2.get({ sessionID: session.id, messageID: userMsg!.info.id })
      const synthetic = stored.parts.filter((p): p is MessageV2.TextPart => p.type === "text" && p.synthetic === true)
      expect(synthetic.some((p) => p.text.startsWith("[图片内容识别结果]"))).toBe(true)

      const bodies = yield* llm.inputs
      const visionCall = bodies.find((b) => b.model === "test-vision")
      const mainCall = bodies.find((b) => b.model === "test-model")
      expect(visionCall).toBeDefined()
      expect(mainCall).toBeDefined()
      expect(JSON.stringify(mainCall)).not.toContain("iVBORw0KGgo")
      expect(JSON.stringify(mainCall)).toContain("图片中有一个红色苹果")

      yield* sessions.remove(session.id)
    }),
  { git: true },
  30_000,
)

it.instance(
  "falls back to the next vision model candidate when the first one fails",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({
        provider: {
          test: {
            name: "Test",
            id: "test",
            env: [],
            npm: "@ai-sdk/openai-compatible",
            models: {
              "test-model": {
                id: "test-model",
                name: "Test Model",
                attachment: false,
                reasoning: false,
                temperature: false,
                tool_call: true,
                release_date: "2025-01-01",
                limit: { context: 100000, output: 10000 },
                cost: { input: 0, output: 0 },
                options: {},
              },
              "test-vision-a": {
                id: "test-vision-a",
                name: "Test Vision A",
                attachment: true,
                reasoning: false,
                temperature: false,
                tool_call: true,
                release_date: "2025-01-01",
                limit: { context: 300000, output: 10000 },
                cost: { input: 0, output: 0 },
                modalities: { input: ["text", "image"], output: ["text"] },
                options: {},
              },
              "test-vision-b": {
                id: "test-vision-b",
                name: "Test Vision B",
                attachment: true,
                reasoning: false,
                temperature: false,
                tool_call: true,
                release_date: "2025-01-01",
                limit: { context: 200000, output: 10000 },
                cost: { input: 0, output: 0 },
                modalities: { input: ["text", "image"], output: ["text"] },
                options: {},
              },
            },
            options: { apiKey: "test-key", baseURL: url },
          },
        },
        agent: {
          build: {
            model: "test/test-model",
          },
        },
      }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Vision fallback",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })

      yield* llm.error(429, { error: { message: "quota exhausted" } })
      yield* llm.text("第二候选识别出蓝色圆形")
      yield* llm.text("好的，已经看到蓝色圆形")

      const result = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        parts: [
          { type: "text", text: "图片里有什么？" },
          {
            type: "file",
            mime: "image/png",
            filename: "circle.png",
            url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          },
        ],
      })

      expect(result.info.role).toBe("assistant")
      const replyText = result.parts.filter((p) => p.type === "text").map((p) => p.text)
      expect(replyText.includes("好的，已经看到蓝色圆形")).toBe(true)

      const hits = yield* llm.hits
      expect(hits.map((hit) => hit.body.model)).toEqual(["test-vision-a", "test-vision-b", "test-model"])

      const storedMessages = yield* sessions.messages({ sessionID: session.id })
      const userMsg = storedMessages.find((m) => m.info.role === "user")
      expect(userMsg).toBeDefined()
      const stored = yield* MessageV2.get({ sessionID: session.id, messageID: userMsg!.info.id })
      const synthetic = stored.parts.filter((p): p is MessageV2.TextPart => p.type === "text" && p.synthetic === true)
      expect(synthetic.some((p) => p.text === "[图片内容识别结果]\n第二候选识别出蓝色圆形")).toBe(true)

      const mainBody = JSON.stringify(hits.at(-1)?.body)
      expect(mainBody).toContain("第二候选识别出蓝色圆形")
      expect(mainBody).not.toContain("iVBORw0KGgo")

      yield* sessions.remove(session.id)
    }),
  { git: true },
  30_000,
)

it.instance(
  "persists image recognition failure and does not retry on later steps",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({
        provider: {
          test: {
            name: "Test",
            id: "test",
            env: [],
            npm: "@ai-sdk/openai-compatible",
            models: {
              "test-model": {
                id: "test-model",
                name: "Test Model",
                attachment: false,
                reasoning: false,
                temperature: false,
                tool_call: true,
                release_date: "2025-01-01",
                limit: { context: 100000, output: 10000 },
                cost: { input: 0, output: 0 },
                options: {},
              },
              "test-vision": {
                id: "test-vision",
                name: "Test Vision",
                attachment: true,
                reasoning: false,
                temperature: false,
                tool_call: true,
                release_date: "2025-01-01",
                limit: { context: 200000, output: 10000 },
                cost: { input: 0, output: 0 },
                modalities: { input: ["text", "image"], output: ["text"] },
                options: {},
              },
            },
            options: { apiKey: "test-key", baseURL: url },
          },
        },
        agent: {
          build: {
            model: "test/test-model",
          },
        },
      }))
      const { directory } = yield* TestInstance
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({
        title: "Vision failure",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const file = path.join(directory, "note.txt")
      yield* Effect.promise(() => Bun.write(file, "evidence"))

      yield* llm.error(429, { error: { message: "quota exhausted" } })
      yield* llm.tool("read", { filePath: file })
      yield* llm.text("图片无法读取")

      const result = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        parts: [
          { type: "text", text: "图片里有什么？" },
          {
            type: "file",
            mime: "image/png",
            filename: "unknown.png",
            url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          },
        ],
      })

      expect(result.info.role).toBe("assistant")
      const hits = yield* llm.hits
      expect(hits.map((hit) => hit.body.model)).toEqual(["test-vision", "test-model", "test-model"])

      const storedMessages = yield* sessions.messages({ sessionID: session.id })
      const userMsg = storedMessages.find((m) => m.info.role === "user")
      expect(userMsg).toBeDefined()
      const stored = yield* MessageV2.get({ sessionID: session.id, messageID: userMsg!.info.id })
      const failure = stored.parts.find(
        (p): p is MessageV2.TextPart =>
          p.type === "text" && p.synthetic === true && p.text.startsWith("[图片内容识别失败]"),
      )
      expect(failure).toBeDefined()

      for (const hit of hits.slice(1)) {
        const body = JSON.stringify(hit.body)
        expect(body).toContain("[图片内容识别失败]")
        expect(body).toContain("不要在工作区查找")
        expect(body).not.toContain("iVBORw0KGgo")
      }

      yield* sessions.remove(session.id)
    }),
  { git: true },
  30_000,
)

it.instance(
  "converts local office files into text-only prompt context",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})
      const file = path.join(dir, "proposal.docx")
      const bytes = yield* Effect.promise(() => docxBytes("Client proposal details"))
      yield* writeBytes(file, bytes)

      const msg = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [
          { type: "text", text: "Summarize this document" },
          {
            type: "file",
            mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            url: pathToFileURL(file).href,
            filename: "proposal.docx",
          },
        ],
      })

      if (msg.info.role !== "user") throw new Error("expected user message")

      const stored = yield* MessageV2.get({
        sessionID: session.id,
        messageID: msg.info.id,
      })
      const text = stored.parts.filter((part) => part.type === "text").map((part) => part.text)

      expect(text.some((part) => part.includes("Extracted Office attachment text from proposal.docx"))).toBe(true)
      expect(text.some((part) => part.includes("Client proposal details"))).toBe(true)
      expect(stored.parts.some((part) => part.type === "file")).toBe(false)

      yield* sessions.remove(session.id)
    }),
  { git: true, config: cfg },
)

it.instance(
  "keeps stored part order stable when file resolution is async",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})

      const missing = path.join(dir, "still-missing.ts")
      const msg = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [
          {
            type: "file",
            mime: "text/plain",
            url: `file://${missing}`,
            filename: "still-missing.ts",
          },
          { type: "text", text: "after-file" },
        ],
      })

      if (msg.info.role !== "user") throw new Error("expected user message")

      const stored = yield* MessageV2.get({
        sessionID: session.id,
        messageID: msg.info.id,
      })
      const text = stored.parts.filter((part) => part.type === "text").map((part) => part.text)

      expect(text[0]?.startsWith("Called the Read tool with the following input:")).toBe(true)
      expect(text[1]?.includes("Read tool failed to read")).toBe(true)
      expect(text[2]).toBe("after-file")

      yield* sessions.remove(session.id)
    }),
  { git: true, config: cfg },
)

it.instance(
  "resolves configured reference mentions before workspace paths and agents",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const docs = path.join(dir, "external-docs")
      yield* ensureDir(path.join(docs, "guide"))
      yield* ensureDir(path.join(dir, "docs"))
      yield* writeText(path.join(docs, "README.md"), "reference readme")
      yield* writeText(path.join(docs, "guide", "intro.md"), "reference intro")
      yield* writeText(path.join(dir, "docs", "README.md"), "workspace readme")

      const prompt = yield* SessionPrompt.Service
      const parts = yield* prompt.resolvePromptParts(
        "Use @docs and @docs/README.md and @docs/guide and @docs/missing.md and @docs/README.md and @build",
      )
      const references = parts.filter(
        (part): part is MessageV2.TextPartInput =>
          part.type === "text" && part.synthetic === true && part.text.startsWith("Referenced configured reference "),
      )
      const files = parts.filter((part): part is MessageV2.FilePartInput => part.type === "file")
      const agents = parts.filter((part): part is MessageV2.AgentPartInput => part.type === "agent")
      const bare = references.find((part) => part.text.includes("@docs."))
      const missing = references.find((part) => part.text.includes("@docs/missing.md"))
      const guide = files.find((part) => part.filename === "docs/guide")

      expect(references.length).toBe(2)
      expect(bare?.metadata?.reference).toMatchObject({
        name: "docs",
        kind: "local",
        path: docs,
      })
      expect(missing?.text).toContain("Path does not exist inside configured reference @docs")
      expect(missing?.metadata?.reference).toMatchObject({
        target: "missing.md",
        targetPath: path.join(docs, "missing.md"),
      })

      expect(files.length).toBe(2)
      expect(files.map((file) => fileURLToPath(file.url)).sort()).toEqual(
        [path.join(docs, "README.md"), path.join(docs, "guide")].sort(),
      )
      expect(guide?.mime).toBe("application/x-directory")
      expect(agents.map((agent) => agent.name)).toEqual(["build"])
    }),
  {
    git: true,
    config: {
      ...cfg,
      reference: {
        docs: "./external-docs",
      },
    },
  },
)

it.instance(
  "injects metadata for bare configured reference mentions",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const docs = path.join(dir, "external-docs")
      yield* ensureDir(docs)

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})
      const message = yield* prompt.prompt({
        sessionID: session.id,
        noReply: true,
        parts: yield* prompt.resolvePromptParts("Use @docs for context"),
      })

      const stored = yield* MessageV2.get({ sessionID: session.id, messageID: message.info.id })
      const synthetic = stored.parts.filter(
        (part): part is MessageV2.TextPart => part.type === "text" && part.synthetic === true,
      )
      const reference = synthetic.find((part) => part.text.startsWith("Referenced configured reference @docs."))

      expect(reference?.metadata?.reference).toMatchObject({ name: "docs", kind: "local", path: docs })
      expect(synthetic.some((part) => part.text.includes(`Reference root: ${docs}`))).toBe(true)
      expect(synthetic.some((part) => part.text.includes("subagent scout"))).toBe(true)

      yield* sessions.remove(session.id)
    }),
  {
    git: true,
    config: {
      ...cfg,
      reference: {
        docs: "./external-docs",
      },
    },
  },
)

it.instance(
  "injects metadata for configured reference file attachments",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      const docs = path.join(dir, "external-docs")
      const readme = path.join(docs, "README.md")
      yield* ensureDir(docs)
      yield* writeText(readme, "reference readme")

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})
      const message = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [
          { type: "text", text: "Read @docs/README.md" },
          {
            type: "file",
            mime: "text/plain",
            filename: "docs/README.md",
            url: pathToFileURL(readme).href,
            source: {
              type: "file",
              path: "docs/README.md",
              text: { value: "@docs/README.md", start: 5, end: 20 },
            },
          },
        ],
      })

      const stored = yield* MessageV2.get({ sessionID: session.id, messageID: message.info.id })
      const synthetic = stored.parts.filter(
        (part): part is MessageV2.TextPart => part.type === "text" && part.synthetic === true,
      )
      const reference = synthetic.find((part) =>
        part.text.startsWith("Referenced configured reference @docs/README.md."),
      )

      expect(reference?.metadata?.reference).toMatchObject({
        name: "docs",
        kind: "local",
        path: docs,
        target: "README.md",
        targetPath: readme,
        source: { value: "@docs/README.md", start: 5, end: 20 },
      })
      expect(synthetic.findIndex((part) => part === reference)).toBeLessThan(
        synthetic.findIndex((part) => part.text.startsWith("Called the Read tool with the following input:")),
      )

      yield* sessions.remove(session.id)
    }),
  {
    git: true,
    config: {
      ...cfg,
      reference: {
        docs: "./external-docs",
      },
    },
  },
)

// Special characters in filenames

it.instance(
  "handles filenames with # character",
  () =>
    Effect.gen(function* () {
      const { directory: dir } = yield* TestInstance
      yield* writeText(path.join(dir, "file#name.txt"), "special content\n")

      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})
      const parts = yield* prompt.resolvePromptParts("Read @file#name.txt")
      const fileParts = parts.filter((part) => part.type === "file")

      expect(fileParts.length).toBe(1)
      expect(fileParts[0].filename).toBe("file#name.txt")
      expect(fileParts[0].url).toContain("%23")

      const decodedPath = fileURLToPath(fileParts[0].url)
      expect(decodedPath).toBe(path.join(dir, "file#name.txt"))

      const message = yield* prompt.prompt({
        sessionID: session.id,
        parts,
        noReply: true,
      })
      const stored = yield* MessageV2.get({ sessionID: session.id, messageID: message.info.id })
      const textParts = stored.parts.filter((part) => part.type === "text")
      const hasContent = textParts.some((part) => part.text.includes("special content"))
      expect(hasContent).toBe(true)

      yield* sessions.remove(session.id)
    }),
  { git: true, config: cfg },
)

// Regression: empty assistant turn loop

it.instance(
  "does not loop empty assistant turns for a simple reply",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Prompt regression" })

      yield* llm.text("packages/novaway/src/session/processor.ts")

      const result = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        parts: [{ type: "text", text: "Where is SessionProcessor?" }],
      })

      expect(result.info.role).toBe("assistant")
      expect(result.parts.some((part) => part.type === "text" && part.text.includes("processor.ts"))).toBe(true)

      const msgs = yield* sessions.messages({ sessionID: session.id })
      expect(msgs.filter((msg) => msg.info.role === "assistant")).toHaveLength(1)
      expect(yield* llm.calls).toBe(1)
    }),
  { git: true },
)

it.instance(
  "records aborted errors when prompt is cancelled mid-stream",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({ title: "Prompt cancel regression" })

      yield* llm.hang

      const fiber = yield* prompt
        .prompt({
          sessionID: session.id,
          agent: "build",
          parts: [{ type: "text", text: "Cancel me" }],
        })
        .pipe(Effect.forkChild)

      yield* llm.wait(1)
      yield* prompt.cancel(session.id)

      const exit = yield* Fiber.await(fiber)
      expect(Exit.isSuccess(exit)).toBe(true)
      if (Exit.isSuccess(exit)) {
        expect(exit.value.info.role).toBe("assistant")
        if (exit.value.info.role === "assistant") {
          expect(exit.value.info.error?.name).toBe("MessageAbortedError")
        }
      }

      const msgs = yield* sessions.messages({ sessionID: session.id })
      const last = msgs.findLast((msg) => msg.info.role === "assistant")
      expect(last?.info.role).toBe("assistant")
      if (last?.info.role === "assistant") {
        expect(last.info.error?.name).toBe("MessageAbortedError")
      }
    }),
  { git: true },
  15_000,
)

// Agent variant

it.instance(
  "applies agent variant only when using agent model",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})

      const other = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        model: { providerID: ProviderID.make("anthropic"), modelID: ModelID.make("claude-haiku-4-5") },
        noReply: true,
        parts: [{ type: "text", text: "hello" }],
      })
      if (other.info.role !== "user") throw new Error("expected user message")
      expect(other.info.model.variant).toBeUndefined()

      const match = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "hello again" }],
      })
      if (match.info.role !== "user") throw new Error("expected user message")
      expect(match.info.model).toEqual({
        providerID: ProviderID.make("test"),
        modelID: ModelID.make("test-model"),
        variant: "xhigh",
      })
      expect(match.info.model.variant).toBe("xhigh")

      const override = yield* prompt.prompt({
        sessionID: session.id,
        agent: "build",
        noReply: true,
        variant: "high",
        parts: [{ type: "text", text: "hello third" }],
      })
      if (override.info.role !== "user") throw new Error("expected user message")
      expect(override.info.model.variant).toBe("high")

      yield* sessions.remove(session.id)
    }),
  {
    git: true,
    config: {
      ...cfg,
      provider: {
        ...cfg.provider,
        test: {
          ...cfg.provider.test,
          models: {
            "test-model": {
              ...cfg.provider.test.models["test-model"],
              variants: { xhigh: {}, high: {} },
            },
          },
        },
      },
      agent: {
        build: {
          model: "test/test-model",
          variant: "xhigh",
        },
      },
    },
  },
)

// Agent / command resolution errors

it.instance(
  "unknown agent throws typed error",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})
      const exit = yield* prompt
        .prompt({
          sessionID: session.id,
          agent: "nonexistent-agent-xyz",
          noReply: true,
          parts: [{ type: "text", text: "hello" }],
        })
        .pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const err = Cause.squash(exit.cause)
        expect(err).not.toBeInstanceOf(TypeError)
        expect(NamedError.Unknown.isInstance(err)).toBe(true)
        if (NamedError.Unknown.isInstance(err)) {
          expect(err.data.message).toContain('Agent not found: "nonexistent-agent-xyz"')
        }
      }
    }),
  { git: true },
  30_000,
)

it.instance(
  "unknown agent error includes available agent names",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})
      const exit = yield* prompt
        .prompt({
          sessionID: session.id,
          agent: "nonexistent-agent-xyz",
          noReply: true,
          parts: [{ type: "text", text: "hello" }],
        })
        .pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const err = Cause.squash(exit.cause)
        expect(NamedError.Unknown.isInstance(err)).toBe(true)
        if (NamedError.Unknown.isInstance(err)) {
          expect(err.data.message).toContain("build")
        }
      }
    }),
  { git: true },
  // Building the full prompt service stack (including the git snapshot) takes
  // several seconds on Windows; under a parallel suite run 30s was not enough.
  60_000,
)

it.instance(
  "unknown command throws typed error with available names",
  () =>
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const session = yield* sessions.create({})
      const exit = yield* prompt
        .command({
          sessionID: session.id,
          command: "nonexistent-command-xyz",
          arguments: "",
        })
        .pipe(Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const err = Cause.squash(exit.cause)
        expect(err).not.toBeInstanceOf(TypeError)
        expect(NamedError.Unknown.isInstance(err)).toBe(true)
        if (NamedError.Unknown.isInstance(err)) {
          expect(err.data.message).toContain('Command not found: "nonexistent-command-xyz"')
          expect(err.data.message).toContain("init")
        }
      }
    }),
  { git: true },
  60_000,
)

it.instance(
  "sends only the current Creova selection and strips legacy catalog snapshots",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const teams = yield* TeamService
      const chat = yield* sessions.create({
        title: "Selected teams",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const team = yield* teams.create({ name: "资料组", rootSessionID: chat.id })
      yield* teams.addMember({
        teamID: team.id,
        sessionID: SessionID.make("ses_selected_prompt_member"),
        name: "资料审查员",
        agent: "plan",
        role: "lead",
      })
      yield* sessions.setTeamMode({ sessionID: chat.id, mode: "selected", teamIDs: [team.id] })

      yield* llm.text("ok")
      const first = yield* prompt.prompt({
        sessionID: chat.id,
        agent: "creova",
        noReply: true,
        parts: [{ type: "text", text: "查一下资料" }],
      })
      yield* prompt.loop({ sessionID: chat.id })
      const initial = JSON.stringify((yield* llm.inputs).at(-1))
      expect(initial).toContain("<creova-orchestrator>")
      expect(initial).toContain(team.id)
      expect(initial).toContain("资料组")
      expect(initial).not.toContain("按需协作提示")

      const legacyText = [
        "<system-reminder>",
        "本次会话可派发的团队与专家（旧目录）：",
        "legacy-team-id",
        "</system-reminder>",
      ].join("\n")
      yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: first.info.id,
        sessionID: chat.id,
        type: "text",
        synthetic: true,
        text: legacyText,
      })

      const profiles = yield* TeamProfileService
      const expert = yield* profiles.createEmployee({ name: "独立资料专家", job: "plan" })
      yield* sessions.setTeamMode({ sessionID: chat.id, mode: "selected", employeeID: expert.id })
      yield* llm.text("ok")
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "creova",
        noReply: true,
        parts: [{ type: "text", text: "继续分析" }],
      })
      yield* prompt.loop({ sessionID: chat.id })
      const updated = JSON.stringify((yield* llm.inputs).at(-1))
      expect(updated).toContain(expert.id)
      expect(updated).not.toContain(team.id)
      expect(updated).not.toContain("legacy-team-id")

      yield* llm.text("不派发")
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "creova",
        noReply: true,
        tools: { team_run: false },
        parts: [{ type: "text", text: "本轮不许使用派发工具" }],
      })
      yield* prompt.loop({ sessionID: chat.id })
      const denied = JSON.stringify((yield* llm.inputs).at(-1))
      expect(denied).not.toContain(expert.id)
      expect(denied).not.toContain('"name":"team_run"')
      expect(denied).toContain("本轮不使用专家或专家团派发")

      yield* sessions.setTeamMode({ sessionID: chat.id, mode: "off" })
      yield* llm.text("直接处理")
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "creova",
        noReply: true,
        parts: [{ type: "text", text: "这次自己做" }],
      })
      yield* prompt.loop({ sessionID: chat.id })
      const disabled = JSON.stringify((yield* llm.inputs).at(-1))
      expect(disabled).not.toContain(team.id)
      expect(disabled).not.toContain(expert.id)
      expect(disabled).not.toContain("legacy-team-id")
      expect(disabled).not.toContain('"name":"team_run"')
      expect(disabled).toContain("本轮不使用专家或专家团派发")
      const history = (yield* MessageV2.filterCompactedEffect(chat.id)).flatMap((message) => message.parts)
      expect(history.filter((part) => part.type === "text" && part.text.includes("本次会话可派发的团队"))).toHaveLength(
        1,
      )
    }),
  { git: true },
  60_000,
)

it.instance(
  "refreshes the selected expert between model calls in the same Creova turn",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const profiles = yield* TeamProfileService
      const first = yield* profiles.createEmployee({ name: "First reviewer", job: "plan" })
      const second = yield* profiles.createEmployee({ name: "Second reviewer", job: "plan" })
      const chat = yield* sessions.create({
        title: "Live collaboration settings",
        teamMode: "selected",
        employeeID: first.id,
      })
      const gate = yield* Deferred.make<void>()
      yield* llm.push(reply().wait(deferredAsPromise(gate)).tool("glob", { pattern: "*.txt" }).toolCalls())
      yield* llm.text("done")
      const running = yield* prompt
        .prompt({
          sessionID: chat.id,
          agent: "creova",
          model: ref,
          parts: [{ type: "text", text: "Find the text files" }],
        })
        .pipe(Effect.forkChild)

      yield* llm.wait(1)
      yield* sessions.setTeamMode({ sessionID: chat.id, mode: "selected", employeeID: second.id })
      yield* Deferred.succeed(gate, undefined)
      yield* Fiber.join(running)

      const inputs = yield* llm.inputs
      expect(inputs).toHaveLength(2)
      expect(JSON.stringify(inputs[0])).toContain(first.id)
      expect(JSON.stringify(inputs[1])).not.toContain(first.id)
      expect(JSON.stringify(inputs[1])).toContain(second.id)
    }),
  { git: true },
  60_000,
)

it.instance(
  "uses the canonical dispatch directory when prompting Auto team choices",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const teams = yield* TeamService
      const profiles = yield* TeamProfileService
      const chat = yield* sessions.create({ title: "Auto dispatch catalog", teamMode: "auto" })

      const runtimeTeam = yield* teams.create({ name: "Auto runtime team", rootSessionID: chat.id })
      yield* teams.update({ teamID: runtimeTeam.id, autoEligible: true })
      yield* teams.addMember({
        teamID: runtimeTeam.id,
        sessionID: SessionID.make("ses_auto_prompt_team_member"),
        name: "Runtime reviewer",
        agent: "plan",
        role: "lead",
      })

      const captain = yield* profiles.createEmployee({ name: "Auto captain", job: "build" })
      const eligibleWorker = yield* profiles.createEmployee({ name: "Auto worker", job: "plan" })
      const profile = yield* profiles.create({
        name: "Auto complete team",
        captain: captain.id,
        members: [
          { employeeID: captain.id, role: "captain", canAutoDispatch: true },
          { employeeID: eligibleWorker.id, canAutoDispatch: true },
        ],
      })
      yield* profiles.update({ profileID: profile.id, autoEligible: true })

      const restricted = yield* profiles.createEmployee({ name: "Restricted worker", job: "general" })
      const restrictedProfile = yield* profiles.create({
        name: "Partially restricted team",
        captain: captain.id,
        members: [
          { employeeID: captain.id, role: "captain", canAutoDispatch: true },
          { employeeID: restricted.id, canAutoDispatch: false },
        ],
      })
      yield* profiles.update({ profileID: restrictedProfile.id, autoEligible: true })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        parts: [{ type: "text", text: "Review these implementation changes" }],
      })
      yield* llm.text("ok")
      yield* prompt.loop({ sessionID: chat.id })

      const catalog = JSON.stringify((yield* llm.inputs).at(-1))
      expect(catalog).toContain("本次会话可派发的团队")
      expect(catalog).toContain("Auto 模式：只有协作明显有益才委派")
      expect(catalog).toContain(`${runtimeTeam.id}`)
      expect(catalog).toContain(`${profile.id}`)
      expect(catalog).not.toContain(`${restrictedProfile.id}`)
      expect(catalog).not.toContain(`${restricted.id}`)
    }),
  { git: true },
  60_000,
)

it.instance(
  "keeps quiet about teams when orchestration is switched off",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({
        ...providerCfg(url),
        experimental: { team_orchestration: false },
      }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const teams = yield* TeamService
      const chat = yield* sessions.create({
        title: "Teams off",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const team = yield* teams.create({ name: "资料组", rootSessionID: chat.id })
      yield* sessions.setTeamMode({ sessionID: chat.id, mode: "selected", teamIDs: [team.id] })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        parts: [{ type: "text", text: "查一下资料" }],
      })
      yield* llm.text("ok")
      yield* prompt.loop({ sessionID: chat.id })

      const payload = JSON.stringify((yield* llm.inputs).at(-1))
      expect(payload).not.toContain("本次会话可派发的团队")
      expect(payload).not.toContain('"name":"team_run"')
      expect(payload).toContain("本轮不使用专家或专家团派发")
    }),
  { git: true },
  60_000,
)

it.instance(
  "tells a run member only about its own tasks",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const ops = yield* TeamOpLogService
      const board = yield* AgentTaskListService
      const chat = yield* sessions.create({
        title: "Board",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const captain = yield* sessions.create({ title: "队长", parentID: chat.id })
      const member = yield* sessions.create({ title: "成员", parentID: captain.id })
      const scope = { runID: "run_board", taskID: "team_board", attempt: 1, readOnly: false }
      yield* ops.scope({ sessionID: captain.id, ...scope })
      yield* ops.scope({ sessionID: member.id, ...scope })
      const mine = yield* board.create({ teamID: "team_board", subject: "查资料", description: "" })
      yield* board.update({ taskID: mine.id, status: "in_progress", ownerSessionID: member.id })
      const theirs = yield* board.create({ teamID: "team_board", subject: "写报告", description: "" })
      yield* board.update({ taskID: theirs.id, status: "in_progress", ownerSessionID: captain.id })

      yield* prompt.prompt({
        sessionID: member.id,
        agent: "build",
        parts: [{ type: "text", text: "我开始干活了" }],
      })
      yield* llm.text("ok")
      yield* prompt.loop({ sessionID: member.id })

      const injected = (yield* MessageV2.filterCompactedEffect(member.id))
        .flatMap((msg) => msg.parts)
        .filter((part): part is MessageV2.TextPart => part.type === "text" && part.synthetic === true)
        .map((part) => part.text)
        .join(String.fromCharCode(10))
      expect(injected).toContain("查资料")
      // 别人的任务注进来只会诱导成员去写别人的看板。
      expect(injected).not.toContain("写报告")
    }),
  { git: true },
  60_000,
)

it.instance(
  "shows the captain the whole board, including unclaimed work",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const ops = yield* TeamOpLogService
      const board = yield* AgentTaskListService
      const chat = yield* sessions.create({
        title: "Captain board",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const captain = yield* sessions.create({ title: "队长", parentID: chat.id })
      yield* ops.scope({
        sessionID: captain.id,
        runID: "run_captain",
        taskID: "team_captain",
        attempt: 1,
        readOnly: false,
      })
      yield* board.create({ teamID: "team_captain", subject: "整理素材", description: "" })
      const owned = yield* board.create({ teamID: "team_captain", subject: "查资料", description: "" })
      yield* board.update({ taskID: owned.id, status: "in_progress", ownerSessionID: captain.id })

      yield* prompt.prompt({
        sessionID: captain.id,
        agent: "build",
        parts: [{ type: "text", text: "看看现在有什么活" }],
      })
      yield* llm.text("ok")
      yield* prompt.loop({ sessionID: captain.id })

      const injected = (yield* MessageV2.filterCompactedEffect(captain.id))
        .flatMap((msg) => msg.parts)
        .filter((part): part is MessageV2.TextPart => part.type === "text" && part.synthetic === true)
        .map((part) => part.text)
        .join(String.fromCharCode(10))
      expect(injected).toContain("查资料")
      expect(injected).toContain("整理素材（未认领）")
      expect(injected).toContain("队长视角")
    }),
  { git: true },
  60_000,
)

it.instance(
  "does not talk about tasks in a session that is not part of a run",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const board = yield* AgentTaskListService
      const chat = yield* sessions.create({
        title: "Plain",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* board.create({ teamID: "team_elsewhere", subject: "别人的活", description: "" })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        parts: [{ type: "text", text: "随便聊聊" }],
      })
      yield* llm.text("ok")
      yield* prompt.loop({ sessionID: chat.id })

      const injected = (yield* MessageV2.filterCompactedEffect(chat.id))
        .flatMap((msg) => msg.parts)
        .filter((part): part is MessageV2.TextPart => part.type === "text")
        .map((part) => part.text)
        .join(String.fromCharCode(10))
      expect(injected).not.toContain("这次运行里")
      expect(injected).not.toContain("别人的活")
    }),
  { git: true },
  60_000,
)
