import type { IconProps } from "@novaway/ui/icon"

/**
 * 内置扩展（= 随应用提供的"插件"）的目录数据。
 *
 * 单独放在数据模块里，是因为这份清单不止扩展设置页在用：
 * 办公模式的推荐提示词、输入卡的插件选择器都要按同一份 id / 开关落点判断
 * 「这个插件在不在、开没开」。把它留在 `.tsx` 里会让纯数据依赖整棵 React/Solid
 * 组件树，也让纯函数没法单测。
 */
export type BuiltinExtension = {
  id: string
  name: string
  description: string
  /** 内置扩展卡片的图标；直接沿用 Icon 的合法名字，避免每加一个能力就改类型。 */
  icon: IconProps["name"]
  components: string[]
  /**
   * 开关落点：
   * - browser → `config.browser.enabled`（内置浏览器 + PDF 打印一起）
   * - memory → `config.memory.enabled`
   * - skills → `config.skills.disabled`
   * - computer → `config.experimental.computer_control`
   * - tools → `config.tools.<id>`（单个工具粒度的开关）
   */
  toggle?: "browser" | "memory" | "skills" | "computer" | "tools"
  /** toggle=skills 时，这个扩展包含哪些内置技能。 */
  skills?: string[]
  /** toggle=tools 时，这个扩展包含哪些工具 id。 */
  tools?: string[]
  /** 本产品是否真的具备该能力；false 时条目仍展示并说明原因。 */
  available?: boolean
  unavailableReason?: string
}

export const BUILTIN_EXTENSIONS: BuiltinExtension[] = [
  // 目录口径对齐 ZCode 的官方内置插件（official-plugin-definitions）。
  // 每一行都有开关：技能型扩展写 config.skills.disabled（关掉只是隐藏，不删文件）；
  // 浏览器 / 记忆写各自的配置项。暂未内置执行引擎的条目保留开关但禁用，详情说明原因。
  {
    id: "pdf",
    name: "PDF",
    description: "把网页 / HTML 导出为 PDF；也能读取 PDF 内容做审阅。",
    icon: "lu-file-text",
    components: ["skill"],
    toggle: "tools",
    tools: ["pdf_create"],
  },
  {
    id: "browser-use",
    name: "浏览器操作",
    description: "操作真实浏览器：打开网页、点击、输入、截图并校验页面结果。",
    icon: "lu-chrome",
    components: ["tool"],
    toggle: "browser",
  },
  {
    id: "computer-use",
    name: "电脑控制",
    description: "读取本机应用界面并执行点击、键入、滚动等桌面操作（设置 → 电脑控制 里可调权限）。",
    icon: "autopilot",
    components: ["tool"],
    toggle: "computer",
  },
  {
    id: "skill-tools",
    name: "技能与插件创建",
    description: "帮助发现、安装并编写 Agent 技能与插件，把重复流程沉淀下来。",
    icon: "lu-wrench",
    components: ["skill"],
    toggle: "skills",
    skills: ["find-skills", "skill-creator"],
  },
  {
    id: "android-emulator-agent-skill",
    name: "Android 模拟器测试",
    description: "为 Agent 提供 ADB 设备选择、APK 安装、启动、截图、触控和日志检查工作流；随 NovaWay 内置并默认启用。",
    icon: "smartphone",
    components: ["skill"],
    toggle: "skills",
    skills: ["android-emulator_android-testing"],
  },
  {
    id: "memory-service",
    name: "持久记忆",
    description: "跨会话记住偏好、项目约定与决策，并在后续对话里按需召回。",
    icon: "lu-brain",
    components: ["memory"],
    toggle: "memory",
  },
]

export function findBuiltinExtension(id: string) {
  return BUILTIN_EXTENSIONS.find((item) => item.id === id)
}
