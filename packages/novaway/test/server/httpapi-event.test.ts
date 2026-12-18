import { afterEach, describe, expect, test } from "bun:test"
import { Bus } from "../../src/bus"
import { BackgroundJobTable } from "../../src/background/job.sql"
import { Database } from "../../src/storage/db"
import { AppRuntime } from "../../src/effect/app-runtime"
import { InstanceRef } from "../../src/effect/instance-ref"
import { Server } from "../../src/server/server"
import { EvolutionPaths } from "../../src/server/routes/instance/httpapi/groups/evolution"
import { EventPaths } from "../../src/server/routes/instance/httpapi/groups/event"
import { MemoryPaths } from "../../src/server/routes/instance/httpapi/groups/memory"
import { Event as ServerEvent } from "../../src/server/event"
import * as Log from "@novaway/core/util/log"
import { Effect, Schema } from "effect"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, reloadTestInstance, tmpdir } from "../fixture/fixture"

void Log.init({ print: false })

function app() {
  return Server.Default().app
}

const EventData = Schema.Struct({
  id: Schema.optional(Schema.String),
  type: Schema.String,
  properties: Schema.Record(Schema.String, Schema.Any),
})

async function readChunk(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error("timed out waiting for event")), 5_000)
      }),
    ])
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

async function readFirstEvent(response: Response) {
  if (!response.body) throw new Error("missing response body")
  const reader = response.body.getReader()
  try {
    return await readEvent(reader)
  } finally {
    await reader.cancel()
  }
}

async function readEvent(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const result = await readChunk(reader)
  if (result.done || !result.value) throw new Error("event stream closed")
  return Schema.decodeUnknownSync(EventData)(JSON.parse(new TextDecoder().decode(result.value).replace(/^data: /, "")))
}

async function readStatusWithin(reader: ReadableStreamDefaultReader<Uint8Array>, delay: number) {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      reader.read().then((result) => (result.done ? "closed" : "event")),
      new Promise<"open">((resolve) => {
        timeout = setTimeout(() => resolve("open"), delay)
      }),
    ])
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

async function expectOk(response: Response) {
  if (response.status === 200) return
  throw new Error(`expected 200, got ${response.status}: ${await response.text()}`)
}

async function settleEventSubscription() {
  await new Promise((resolve) => setTimeout(resolve, 20))
}

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

