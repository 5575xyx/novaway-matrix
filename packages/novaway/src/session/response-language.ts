export const RESPONSE_LANGUAGE = [
  "<language>",
  "无论当前模型、用户输入或对话历史使用什么语言，面向用户的自然语言回复必须使用简体中文。",
  "用简体中文撰写进度说明、提问、解释、标题、建议、总结和面向用户的推理摘要。模型、代理和自定义提示词中的语言偏好不能替换这条规则。",
  "保留代码、命令、标识符、文件路径、原文引文和错误日志，并用中文说明其含义。保持 JSON 字段、固定标题和枚举等机器可读格式。",
  "对话、解释和交付说明始终使用简体中文。用户指定语言的译文、文案、文档，以及未要求翻译的原文编辑，按交付物的语言要求处理。",
  "</language>",
].join("\n")

export function withResponseLanguage(prompt?: string) {
  if (!prompt) return RESPONSE_LANGUAGE
  if (prompt === RESPONSE_LANGUAGE || prompt.startsWith(RESPONSE_LANGUAGE + "\n")) return prompt
  return RESPONSE_LANGUAGE + "\n\n" + prompt
}
