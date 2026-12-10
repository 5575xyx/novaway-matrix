import { afterEach, expect, test } from "bun:test"
import { mkdtemp, mkdir, readdir, rm, utimes, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { cleanupOldFiles } from "./cleanup-old-files"

const roots: string[] = []
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "novaway-cleanup-test-"))
  roots.push(root)
  return root
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

test("removes eligible files, retains new files, and prunes empty old directories", async () => {
  const root = await fixture()
  const oldDir = path.join(root, "old")
  await mkdir(oldDir)
  const oldFile = path.join(oldDir, "old.log")
  await writeFile(oldFile, "old")
  await utimes(oldFile, new Date(1_000), new Date(1_000))
  await utimes(oldDir, new Date(1_000), new Date(1_000))
  const newFile = path.join(root, "new.log")
  await writeFile(newFile, "new")
  const result = await cleanupOldFiles(root, 10_000)
  expect(result).toMatchObject({ scannedFiles: 2, eligibleFiles: 1, deletedFiles: 1, deletedBytes: 3, failedFiles: 0 })
  expect(await readdir(root)).toEqual(["new.log"])
})

test("restricts temp-root cleanup to matching root entries", async () => {
  const root = await fixture()
  for (const name of ["novaway-temp", "other-temp"]) {
    const file = path.join(root, name)
    await writeFile(file, "x")
    await utimes(file, new Date(1_000), new Date(1_000))
  }
  const result = await cleanupOldFiles(root, 10_000, { rootEntryIncludes: "novaway" })
  expect(result.deletedFiles).toBe(1)
  expect(await readdir(root)).toEqual(["other-temp"])
})
