import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { BrowserService } from "../../src/browser/browser"
import { BrowserScreenshotTool } from "../../src/tool/browser"
import { screenshotReview } from "../../src/session/goal-criteria"
import { verifyRecordedChecks } from "../../src/session/verify-gate"
import { InstanceRef } from "../../src/effect/instance-ref"
import { Truncate } from "../../src/tool/truncate"
import { Agent } from "../../src/agent/agent"
import { Bus } from "../../src/bus"
import { SessionID, MessageID } from "../../src/session/schema"

const dir = process.cwd()
const ctx = {
  sessionID: SessionID.make("ses_test-browser"),
  messageID: MessageID.make("msg_test"),
  callID: "",
  agent: "build",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

/**
 * 截图必须同时给"落盘路径"和 data URL：界面靠 data URL 直接把验证结果画在回复末尾，
 * 文件路径只用于证据留存。这里用桩浏览器验证这层映射，真实截图链路由 cdp.test.ts 覆盖。
 */
describe("browser_screenshot", () => {
  test("returns the screenshot as an image attachment", async () => {
    const dataURL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=="
    const browser = Layer.succeed(BrowserService.Service, {
      screenshot: () => Effect.succeed({
        path: `${dir}/.novaway/browser/evidence/shot.png`,
        dataURL,
        layout: { width: 390, height: 844, scale: 2, overflowX: 10 },
      }),
    } as never)

    const input = { viewport: { width: 390, height: 844 } }
    const result = await Effect.gen(function* () {
      const tool = yield* (yield* BrowserScreenshotTool).init()
      return yield* tool.execute(input, ctx)
    }).pipe(
      Effect.provide(browser),
      Effect.provide(Truncate.defaultLayer),
      Effect.provide(Agent.defaultLayer),
      Effect.provide(Bus.layer),
      Effect.provideService(InstanceRef, { directory: dir, worktree: dir, project: {} as never }),
      Effect.runPromise,
    )

    const attachments = (result as { attachments?: Array<{ mime: string; url: string; filename: string }> }).attachments
    expect(attachments?.length).toBe(1)
    expect(attachments?.[0]?.mime).toBe("image/png")
    expect(attachments?.[0]?.url).toBe(dataURL)
    expect(attachments?.[0]?.filename).toBe("shot.png")
    expect(result.output).toContain("viewport=390x844 overflowX=10px")
    const history = [{
      info: { role: "assistant" },
      parts: [
        { type: "tool", tool: "browser_screenshot", state: { ...result, input, status: "completed", time: { start: 1, end: 2 } } },
        { type: "tool", tool: "browser_snapshot", state: { input: {}, status: "completed", output: "Fit button", time: { start: 3, end: 4 } } },
      ],
    }]
    const report = [
      "### Check: mobile layout",
      "Command run: browser_screenshot " + JSON.stringify(input),
      "Output observed: viewport=390x844 overflowX=10px",
      "Result: PASS",
      "### Adversarial probe: button still available",
      "Command run: browser_snapshot {}",
      "Output observed: Fit button",
      "Result: PASS",
      "VERDICT: PASS",
    ].join("\n")
    const verify = (text: string) => verifyRecordedChecks(report, history, 0, [], screenshotReview(text))
    expect(verify("请截图验收 390x844").verdict).toBe("PASS")
    expect(verify("请截图验收 390x844，无横向溢出").verdict).toBe("UNVERIFIED")
  })
})
