import { expect, test } from "bun:test"
import { toolRecovery } from "../../src/session/tool-recovery"

const input = { command: "bun test", workdir: "packages/app", description: "first" }
const failure = {
  type: "tool",
  tool: "bash",
  state: { status: "completed", input, metadata: { exit: 1 }, output: "private diagnostic" },
}
const first = { info: { role: "assistant" }, parts: [failure] }
const second = {
  info: first.info,
  parts: [{ ...failure, state: { ...failure.state, input: { ...input, description: "second" } } }],
}

test("repeated command failures ignore cosmetic descriptions but allow changed execution inputs", () => {
  const recovery = toolRecovery([first, second])
  expect(recovery?.matches("bash", { workdir: input.workdir, command: input.command })).toBe(true)
  expect(recovery?.matches("bash", { ...input, command: "bun test other" })).toBe(false)
  expect(recovery?.matches("bash", { ...input, workdir: "packages/ui" })).toBe(false)
  expect(recovery?.matches("powershell", input)).toBe(false)
  expect(recovery?.message).not.toContain(failure.state.output)
  expect(recovery?.refusal).not.toContain(input.command)
  expect(recovery?.exhausted).toBe(false)
})

test("success, changed errors, partial writes and user interventions break the failure streak", () => {
  for (const state of [
    { ...failure.state, metadata: { exit: 0 } },
    { ...failure.state, metadata: { exit: 2 } },
    { ...failure.state, metadata: { exit: 1, background: true } },
    { ...failure.state, metadata: { exit: 1, cancelled: true } },
    { ...failure.state, output: "new diagnostic" },
    { ...failure.state, input: { ...input, workdir: "elsewhere" } },
    { ...failure.state, status: "running" },
  ]) {
    expect(toolRecovery([first, { ...second, parts: [{ ...failure, state }] }])).toBeUndefined()
  }
  for (const intervening of [
    { info: { role: "user" }, parts: [] },
    { ...first, parts: [failure, { type: "patch" }] },
    { ...first, parts: [failure, failure] },
    { ...first, parts: [{ ...failure, metadata: { providerExecuted: true } }] },
    { ...first, parts: [{ ...failure, tool: "task_wait" }] },
  ]) {
    expect(toolRecovery([first, intervening, second])).toBeUndefined()
  }
})

test("two consecutive refusals exhaust the guard only for the same operation", () => {
  const refusal = toolRecovery([first, second])!.refusal
  const denied = { info: first.info, parts: [{ ...failure, state: { input, status: "error", error: refusal } }] }
  expect(toolRecovery([first, second, denied])?.exhausted).toBe(false)
  expect(toolRecovery([first, second, denied, denied])?.exhausted).toBe(true)
  expect(toolRecovery([first, second, denied, { info: { role: "user" }, parts: [] }])).toBeUndefined()
})

test("verification duration alone is not progress even when a failing suite exits zero", () => {
  const verify = (duration: number, diagnostic: string, ok = false) => ({
    info: first.info,
    parts: [{
      type: "tool",
      tool: "run_verification",
      state: {
        input: { action: "run", id: "unit" },
        status: "completed",
        metadata: { exit: 0, ok, durationMs: duration },
        output: `command: bun test\nresult: failed (1 failed, ${duration}ms)\n\n<verification_output>\n${diagnostic}`,
      },
    }],
  })
  const previous = verify(8, "case A")
  expect(toolRecovery([previous, verify(13, "case A")])?.tool).toBe("run_verification")
  expect(toolRecovery([previous, verify(13, "case B")])).toBeUndefined()
  expect(toolRecovery([previous, verify(13, "case A", true)])).toBeUndefined()
})
