import { afterEach, expect, test } from "bun:test"
import { mkdtemp, mkdir, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { cleanManagedResources, cleanupOldFiles } from "./cleanup-old-files"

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

async function storage() {
  const root = await fixture()
  const paths = {
    data: path.join(root, "data"),
    logs: path.join(root, "data", "log"),
    config: path.join(root, "config"),
    temp: path.join(root, "temp"),
    cache: path.join(root, "cache"),
  }
  for (const dir of Object.values(paths)) {
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, "novaway-old"), "x")
  }
  return paths
}

test("shared temp is never cleaned, even for NovaWay-looking names", async () => {
  const paths = await storage()
  await cleanManagedResources(paths, undefined, Infinity)
  expect(await readdir(paths.temp)).toEqual(["novaway-old"])
  expect(await readdir(paths.cache)).toEqual([])
  expect(await readdir(paths.logs)).toEqual([])
  expect(await readdir(paths.data)).toContain("novaway-old")
  await cleanManagedResources(paths, paths.temp, Infinity)
  expect(await readdir(paths.temp)).toEqual([])
})

test("overlap aborts the whole plan before deletion", async () => {
  const paths = await storage()
  for (const temp of [paths.data, paths.config, path.dirname(paths.data), path.join(paths.data, "tmp")]) {
    await expect(cleanManagedResources(paths, temp, Infinity)).rejects.toThrow("Overlapping")
  }
  expect(await readdir(paths.cache)).toEqual(["novaway-old"])
})

test("a redirected root or nested directory cannot clean another folder", async () => {
  const paths = await storage()
  const link = path.join(paths.cache, "redirect")
  await symlink(paths.config, link, process.platform === "win32" ? "junction" : "dir")
  expect((await cleanupOldFiles(link, Infinity)).failedDirectories).toBe(1)
  await cleanupOldFiles(paths.cache, Infinity)
  expect(await readdir(paths.config)).toEqual(["novaway-old"])
})
