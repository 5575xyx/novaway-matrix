import { realpath, stat } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { collectTurnWrittenPaths } from "@novaway/core/written-files"
import type { MessageV2 } from "../session/message-v2"
import type { SessionPrompt } from "../session/prompt"
import type { MessageID } from "../session/schema"
import { isUserTurn } from "../session/turn"

function inside(directory: string, file: string) {
  const relative = path.relative(directory, file)
  return !!relative && !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep)
}

/** Check both the supplied path and the symlink target, relative to the same project. */
async function projectFile(directory: string, root: string, file: string, canRead?: (relative: string) => boolean) {
  if (!inside(directory, file) || canRead?.(path.relative(directory, file)) === false) return
  const actual = await realpath(file).catch(() => undefined)
  if (!actual || !inside(root, actual) || canRead?.(path.relative(root, actual)) === false) return
  const info = await stat(actual).catch(() => undefined)
  if (info?.isFile()) return actual
}

/** A task brief is model generated. Only attach explicit project references with permission on both sides. */
export async function taskInputFiles(prompt: string, directory: string, canRead: (relative: string) => boolean) {
  const matches = prompt.matchAll(
    /(?<![\w\x60])@(?:"([^"\r\n]+)"|“([^”\r\n]+)”|([^\s\x60"“”，。；！？、：,;!?()（）【】<>]+))/gu,
  )
  const names = new Set(Array.from(matches, (match) => match[1] ?? match[2] ?? match[3]!.replace(/\.+$/, "")))
  const parts: SessionPrompt.PromptInput["parts"][number][] = []
  if (!names.size) return parts
  const root = await realpath(directory).catch(() => undefined)
  const seen = new Set<string>()
  for (const name of names) {
    const file = root && (await projectFile(directory, root, path.resolve(directory, name), canRead))
    if (!file) {
      if (path.extname(name))
        parts.push({
          type: "text",
          synthetic: true,
          text: "未附加项目文件 " + JSON.stringify(name) + "，文件不存在或未获读取授权。请勿假定已读到其内容。",
        })
      continue
    }
    if (seen.has(file)) continue
    seen.add(file)
    parts.push({ type: "file", url: pathToFileURL(file).href, filename: name, mime: "text/plain" })
  }
  return parts
}

/** A resumed worker has older deliverables. Read only the dispatch just completed, newest first. */
export async function taskWrittenFiles(history: Iterable<MessageV2.WithParts>, start: MessageID, directory: string) {
  const steps: MessageV2.WithParts[] = []
  for (const message of history) {
    if (message.info.id <= start) break
    // In reverse order, everything already seen above a later human request belongs to that request.
    if (isUserTurn(message)) steps.length = 0
    if (message.info.role === "assistant" && message.info.parentID >= start) steps.push(message)
  }
  const paths = new Set(steps.reverse().flatMap((item) => collectTurnWrittenPaths(item.parts, directory)))
  if (!paths.size) return []
  const root = await realpath(directory).catch(() => undefined)
  if (!root) return []
  const files = await Promise.all(
    [...paths].map(async (file) => {
      if (await projectFile(directory, root, file)) return path.relative(directory, file).replaceAll("\\", "/")
    }),
  )
  return [...new Set(files.filter((file): file is string => !!file))]
}
