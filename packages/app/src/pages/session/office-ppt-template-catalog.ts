// Lightweight metadata shared by home/session surfaces; keep export implementation out of the startup bundle.
export type OfficePptTemplateID =
  | "tech"
  | "business"
  | "teaching"
  | "minimal"
  | "strategy"
  | "product"
  | "finance"
  | "academic"
  | "creative"
  | "government"
  | "data"
  | "warm"
  | "telecom"
  | "powerchina-classic"
  | "powerchina-modern"
  | "catarc-business"
  | "catarc-classic"
  | "catarc-modern"
  | "cmb"
  | "cqu"
  | "ai-ops"
  | "government-blue"
  | "government-red"
  | "medical"
  | "pixel"
  | "psychology"
  | "presenton-dynamic"
  | "presenton-editorial"
  | "presenton-executive"
  | "presenton-general"
  | "presenton-modern"
  | "presenton-momentum"
  | "presenton-standard"
  | "presenton-swift"
  | "pptx-swiss-grid"
  | "pptx-brutalist"
  | "pptx-glassmorphism"
  | "pptx-data-dashboard"
  | "pptx-editorial-magazine"
  | "pptx-memphis-pop"
  | "pptx-risograph-zine"
  | "pptx-architecture"
  | "pptx-botanical"
  | "pptx-finance"
  | "pptx-tech-blueprint"
  | "pptx-ai-ops"
  | "pptx-minimal-luxury"
  | "pptx-academic"
  | "pptx-government"
  | "pptx-startup-pitch"
  | "pptx-medical"
  | "pptx-engineering"
  | "pptx-education"
  | "pptx-retro-terminal"
  | "reveal-black"
  | "reveal-white"
  | "reveal-league"
  | "reveal-beige"
  | "reveal-sky"
  | "reveal-simple"
  | "reveal-serif"
  | "reveal-blood"
  | "reveal-night"
  | "reveal-moon"
  | "reveal-solarized"
  | "reveal-dracula"

