import { spyOn } from "bun:test"
import { Effect } from "effect"
import * as Embedder from "../../src/memory/embedder"
import { Memory } from "../../src/memory/service"
import { ProjectID } from "../../src/project/schema"
import { ProjectTable } from "../../src/project/project.sql"
import { MessageID, SessionID } from "../../src/session/schema"
import { MessageTable, SessionTable } from "../../src/session/session.sql"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { Database } from "../../src/storage/db"

if (process.env.NOVAWAY_MEMORY_FIXTURE !== process.env.NOVAWAY_DB || !process.env.NOVAWAY_DB)
  throw new Error("Expected an isolated fixture database")
const fast = process.argv[2] === "fast"
const race = process.argv[2] === "race"
const writer = Number(process.argv[3])
const projectID = ProjectID.make("process-memory")
const sessionID = SessionID.make("ses_process_memory")
const ids = race ? Array.from({ length: 6 }, (_, i) => MessageID.make("msg_race_" + i))
  : [MessageID.make("msg_old"), MessageID.make("msg_new")]
if (!fast && (!race || writer === 0)) Database.use((db) => {
  db.insert(ProjectTable).values({ id: projectID, worktree: "", sandboxes: [] }).run()
  db.insert(SessionTable).values({
    id: sessionID, project_id: projectID, slug: "memory", directory: "", title: "memory", version: "test",
  }).run()
  db.insert(MessageTable).values(ids.map((id, index) => ({
    id, session_id: sessionID, time_created: 100 + index,
    data: {
      role: "user" as const, agent: "build", time: { created: 100 + index },
      model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
    },
  }))).run()
})

// Pause all three writes after their initial reads until a separate process commits.
const ready = Promise.withResolvers<void>()
const release = Promise.withResolvers<void>()
let embeddings = 0
spyOn(Embedder, "embedText").mockImplementation(async () => {
  if (++embeddings === (race ? 10 : 3)) ready.resolve()
  if (!fast) await release.promise
  return null
})
const result = Effect.runPromise(Memory.Service.use((memory) => Effect.gen(function* () {
  const turn = (factKey: string, content: string, index: number) => memory.add({
    projectID, sessionID, factKey, content, scope: "project", source: "turn", originMessageID: ids[index],
  })
  if (race) {
    yield* Effect.forEach(Array.from({ length: 10 }, (_, i) => i),
      (i) => turn("race-" + i, "writer " + writer, writer), { concurrency: "unbounded" })
    return yield* memory.list({ projectID })
  }
  yield* Effect.all([
    fast ? turn("first", "older fast", 0) : turn("first", "newer slow", 1),
    fast ? turn("second", "newer fast", 1) : turn("second", "older slow", 0),
    fast ? memory.add({ projectID, factKey: "third", content: "manual correction", scope: "project" })
      : turn("third", "stale slow", 1),
  ], { concurrency: "unbounded" })
  return yield* memory.list({ projectID })
})).pipe(Effect.provide(Memory.defaultLayer)))
if (race) {
  await Promise.race([ready.promise, result.then(() => { throw new Error("Missing race barrier") })])
  console.log("ready")
  if ((await Bun.stdin.text()).trim() !== "commit") throw new Error("Missing release")
  release.resolve()
} else if (!fast) {
  await Promise.race([ready.promise, result.then(() => { throw new Error("Missing embedding barrier") })])
  const other = Bun.spawn([process.execPath, import.meta.path, "fast"], {
    stdout: "ignore", stderr: "inherit", timeout: 25_000,
  })
  if (await other.exited !== 0) throw new Error("Competing writer failed")
  release.resolve()
}
const rows = await result
Database.close()
console.log(JSON.stringify({
  embeddings,
  active: rows.map((row) => row.content).sort(),
  versions: rows.map((row) => row.version).sort(),
}))
