import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { tmpdir } from "../fixture/fixture"

test("independent writers reconcile delayed turns without reverting manual corrections", async () => {
  await using tmp = await tmpdir()
  const database = tmp.path + "/facts.sqlite"
  const worker = Bun.spawn([process.execPath, "test/fixture/memory-writer.ts"], {
    env: { ...process.env, NOVAWAY_DB: database, NOVAWAY_MEMORY_FIXTURE: database, NOVAWAY_DISABLE_AUTOPROVISION: "1" },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 45_000,
  })
  const [code, stdout, stderr] = await Promise.all([
    worker.exited,
    new Response(worker.stdout).text(),
    new Response(worker.stderr).text(),
  ])
  if (code !== 0) throw new Error(stderr || "Memory worker failed")
  expect(JSON.parse(stdout.trim().split("\n").at(-1)!)).toEqual({
    embeddings: 3,
    active: ["manual correction", "newer fast", "newer slow"],
    versions: [1, 1, 2],
  })
}, 60_000)

test("six competing processes retain the newest request for every shared fact", async () => {
  await using tmp = await tmpdir()
  const database = tmp.path + "/race.sqlite"
  const start = (index: number) => {
    const child = Bun.spawn([process.execPath, "test/fixture/memory-writer.ts", "race", String(index)], {
      env: { ...process.env, NOVAWAY_DB: database, NOVAWAY_MEMORY_FIXTURE: database, NOVAWAY_DISABLE_AUTOPROVISION: "1" },
      stdin: "pipe", stdout: "pipe", stderr: "pipe", timeout: 60_000,
    })
    const errors = new Response(child.stderr).text()
    const ready = Promise.withResolvers<void>()
    const output = (async () => {
      const decoder = new TextDecoder()
      let text = ""
      const reader = child.stdout.getReader()
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        text += decoder.decode(chunk.value, { stream: true })
        if (/^ready\r?$/m.test(text)) ready.resolve()
      }
      ready.resolve()
      return text
    })()
    return { child, ready: ready.promise, output, errors }
  }
  const workers = [start(0)]
  try {
    await workers[0].ready
    for (let index = 1; index < 6; index++) workers.push(start(index))
    await Promise.all(workers.map((worker) => worker.ready))
    for (const worker of workers) {
      if (worker.child.exitCode !== null) throw new Error(await worker.errors)
      worker.child.stdin.write("commit\n")
      worker.child.stdin.end()
    }
    await Promise.all(workers.map(async (worker) => {
      if (await worker.child.exited !== 0) throw new Error(await worker.errors)
      expect(JSON.parse((await worker.output).trim().split("\n").at(-1)!).embeddings).toBe(10)
    }))
  } finally {
    for (const worker of workers) if (worker.child.exitCode === null) worker.child.kill()
    await Promise.all(workers.map((worker) => worker.child.exited))
  }
  using db = new Database(database, { readonly: true })
  const rows = db.query("SELECT fact_key, content, origin_message_id FROM memory_entry WHERE time_archived IS NULL ORDER BY fact_key").all()
  expect(rows).toEqual(Array.from({ length: 10 }, (_, i) => ({
    fact_key: "race-" + i, content: "writer 5", origin_message_id: "msg_race_5",
  })))
  const invalid = db.query(`
    WITH history AS (
    SELECT fact_key, version, supersedes_id, time_archived,
      row_number() OVER (PARTITION BY fact_key ORDER BY version) AS position,
      lag(id) OVER (PARTITION BY fact_key ORDER BY version) AS previous,
      lead(id) OVER (PARTITION BY fact_key ORDER BY version) AS following
    FROM memory_entry
    )
    SELECT * FROM history WHERE version != position OR supersedes_id IS NOT previous
      OR (time_archived IS NULL) != (following IS NULL)
  `).all()
  expect(invalid).toEqual([])
}, 90_000)
