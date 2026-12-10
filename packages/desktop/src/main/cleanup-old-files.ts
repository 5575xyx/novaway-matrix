import { readdir, rm, stat } from "node:fs/promises"
import path from "node:path"
import type { ResourceCleanupResult } from "../preload/types"

/** Remove only old regular files under an explicitly managed root; never follow symlinks. */
export async function cleanupOldFiles(
  root: string,
  cutoff: number,
  options: { rootEntryIncludes?: string } = {},
): Promise<ResourceCleanupResult> {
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
          if (
            options.rootEntryIncludes &&
            directory === root &&
            !entry.name.toLowerCase().includes(options.rootEntryIncludes.toLowerCase())
          )
            return
          if (entry.isSymbolicLink()) return

          const entryPath = path.join(directory, entry.name)
          if (entry.isDirectory()) {
            const before = await stat(entryPath).catch(() => undefined)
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
            await rm(entryPath, { recursive: true, force: true }).catch(() => {
              result.failedDirectories++
            })
            return
          }
          if (!entry.isFile()) return

          const info = await stat(entryPath).catch(() => undefined)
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

  await visit(root)
  return result
}
