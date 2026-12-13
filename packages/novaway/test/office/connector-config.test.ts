import { expect, test } from "bun:test"
import { mergeConnectorConfig, publicConnectorConfig } from "../../src/office/platform"

const saved = {
  feishuAppId: "app-a",
  feishuAppSecret: "private-secret",
  feishuWebhookUrl: "https://example.invalid/private-webhook",
  feishuUserId: "recipient-a",
  tencentDocsToken: "private-token",
  feishuKeyword: "NovaWay",
}

test("connector responses never return credentials and masked round trips preserve them", () => {
  const view = publicConnectorConfig(saved)
  expect(JSON.stringify(view)).not.toContain("private-")
  expect(mergeConnectorConfig(saved, view)).toEqual(saved)
  expect(mergeConnectorConfig(saved, { ...view, feishuKeyword: "changed" })).toEqual({ ...saved, feishuKeyword: "changed" })
  expect(mergeConnectorConfig(saved, { feishuWebhookUrl: "" })?.feishuWebhookUrl).toBeUndefined()
  expect(mergeConnectorConfig(saved, { tencentDocsToken: "Bearer new" })?.tencentDocsToken).toBe("new")
  expect(mergeConnectorConfig(saved, { feishuAppSecret: view.feishuAppSecret + "x" })).toBeUndefined()
})

test("app changes require a fresh credential and detach the old recipient", () => {
  const changed = { ...publicConnectorConfig(saved), feishuAppId: "app-b" }
  expect(mergeConnectorConfig(saved, changed)).toBeUndefined()
  expect(mergeConnectorConfig(saved, { feishuAppId: "app-b" })).toBeUndefined()
  const result = mergeConnectorConfig(saved, { ...changed, feishuAppSecret: "new" })
  expect(result?.feishuUserId).toBeUndefined()
  expect(result?.feishuAppSecret).toBe("new")
  expect(result?.tencentDocsToken).toBe(saved.tencentDocsToken)
})
