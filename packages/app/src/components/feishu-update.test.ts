import { expect, test } from "bun:test"
import { feishuUpdate, savedCredential } from "./feishu-update"

const draft = {
  savedAppId: "app-a",
  appId: "app-a",
  secret: savedCredential,
  webhook: savedCredential,
  keyword: "  office  ",
}

test("changing a keyword never sends stored credentials or the recipient", () => {
  expect(JSON.parse(JSON.stringify(feishuUpdate(draft).payload))).toEqual({
    feishuAppId: "app-a",
    feishuKeyword: "office",
  })
})

test("an application switch requires a new secret, not the existing mask", () => {
  expect(feishuUpdate({ ...draft, appId: "app-b" }).error).toContain("新应用")
  expect(feishuUpdate({ ...draft, appId: "app-b", secret: " new " }).payload?.feishuAppSecret).toBe("new")
  expect(feishuUpdate({ ...draft, secret: `${savedCredential}new` }).payload).toBeUndefined()
  expect(feishuUpdate({ ...draft, webhook: savedCredential.slice(1) }).payload).toBeUndefined()
})

test("clearing a credential is distinct from leaving it unchanged", () => {
  expect(feishuUpdate({ ...draft, webhook: "" }).payload?.feishuWebhookUrl).toBe("")
  expect(feishuUpdate({ ...draft, appId: "", secret: "" }).payload?.feishuAppSecret).toBe("")
  expect(feishuUpdate({ ...draft, appId: "", secret: "", webhook: "" }).payload).toBeUndefined()
})
