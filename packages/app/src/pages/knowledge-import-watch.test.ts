import { expect, test } from "bun:test"
import type { KnowledgeImportJob } from "@novaway/sdk/v2"
import { watchKnowledgeImport } from "./knowledge-import-watch"

const job: KnowledgeImportJob = {
  id: "fixture",
  status: "completed",
  startedAt: 0,
  progress: { total: 1, processed: 1, imported: 1, updated: 0, duplicates: 0, failed: 0 },
}

test("a slow import check never overlaps and a cancelled watch ignores late completion", async () => {
  const request = Promise.withResolvers<KnowledgeImportJob>()
  const signals: AbortSignal[] = []
  let updates = 0
  const watch = watchKnowledgeImport({
    read: (signal) => {
      signals.push(signal)
      return request.promise
    },
    update: () => updates++,
    failed: () => updates++,
  })
  await watch.refresh()
  expect(signals).toHaveLength(1)
  watch.stop()
  expect(signals[0].aborted).toBeTrue()
  request.resolve(job)
  await request.promise
  await watch.refresh()
  expect(updates).toBe(0)
})

test("transient status failures recover without resubmission or duplicate completion", async () => {
  let reads = 0
  const results: string[] = []
  const watch = watchKnowledgeImport({
    read: async () => {
      if (++reads === 1) throw new Error("offline")
      return job
    },
    update: (value) => results.push(value.status),
    failed: () => results.push("failed"),
  })
  try {
    await watch.refresh()
    await watch.refresh()
    await watch.refresh()
    expect(results).toEqual(["completed"])
    expect(reads).toBe(2)
    expect(watch.signal.aborted).toBeTrue()
  } finally {
    watch.stop()
  }
})

test("repeated status failures stop the timer and expose retry once", async () => {
  let failures = 0
  const watch = watchKnowledgeImport({ read: async () => undefined, update: () => {}, failed: () => failures++ })
  try {
    for (let i = 0; i < 5; i++) await watch.refresh()
    expect(failures).toBe(1)
    expect(watch.signal.aborted).toBeTrue()
  } finally {
    watch.stop()
  }
})
