import { expect } from "bun:test"
import path from "node:path"
import { Effect, Layer } from "effect"
import { Agent } from "@/agent/agent"
import { Config } from "@/config/config"
import { MessageID, SessionID } from "@/session/schema"
import { Truncate } from "@/tool/truncate"
import { VerifyTool } from "@/tool/verify"
import { testEvidence, unresolvedTests } from "@/session/tool-recovery"
import { Learning } from "@/session/learning"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.mergeAll(
  Agent.defaultLayer,
  Truncate.defaultLayer,
  Layer.mock(Config.Service, { get: () => Effect.succeed({}) }),
))

it.instance("long real verification rejects replaced failures before learning a repair", () =>
  Effect.gen(function* () {
    const directory = (yield* TestInstance).directory
    yield* Effect.promise(() => Promise.all([
      Bun.write(path.join(directory, "package.json"), JSON.stringify({ scripts: { test: "bun runner.ts" } })),
      Bun.write(path.join(directory, "runner.ts"), [
        'const child = Bun.spawn([process.execPath, "test"], { stdout: "inherit", stderr: "inherit" })',
        'process.exitCode = await child.exited',
        'console.error("post-test diagnostics\\n".repeat(100))',
      ].join("\n")),
      Bun.write(path.join(directory, "bun.lock"), ""),
    ]))
    const tool = yield* (yield* VerifyTool).init()
    const ctx = {
      sessionID: SessionID.make("ses_long"), messageID: MessageID.make("msg_long"), agent: "build",
      directory, abort: new AbortController().signal, messages: [], metadata: () => Effect.void, ask: () => Effect.void,
    }
    const runs = []
    const messages = []
    for (const [i, mode] of ["failed", "replaced", "skipped", "fixed"].entries()) {
      const name = mode === "replaced" ? "other case" : "private refund"
      yield* Effect.promise(() => Bun.write(path.join(directory, "billing.test.ts"), [
        'import { test, expect } from "bun:test"',
        (mode === "skipped" ? "test.skip" : "test") + '("' + name + '", () => expect(1).toBe(' + (i ? 1 : 0) + '))',
        'for (let i = 0; i < 120; i++) test("other " + i, () => expect(i).toBe(i))',
        mode === "skipped" ? 'test("padding", () => expect(true).toBe(true))' : "",
      ].join("\n")))
      const result = yield* tool.execute({ action: "run", id: "npm:test" }, ctx)
      expect(result.metadata.ok).toBe(i > 0)
      expect(result.output).not.toContain("private refund")
      expect(JSON.stringify(result.metadata.caseIds)).not.toContain("private refund")
      const part = { type: "tool", tool: "run_verification", state: {
        status: "completed", input: { action: "run" }, output: result.output, metadata: result.metadata,
        time: { start: 1 + i * 2, end: 2 + i * 2 },
      } }
      const evidence = testEvidence(part, directory)
      if (!evidence) throw new Error("missing verification results")
      runs.push(evidence)
      messages.push({ info: { id: "a" + i, role: "assistant" }, parts: [part] })
      if (!i) continue
      const window = Learning.window([
        { info: { id: "u", role: "user" }, parts: [{ type: "text", text: "repair the tests" }] },
        messages[0], messages[i],
      ] as unknown as import("@/session/message-v2").MessageV2.WithParts[], "u")
      expect(window.signal).toBe(mode === "fixed" ? "tool-recovery" : undefined)
      expect(JSON.stringify(window.entries)).not.toContain("caseIds")
    }
    expect(unresolvedTests(runs.slice(0, 2))[0]?.reason).toBe("previously failing test absent from complete rerun")
    expect(unresolvedTests(runs.slice(0, 3))[0]?.reason).toBe("previously failing test skipped")
    expect(unresolvedTests(runs)).toEqual([])
  }),
)

it.instance("detects and executes verification in the assigned worker directory", () =>
  Effect.gen(function* () {
    const root = (yield* TestInstance).directory
    const directory = path.join(root, "worker")
    yield* Effect.promise(() => Promise.all([
      Bun.write(path.join(root, "package.json"), JSON.stringify({ scripts: { lint: "exit 1" } })),
      Bun.write(path.join(directory, "package.json"), JSON.stringify({ scripts: { test: "bun test" } })),
      Bun.write(path.join(directory, "bun.lock"), ""),
      Bun.write(path.join(directory, "worker.test.ts"),
        'import { test, expect } from "bun:test"\ntest("worker-only", () => expect(1).toBe(1))'),
    ]))
    const tool = yield* (yield* VerifyTool).init()
    const ctx = {
      sessionID: SessionID.make("ses_verify"), messageID: MessageID.make("msg_verify"), agent: "build",
      directory, abort: new AbortController().signal, messages: [], metadata: () => Effect.void, ask: () => Effect.void,
    }
    const list = yield* tool.execute({ action: "list" }, ctx)
    expect(list.output).toContain("bun run test")
    expect(list.output).not.toContain("npm:lint")
    const result = yield* tool.execute({ action: "run", id: "npm:test" }, ctx)
    expect(result.metadata).toMatchObject({ cwd: directory, exit: 0, passed: 1, ok: true })
    expect(result.output).toContain("worker-only")
  }),
)
