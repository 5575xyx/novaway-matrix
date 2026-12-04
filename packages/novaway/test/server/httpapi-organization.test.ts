import { expect } from "bun:test"
import { ConfigProvider, Effect, Layer } from "effect"
import { HttpRouter } from "effect/unstable/http"
import { createNovawayClient } from "@novaway/sdk/v2"
import { HttpApiApp } from "../../src/server/routes/instance/httpapi/server"
import { Server } from "../../src/server/server"
import { tmpdir } from "../fixture/fixture"
import { it } from "../lib/effect"

const tmpdirScoped = (options: Parameters<typeof tmpdir>[0]) =>
  Effect.acquireRelease(
    Effect.promise(() => tmpdir(options)),
    (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
  )

it.live("validates organization batches against the server roster and isolates workspace metadata", () =>
  Effect.gen(function* () {
    const workspace = yield* tmpdirScoped({ git: true, config: { agent: { "org-test-role": { mode: "subagent" } } } })
    const other = yield* tmpdirScoped({ git: true })
    const app = Server.Default().app
    const root = "/settings/organization"
    const request = (path: string, options: RequestInit = {}, directory = workspace.path) =>
      Effect.promise(() =>
        Promise.resolve(
          app.request(root + path, {
            ...options,
            headers: { "content-type": "application/json", "x-novaway-directory": directory },
          }),
        ),
      )
    const roster = yield* request("")
    expect(roster.status).toBe(200)
    const initial = (yield* Effect.promise(() => roster.json())) as {
      revision: number
      rosterVersion: string
      rows: { id: string }[]
      orphanAssignments: { id: string }[]
    }
    expect(initial.rows.map((row) => row.id)).toContain("agent:org-test-role")
    expect(initial.orphanAssignments).toEqual([])
    const department = yield* request("/department", {
      method: "PUT",
      body: JSON.stringify({
        revision: initial.revision,
        department: { id: "research", name: "Research", archived: false },
      }),
    })
    expect(department.status).toBe(200)
    const created = yield* Effect.promise(() =>
      Promise.resolve(
        app.request("/team/employee", {
          method: "POST",
          headers: { "content-type": "application/json", "x-novaway-directory": workspace.path },
          body: JSON.stringify({ name: "Test executor", job: "org-test-role", skills: ["Interview analysis"] }),
        }),
      ),
    )
    expect(created.status).toBe(200)
    const executor = (yield* Effect.promise(() => created.json())) as { id: string }
    const directory = (workspaceDir = workspace.path) =>
      Effect.promise(async () => {
        const response = await app.request("/expert-center/experts", {
          headers: { "x-novaway-directory": workspaceDir },
        })
        expect(response.status).toBe(200)
        const cards = (await response.json()) as { id: string; available: boolean; autoEligible: boolean }[]
        return cards.find((card) => card.id === executor.id)
      })
    const before = yield* directory()
    expect(before).toMatchObject({ available: true, capabilities: ["Interview analysis"] })
    expect(before).not.toHaveProperty("department")
    const apply = (id: string, rosterVersion: string) =>
      request("/batch", {
        method: "POST",
        body: JSON.stringify({
          batchID: "batch",
          revision: initial.revision + 1,
          rosterVersion,
          edits: [{ id, patch: { position: "Reviewer", department: "research" } }],
        }),
      })
    const staleRoster = yield* apply("agent:org-test-role", "wrong")
    expect(staleRoster.status).toBe(409)
    expect(yield* Effect.promise(() => staleRoster.json())).toMatchObject({ reason: "roster-changed", ids: [] })
    expect((yield* apply("agent:does-not-exist", initial.rosterVersion)).status).toBe(400)
    expect((yield* apply("agent:compaction", initial.rosterVersion)).status).toBe(400)
    expect((yield* apply("agent:org-test-role", initial.rosterVersion)).status).toBe(200)
    const changed = yield* request("")
    expect(yield* Effect.promise(() => changed.json())).toMatchObject({
      rows: expect.arrayContaining([
        expect.objectContaining({
          id: "agent:org-test-role",
          name: "org-test-role",
          source: "custom",
          platform: false,
          assignment: { position: "Reviewer", department: "research" },
          suggestion: { status: "manual", reason: "preserve-manual-assignment" },
        }),
      ]),
    })
    expect(yield* directory()).toMatchObject({
      position: "Reviewer",
      department: { id: "research", name: "Research" },
      available: before?.available,
      autoEligible: before?.autoEligible,
    })
    expect(yield* directory(other.path)).not.toHaveProperty("department")
    const isolated = yield* request("", {}, other.path)
    expect(yield* Effect.promise(() => isolated.json())).toMatchObject({ revision: 0, batches: [] })
    expect((yield* request("/batch/batch/undo", { method: "POST" })).status).toBe(200)
    expect(yield* directory()).not.toHaveProperty("position")
    const reverted = yield* request("")
    expect(yield* Effect.promise(() => reverted.json())).toMatchObject({
      batches: [{ id: "batch", undone: true, count: 1 }],
    })
    const treeResponse = yield* request("")
    const tree = (yield* Effect.promise(() => treeResponse.json())) as {
      revision: number
      departmentHierarchy?: boolean
    }
    expect(tree.departmentHierarchy).toBe(true)
    expect(
      (yield* request("/department", {
        method: "PUT",
        body: JSON.stringify({
          revision: tree.revision,
          department: {
            id: "field",
            name: "Field research",
            archived: false,
            parentId: "research",
          },
        }),
      })).status,
    ).toBe(200)
    const nested = yield* request("")
    expect(yield* Effect.promise(() => nested.json())).toMatchObject({
      departments: expect.arrayContaining([expect.objectContaining({ id: "field", parentId: "research" })]),
    })
  }),
)

it.live("independent SDK clients observe organization updates in the same instance scope", () =>
  Effect.gen(function* () {
    const workspace = yield* tmpdirScoped({ git: true })
    const app = Server.Default().app
    const fetcher = Object.assign(
      async (request: RequestInfo | URL, init?: RequestInit) =>
        app.request(request instanceof Request ? request : new Request(request, init)),
      { preconnect: globalThis.fetch.preconnect },
    ) satisfies typeof globalThis.fetch
    const client = () => createNovawayClient({ baseUrl: "http://localhost", directory: workspace.path, fetch: fetcher })
    const writer = client()
    const reader = client()
    const before = yield* Effect.promise(() =>
      writer.settings.organization.roster({ directory: workspace.path }, { throwOnError: true }),
    )
    expect(before.data).toBeDefined()
    const saved = yield* Effect.promise(() =>
      writer.settings.organization.department(
        {
          directory: workspace.path,
          revision: before.data.revision,
          department: { id: "shared", name: "Shared scope", archived: false },
        },
        { throwOnError: true },
      ),
    )
    expect(saved.data).toMatchObject({ changed: 1, revision: before.data.revision + 1 })
    const observed = yield* Effect.promise(() =>
      reader.settings.organization.roster({ directory: workspace.path }, { throwOnError: true }),
    )
    expect(observed.data).toMatchObject({
      revision: before.data.revision + 1,
      departments: [expect.objectContaining({ id: "shared", name: "Shared scope" })],
    })
  }),
)

it.live("rejects unauthorized organization reads and writes", () =>
  Effect.gen(function* () {
    const handler = HttpRouter.toWebHandler(
      HttpApiApp.createRoutes().pipe(
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ NOVAWAY_SERVER_PASSWORD: "org-test" }))),
      ),
      { disableLogger: true },
    ).handler
    for (const request of [
      new Request("http://localhost/settings/organization"),
      new Request("http://localhost/settings/organization/department", { method: "PUT" }),
      new Request("http://localhost/settings/organization/batch", { method: "POST" }),
      new Request("http://localhost/settings/organization/batch/test/undo", { method: "POST" }),
    ]) {
      const response = yield* Effect.promise(() => handler(request, HttpApiApp.context))
      expect(response.status).toBe(401)
    }
  }),
)
