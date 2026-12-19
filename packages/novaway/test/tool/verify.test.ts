import { expect } from "bun:test"
import path from "node:path"
import { Effect, Layer } from "effect"
import { Agent } from "@/agent/agent"
import { Config } from "@/config/config"
import { MessageID, SessionID } from "@/session/schema"
import { Truncate } from "@/tool/truncate"
import { VerifyTool } from "@/tool/verify"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.mergeAll(
  Agent.defaultLayer,
  Truncate.defaultLayer,
  Layer.mock(Config.Service, { get: () => Effect.succeed({}) }),
))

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
