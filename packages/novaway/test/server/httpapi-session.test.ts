import { afterEach, describe, expect } from "bun:test"
import { mkdir, stat } from "node:fs/promises"
import path from "node:path"
import { Effect, Exit, Fiber, Layer } from "effect"
import { Flag } from "@novaway/core/flag/flag"
import { AppRuntime } from "../../src/effect/app-runtime"
import { Question } from "../../src/question"
import { registerAdapter } from "../../src/control-plane/adapters"
import type { WorkspaceAdapter } from "../../src/control-plane/types"
import { Workspace } from "../../src/control-plane/workspace"
import { PermissionID } from "../../src/permission/schema"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { InstanceBootstrap } from "../../src/project/bootstrap"
import { InstanceBootstrap as InstanceBootstrapService } from "../../src/project/bootstrap-service"
import { InstanceStore } from "../../src/project/instance-store"
import { InstanceRef } from "../../src/effect/instance-ref"
import { Project } from "../../src/project/project"
import { ProjectID } from "../../src/project/schema"
import { Server } from "../../src/server/server"
import { SessionPaths } from "../../src/server/routes/instance/httpapi/groups/session"
import { GlobalPaths } from "../../src/server/routes/instance/httpapi/groups/global"
import { Session } from "@/session/session"
import { MessageID, PartID, SessionID, type SessionID as SessionIDType } from "../../src/session/schema"
import { MessageV2 } from "../../src/session/message-v2"
import { BackgroundJobTable } from "@/background/job.sql"
import { Database } from "@/storage/db"
import { SessionMessageTable, SessionTable } from "@/session/session.sql"
import { SessionMessage } from "@novaway/core/session-message"
import { ModelV2 } from "@novaway/core/model"
import { ProviderV2 } from "@novaway/core/provider"
import * as DateTime from "effect/DateTime"
import * as Log from "@novaway/core/util/log"
import { eq } from "drizzle-orm"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { pollWithTimeout, testEffect } from "../lib/effect"

void Log.init({ print: false })

const originalWorkspaces = Flag.NOVAWAY_EXPERIMENTAL_WORKSPACES
const workspaceLayer = Workspace.defaultLayer.pipe(
  Layer.provide(InstanceStore.defaultLayer),
  Layer.provide(InstanceBootstrap.defaultLayer),
)
const instanceStoreLayer = InstanceStore.defaultLayer.pipe(
  Layer.provide(
    Layer.succeed(InstanceBootstrapService.Service, InstanceBootstrapService.Service.of({ run: Effect.void })),
  ),
)
const it = testEffect(Layer.mergeAll(instanceStoreLayer, Project.defaultLayer, Session.defaultLayer, workspaceLayer))

function app() {
  return Server.Default().app
}

function pathFor(path: string, params: Record<string, string>) {
  return Object.entries(params).reduce((result, [key, value]) => result.replace(`:${key}`, value), path)
}

function createSession(input?: Session.CreateInput) {
  return Session.Service.use((svc) => svc.create(input))
}

function createTextMessage(sessionID: SessionIDType, text: string) {
  return Effect.gen(function* () {
    const svc = yield* Session.Service
    const info = yield* svc.updateMessage({
      id: MessageID.ascending(),
      role: "user",
      sessionID,
      agent: "build",
      model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
      time: { created: Date.now() },
    })
    const part = yield* svc.updatePart({
      id: PartID.ascending(),
      sessionID,
      messageID: info.id,
      type: "text",
      text,
    })
    return { info, part }
  })
}

const localAdapter = (directory: string): WorkspaceAdapter => ({
  name: "Local Test",
  description: "Create a local test workspace",
  configure: (info) => ({ ...info, name: "local-test", directory }),
  create: async () => {
    await mkdir(directory, { recursive: true })
  },
  async remove() {},
  target: () => ({ type: "local" as const, directory }),
})

const createLocalWorkspace = (input: { projectID: Project.Info["id"]; type: string; directory: string }) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      registerAdapter(input.projectID, input.type, localAdapter(input.directory))
      return yield* Workspace.Service.use((svc) =>
        svc.create({
          type: input.type,
          branch: null,
          extra: null,
          projectID: input.projectID,
        }),
      )
    }),
    (info) => Workspace.Service.use((svc) => svc.remove(info.id)).pipe(Effect.ignore),
  )