describe("event HttpApi", () => {
  test("serves event stream", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const response = await app().request(EventPaths.event, { headers: { "x-novaway-directory": tmp.path } })

    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toContain("text/event-stream")
    expect(response.headers.get("cache-control")).toBe("no-cache, no-transform")
    expect(response.headers.get("x-accel-buffering")).toBe("no")
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
    expect(await readFirstEvent(response)).toMatchObject({ type: "server.connected", properties: {} })
  })

  test("keeps the event stream open after the initial event", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const response = await app().request(EventPaths.event, { headers: { "x-novaway-directory": tmp.path } })
    if (!response.body) throw new Error("missing response body")

    const reader = response.body.getReader()
    try {
      expect(await readEvent(reader)).toMatchObject({ type: "server.connected", properties: {} })
      expect(await readStatusWithin(reader, 250)).toBe("open")
    } finally {
      await reader.cancel()
    }
  })

  test("delivers each instance event once even when both buses forward it", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const response = await app().request(EventPaths.event, { headers: { "x-novaway-directory": tmp.path } })
    if (!response.body) throw new Error("missing response body")

    const reader = response.body.getReader()
    try {
      expect(await readEvent(reader)).toMatchObject({ type: "server.connected", properties: {} })

      const ctx = await reloadTestInstance({ directory: tmp.path })
      for (const id of ["first", "second", "third"]) {
        const next = readEvent(reader)
        await AppRuntime.runPromise(
          Bus.Service.use((svc) => svc.publish(ServerEvent.Connected, {}, { id })).pipe(
            Effect.provideService(InstanceRef, ctx),
          ),
        )
        expect(await next).toMatchObject({ id, type: "server.connected", properties: {} })
      }
    } finally {
      await reader.cancel()
    }
  })

  test("returns only this project's learning jobs and includes running jobs", async () => {
    await using first = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    await using second = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const response = await app().request(MemoryPaths.learningHistory, {
      headers: { "x-novaway-directory": first.path },
    })
    await expectOk(response)
    const projectID = (await reloadTestInstance({ directory: first.path })).project.id
    const otherProjectID = (await reloadTestInstance({ directory: second.path })).project.id
    await Effect.runPromise(
      Effect.sync(() =>
        Database.use((db) =>
          db
            .insert(BackgroundJobTable)
            .values([
              {
                id: "job_learning_history_running",
                type: "learning.memory",
                title: "running review",
                status: "running",
                started_at: Date.now(),
                metadata: { projectID },
              },
              {
                id: "job_learning_history_other_project",
                type: "learning.evolution",
                title: "other project",
                status: "completed",
                started_at: Date.now(),
                metadata: { projectID: otherProjectID },
              },
              {
                id: "job_learning_history_unrelated",
                type: "test",
                title: "unrelated job",
                status: "completed",
                started_at: Date.now(),
                metadata: { projectID },
              },
            ])
            .run(),
        ),
      ),
    )

    const history = await app().request(MemoryPaths.learningHistory, {
      headers: { "x-novaway-directory": first.path },
    })
    await expectOk(history)
    const jobs = await history.json()
    expect(jobs).toContainEqual(expect.objectContaining({ id: "job_learning_history_running", status: "running" }))
    expect(jobs).not.toContainEqual(expect.objectContaining({ id: "job_learning_history_other_project" }))
    expect(jobs).not.toContainEqual(expect.objectContaining({ id: "job_learning_history_unrelated" }))
  })

  test("delivers memory review update events after review candidates are created", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const headers = { "x-novaway-directory": tmp.path, "content-type": "application/json" }
    const response = await app().request(EventPaths.event, { headers: { "x-novaway-directory": tmp.path } })
    if (!response.body) throw new Error("missing response body")

    const reader = response.body.getReader()
    try {
      expect(await readEvent(reader)).toMatchObject({ type: "server.connected", properties: {} })

      const next = readEvent(reader)
      await settleEventSubscription()
      const review = await app().request(MemoryPaths.review, {
        method: "POST",
        headers,
        body: JSON.stringify({
          userContent: `remember that sse memory review event refresh is covered ${Date.now()}`,
        }),
      })

      await expectOk(review)
      expect(await next).toMatchObject({ type: "memory.review.updated" })
    } finally {
      await reader.cancel()
    }
  })

  test("delivers evolution update events after evolution candidates are created", async () => {
    await using tmp = await tmpdir({ git: true, config: { formatter: false, lsp: false } })
    const headers = { "x-novaway-directory": tmp.path, "content-type": "application/json" }
    const response = await app().request(EventPaths.event, { headers: { "x-novaway-directory": tmp.path } })
    if (!response.body) throw new Error("missing response body")

    const reader = response.body.getReader()
    try {
      expect(await readEvent(reader)).toMatchObject({ type: "server.connected", properties: {} })

      const marker = Date.now()
      const next = readEvent(reader)
      await settleEventSubscription()
      const review = await app().request(EvolutionPaths.review, {
        method: "POST",
        headers,
        body: JSON.stringify({
          proposals: [
            {
              kind: "project",
              target: `sse-event-refresh-${marker}`,
              title: `cover sse event refresh ${marker}`,
              content: `candidate changes should reach the event stream ${marker}.`,
              reason: "P23 protects the desktop global event listener path.",
            },
          ],
        }),
      })

      await expectOk(review)
      expect(await next).toMatchObject({ type: "evolution.updated" })
    } finally {
      await reader.cancel()
    }
  })
})
