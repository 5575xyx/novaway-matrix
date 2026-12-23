type WritePart = {
  type: string
  sessionID?: string
  tool?: string
  state?: { status: string; input?: unknown; metadata?: unknown; output?: unknown }
  files?: readonly string[]
}

/** 会产生文件写入的工具。名字取本地实现与常见 MCP 写盘工具的交集。 */
const WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "write",
  "patch",
  "office_document_create",
  "office_document_edit",
  "office_pptx_edit",
  "edit",
  "multiedit",
  "multi_edit",
  "apply_patch",
  "notebook_edit",
  "write_file",
  "create_file",
  "str_replace_editor",
])

/** write/edit 类工具入参里可能承载路径的字段名。 */
const PATH_FIELDS = ["filePath", "file_path", "path", "file", "filename", "notebook_path", "target_file"] as const

/** apply_patch 补丁头：`*** Add File: a.html` / `*** Update File: b.md`。 */
const PATCH_TARGET_RE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): *(.+)$/gm

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined
}

/** Only host-recorded, workspace-relative writes from this task belong to its parent turn. */
export function delegatedFiles(part: WritePart) {
  if (part.type !== "tool" || part.tool !== "task" || part.state?.status !== "completed") return []
  const metadata = asRecord(part.state.metadata)
  if (!part.sessionID || metadata?.parentSessionId !== part.sessionID || metadata.separateDirectory) return []
  if (!Array.isArray(metadata.writtenFiles)) return []
  return metadata.writtenFiles.filter((file): file is string =>
    typeof file === "string" && !!file.trim() && !/^[\\/]|[:\r\n\0]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(file),
  )
}

/**
 * 从本轮工具调用里收集写盘目标（绝对路径、去重、保持出现顺序）。
 * 只做证据收集，不做存在性校验 —— 那是调用方的 stat 校验负责的事。
 */
export function collectTurnWrittenPaths(
  parts: readonly WritePart[],
  workspacePath: string,
  includeStepPatches = false,
): string[] {
  const paths = new Set<string>()
  const add = (value: unknown) => {
    if (typeof value !== "string") return
    const trimmed = value.trim().replace(/^['"`]|['"`]$/g, "")
    if (!trimmed) return
    paths.add(/^[a-z]:[\\/]|^\/|^\\\\/i.test(trimmed) ? trimmed : workspacePath.replace(/[\\/]+$/, "") + "/" + trimmed)
  }

  let indirect = false
  for (const part of parts) {
    if (part.type === "step-start") indirect = false
    if (part.type === "patch" && indirect) {
      for (const file of part.files ?? []) add(file)
      indirect = false
    }
    if (part.type !== "tool" || !part.tool || part.state?.status !== "completed") continue
    const input = asRecord(part.state.input)
    const metadata = asRecord(part.state.metadata)
    if (part.tool === "task" && (metadata?.businessCapability || metadata?.separateDirectory || metadata?.writtenFiles)) {
      for (const file of delegatedFiles(part)) add(file)
      continue
    }
    // Only fall back to a step patch when the tool cannot report individual writes.
    if (includeStepPatches && ["bash", "shell", "powershell", "task"].includes(part.tool)) indirect = true

    // 1) 写入结果自带的 file diff 目标（edit/write 都会写 metadata.filediff）
    add(asRecord(metadata?.filediff)?.file)
    if (part.tool === "office_document_export") {
      const output = part.state.output
      add(input?.outputPath ?? (typeof output === "string" ? /^已导出 .+ → (.+)$/m.exec(output)?.[1] : undefined))
    }
    if (part.tool === "apply_patch" && Array.isArray(metadata?.files)) {
      for (const item of metadata.files) {
        const file = asRecord(item)
        add(file?.filePath ?? file?.relativePath)
        add(file?.movePath)
      }
    }

    if (!WRITE_TOOL_NAMES.has(part.tool.toLowerCase())) continue

    // 2) 入参里的路径字段
    for (const field of PATH_FIELDS) add(input?.[field])

    // 3) apply_patch 的补丁头（一次性改多个文件，入参里只有整段 patchText）
    const patchText = input?.patchText
    if (typeof patchText === "string") {
      for (const match of patchText.matchAll(PATCH_TARGET_RE)) add(match[1])
    }
  }

  return [...paths]
}

// Non-Git projects use "/" as a placeholder, but snapshots are taken relative to cwd.
export function snapshotRoot(path: { root: string; cwd: string }) {
  return path.root && path.root !== "/" ? path.root : path.cwd
}

// Snapshot names are relative to the worktree, tool inputs may be absolute or relative to cwd.
export function snapshotPathKey(path: string, root: string) {
  const windows = /^[a-z]:|^\\\\/i.test(root)
  const normalize = (value: string) => {
    const slashes = value.replaceAll("\\", "/").replace(/(^|\/)\.\//g, "$1")
    return windows ? slashes.toLowerCase() : slashes
  }
  const prefix = normalize(root).replace(/\/+$/, "") + "/"
  const file = normalize(path)
  return file.startsWith(prefix) ? file.slice(prefix.length) : file
}
