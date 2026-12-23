import { describe, expect, test } from "bun:test"
import type { AssistantMessage, Part, UserMessage } from "@novaway/sdk/v2"
import { previewCandidatesForTurn } from "./message-timeline.artifacts"

const user = {
  id: "usr_1",
  sessionID: "ses_1",
  role: "user",
  time: { created: 1 },
  agent: "build",
  model: { providerID: "builtin", modelID: "gpt-6-luna" },
} as UserMessage

const assistant = (id: string, completed?: number) =>
  ({
    id,
    sessionID: "ses_1",
    role: "assistant",
    parentID: user.id,
    time: { created: 2, ...(completed === undefined ? {} : { completed }) },
  }) as AssistantMessage

const serverPart = (messageID: string, status: "running" | "completed", url: string): Part =>
  ({
    id: `part_${messageID}`,
    sessionID: "ses_1",
    messageID,
    type: "tool",
    callID: "call_1",
    tool: "bash",
    state: {
      status,
      input: {},
      time: { start: 3, ...(status === "completed" ? { end: 4 } : {}) },
      ...(status === "completed" ? { output: `ready at ${url}`, metadata: { background: true, jobID: "job_1" } } : {}),
    },
  }) as Part

describe("previewCandidatesForTurn", () => {
  test("the parent keeps the delegated Office cards even when its reply omits filenames", () => {
    const completed = assistant("asst_task", 5)
    const task = (metadata: Record<string, unknown>) => ({
      ...serverPart(completed.id, "completed", "http://localhost:9999"),
      tool: "task",
      state: {
        status: "completed", input: {}, output: "草稿已核对，另有未确认的 bogus.docx", title: "核对",
        metadata: { parentSessionId: user.sessionID, ...metadata }, time: { start: 3, end: 4 },
      },
    }) as Part
    const parts = [
      task({ writtenFiles: ["交付/经营报告.docx", "交付/季度 指标.xlsx", "汇报.pptx", "计算脚本.ts", "../无关.docx"] }),
      task({ writtenFiles: ["交付/经营报告.docx"] }),
      task({ writtenFiles: ["隔离.docx"], separateDirectory: true }),
      task({ writtenFiles: ["其他会话.xlsx"], parentSessionId: "other" }),
    ]
    const show = () => previewCandidatesForTurn(user, [completed], "E:/workspace", () => parts, new Set())
    expect(show()?.candidates.map((entry) => entry.path)).toEqual([
      "E:/workspace/交付/经营报告.docx", "E:/workspace/交付/季度 指标.xlsx", "E:/workspace/汇报.pptx",
    ])
    parts.push({ type: "text", text: ":nova-file-citation{path=汇报.pptx}" } as Part)
    expect(show()?.candidates).toHaveLength(3)
    expect(show()?.candidates[0]?.title).toBe("汇报.pptx")
  })

  test("does not flash a local server card while its assistant turn is still running", () => {
    const running = assistant("asst_running")
    const parts = new Map([[running.id, [serverPart(running.id, "running", "http://localhost:4444")]]])

    expect(
      previewCandidatesForTurn(user, [running], "E:/workspace", (id) => parts.get(id) ?? [], new Set(["job_1"])),
    ).toBeUndefined()
  })

  test("keeps a server card only while the background job started in this turn is running", () => {
    const completed = assistant("asst_completed", 5)
    const parts = new Map([[completed.id, [serverPart(completed.id, "completed", "http://localhost:4444")]]])

    expect(
      previewCandidatesForTurn(user, [completed], "E:/workspace", (id) => parts.get(id) ?? [], new Set(["job_1"]))
        ?.candidates,
    ).toMatchObject([{ kind: "server", url: "http://localhost:4444" }])
    expect(
      previewCandidatesForTurn(user, [completed], "E:/workspace", (id) => parts.get(id) ?? [], new Set()),
    ).toBeUndefined()
    expect(
      previewCandidatesForTurn(
        user,
        [completed],
        "E:/workspace",
        (id) => parts.get(id) ?? [],
        new Set(["another-job"]),
      ),
    ).toBeUndefined()
  })

  test("reuses unchanged tool output and invalidates when the same part gets new output", () => {
    const completed = assistant("asst_updated", 5)
    const part = serverPart(completed.id, "completed", "http://local\x1b[32mhost:4444\x1b[0m")
    if (part.type !== "tool" || part.state.status !== "completed") throw new Error("expected a completed tool")
    const preview = () => previewCandidatesForTurn(user, [completed], "E:/workspace", () => [part], new Set(["job_1"]))
    const first = preview()
    expect(first?.candidates).toMatchObject([{ kind: "server", url: "http://localhost:4444" }])
    expect(preview()).toEqual(first)

    part.state.output = "ready at http://localhost:5555"
    expect(preview()?.candidates).toMatchObject([{ kind: "server", url: "http://localhost:5555" }])
    part.state.output = "server stopped"
    expect(preview()).toBeUndefined()
  })
})
