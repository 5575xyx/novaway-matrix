import { expect, test } from "bun:test"
import { createRecovery } from "./draft-recovery"

test("slow storage retains only the latest queued snapshot without crossing read/delete barriers", async () => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const writes: string[] = []
  const commits: string[] = []
  let stored: string | undefined
  const db = createRecovery(async (_, action, value) => {
    if (action === "read") return stored
    if (action === "delete") return (stored = undefined)
    if (value === "first") {
      started.resolve()
      await release.promise
    }
    stored = value
    writes.push(value!)
    return undefined
  })
  const write = (text: string) => db.write("a", text, () => commits.push(text))
  const first = write("first")
  await started.promise
  const skipped = write("obsolete")
  const latest = write("latest")
  const read = db.read("a")
  const next = write("next")
  const remove = db.remove("a")
  const empty = db.read("a")
  const last = write("last")
  release.resolve()
  await Promise.all([first, skipped, latest, next, remove, last])
  expect(await read).toBe("latest")
  expect(await empty).toBeUndefined()
  expect(await db.read("a")).toBe("last")
  expect(writes).toEqual(["first", "latest", "next", "last"])
  expect(commits).toEqual(writes)
})

test("a failed transaction does not commit or poison future snapshots", async () => {
  const db = createRecovery(async (_, __, value) => {
    if (value === "fail") throw new Error("quota")
    return undefined
  })
  let count = 0
  await expect(db.write("a", "fail", () => count++)).rejects.toThrow("quota")
  await db.write("a", "ok", () => count++)
  expect(count).toBe(1)
})
