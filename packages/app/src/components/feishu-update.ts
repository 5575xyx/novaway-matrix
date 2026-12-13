export const savedCredential = "••••••••"

export function feishuUpdate(input: {
  webhook: string
  appId: string
  secret: string
  keyword: string
  savedAppId?: string
}) {
  const webhook = input.webhook.trim()
  const appId = input.appId.trim()
  const secret = input.secret.trim()
  if ([webhook, secret].some((value) => value.includes("•") && value !== savedCredential)) {
    return { error: "请完整替换已保存的凭据，不要在隐藏字符后追加内容。" } as const
  }
  if (appId && appId !== input.savedAppId && secret === savedCredential) {
    return { error: "切换飞书应用后，请输入新应用的 App Secret。" } as const
  }
  if (Boolean(appId) !== Boolean(secret) || (!webhook && !appId)) {
    return { error: "请填写飞书 Webhook，或同时填写企业自建应用的 App ID 和 App Secret。" } as const
  }
  return {
    payload: {
      feishuWebhookUrl: webhook === savedCredential ? undefined : webhook,
      feishuKeyword: input.keyword.trim() || "NovaWay",
      feishuAppId: appId,
      feishuAppSecret: secret === savedCredential ? undefined : secret,
    },
  } as const
}
