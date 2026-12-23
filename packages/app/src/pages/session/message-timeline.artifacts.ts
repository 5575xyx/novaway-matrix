import type { AssistantMessage, Part, UserMessage } from "@novaway/sdk/v2"
import { delegatedFiles } from "@novaway/core/written-files"
import { LOCAL_URL, normalizeLocalUrl, stripAnsi } from "@/utils/dev-server-detect"
import { isExcludedPath, resolveWorkspacePath } from "@/utils/preview-sources"
import { uniqueSummaryDiffs } from "./message-timeline.summary-diffs"
import { buildPreviewCardCandidates, selectPrimaryDeliverables } from "./preview-card-extract"
import { collectTurnWrittenPaths } from "./written-files"

// Solid stores can update a tool part in place; compare the output as well as the part identity.
const toolPreviewUrls = new WeakMap<Part, { output: string; urls: readonly string[] }>()

function previewUrlsForTool(part: Part, output: string) {
  const cached = toolPreviewUrls.get(part)
  if (cached?.output === output) return cached.urls

  const urls = new Set<string>()
  for (const match of stripAnsi(output).matchAll(LOCAL_URL)) {
    const url = normalizeLocalUrl(match[0])
    if (url) urls.add(url)
  }
  const result = [...urls]
  toolPreviewUrls.set(part, { output, urls: result })
  return result
}

export function previewCandidatesForTurn(
  message: UserMessage,
  assistants: readonly AssistantMessage[],
  directory: string,
  partsOf: (id: string) => readonly Part[],
  runningJobIDs: ReadonlySet<string>,
) {
  // Do not create transient server cards from a URL that appears only in a running tool output.
  if (!assistants.length) return
  const completedAssistants = assistants.filter((item) => typeof item.time.completed === "number")
  const parts = completedAssistants.flatMap((message) => partsOf(message.id))
  const text: string[] = []
  const delegated: string[] = []
  const urls = new Set<string>()
  for (const part of parts) {
    if (part.type === "tool" && part.tool === "task" && part.sessionID === message.sessionID) {
      for (const file of delegatedFiles(part)) {
        if (!isExcludedPath(file)) delegated.push(resolveWorkspacePath(file, directory))
      }
    }
    if (part.type === "text" && !part.synthetic && !part.ignored && part.text) text.push(part.text)
    if (
      part.type !== "tool" ||
      (part.tool !== "bash" && part.tool !== "powershell") ||
      !("output" in part.state) ||
      typeof part.state.output !== "string"
    )
      continue
    if (!part.state.output || part.state.metadata?.background !== true) continue
    const jobID = part.state.metadata.jobID
    if (typeof jobID !== "string" || !runningJobIDs.has(jobID)) continue
    for (const url of previewUrlsForTool(part, part.state.output)) urls.add(url)
  }

  // HTML/Markdown cards need write evidence from either the turn diff or the write tool.
  // Non-Git workspaces can still supply the second kind of evidence.
  const changedFilePaths = [
    ...new Set([
      ...uniqueSummaryDiffs(message.summary?.diffs).map((diff) => resolveWorkspacePath(diff.file, directory)),
      ...collectTurnWrittenPaths(parts, directory),
    ]),
  ].filter((path) => !!path && !isExcludedPath(path))
  const candidates = selectPrimaryDeliverables(
    buildPreviewCardCandidates({
      turnText: text.join("\n\n"),
      workspacePath: directory,
      delegated,
      changedFilePaths,
      bashUrls: [...urls],
    }),
  ).filter(
    (candidate) =>
      (!candidate.path || !isExcludedPath(candidate.path)) &&
      (candidate.kind !== "server" || urls.has(normalizeLocalUrl(candidate.url) ?? candidate.url)),
  )
  if (!candidates.length) return
  return { signature: JSON.stringify([directory, candidates]), candidates }
}
