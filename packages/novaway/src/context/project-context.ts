import { AppFileSystem } from "@novaway/core/filesystem"
import path from "path"
import { Effect } from "effect"

const maxProjectContextChars = 32_000

const contextFiles = [
  ["项目概览", ".novaway/context/project.md"],
  ["架构说明", ".novaway/context/architecture.md"],
  ["工程约定", ".novaway/context/conventions.md"],
  ["工作流程", ".novaway/context/workflow.md"],
  ["决策记录", ".novaway/context/decisions.md"],
  ["术语表", ".novaway/context/glossary.md"],
  ["项目记忆", ".novaway/memory/project.md"],
] as const

export function projectRoot(input: { directory: string; worktree: string }) {
  return input.worktree === "/" ? input.directory : input.worktree
}

export const read = Effect.fn("ProjectContext.read")(function* (input: {
  directory: string
  worktree: string
  plan?: string
}) {
  const fs = yield* AppFileSystem.Service
  return build(
    yield* Effect.all(
      [
        ...contextFiles.map(([title, relativePath]) =>
          readSection(fs, title, path.join(projectRoot(input), relativePath), relativePath),
        ),
        input.plan ? readSection(fs, "当前计划", input.plan, path.relative(projectRoot(input), input.plan)) : undefined,
      ].filter((item) => item !== undefined),
    ),
  )
})

export function build(sections: { title: string; source: string; content: string }[]) {
  const blocks = sections
    .filter((section) => section.content.trim())
    .map((section) => [`## ${section.title}`, `来源：${section.source}`, "", section.content.trim()].join("\n"))
  if (!blocks.length) return ""
  const title = "# NovaWay 项目上下文"
  const marker = "\n[内容已截断]\n"
  // Allocate short sections in full, then share space across the remaining
  // sources. Keep the end of each long file for recent decisions and progress.
  let budget = maxProjectContextChars - title.length - blocks.length * 2
  const order = blocks.map((text, index) => ({ index, size: text.length })).sort((a, b) => a.size - b.size)
  for (const [position, block] of order.entries()) {
    const limit = Math.floor(budget / (blocks.length - position))
    const source = blocks[block.index]
    if (source.length > limit) {
      const room = Math.max(0, limit - marker.length)
      const tail = Math.floor(room / 3)
      blocks[block.index] = source.slice(0, room - tail) + marker + source.slice(source.length - tail)
    }
    budget -= blocks[block.index].length
  }
  return [title, ...blocks].join("\n\n")
}

function readSection(fs: AppFileSystem.Interface, title: string, file: string, source: string) {
  return fs.readFileStringSafe(file).pipe(Effect.map((content) => ({ title, source, content: content ?? "" })))
}

export * as ProjectContext from "./project-context"
