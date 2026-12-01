import { describe, expect, test } from "bun:test"
import { TeamVerifier } from "../../src/team/verifier"
import type { MessageV2 } from "@/session/message-v2"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { ModelID, ProviderID } from "@/provider/schema"

const reply = (outcome: string, evidence?: string, measured = "measured") =>
  JSON.stringify({ outcome, measured, ...(evidence ? { evidence } : {}) })

describe("team.verifier", () => {
  test("defect corpus reaches the release-gate recall without killing the control group", () => {
    const score = TeamVerifier.evaluate(TeamVerifier.CORPUS)
    expect(score.missed).toEqual([])
    expect(score.killed).toEqual([])
    expect(score.recall).toBeGreaterThanOrEqual(TeamVerifier.GATE.recall)
    expect(score.falseKill).toBeLessThanOrEqual(TeamVerifier.GATE.falseKill)
    expect(TeamVerifier.gate(score).passed).toBe(true)
  })

  test("a pass without an evidence location is downgraded, not counted", () => {
    // 没有证据的「通过」是验证器在自说自话；降级成 unverified 才诚实。
    expect(TeamVerifier.interpret(reply("pass")).outcome).toBe("unverified")
    expect(TeamVerifier.interpret(reply("pass", "   ")).outcome).toBe("unverified")
    expect(TeamVerifier.interpret(reply("pass", "src/a.ts:12")).outcome).toBe("pass")
  })

  test("requires completed local inspection from the same verification turn and a complete verdict", () => {
    const sessionID = SessionID.make("ses_verifier")
    const parentID = MessageID.make("msg_verify")
    const message = (id: string, finish = "stop"): MessageV2.Assistant => ({
      id: MessageID.make(id),
      parentID,
      sessionID,
      role: "assistant",
      agent: "explore",
      mode: "explore",
      modelID: ModelID.make("test-model"),
      providerID: ProviderID.make("test"),
      finish,
      time: { created: 1 },
      path: { cwd: "/fixture", root: "/fixture" },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })
    const toolMessage = message("msg_evidence", "tool-calls")
    const tool: MessageV2.ToolPart = {
      id: PartID.ascending(),
      messageID: toolMessage.id,
      sessionID,
      type: "tool",
      tool: "read",
      callID: "call_read",
      state: {
        status: "completed",
        input: { filePath: "palette.txt" },
        output: "1: amber",
        title: "palette.txt",
        metadata: {},
        time: { start: 1, end: 2 },
      },
    }
    const finalInfo = message("msg_verdict")
    const verdict = reply("pass", "palette.txt:1")
    const final = (text = verdict, info = finalInfo): MessageV2.WithParts => ({
      info,
      parts: [{ id: PartID.ascending(), messageID: info.id, sessionID, type: "text", text }],
    })
    const history = [{ info: toolMessage, parts: [tool] }]
    expect(TeamVerifier.interpretSession(final(), history)).toMatchObject({
      outcome: "pass",
      verifierVersion: "agent-v2",
    })
    expect(TeamVerifier.interpretSession(final(), []).outcome).toBe("unverified")
    expect(
      TeamVerifier.interpretSession(final(), [{ ...history[0], parts: [{ ...tool, tool: "invalid" }] }]).outcome,
    ).toBe("unverified")
    expect(
      TeamVerifier.interpretSession(final(), [
        { ...history[0], info: { ...toolMessage, parentID: MessageID.make("msg_old") } },
      ]).outcome,
    ).toBe("unverified")
    expect(TeamVerifier.interpretSession(final(verdict, { ...finalInfo, finish: "length" }), history).outcome).toBe(
      "unverified",
    )
    expect(TeamVerifier.interpretSession(final("probably " + verdict), history).outcome).toBe("unverified")
    expect(TeamVerifier.interpretSession(final(reply("pass", "palette.txt:1", " ")), history).outcome).toBe(
      "unverified",
    )
  })

  test("unparsable or unknown answers never become pass", () => {
    expect(TeamVerifier.interpret("looks good to me").outcome).toBe("unverified")
    expect(TeamVerifier.interpret("{}").outcome).toBe("unverified")
    expect(TeamVerifier.interpret(reply("maybe", "src/a.ts:1")).outcome).toBe("unverified")
    // fail 不需要证据：否定结论不会把坏东西放过去。
    expect(TeamVerifier.interpret(reply("fail")).outcome).toBe("fail")
  })

  test("a failing verdict carries an actionable suggestion, a passing one does not invent one", () => {
    // 驳回要能回答「怎么改」（§6.3）：建议随结论一起读回来，正文里的空建议不冒充有建议。
    const failed = TeamVerifier.interpret(
      JSON.stringify({
        outcome: "fail",
        measured: "72%",
        evidence: "coverage.json",
        suggestion: " 补 refund 边界用例 ",
      }),
    )
    expect(failed.outcome).toBe("fail")
    expect(failed.suggestion).toBe("补 refund 边界用例")
    const blank = TeamVerifier.interpret(JSON.stringify({ outcome: "fail", measured: "72%", suggestion: "   " }))
    expect(blank.suggestion).toBeUndefined()
    const passed = TeamVerifier.interpret(reply("pass", "src/a.ts:12"))
    expect(passed.suggestion).toBeUndefined()
  })

  test("a missing evidence on the control group is a false kill, not a silent pass", () => {
    const score = TeamVerifier.evaluate([{ name: "good-no-evidence", expected: "pass", reply: reply("pass") }])
    expect(score.falseKill).toBe(1)
    expect(TeamVerifier.gate(score).passed).toBe(false)
  })

  test("the prompt forbids trusting the reporter and demands evidence for pass", () => {
    const text = TeamVerifier.prompt(
      { text: "checkout rejects expired cards", expected: "402" },
      { claims: [{ text: "done", evidence: "tests pass" }, { text: "also done" }] },
    )
    expect(text).toContain("不要相信交付方的自述")
    expect(text).toContain("可复核的位置")
    expect(text).toContain("checkout rejects expired cards")
    expect(text).toContain("｜无证据")
  })
})