const insertLegacyAssistantMessage = (sessionID: SessionIDType) =>
  Effect.sync(() => {
    const message = new SessionMessage.Assistant({
      id: SessionMessage.ID.create(),
      type: "assistant",
      agent: "build",
      model: {
        id: ModelV2.ID.make("model"),
        providerID: ProviderV2.ID.make("provider"),
        variant: ModelV2.VariantID.make("default"),
      },
      time: { created: DateTime.makeUnsafe(1) },
      content: [],
    })
    Database.use((db) =>
      db
        .insert(SessionMessageTable)
        .values([
          {
            id: message.id,
            session_id: sessionID,
            type: message.type,
            time_created: 1,
            data: {
              time: { created: 1 },
              agent: message.agent,
              model: message.model,
              content: message.content,
            } as NonNullable<(typeof SessionMessageTable.$inferInsert)["data"]>,
          },
        ])
        .run(),
    )
  })

const setLegacySummaryDiff = (sessionID: SessionIDType) =>
  Effect.sync(() =>
    Database.use((db) =>
      db
        .update(SessionTable)
        .set({
          summary_additions: 1,
          summary_deletions: 0,
          summary_files: 1,
          summary_diffs: [{ additions: 1, deletions: 0 }],
        })
        .where(eq(SessionTable.id, sessionID))
        .run(),
    ),
  )

const getWorkspaceID = (sessionID: SessionIDType) =>
  Effect.sync(() =>
    Database.use((db) =>
      db
        .select({ workspaceID: SessionTable.workspace_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, sessionID))
        .get(),
    ),
  )

const clearSessionPath = (sessionID: SessionIDType) =>
  Effect.sync(() =>
    Database.use((db) => db.update(SessionTable).set({ path: null }).where(eq(SessionTable.id, sessionID)).run()),
  )

function request(path: string, init?: RequestInit) {
  return Effect.promise(async () => app().request(path, init))
}

function json<T>(response: Response) {
  return Effect.promise(async () => {
    if (response.status !== 200) throw new Error(await response.text())
    return (await response.json()) as T
  })
}

function responseJson(response: Response) {
  return Effect.promise(() => response.json())
}

function requestJson<T>(path: string, init?: RequestInit) {
  return request(path, init).pipe(Effect.flatMap(json<T>))
}

afterEach(async () => {
  Flag.NOVAWAY_EXPERIMENTAL_WORKSPACES = originalWorkspaces
  await disposeAllInstances()
  await resetDatabase()
})

