export function revertPreview(directory: string, files: readonly { file?: string; conflict?: unknown }[]) {
  const root = directory.replaceAll("\\", "/").replace(/\/+$/, "")
  const affected = new Set<string>()
  const conflicts = new Set<string>()
  const unknown = files.some((item) => !item.file || typeof item.conflict !== "boolean")
  for (const item of files) {
    const raw = (item.file ?? "").replaceAll("\\", "/")
    const relative = raw.startsWith(root + "/") ? raw.slice(root.length + 1) : raw
    if (relative) affected.add(relative)
    if (item.conflict === true) conflicts.add(relative)
  }
  return { affected, conflicts, unknown, blocked: unknown || conflicts.size > 0 }
}
