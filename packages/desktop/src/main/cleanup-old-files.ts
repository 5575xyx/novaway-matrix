import { lstat, readdir, realpath, rm, rmdir } from "node:fs/promises"
import path from "node:path"
import type { ResourceCleanupResult, ResourceLocationId } from "../preload/types"

/** Remove only old regular files under an explicitly managed root; never follow symlinks. */
export async function cleanupOldFiles(root: string, cutoff: number): Promise<ResourceCleanupResult> {
  const result: ResourceCleanupResult = {
    scannedFiles: 0,
    eligibleFiles: 0,
    deletedFiles: 0,
    deletedBytes: 0,
    failedFiles: 0,
    failedDirectories: 0,
  }

  const visit = async (directory: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.failedDirectories++
      return
    }

    const batchSize = 32
    for (let start = 0; start < entries.length; start += batchSize) {
      await Promise.all(
        entries.slice(start, start + batchSize).map(async (entry) => {
          if (entry.isSymbolicLink()) return

          const entryPath = path.join(directory, entry.name)
          if (entry.isDirectory()) {
            const before = await lstat(entryPath).catch(() => undefined)
            if (!before?.isDirectory()) {
              if (before === undefined) result.failedDirectories++
              return
            }
            await visit(entryPath)
            if (before.mtimeMs >= cutoff) return
            const remaining = await readdir(entryPath).catch(() => undefined)
            if (remaining === undefined) {
              result.failedDirectories++
              return
            }
            if (remaining.length !== 0) return
            await rmdir(entryPath).catch(() => {
              result.failedDirectories++
            })
            return
          }
          if (!entry.isFile()) return

          const info = await lstat(entryPath).catch(() => undefined)
          if (!info?.isFile()) {
            if (info === undefined) result.failedFiles++
            return
          }
          result.scannedFiles++
          if (info.mtimeMs >= cutoff) return
          result.eligibleFiles++
          try {
            await rm(entryPath, { force: true })
            result.deletedFiles++
            result.deletedBytes += info.size
          } catch {
            // Files may be held open by running processes or protected by OS permissions.
            result.failedFiles++
          }
        }),
      )
    }
  }

  const actual = await realpath(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") result.failedDirectories++
    return undefined
  })
  if (!actual) return result
  if (path.relative(root, actual) || path.dirname(actual) === actual) {
    result.failedDirectories++
    return result
  }
  await visit(actual)
  return result
}

function contains(root: string, child: string) {
  const relative = path.relative(root, child)
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`)
}

export async function cleanManagedResources(
  paths: Record<ResourceLocationId, string>,
  managedTemp: string | undefined,
  cutoff: number,
) {
  const targets = [paths.cache, paths.logs, ...(managedTemp ? [managedTemp] : [])]
  // Validate the entire plan before deleting anything. Only data/log may nest inside data.
  if (path.relative(path.join(paths.data, "log"), paths.logs)) throw new Error("Invalid log directory")
  for (const [index, root] of targets.entries()) {
    if (!path.isAbsolute(root) || path.dirname(root) === root) throw new Error("Invalid cleanup directory")
    const protectedPaths = [paths.config, ...targets.slice(index + 1), ...(index === 1 ? [] : [paths.data])]
    if (protectedPaths.some((other) => contains(root, other) || contains(other, root))) {
      throw new Error("Overlapping NovaWay storage directories")
    }
  }
  return Promise.all(targets.map((root) => cleanupOldFiles(root, cutoff)))
}