describe("session HttpApi", () => {
  it.instance("retry watcher checks ownership, credentials and stale attempts", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const current = yield* createSession({ permission: [{ permission: "monitor", pattern: "*", action: "allow" }] })
      const other = yield* createSession()
      const startedAt = Date.now() - 5000
      const metadata = { sessionID: current.id, sessionId: current.id, command: "echo ready", timeout: 5, resumable: true }
      Database.use((db) => db.insert(BackgroundJobTable).values([
        { id: "job_retry_test", type: "monitor", status: "error", started_at: startedAt, metadata },
        { id: "job_auth_test", type: "subscribe", status: "error", started_at: startedAt,
          metadata: { ...metadata, auth: true, url: "https://example.invalid", every: 60 } },
      ]).run())
      const retry = (sessionID: string, jobID: string, time = startedAt) =>
        request(pathFor(SessionPaths.backgroundRetry, { sessionID, jobID }), {
          method: "POST", headers: { "x-novaway-directory": test.directory, "content-type": "application/json" },
          body: JSON.stringify({ startedAt: time }),
        })
      expect((yield* retry(other.id, "job_retry_test")).status).toBe(404)
      expect((yield* retry(current.id, "job_auth_test")).status).toBe(400)
      expect((yield* retry(current.id, "job_retry_test", 1)).status).toBe(400)
      const response = yield* retry(current.id, "job_retry_test")
      expect(response.status).toBe(200)
      expect((yield* json<{ id: string }>(response)).id).toBe("job_retry_test")
      expect((yield* retry(current.id, "job_retry_test")).status).toBe(400)
    }),
  )

  it.instance("creates isolated conversations outside user project scope", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const ordinary = yield* createSession()
      const response = yield* request(SessionPaths.globalCreate, { method: "POST" })
      const created = yield* json<Session.Info>(response)
      expect(created.scope).toBe("project")
      expect(created.projectID).toBe(ProjectID.chat)
      expect(created.workspaceID).toBeUndefined()
      expect(created.directory).toContain(path.join("global-chat", "sessions"))
      expect((yield* Effect.promise(() => stat(created.directory))).isDirectory()).toBe(true)
      const second = yield* json<Session.Info>(yield* request(SessionPaths.globalCreate, { method: "POST" }))
      expect(second.directory).not.toBe(created.directory)
      expect((yield* Effect.promise(() => stat(second.directory))).isDirectory()).toBe(true)
      const projectInstance = yield* InstanceStore.Service.use((store) => store.load({ directory: test.directory }))
      const listed = yield* Session.Service.use((service) => service.list()).pipe(
        Effect.provideService(InstanceRef, projectInstance),
      )
      expect(listed.map((item) => item.id)).not.toContain(created.id)

      const headers = { "x-novaway-directory": "global-chat" }
      // 目录别名必须解析到隔离的 global-chat 实例，而不是服务器 cwd 下的同名目录。
      const resolvedPath = yield* json<{ directory: string }>(yield* request("/path", { headers }))
      expect(resolvedPath.directory).toContain("global-chat")
      expect(resolvedPath.directory).not.toContain("packages")
      const sessionPath = (route: string) => pathFor(route, { sessionID: created.id })
      const messageID = MessageID.ascending()
      const accepted = yield* request(sessionPath(SessionPaths.prompt), {
        headers: { ...headers, "content-type": "application/json" },
        method: "POST",
        body: JSON.stringify({ messageID, noReply: true, parts: [{ type: "text", text: "hello" }] }),
      })
      expect(accepted.status).toBe(200)
      const listInbox = () =>
        requestJson<Session.Info[]>(`${SessionPaths.list}?directory=global-chat&roots=true&limit=50`)
      const inbox = yield* listInbox()
      const ids = inbox.map((row) => row.id)
      expect(ids).toContain(created.id)
      expect(ids).toContain(second.id)
      expect(ids).not.toContain(ordinary.id)
      const privateHeaders = { "x-novaway-directory": created.directory }
      const privateRows = yield* requestJson<Session.Info[]>(SessionPaths.list, { headers: privateHeaders })
      expect(privateRows.map((row) => row.id)).toEqual([created.id])
      for (const text of ["hello", "changed"]) {
        const replay = yield* request(sessionPath(SessionPaths.prompt), {
          headers: { ...headers, "content-type": "application/json" },
          method: "POST",
          body: JSON.stringify({ messageID, noReply: true, parts: [{ type: "text", text }] }),
        })
        expect(replay.status).toBe(400)
      }
      // Drop the actual HTTP server's instance cache before reopening the conversation.
      expect(yield* requestJson<boolean>(GlobalPaths.dispose, { method: "POST" })).toBe(true)
      const history = yield* requestJson<MessageV2.WithParts[]>(sessionPath(SessionPaths.messages), { headers })
      expect(history[0]?.parts.filter((part) => part.type === "text")).toMatchObject([{ text: "hello" }])
      const reopened = yield* requestJson<Project.Info>("/project/current", { headers: privateHeaders })
      expect(reopened.id).toBe(ProjectID.chat)
      const reopenedPath = yield* requestJson<{ worktree: string }>("/path", { headers: privateHeaders })
      expect(reopenedPath.worktree).toBe(created.directory)
      expect((yield* listInbox()).map((row) => row.id)).toContain(created.id)
      const asyncID = MessageID.ascending()
      const dispatch = (text: string) =>
        request(sessionPath(SessionPaths.promptAsync), {
          headers: { ...headers, "content-type": "application/json" },
          method: "POST",
          body: JSON.stringify({ messageID: asyncID, noReply: true, parts: [{ type: "text", text }] }),
        })
      expect((yield* dispatch("queued")).status).toBe(204)
      const read = () => request(pathFor(SessionPaths.message, { sessionID: created.id, messageID: asyncID }), { headers })
      yield* pollWithTimeout(
        read().pipe(Effect.map((response) => response.status === 200 ? true : undefined)),
        "Queued message was not persisted",
      )
      expect((yield* dispatch("queued")).status).toBe(204)
      expect((yield* dispatch("changed")).status).toBe(400)
      const saved = yield* json<MessageV2.WithParts>(yield* read())
      expect(saved.parts.filter((part) => part.type === "text")).toMatchObject([{ text: "queued" }])
      // The alias route must resolve subsequent session operations to its private
      // project instance; accepting the first prompt proves the session is not
      // being sent back through the restricted global-scope runtime.
      const sessionInfo = yield* json<Session.Info>(yield* request(sessionPath(SessionPaths.get), { headers }))
      expect(sessionInfo.id).toBe(created.id)
      expect(sessionInfo.scope).toBe("project")
      expect(sessionInfo.directory).toBe(created.directory)
    }),
  )
  it.instance(
    "returns declared not found errors for read routes",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-novaway-directory": test.directory }
        const missingSession = SessionID.descending()
        const missingSessionBody = {
          name: "NotFoundError",
          data: { message: `Session not found: ${missingSession}` },
        }

        const get = yield* request(pathFor(SessionPaths.get, { sessionID: missingSession }), { headers })
        expect(get.status).toBe(404)
        expect(yield* responseJson(get)).toEqual(missingSessionBody)

        const children = yield* request(pathFor(SessionPaths.children, { sessionID: missingSession }), { headers })
        expect(children.status).toBe(404)
        expect(yield* responseJson(children)).toEqual(missingSessionBody)

        const todo = yield* request(pathFor(SessionPaths.todo, { sessionID: missingSession }), { headers })
        expect(todo.status).toBe(404)
        expect(yield* responseJson(todo)).toEqual(missingSessionBody)

        const messages = yield* request(pathFor(SessionPaths.messages, { sessionID: missingSession }), { headers })
        expect(messages.status).toBe(404)
        expect(yield* responseJson(messages)).toEqual(missingSessionBody)

        const remove = yield* request(pathFor(SessionPaths.remove, { sessionID: missingSession }), {
          headers,
          method: "DELETE",
        })
        expect(remove.status).toBe(404)
        expect(yield* responseJson(remove)).toEqual(missingSessionBody)

        const prompt = yield* request(pathFor(SessionPaths.prompt, { sessionID: missingSession }), {
          headers: { ...headers, "content-type": "application/json" },
          method: "POST",
          body: JSON.stringify({ agent: "build", noReply: true, parts: [{ type: "text", text: "hello" }] }),
        })
        expect(prompt.status).toBe(404)
        expect(yield* responseJson(prompt)).toEqual(missingSessionBody)

        const abort = yield* request(pathFor(SessionPaths.abort, { sessionID: missingSession }), {
          headers,
          method: "POST",
        })
        expect(abort.status).toBe(200)
        expect(yield* responseJson(abort)).toBe(true)

        const session = yield* createSession({ title: "missing message" })
        const missingMessage = MessageID.ascending()
        const message = yield* request(
          pathFor(SessionPaths.message, { sessionID: session.id, messageID: missingMessage }),
          { headers },
        )
        expect(message.status).toBe(404)
        expect(yield* responseJson(message)).toEqual({
          name: "NotFoundError",
          data: { message: `Message not found: ${missingMessage}` },
        })
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "routes question replies and rejects for private workspace-free conversations",
    () =>
      Effect.gen(function* () {
        const created = yield* json<Session.Info>(yield* request(SessionPaths.globalCreate, { method: "POST" }))
        expect(created.projectID).toBe(ProjectID.chat)
        expect(created.directory).toContain(path.join("global-chat", "sessions"))

        const privateInstance = yield* Effect.promise(() =>
          AppRuntime.runPromise(InstanceStore.Service.use((store) => store.load({ directory: created.directory }))),
        )
        const ask = (title: string) =>
          AppRuntime.runFork(
            Question.Service.use((service) =>
              service.ask({
                sessionID: created.id,
                questions: [
                  {
                    question: title,
                    header: title,
                    options: [{ label: "Yes", description: "Confirm" }],
                  },
                ],
              }),
            ).pipe(Effect.provideService(InstanceRef, privateInstance)),
          )
        const listPending = () =>
          Effect.promise(() =>
            AppRuntime.runPromise(
              Question.Service.use((service) => service.list()).pipe(
                Effect.provideService(InstanceRef, privateInstance),
              ),
            ),
          )

        const first = ask("First question")
        const firstPending = yield* pollWithTimeout(
          listPending().pipe(Effect.map((items) => items[0])),
          "Question was not pending in the private workspace-free instance",
        )
        const wrongReply = yield* request(`/question/${firstPending.id}/reply`, {
          method: "POST",
          headers: { "x-novaway-directory": "global-chat", "content-type": "application/json" },
          body: JSON.stringify({ answers: [["Yes"]] }),
        })
        expect(wrongReply.status).toBe(404)

        const replied = yield* request(
          `/question/${firstPending.id}/reply?directory=${encodeURIComponent(created.directory)}`,
          {
            method: "POST",
            headers: { "x-novaway-directory": "global-chat", "content-type": "application/json" },
            body: JSON.stringify({ answers: [["Yes"]] }),
          },
        )
        expect(replied.status).toBe(200)
        expect(yield* Effect.promise(() => AppRuntime.runPromise(Fiber.join(first)))).toEqual([["Yes"]])

        const second = ask("Second question")
        const secondPending = yield* pollWithTimeout(
          listPending().pipe(Effect.map((items) => items.find((item) => item.id !== firstPending.id))),
          "Second question was not pending in the private workspace-free instance",
        )
        const rejected = yield* request(
          `/question/${secondPending.id}/reject?directory=${encodeURIComponent(created.directory)}`,
          {
            method: "POST",
            headers: { "x-novaway-directory": "global-chat" },
          },
        )
        expect(rejected.status).toBe(200)
        const exit = yield* Effect.promise(() => AppRuntime.runPromiseExit(Fiber.join(second)))
        expect(Exit.isFailure(exit)).toBe(true)
        expect(yield* listPending()).toHaveLength(0)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "returns a sanitized sandbox denial before shell execution and keeps reads available",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-novaway-directory": test.directory, "content-type": "application/json" }
        const session = yield* createSession({ title: "sandbox denial" })
        const params = { sessionID: session.id }
        const response = yield* request(pathFor(SessionPaths.shell, params), {
          headers,
          method: "POST",
          body: JSON.stringify({ agent: "build", command: "echo secret > denied.txt" }),
        })
        expect(response.status).toBe(400)
        expect(yield* responseJson(response)).toEqual({
          name: "BadRequest",
          data: { kind: "sandbox_unavailable", message: "Sandbox backend is unavailable or misconfigured" },
        })
        expect(yield* Effect.promise(() => Bun.file(path.join(test.directory, "denied.txt")).exists())).toBe(false)
        expect(yield* requestJson(pathFor(SessionPaths.messages, params), { headers })).toEqual([])
      }),
    { git: true, config: { sandbox: { enabled: true, backend: "landlock" } } },
  )

  it.instance(
    "serves read routes",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-novaway-directory": test.directory }
        const parent = yield* createSession({ title: "parent" })
        const child = yield* createSession({ title: "child", parentID: parent.id })
        const message = yield* createTextMessage(parent.id, "hello")
        yield* createTextMessage(parent.id, "world")

        const listed = yield* requestJson<Session.Info[]>(`${SessionPaths.list}?roots=true`, { headers })
        expect(listed.map((item) => item.id)).toContain(parent.id)
        expect(Object.hasOwn(listed[0]!, "parentID")).toBe(false)

        expect(yield* requestJson<Record<string, unknown>>(SessionPaths.status, { headers })).toEqual({})

        expect(
          yield* requestJson<Session.Info>(pathFor(SessionPaths.get, { sessionID: parent.id }), { headers }),
        ).toMatchObject({ id: parent.id, title: "parent" })

        expect(
          (yield* requestJson<Session.Info[]>(pathFor(SessionPaths.children, { sessionID: parent.id }), {
            headers,
          })).map((item) => item.id),
        ).toEqual([child.id])

        expect(
          yield* requestJson<unknown[]>(pathFor(SessionPaths.todo, { sessionID: parent.id }), { headers }),
        ).toEqual([])

        expect(
          yield* requestJson<unknown[]>(pathFor(SessionPaths.diff, { sessionID: parent.id }), { headers }),
        ).toEqual([])

        const messages = yield* request(`${pathFor(SessionPaths.messages, { sessionID: parent.id })}?limit=1`, {
          headers,
        })
        const messagePage = yield* json<MessageV2.WithParts[]>(messages)
        const nextCursor = messages.headers.get("x-next-cursor")
        expect(nextCursor).toBeTruthy()
        expect(messagePage[0]?.parts[0]).toMatchObject({ type: "text" })

        expect(
          (yield* request(`${pathFor(SessionPaths.messages, { sessionID: parent.id })}?before=${nextCursor}`, {
            headers,
          })).status,
        ).toBe(400)
        expect(
          (yield* request(`${pathFor(SessionPaths.messages, { sessionID: parent.id })}?limit=1&before=invalid`, {
            headers,
          })).status,
        ).toBe(400)

        expect(
          yield* requestJson<MessageV2.WithParts>(
            pathFor(SessionPaths.message, { sessionID: parent.id, messageID: message.info.id }),
            { headers },
          ),
        ).toMatchObject({ info: { id: message.info.id } })

        yield* insertLegacyAssistantMessage(parent.id)

        expect(
          (yield* requestJson<{ data: SessionMessage.Message[] }>(`/api/session/${parent.id}/message`, { headers }))
            .data,
        ).toMatchObject([{ type: "assistant" }])
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "serves sessions with migrated summary diffs missing file details",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const session = yield* createSession({ title: "legacy diff" })
        yield* setLegacySummaryDiff(session.id)

        const response = yield* request(pathFor(SessionPaths.get, { sessionID: session.id }), {
          headers: { "x-novaway-directory": test.directory },
        })

        expect(response.status).toBe(200)
        expect((yield* json<Session.Info>(response)).summary?.diffs).toEqual([{ additions: 1, deletions: 0 }])
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "serves lifecycle mutation routes",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-novaway-directory": test.directory, "content-type": "application/json" }

        const createdEmpty = yield* requestJson<Session.Info>(SessionPaths.create, {
          method: "POST",
          headers,
        })
        expect(createdEmpty.id).toBeTruthy()

        const created = yield* requestJson<Session.Info>(SessionPaths.create, {
          method: "POST",
          headers,
          body: JSON.stringify({ title: "created" }),
        })
        expect(created.title).toBe("created")

        const updated = yield* requestJson<Session.Info>(pathFor(SessionPaths.update, { sessionID: created.id }), {
          method: "PATCH",
          headers,
          body: JSON.stringify({ title: "updated", time: { archived: 1 } }),
        })
        expect(updated).toMatchObject({ id: created.id, title: "updated", time: { archived: 1 } })

        const forked = yield* requestJson<Session.Info>(pathFor(SessionPaths.fork, { sessionID: created.id }), {
          method: "POST",
          headers,
        })
        expect(forked.id).not.toBe(created.id)

        expect(
          yield* requestJson<boolean>(pathFor(SessionPaths.abort, { sessionID: created.id }), {
            method: "POST",
            headers,
          }),
        ).toBe(true)

        expect(
          yield* requestJson<boolean>(pathFor(SessionPaths.remove, { sessionID: created.id }), {
            method: "DELETE",
            headers,
          }),
        ).toBe(true)
      }),
    { git: true, config: { formatter: false, lsp: false, share: "disabled" } },
  )

  it.instance(
    "persists selected workspace id when creating a session",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        Flag.NOVAWAY_EXPERIMENTAL_WORKSPACES = true
        const project = yield* Project.use.fromDirectory(test.directory)
        const workspace = yield* createLocalWorkspace({
          projectID: project.project.id,
          type: "session-create-workspace",
          directory: path.join(test.directory, ".workspace-local"),
        })

        const created = yield* requestJson<Session.Info>(`${SessionPaths.create}?workspace=${workspace.id}`, {
          method: "POST",
          headers: { "x-novaway-directory": test.directory, "content-type": "application/json" },
          body: JSON.stringify({ title: "workspace session" }),
        })
        const messages = yield* request(
          `${pathFor(SessionPaths.messages, { sessionID: created.id })}?workspace=${workspace.id}`,
          {
            headers: { "x-novaway-directory": test.directory },
          },
        )

        expect(created).toMatchObject({ id: created.id, workspaceID: workspace.id })
        expect(messages.status).toBe(200)
        expect(yield* getWorkspaceID(created.id)).toEqual({ workspaceID: workspace.id })
      }),
    { git: true, config: { formatter: false, lsp: false, share: "disabled" } },
  )

  it.instance(
    "validates archived timestamp values",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-novaway-directory": test.directory, "content-type": "application/json" }
        const session = yield* createSession({ title: "archived" })
        const body = JSON.stringify({ time: { archived: -1 } })

        const response = yield* request(pathFor(SessionPaths.update, { sessionID: session.id }), {
          method: "PATCH",
          headers,
          body,
        })
        expect(response.status).toBe(200)
        expect((yield* json<Session.Info>(response)).time.archived).toBe(-1)
        const restored = yield* request(pathFor(SessionPaths.update, { sessionID: session.id }), {
          method: "PATCH",
          headers,
          body: JSON.stringify({ time: { archived: null } }),
        })
        expect(restored.status).toBe(200)
        expect((yield* json<Session.Info>(restored)).time.archived).toBeUndefined()
        const list = yield* request("/session", { headers })
        expect((yield* json<Session.Info[]>(list)).some((row) => row.id === session.id)).toBe(true)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "uses project-scoped path and directory precedence",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const currentDir = path.join(test.directory, "packages", "novaway", "src")
        yield* Effect.promise(() => mkdir(currentDir, { recursive: true }))

        const store = yield* InstanceStore.Service
        const { pathSession, pathlessSession } = yield* store.provide(
          { directory: currentDir },
          Effect.gen(function* () {
            return {
              pathSession: yield* createSession(),
              pathlessSession: yield* createSession(),
            }
          }).pipe(Effect.provideService(TestInstance, { directory: currentDir }), Effect.provide(Session.defaultLayer)),
        )
        yield* clearSessionPath(pathlessSession.id)

        const query = new URLSearchParams({
          scope: "project",
          path: "packages/novaway/src",
          directory: currentDir,
        })
        const headers = { "x-novaway-directory": test.directory }
        const sessions = (yield* json<Session.Info[]>(
          yield* request(`${SessionPaths.list}?${query}`, { headers }),
        )).map((item) => item.id)

        expect(sessions).toContain(pathSession.id)
        expect(sessions).not.toContain(pathlessSession.id)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "serves paginated message link headers",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-novaway-directory": test.directory }
        const session = yield* createSession({ title: "messages" })
        yield* createTextMessage(session.id, "first")
        yield* createTextMessage(session.id, "second")
        const route = `${pathFor(SessionPaths.messages, { sessionID: session.id })}?limit=1`

        const response = yield* request(route, { headers })

        expect(response.headers.get("x-next-cursor")).toBeTruthy()
        expect(response.headers.get("link")).toContain("limit=1")
        expect(response.headers.get("access-control-expose-headers")?.toLowerCase()).toContain("x-next-cursor")
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "clears all session messages atomically while preserving the session",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-novaway-directory": test.directory }
        const session = yield* createSession({ title: "clear messages" })
        const first = yield* createTextMessage(session.id, "first")
        const second = yield* createTextMessage(session.id, "second")

        expect(
          yield* requestJson<boolean>(pathFor(SessionPaths.clearMessages, { sessionID: session.id }), {
            method: "DELETE",
            headers,
          }),
        ).toBe(true)

        expect(
          yield* requestJson<Session.Info>(pathFor(SessionPaths.get, { sessionID: session.id }), { headers }),
        ).toMatchObject({
          id: session.id,
          title: "clear messages",
        })
        expect(
          yield* requestJson<MessageV2.WithParts[]>(pathFor(SessionPaths.messages, { sessionID: session.id }), {
            headers,
          }),
        ).toEqual([])
        expect(first.info.id).not.toBe(second.info.id)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "serves message mutation routes",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-novaway-directory": test.directory, "content-type": "application/json" }
        const session = yield* createSession({ title: "messages" })
        const first = yield* createTextMessage(session.id, "first")
        const second = yield* createTextMessage(session.id, "second")

        const updated = yield* requestJson<MessageV2.Part>(
          pathFor(SessionPaths.updatePart, {
            sessionID: session.id,
            messageID: first.info.id,
            partID: first.part.id,
          }),
          {
            method: "PATCH",
            headers,
            body: JSON.stringify({ ...first.part, text: "updated" }),
          },
        )
        expect(updated).toMatchObject({ id: first.part.id, type: "text", text: "updated" })

        expect(
          yield* requestJson<boolean>(
            pathFor(SessionPaths.deletePart, {
              sessionID: session.id,
              messageID: first.info.id,
              partID: first.part.id,
            }),
            { method: "DELETE", headers },
          ),
        ).toBe(true)

        expect(
          yield* requestJson<boolean>(
            pathFor(SessionPaths.deleteMessage, { sessionID: session.id, messageID: second.info.id }),
            { method: "DELETE", headers },
          ),
        ).toBe(true)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "rejects part updates whose path and body ids disagree",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-novaway-directory": test.directory, "content-type": "application/json" }
        const session = yield* createSession({ title: "part mismatch" })
        const message = yield* createTextMessage(session.id, "first")
        const response = yield* request(
          pathFor(SessionPaths.updatePart, {
            sessionID: session.id,
            messageID: message.info.id,
            partID: message.part.id,
          }),
          {
            method: "PATCH",
            headers,
            body: JSON.stringify({ ...message.part, id: PartID.ascending() }),
          },
        )

        expect(response.status).toBe(400)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "previews unverifiable rollback paths and refuses direct confirmation without losing messages",
    () =>
      Effect.gen(function* () {
        const { directory } = yield* TestInstance
        const service = yield* Session.Service
        const session = yield* createSession({ title: "rollback conflict" })
        const sessionID = session.id
        const user = yield* createTextMessage(sessionID, "edit")
        const assistant = yield* service.updateMessage({
          id: MessageID.ascending(),
          parentID: user.info.id,
          role: "assistant",
          sessionID,
          agent: "build",
          mode: "build",
          path: { cwd: directory, root: directory },
          cost: 0,
          tokens: { output: 0, input: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: ModelID.make("test"),
          providerID: ProviderID.make("test"),
          time: { created: Date.now() },
        })
        const file = path.join(directory, "manual.txt")
        yield* Effect.promise(() => Bun.write(file, "keep me"))
        yield* service.updatePart({
          id: PartID.ascending(),
          messageID: assistant.id,
          sessionID,
          type: "patch",
          hash: "legacy",
          files: [file],
        })
        const init = {
          method: "POST",
          headers: { "x-novaway-directory": directory, "content-type": "application/json" },
          body: JSON.stringify({ messageID: user.info.id }),
        }
        const preview = yield* requestJson(pathFor(SessionPaths.revertPreview, { sessionID }), init)
        expect(preview).toMatchObject([{ file: file.replaceAll("\\", "/"), conflict: true }])
        expect((yield* request(pathFor(SessionPaths.revert, { sessionID }), init)).status).toBe(400)
        expect(yield* Effect.promise(() => Bun.file(file).text())).toBe("keep me")
        expect(yield* service.messages({ sessionID })).toHaveLength(2)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )

  it.instance(
    "serves remaining non-LLM session mutation routes",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const headers = { "x-novaway-directory": test.directory, "content-type": "application/json" }
        const session = yield* createSession({ title: "remaining" })

        expect(
          yield* requestJson<Session.Info>(pathFor(SessionPaths.revert, { sessionID: session.id }), {
            method: "POST",
            headers,
            body: JSON.stringify({ messageID: MessageID.ascending() }),
          }),
        ).toMatchObject({ id: session.id })

        expect(
          yield* requestJson<Session.Info>(pathFor(SessionPaths.unrevert, { sessionID: session.id }), {
            method: "POST",
            headers,
          }),
        ).toMatchObject({ id: session.id })

        expect(
          yield* requestJson<boolean>(
            pathFor(SessionPaths.permissions, {
              sessionID: session.id,
              permissionID: String(PermissionID.ascending()),
            }),
            {
              method: "POST",
              headers,
              body: JSON.stringify({ response: "once" }),
            },
          ),
        ).toBe(true)
      }),
    { git: true, config: { formatter: false, lsp: false } },
  )
})
