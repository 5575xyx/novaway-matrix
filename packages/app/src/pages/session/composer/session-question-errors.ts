/**
 * 服务端对已不存在的提问请求返回 404（见 QuestionHttpApi.reply/reject）。
 * 客户端 SDK 以 `throwOnError` 抛出解析后的错误体，因此这里按 `name` 识别。
 */
export function isStaleQuestionError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "NotFoundError"
  )
}
