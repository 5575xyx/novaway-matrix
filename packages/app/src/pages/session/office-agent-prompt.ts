import type { Prompt } from "@/context/prompt"
import { normalizeOfficeLaunchConfig, officeLaunchContextText, type OfficeLaunchConfig } from "@/pages/home/office-home"
import { zenActions, type HomeActionId } from "@/pages/home/zen-office"
import { officeAgentScenario } from "@/pages/session/office-agent-scenarios"
import {
  officePptTemplateDescription,
  officePptTemplateFile,
  officePptTemplateName,
} from "@/pages/session/office-ppt-template-catalog"
import type { OfficePptTemplateChoice } from "@/pages/session/office-export"

export function officeAgentSyntheticText(input: {
  actionID: HomeActionId
  quickMode: boolean
  pptTemplate: OfficePptTemplateChoice
  launchConfig?: OfficeLaunchConfig
  coordinator?: boolean
  skillName?: string
  delegated?: boolean
}) {
  const action = zenActions.find((item) => item.id === input.actionID) ?? zenActions[0]
  const nativeOffice =
    "新建 Word、Excel 或 PowerPoint 时优先使用 office_document_create，以便右侧 Office 面板跟随制作。已有文件或指定模板先读取，按要求用 office_document_edit 或 office_pptx_edit 局部修改并重读核对。工具未显示时先用 tool_search 查询。"
  const templateOption = officePptTemplateFile(input.pptTemplate)
    ? "新建 PPTX 时将 pptxTemplate 参数设为 " + input.pptTemplate + "。如无法使用该模板，请说明原因。"
    : undefined
  if (input.delegated) {
    const template =
      input.pptTemplate !== "auto" &&
      [
        "仅当本轮需要制作或编辑演示文稿时应用已选模板「" + officePptTemplateName(input.pptTemplate) + "」。",
        officePptTemplateDescription(input.pptTemplate),
        templateOption,
      ]
        .filter(Boolean)
        .join("\n")
    const config = input.actionID === "ppt" && input.launchConfig && JSON.stringify(input.launchConfig)
    if (!template && !config && !input.quickMode) return ""
    return [
      "以下是用户在界面设置的办公偏好。仅当本轮需求涉及相应办公业务时应用，直接需求优先。委派时将相关偏好传给业务协调 Agent。",
      input.quickMode && "办公任务采用快速模式，非关键缺失项标为待确认。关键歧义、覆盖文件和对外操作仍须确认。",
      template,
      config && "PPT 配置 " + config,
    ]
      .filter(Boolean)
      .join("\n")
  }
  if (input.coordinator && input.skillName) {
    return [
      `调用 skill 加载「${input.skillName}」。以本轮需求和附件决定任务与交付格式，支持跨场景组合。界面上次选择的「${action.title}」仅作提示，用户明确的目标优先。`,
      nativeOffice,
      "如需在会话直接展示可导出的正式正文，首行为 # 办公产物，第二行用 <!-- office-kind:data --> 标注类型，按实际成果把 data 替换为 document、data、web、design、meeting、task、communication、knowledge 或 ppt。仅交付附件时省略上述正文标记。只为已生成且复读确认的最终文件逐行输出 :nova-file-citation{path=工作区相对路径}，不引用中间文件。",
      ...(input.quickMode ? ["优先直接完成，非关键缺失项标为待确认。关键歧义、覆盖文件和对外操作仍须确认。"] : []),
      ...(action.id === "ppt"
        ? [
            "仅当本轮需要演示文稿时，参考以下模板偏好。若无法读取模板，说明限制。",
            input.launchConfig && JSON.stringify(input.launchConfig),
            officePptTemplateName(input.pptTemplate),
            officePptTemplateDescription(input.pptTemplate),
            templateOption,
          ]
        : []),
    ]
      .filter(Boolean)
      .join("\n")
  }
  const scenario = officeAgentScenario(action.id)
  const sections = [
    `场景目标：${scenario.intent}`,
    "",
    "场景工作流：",
    ...scenario.workflow.map((item, index) => `${index + 1}. ${item}`),
    "",
    "需要资料：",
    ...scenario.inputFocus.map((item, index) => `${index + 1}. ${item}`),
    "",
    "适合附件：",
    ...scenario.attachmentHints.map((item, index) => `${index + 1}. ${item}`),
    "",
    "交付产物：",
    ...scenario.deliverables.map((item, index) => `${index + 1}. ${item}`),
    "",
    "输出重点：",
    ...scenario.outputFocus.map((item, index) => `${index + 1}. ${item}`),
    "",
    "质量检查：",
    ...scenario.qualityChecks.map((item, index) => `${index + 1}. ${item}`),
    "",
    "发送前确认：",
    ...scenario.reviewQuestions.map((item, index) => `${index + 1}. ${item}`),
    "",
    "记忆与进化重点：",
    ...scenario.memoryFocus.map((item, index) => `${index + 1}. ${item}`),
    "",
    `你现在处于 NovaWay 禅意模式（办公模式），当前办公场景是「${action.title}」。`,
    `请按「${action.meta}」场景处理用户输入，优先输出可直接使用的办公产物。`,
    nativeOffice,
    ...(input.skillName ? [`开始处理前请调用 skill 工具加载「${input.skillName}」Skill，并按插件流程组织结果。`] : []),
    "简单问答、局部修改和沟通草稿直接回应。正式交付时以「# 办公产物」标记正文。只有值得复用时才在正文后单列「# 可沉淀记忆/可进化建议」。",
    "不要把未确认的偏好写成确定事实。",
    "产物引用协议：仅当文件已实际生成并确认存在时，另起一行为**最终交付文件**输出一条 :nova-file-citation{path=相对路径}（一行一条；path 用相对工作区的路径写法；Word/Excel/PPT/PDF/图片文档都适用）。系统会据此在回执下方生成可点击的产物卡片。",
    "只给最终交付物出引用：一次任务交付 PPT 就只引用那份 .pptx，交付 Word 就只引用那份 .docx。分镜/中间 SVG、notes、backup 副本、中间 JSON 这些过程素材一律不要出引用——它们会把真正要交付的那份淹掉。",
  ]

  if (input.quickMode) {
    sections.push(
      "",
      "快速模式：不要使用 question 工具追问，不要输出需求确认，基于已有信息直接生成完整办公产物；资料不足时在正文中明确标注待确认项。",
    )
  }

  if (action.id !== "ppt") return sections.join("\n")

  sections.push("", officeLaunchContextText(normalizeOfficeLaunchConfig(action.id, input.launchConfig)))
  sections.push(
    "",
    `当前锁定的 PPT 模板：${officePptTemplateName(input.pptTemplate)}`,
    `模板说明：${officePptTemplateDescription(input.pptTemplate)}`,
    ...(officePptTemplateFile(input.pptTemplate) ? [`真实模板文件：${officePptTemplateFile(input.pptTemplate)}`] : []),
    "本轮以及后续生成、补充、润色和重新生成都必须继续使用当前模板。只有用户明确切换模板时，才允许改变配色、版式和页面气质。",
    "第一次生成的 PPT 必须直接套用当前模板，不得先使用自动匹配或其他模板生成后再替换。",
  )
  return sections.join("\n")
}

export function transformOfficePrompt(input: {
  prompt: Prompt
  actionID: HomeActionId
  quickMode: boolean
  pptTemplate: OfficePptTemplateChoice
  launchConfig?: OfficeLaunchConfig
  coordinator?: boolean
  skillName?: string
  delegated?: boolean
}) {
  const text = input.prompt.map((part) => ("content" in part ? part.content : "")).join("")
  if (text.trim().startsWith("/")) return input.prompt
  const syntheticText = officeAgentSyntheticText(input)
  if (!syntheticText) return input.prompt
  return {
    prompt: input.prompt,
    syntheticText,
    ...(typeof input.pptTemplate === "string" &&
    officePptTemplateFile(input.pptTemplate) &&
    (input.delegated || input.actionID === "ppt")
      ? { syntheticMetadata: { pptxTemplate: input.pptTemplate } }
      : {}),
  }
}
