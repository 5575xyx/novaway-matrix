import { expect } from "bun:test"
import { Effect, Exit, Layer } from "effect"
import path from "node:path"
import { Bus } from "@/bus"
import { Truncate } from "@/tool/truncate"
import { Agent } from "@/agent/agent"
import { OfficeDocumentCreateTool } from "@/tool/office-doc"
import { SessionID, MessageID } from "@/session/schema"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const it = testEffect(Layer.mergeAll(Bus.layer, Truncate.defaultLayer, Agent.defaultLayer))
it.instance("creates editable Office files with edit permission and refuses overwrites", () =>
  Effect.gen(function* () {
    const instance = yield* TestInstance
    const tool = yield* (yield* OfficeDocumentCreateTool).init()
    const permissions: string[] = []
    const ctx = {
      sessionID: SessionID.make("ses_office"),
      messageID: MessageID.make("msg_office"),
      callID: "office",
      agent: "office-suite_coordinator",
      abort: AbortSignal.any([]),
      messages: [],
      metadata: () => Effect.void,
      ask: (request: { permission: string }) =>
        Effect.sync(() => {
          permissions.push(request.permission)
        }),
    }
    const title = "季度销量合计 450 件"
    const table = [
      ["月份", "销量"],
      ["一月", 120],
      ["二月", 150],
      ["三月", 180],
    ]
    const doc = { filePath: "简报.docx", title, sections: [{ heading: "销量明细", text: "三月销量最高。", table }] }
    const sheet = {
      filePath: "销量.xlsx",
      title,
      sheets: [{ name: "销量", rows: [...table, ["合计", { formula: "=SUM(B2:B4)" }]] }],
    }
    const deck = {
      filePath: "汇报.pptx",
      title,
      slides: [
        { title, table },
        {
          title: "三月销量达到 180 件",
          chart: { categories: ["一月", "二月", "三月"], series: [{ name: "销量", values: [120, 150, 180] }] },
        },
      ],
    }
    for (const input of [doc, sheet, deck]) {
      const result = yield* tool.execute(input, ctx)
      expect(result.output).toContain(input.filePath)
      const file = Bun.file(path.join(instance.directory, input.filePath))
      expect(file.size).toBeGreaterThan(500)
    }
    expect(permissions).toEqual(["edit", "edit", "edit"])
    expect(Exit.isFailure(yield* Effect.exit(tool.execute({ ...doc, title: "覆盖" }, ctx)))).toBeTrue()
  }),
)