export const officePptTemplates: Array<{
  id: OfficePptTemplateID
  name: string
  description: string
  preview?: string
  template?: string
  source?: "Presenton" | "Pptx" | "Reveal"
  layoutCount?: number
}> = [
  {
    id: "pptx-swiss-grid",
    name: "Swiss Grid 瑞士网格",
    description: "严格模块化网格、红黑强调和大量留白，适合设计、战略与作品集汇报。",
    preview: "/assets/office-ppt-templates/pptx/swiss-grid/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/swiss-grid/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-brutalist",
    name: "Brutalist 粗野报纸",
    description: "高对比黑白、粗边框、报刊式标题和醒目贴纸，适合创意发布与年度回顾。",
    preview: "/assets/office-ppt-templates/pptx/brutalist/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/brutalist/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-glassmorphism",
    name: "Glassmorphism 玻璃拟态",
    description: "深紫蓝渐变底、半透明圆角面板和青色光点，适合产品发布与 AI 技术汇报。",
    preview: "/assets/office-ppt-templates/pptx/glassmorphism/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/glassmorphism/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-data-dashboard",
    name: "Data Dashboard 数据驾驶舱",
    description: "深色驾驶舱、KPI 卡片、数据表和趋势条，适合经营分析、财报和增长复盘。",
    preview: "/assets/office-ppt-templates/pptx/data-dashboard/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/data-dashboard/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-editorial-magazine",
    name: "Editorial 杂志叙事",
    description: "米色纸感、衬线标题、垂直分栏和章节刊头，适合品牌故事、内容报告和案例研究。",
    preview: "/assets/office-ppt-templates/pptx/editorial-magazine/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/editorial-magazine/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-memphis-pop",
    name: "Memphis 孟菲斯波普",
    description: "大胆原色、几何拼贴和俏皮构图，适合活动策划、教育分享和创意提案。",
    preview: "/assets/office-ppt-templates/pptx/memphis-pop/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/memphis-pop/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-risograph-zine",
    name: "Risograph 印刷小志",
    description: "米白纸面、双色印刷感和手工错位排版，适合独立项目、书店文化和创意期刊。",
    preview: "/assets/office-ppt-templates/pptx/risograph-zine/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/risograph-zine/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-architecture",
    name: "Architecture 建筑档案",
    description: "中性石材色、细线网格和大画幅照片感构图，适合建筑、设计、文旅和空间项目。",
    preview: "/assets/office-ppt-templates/pptx/architecture/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/architecture/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-botanical",
    name: "Botanical 自然植物",
    description: "鼠尾草绿、陶土橙和有机圆角，适合乡村振兴、文旅、ESG 与生活方式内容。",
    preview: "/assets/office-ppt-templates/pptx/botanical/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/botanical/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-finance",
    name: "Finance 金融数据",
    description: "深蓝与墨绿、严谨表格和稳定面板，适合投资、财务、银行与经营汇报。",
    preview: "/assets/office-ppt-templates/pptx/finance/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/finance/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-tech-blueprint",
    name: "Tech Blueprint 技术蓝图",
    description: "深蓝图纸、细网格和工程标注，适合技术方案、产品架构与研发里程碑。",
    preview: "/assets/office-ppt-templates/pptx/tech-blueprint/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/tech-blueprint/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-ai-ops",
    name: "AI Ops 智能运维",
    description: "深空灰、青绿链路节点和自动化流程，适合基础设施、AI Agent 和数字化转型。",
    preview: "/assets/office-ppt-templates/pptx/ai-ops/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/ai-ops/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-minimal-luxury",
    name: "Minimal Luxury 极简轻奢",
    description: "暖白、黑金与大量留白，适合品牌发布、高端路演和年度战略。",
    preview: "/assets/office-ppt-templates/pptx/minimal-luxury/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/minimal-luxury/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-academic",
    name: "Academic 学术答辩",
    description: "正式蓝白、衬线标题和论文式结构，适合学位答辩、科研汇报和学术交流。",
    preview: "/assets/office-ppt-templates/pptx/academic/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/academic/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-government",
    name: "Government 政务汇报",
    description: "庄重蓝红、简洁标题栏和规范信息层级，适合政务、党建和公共项目汇报。",
    preview: "/assets/office-ppt-templates/pptx/government/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/government/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-startup-pitch",
    name: "Startup Pitch 融资路演",
    description: "珊瑚蓝撞色、大字号主张和分栏故事线，适合创业融资、产品发布与增长提案。",
    preview: "/assets/office-ppt-templates/pptx/startup-pitch/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/startup-pitch/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-medical",
    name: "Medical 医学学术",
    description: "清爽青白、圆角卡片和数据表格，适合病例讨论、医学培训和科研课题。",
    preview: "/assets/office-ppt-templates/pptx/medical/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/medical/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-engineering",
    name: "Engineering 工程交付",
    description: "工程橙与冷灰、节点图和进度面板，适合基建、工程项目与实施汇报。",
    preview: "/assets/office-ppt-templates/pptx/engineering/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/engineering/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-education",
    name: "Education 教学课件",
    description: "明快黄蓝、圆润卡片和清晰步骤，适合培训、课程、科普和校园分享。",
    preview: "/assets/office-ppt-templates/pptx/education/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/education/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "pptx-retro-terminal",
    name: "Retro Terminal 复古终端",
    description: "深黑、荧光绿和等宽字体，适合开发者大会、黑客马拉松和技术分享。",
    preview: "/assets/office-ppt-templates/pptx/retro-terminal/preview/cover.jpg",
    template: "/assets/office-ppt-templates/pptx/retro-terminal/template.pptx",
    source: "Pptx",
    layoutCount: 6,
  },
  {
    id: "presenton-dynamic",
    name: "Dynamic 动态提案",
    description: "Presenton 开源模板，32 个布局；高对比橙黑、强图片和动态构图，适合产品发布与营销提案。",
    preview: "/assets/office-ppt-templates/presenton-pptx/dynamic/preview/cover.jpg",
    template: "/assets/office-ppt-templates/presenton-pptx/dynamic/template.pptx",
    source: "Presenton",
    layoutCount: 32,
  },
  {
    id: "presenton-editorial",
    name: "Editorial 杂志叙事",
    description: "Presenton 开源模板，24 个布局；衬线标题、图文并茂的杂志式叙事，适合品牌故事、内容报告和创意案例。",
    preview: "/assets/office-ppt-templates/presenton-pptx/editorial/preview/cover.jpg",
    template: "/assets/office-ppt-templates/presenton-pptx/editorial/template.pptx",
    source: "Presenton",
    layoutCount: 24,
  },
  {
    id: "presenton-executive",
    name: "Executive 高管汇报",
    description: "Presenton 开源模板，32 个布局；紫黑、超大标题和强结论页，适合战略评审与董事会材料。",
    preview: "/assets/office-ppt-templates/presenton-pptx/executive/preview/cover.jpg",
    template: "/assets/office-ppt-templates/presenton-pptx/executive/template.pptx",
    source: "Presenton",
    layoutCount: 32,
  },
  {
    id: "presenton-general",
    name: "General 通用商务",
    description: "Presenton 开源模板，12 个布局；紫灰卡片与稳定信息层级，适合项目汇报和通用方案。",
    preview: "/assets/office-ppt-templates/presenton-pptx/general/preview/cover.jpg",
    template: "/assets/office-ppt-templates/presenton-pptx/general/template.pptx",
    source: "Presenton",
    layoutCount: 12,
  },
  {
    id: "presenton-modern",
    name: "Modern 现代路演",
    description: "Presenton 开源模板，10 个布局；蓝白、充足留白和现代无衬线，适合融资路演与创新方案。",
    preview: "/assets/office-ppt-templates/presenton-pptx/modern/preview/cover.jpg",
    template: "/assets/office-ppt-templates/presenton-pptx/modern/template.pptx",
    source: "Presenton",
    layoutCount: 10,
  },
  {
    id: "presenton-momentum",
    name: "Momentum 业务复盘",
    description: "Presenton 开源模板，28 个布局；黑白蓝、粗体标题和强节奏，适合里程碑复盘与团队动员。",
    preview: "/assets/office-ppt-templates/presenton-pptx/momentum/preview/cover.jpg",
    template: "/assets/office-ppt-templates/presenton-pptx/momentum/template.pptx",
    source: "Presenton",
    layoutCount: 28,
  },
  {
    id: "presenton-standard",
    name: "Standard 正式报告",
    description: "Presenton 开源模板，11 个布局；绿白、衬线标题和克制专业气质，适合咨询与正式报告。",
    preview: "/assets/office-ppt-templates/presenton-pptx/standard/preview/cover.jpg",
    template: "/assets/office-ppt-templates/presenton-pptx/standard/template.pptx",
    source: "Presenton",
    layoutCount: 11,
  },
  {
    id: "presenton-swift",
    name: "Swift 快速简报",
    description: "Presenton 开源模板，9 个布局；浅蓝黑与简洁几何，适合快速提案和轻量创意简报。",
    preview: "/assets/office-ppt-templates/presenton-pptx/swift/preview/cover.jpg",
    template: "/assets/office-ppt-templates/presenton-pptx/swift/template.pptx",
    source: "Presenton",
    layoutCount: 9,
  },
  {
    id: "reveal-black",
    name: "Black 黑色极简",
    description: "Reveal.js 官方主题，黑色背景、高对比白色与蓝色强调，适合技术分享和正式发布。",
    preview: "/assets/office-ppt-templates/reveal/black/cover.jpg",
    source: "Reveal",
    layoutCount: 6,
  },
  {
    id: "reveal-white",
    name: "White 白色干净",
    description: "Reveal.js 官方主题，留白充足、现代蓝强调，适合通用商务和方案汇报。",
    preview: "/assets/office-ppt-templates/reveal/white/cover.jpg",
    source: "Reveal",
    layoutCount: 6,
  },
  {
    id: "reveal-league",
    name: "League 深色发布会",
    description: "Reveal.js 官方主题，深色底、粗壮标题和青蓝强调，适合产品发布与团队动员。",
    preview: "/assets/office-ppt-templates/reveal/league/cover.jpg",
    source: "Reveal",
    layoutCount: 6,
  },
  {
    id: "reveal-beige",
    name: "Beige 米色商务",
    description: "Reveal.js 官方主题，米色纸感背景、暖棕强调，适合咨询、品牌和人文内容。",
    preview: "/assets/office-ppt-templates/reveal/beige/cover.jpg",
    source: "Reveal",
    layoutCount: 6,
  },
  {
    id: "reveal-sky",
    name: "Sky 天空清爽",
    description: "Reveal.js 官方主题，浅蓝白背景、克制的蓝色强调，适合轻量汇报和创意简报。",
    preview: "/assets/office-ppt-templates/reveal/sky/cover.jpg",
    source: "Reveal",
    layoutCount: 6,
  },
  {
    id: "reveal-simple",
    name: "Simple 简洁无衬线",
    description: "Reveal.js 官方主题，黑白极简、蓝色链接强调，适合内部评审和快速演示。",
    preview: "/assets/office-ppt-templates/reveal/simple/cover.jpg",
    source: "Reveal",
    layoutCount: 6,
  },
  {
    id: "reveal-serif",
    name: "Serif 衬线论文",
    description: "Reveal.js 官方主题，米白纸面与衬线标题，适合研究报告、学术内容和正式材料。",
    preview: "/assets/office-ppt-templates/reveal/serif/cover.jpg",
    source: "Reveal",
    layoutCount: 6,
  },
  {
    id: "reveal-blood",
    name: "Blood 深红高对比",
    description: "Reveal.js 官方主题，深色背景与红色强调，适合策略评审、风险材料和决策汇报。",
    preview: "/assets/office-ppt-templates/reveal/blood/cover.jpg",
    source: "Reveal",
    layoutCount: 6,
  },
  {
    id: "reveal-night",
    name: "Night 深蓝夜间",
    description: "Reveal.js 官方主题，深黑蓝背景与金色强调，适合年度总结、战略发布和高端路演。",
    preview: "/assets/office-ppt-templates/reveal/night/cover.jpg",
    source: "Reveal",
    layoutCount: 6,
  },
  {
    id: "reveal-moon",
    name: "Moon 冷灰月夜",
    description: "Reveal.js 官方主题，深蓝灰背景与柔光文字，适合数据洞察、技术专题和夜场演示。",
    preview: "/assets/office-ppt-templates/reveal/moon/cover.jpg",
    source: "Reveal",
    layoutCount: 6,
  },
  {
    id: "reveal-solarized",
    name: "Solarized 暖纸阅读",
    description: "Reveal.js 官方主题，暖纸背景与低饱和文字，适合文档型汇报、知识科普和阅读型内容。",
    preview: "/assets/office-ppt-templates/reveal/solarized/cover.jpg",
    source: "Reveal",
    layoutCount: 6,
  },
  {
    id: "reveal-dracula",
    name: "Dracula 暗色开发",
    description: "Reveal.js 官方主题，深紫黑背景、粉紫与青色强调，适合开发者大会和技术架构分享。",
    preview: "/assets/office-ppt-templates/reveal/dracula/cover.jpg",
    source: "Reveal",
    layoutCount: 6,
  },
  {
    id: "tech",
    name: "\u79d1\u6280\u6df1\u8272",
    description:
      "\u6df1\u8272\u5c01\u9762\u3001\u8367\u5149\u5f3a\u8c03\uff0c\u9002\u5408\u6280\u672f\u8bfe\u4ef6\u548c\u65b9\u6848\u6c47\u62a5",
  },
  {
    id: "business",
    name: "\u5546\u52a1\u6d45\u8272",
    description: "\u514b\u5236\u84dd\u7070\u3001\u4fe1\u606f\u5361\u7247\uff0c\u9002\u5408\u6b63\u5f0f\u6c47\u62a5",
  },
  {
    id: "teaching",
    name: "\u6559\u5b66\u6e05\u723d",
    description: "\u7eff\u8272\u6e05\u723d\u3001\u91cd\u70b9\u680f\uff0c\u9002\u5408\u57f9\u8bad\u8bfe\u4ef6",
  },
  {
    id: "minimal",
    name: "\u6781\u7b80\u9ad8\u5bf9\u6bd4",
    description:
      "\u9ed1\u767d\u9ad8\u5bf9\u6bd4\u3001\u7559\u767d\u5145\u8db3\uff0c\u9002\u5408\u7ed3\u8bba\u578b\u6f14\u793a",
  },
  { id: "strategy", name: "战略蓝图", description: "深蓝、金色强调，适合战略规划和路线图" },
  { id: "product", name: "产品发布", description: "紫蓝渐变感，适合产品介绍和发布会" },
  { id: "finance", name: "财务数据", description: "墨绿和金色，适合经营分析、财务和数据汇报" },
  { id: "academic", name: "学术研究", description: "纸张感浅色，适合研究、知识科普和课程讲义" },
  { id: "creative", name: "创意提案", description: "高饱和撞色，适合创意方案和营销提案" },
  { id: "government", name: "稳重政企", description: "红蓝稳重配色，适合政企、制度和管理汇报" },
  { id: "data", name: "数据洞察", description: "深色数据看板风，适合指标、图表和洞察分析" },
  { id: "warm", name: "温暖叙事", description: "暖色柔和风格，适合故事线、总结和沟通表达" },
  { id: "telecom", name: "电信政企风格", description: "适合政企数字化、转型规划和通信行业方案汇报" },
  { id: "powerchina-classic", name: "工程蓝经典风格", description: "适合工程项目、技术方案、基建成果和年度总结" },
  { id: "powerchina-modern", name: "工程蓝现代风格", description: "适合重大工程、海外市场、技术成果和项目路演" },
  { id: "catarc-business", name: "认证商务风格", description: "适合产品认证、评测展示、客户来访和高端商务汇报" },
  { id: "catarc-classic", name: "认证蓝经典风格", description: "适合认证展示、技术推广、评审材料和商务沟通" },
  { id: "catarc-modern", name: "认证深蓝现代风格", description: "适合前沿技术、战略发布、专业评测和高端汇报" },
  { id: "cmb", name: "银行红商务风格", description: "适合金融业务、交易银行、客户案例和分行培训" },
  { id: "cqu", name: "高校答辩风格", description: "适合学术答辩、研究报告、教学展示和学术交流" },
  { id: "ai-ops", name: "AI 运维架构风格", description: "适合智能运维、基础设施、架构方案和数字化转型" },
  { id: "government-blue", name: "蓝色政务汇报风格", description: "适合重点项目、五年规划、政策解读和政务汇报" },
  { id: "government-red", name: "红色政务汇报风格", description: "适合党建政务、工作总结、项目推介和政策宣讲" },
  { id: "medical", name: "医学高校风格", description: "适合医学报告、病例讨论、科研课题和医院培训" },
  { id: "pixel", name: "像素复古极客风格", description: "适合技术分享、编程教程、游戏主题和创意展示" },
  { id: "psychology", name: "心理咨询专业风格", description: "适合心理培训、咨询案例、课程讲义和专业科普" },
]

export function officePptTemplateName(value: OfficePptTemplateID | "auto" | { name: string }) {
  if (typeof value === "object") return value.name
  if (value === "auto") return "自动匹配"
  return officePptTemplates.find((item) => item.id === value)?.name ?? "自动匹配"
}
