import { isDeepStrictEqual } from "node:util"

const supported = new Set(["read", "edit", "write", "multiedit", "apply_patch", "bash", "powershell", "run_verification"])
const shell = new Set(["bash", "powershell", "run_verification"])
const rejected = "[repeated-tool-failure]"

type Part = {
  type: string
  tool?: string
  metadata?: Record<string, unknown>
  state?: {
    status: string
    input: Record<string, unknown>
    error?: string
    output?: string
    metadata?: Record<string, unknown>
    time?: { compacted?: number; start?: number }
  }
}

function comparable(tool: string, input: unknown) {
  if (!shell.has(tool) || !input || typeof input !== "object") return input
  return Object.fromEntries(Object.entries(input).filter(([key]) => key !== "description"))
}

// Only consecutive, single-operation rounds qualify. A parallel batch, patch,
// user message or intervening diagnostic may have changed the underlying state.
export function toolRecovery(history: readonly { info: { role: string }; parts: readonly Part[] }[]) {
  const rounds = []
  for (let index = history.length - 1; index >= 0 && rounds.length < 4; index--) {
    const message = history[index]
    if (message.info.role !== "assistant" || message.parts.some((part) => part.type === "patch")) break
    const calls = message.parts.filter((part) => part.type === "tool")
    const call = calls[0]
    if (calls.length !== 1 || !call.tool || !supported.has(call.tool) || call.metadata?.providerExecuted) break
    const state = call.state
    if (!state || state.time?.compacted || state.metadata?.background || state.metadata?.cancelled) break
    const exit = state.metadata?.exit
    const verificationFailed = call.tool === "run_verification" && state.metadata?.ok === false
    const commandFailed = shell.has(call.tool) && typeof exit === "number" && exit !== 0
    if (state.status !== "error" && !(state.status === "completed" && (verificationFailed || commandFailed))) break
    // Strip only the wrapper's elapsed time. Preserve the command, failing tests
    // and raw output so a changed diagnostic remains a new observation.
    const output = call.tool === "run_verification"
      ? state.output?.replace(/^(command: [^\n]*\nresult: failed \([^\n]*), \d+(?:\.\d+)?ms\)/, "$1)")
      : state.output
    const failure = state.status === "error" ? state.error : `exit=${exit}\n${output ?? ""}`
    if (!failure) break
    rounds.push({ tool: call.tool, input: comparable(call.tool, state.input), failure })
  }
  const blocked = rounds.findIndex((round) => !round.failure.replace(/^Error: /, "").startsWith(rejected))
  if (blocked < 0 || rounds.length < blocked + 2) return
  const last = rounds[blocked]
  const matches = (tool: string, input: unknown) =>
    tool === last.tool && isDeepStrictEqual(comparable(tool, input), last.input)
  if (!rounds.slice(0, blocked + 2).every((round) => matches(round.tool, round.input))) return
  if (last.failure !== rounds[blocked + 1].failure) return
  const advice = last.tool === "read"
    ? "Check the parent directory or locate the file with glob before reading again."
    : shell.has(last.tool)
      ? "Check the working directory, command syntax and prerequisites. Inspect any partial effects before retrying."
      : "Read the current file and inspect the diff. Recompute the smallest valid edit, preserving existing changes."
  const message = `The same ${last.tool} operation failed twice with identical results. ${advice} Do not repeat it unchanged, bypass permissions, or claim success without checking the result.`
  return { matches, message, refusal: rejected + " " + message, exhausted: blocked >= 2, tool: last.tool }
}
