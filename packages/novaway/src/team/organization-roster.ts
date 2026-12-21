export const organizationRuleVersion = "agency-organization-v2"

const departments = {
  academic: "research",
  product: "product-design",
  design: "product-design",
  engineering: "engineering",
  testing: "quality-risk",
  marketing: "market-growth",
  "paid-media": "market-growth",
  sales: "sales",
  support: "operations-delivery",
  "project-management": "operations-delivery",
  finance: "finance",
  "game-development": "games",
} as const

export type Department = (typeof departments)[keyof typeof departments]
const departmentForCategory: ReadonlyMap<string, Department> = new Map(Object.entries(departments))

export const organizationDepartmentNames = {
  research: { zh: "研究与洞察部", en: "Research & Insights" },
  "product-design": { zh: "产品与设计部", en: "Product & Design" },
  engineering: { zh: "工程研发部", en: "Engineering" },
  "quality-risk": { zh: "质量与风险部", en: "Quality & Risk" },
  "market-growth": { zh: "市场与增长部", en: "Marketing & Growth" },
  sales: { zh: "销售部", en: "Sales" },
  "operations-delivery": { zh: "运营与交付部", en: "Operations & Delivery" },
  finance: { zh: "财务部", en: "Finance" },
  games: { zh: "游戏事业部", en: "Games" },
} as const

type AgencyEvidence = { platform: true } | { categories: string[]; position?: string }

export function agencyOrganizationEvidence(input: {
  pluginID: string
  localName: string
  mode: string
  category?: unknown
  path?: unknown
  displayName?: unknown
}): AgencyEvidence | undefined {
  if (input.pluginID !== "agency-agents") return undefined
  if (input.localName === "agents-orchestrator" && input.mode === "primary") return { platform: true }
  if (typeof input.path !== "string" || typeof input.category !== "string") return undefined
  const parts = input.path.replaceAll("\\", "/").split("/")
  const category = input.category.trim().toLowerCase()
  if (
    parts.length < 2 ||
    parts.some((part) => !part || part === "." || part === "..") ||
    parts[0] !== category ||
    parts.at(-1) !== `${input.localName}.md`
  )
    return undefined
  return {
    categories: [category],
    position: typeof input.displayName === "string" && input.displayName.trim() ? input.displayName.trim() : undefined,
  }
}

export function pairedAgencyOrganizationEvidence(input: {
  id: string
  pluginID: string
  localName: string
  mode: string
  category?: unknown
  path?: unknown
  displayName?: unknown
}) {
  const id = input.id.replaceAll("\\", "/")
  const sourcePath = typeof input.path === "string" ? input.path.replaceAll("\\", "/") : undefined
  if (!id.includes("/") || sourcePath !== `${id}.md` || id.split("/").at(-1) !== input.localName) return undefined
  const evidence = agencyOrganizationEvidence(input)
  if (!evidence || "platform" in evidence) return undefined
  return evidence
}

type Assignment = { department?: string | null; position?: string | null }

export type RosterEvidence = {
  id: string
  name: string
  platform?: boolean
  categories?: readonly string[]
  position?: string
  manual?: Assignment
}

export type RosterException = Assignment & { reason: string }

// Reviewed against installed plugin role descriptions and stable IDs; reasons stay close to each exception.
const reviewedAgencyRoles = {
  "accounts-payable-agent": { category: "specialized", department: "finance" }, // Vendor invoices and accounts payable
  "loan-officer-assistant": { category: "specialized", department: "finance" }, // Loan intake and closing
  "blockchain-security-auditor": { category: "specialized", department: "quality-risk" }, // Smart-contract audits
  "compliance-auditor": { category: "specialized", department: "quality-risk" }, // Technical compliance audits
  "specialized-model-qa": { category: "specialized", department: "quality-risk" }, // Independent model QA
  "customer-service": { category: "specialized", department: "operations-delivery" }, // Customer support
  "healthcare-customer-service": { category: "specialized", department: "operations-delivery" }, // Patient support
  "retail-customer-returns": { category: "specialized", department: "operations-delivery" }, // Returns operations
  "government-digital-presales-consultant": { category: "specialized", department: "sales" }, // Government presales
  "sales-outreach": { category: "specialized", department: "sales" }, // B2B prospecting
  "lsp-index-engineer": { category: "specialized", department: "engineering" }, // Protocol/index engineering
  "specialized-mcp-builder": { category: "specialized", department: "engineering" }, // MCP implementation
  "agentic-identity-trust": { category: "specialized", department: "engineering" }, // Agent identity infrastructure
  "automation-governance-architect": { category: "specialized", department: "operations-delivery" }, // Workflow governance
  "corporate-training-designer": { category: "specialized", department: "operations-delivery" }, // Corporate learning programs
  "data-consolidation-agent": { category: "specialized", department: "sales" }, // Sales territory/pipeline reporting
  "healthcare-marketing-compliance": { category: "specialized", department: "quality-risk" }, // Medical advertising compliance
  "hospitality-guest-services": { category: "specialized", department: "operations-delivery" }, // Guest service operations
  "hr-onboarding": { category: "specialized", department: "operations-delivery" }, // Employee onboarding
  "identity-graph-operator": { category: "specialized", department: "engineering" }, // Entity-resolution infrastructure
  "language-translator": { category: "specialized", department: "operations-delivery" }, // Cross-language service delivery
  "legal-billing-time-tracking": { category: "specialized", department: "finance" }, // Billing and collections
  "legal-client-intake": { category: "specialized", department: "operations-delivery" }, // Client intake workflow
  "legal-document-review": { category: "specialized", department: "quality-risk" }, // Legal risk/document review
  "real-estate-buyer-seller": { category: "specialized", department: "sales" }, // Buyer/seller transactions
  "recruitment-specialist": { category: "specialized", department: "operations-delivery" }, // Recruiting operations
  "report-distribution-agent": { category: "specialized", department: "sales" }, // Territory sales reporting
  "sales-data-extraction-agent": { category: "specialized", department: "sales" }, // Sales metric extraction
  "specialized-chief-of-staff": { category: "specialized", department: "operations-delivery" }, // Executive operations
  "specialized-civil-engineer": { category: "specialized", department: "engineering" }, // Civil engineering analysis
  "specialized-cultural-intelligence-strategist": { category: "specialized", department: "product-design" }, // Inclusive product/workflow design
  "specialized-developer-advocate": { category: "specialized", department: "market-growth" }, // Developer adoption/advocacy
  "specialized-document-generator": { category: "specialized", department: "operations-delivery" }, // Business document production
  "specialized-french-consulting-market": { category: "specialized", department: "sales" }, // Consulting market/business development
  "specialized-korean-business-navigator": { category: "specialized", department: "sales" }, // Business relationship development
  "specialized-salesforce-architect": { category: "specialized", department: "engineering" }, // CRM architecture
  "specialized-workflow-architect": { category: "specialized", department: "operations-delivery" }, // Workflow discovery/design
  "study-abroad-advisor": { category: "specialized", department: "sales" }, // Study program advising
  "supply-chain-strategist": { category: "specialized", department: "operations-delivery" }, // Supplier qualification/supply chain
  "zk-steward": { category: "specialized", department: "operations-delivery" }, // Knowledge management operations
  "macos-spatial-metal-engineer": { category: "spatial-computing", department: "engineering" }, // Metal rendering implementation
  "terminal-integration-specialist": { category: "spatial-computing", department: "engineering" }, // Terminal/rendering integration
  "visionos-spatial-engineer": { category: "spatial-computing", department: "engineering" }, // Native visionOS engineering
  "xr-cockpit-interaction-specialist": { category: "spatial-computing", department: "product-design" }, // 3D control interaction design
  "xr-immersive-developer": { category: "spatial-computing", department: "engineering" }, // WebXR implementation
  "xr-interface-architect": { category: "spatial-computing", department: "product-design" }, // XR interface/HUD design
} satisfies Record<string, { category: string; department: Department }>
const reviewedAgencyRoleByName = new Map(Object.entries(reviewedAgencyRoles))
const reviewedOtherRoles: ReadonlyMap<string, RosterException> = new Map([
  [
    "agent:office-suite_administration",
    { department: "operations-delivery", position: "行政管理", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_artifact-preservation",
    { department: "quality-risk", position: "文件保真复核", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_automation",
    { department: "engineering", position: "办公自动化", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_business-management",
    { department: "operations-delivery", position: "经营管理", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_communication",
    { department: "operations-delivery", position: "商务沟通", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_coordinator",
    { department: "operations-delivery", position: "办公主控", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_data-analysis",
    { department: "research", position: "数据分析", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_diagrams",
    { department: "product-design", position: "流程图设计", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_document",
    { department: "operations-delivery", position: "文档编审", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_excel-dashboard",
    { department: "product-design", position: "Excel看板", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_excel-data",
    { department: "operations-delivery", position: "Excel清洗与对账", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_excel-formula",
    { department: "operations-delivery", position: "Excel公式", reason: "reviewed-stable-role" },
  ],
  ["agent:office-suite_finance", { department: "finance", position: "财务分析", reason: "reviewed-stable-role" }],
  [
    "agent:office-suite_hr",
    { department: "operations-delivery", position: "人力资源", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_knowledge-management",
    { department: "research", position: "知识管理", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_layout-reconstruction",
    { department: "product-design", position: "版式重建", reason: "reviewed-stable-role" },
  ],
  ["agent:office-suite_legal", { department: "quality-risk", position: "合同初审", reason: "reviewed-stable-role" }],
  [
    "agent:office-suite_marketing",
    { department: "market-growth", position: "市场运营", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_meeting",
    { department: "operations-delivery", position: "会议管理", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_office-advanced-editor",
    { department: "operations-delivery", position: "文档精细编辑", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_office-compatibility",
    { department: "quality-risk", position: "兼容性复核", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_office-conversion",
    { department: "operations-delivery", position: "格式转换", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_pdf",
    { department: "operations-delivery", position: "PDF处理", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_personal-productivity",
    { department: "operations-delivery", position: "个人计划", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_presentation",
    { department: "product-design", position: "演示设计", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_procurement",
    { department: "operations-delivery", position: "采购比价", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_product-management",
    { department: "product-design", position: "产品需求", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_project-management",
    { department: "operations-delivery", position: "项目管理", reason: "reviewed-stable-role" },
  ],
  ["agent:office-suite_research", { department: "research", position: "调研分析", reason: "reviewed-stable-role" }],
  ["agent:office-suite_reviewer", { department: "quality-risk", position: "交付复核", reason: "reviewed-stable-role" }],
  ["agent:office-suite_sales", { department: "sales", position: "销售管理", reason: "reviewed-stable-role" }],
  [
    "agent:office-suite_security-compliance",
    { department: "quality-risk", position: "安全与合规", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_spreadsheet",
    { department: "operations-delivery", position: "电子表格", reason: "reviewed-stable-role" },
  ],
  ["agent:office-suite_strategy", { department: "research", position: "战略分析", reason: "reviewed-stable-role" }],
  [
    "agent:office-suite_visualization",
    { department: "product-design", position: "数据可视化", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_office-communication",
    { department: "operations-delivery", position: "AI 沟通", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_office-data",
    { department: "operations-delivery", position: "表格分析", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_office-design",
    { department: "product-design", position: "视觉设计", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_office-document",
    { department: "operations-delivery", position: "文档整理", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_office-knowledge",
    { department: "research", position: "AI 资料库", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_office-meeting",
    { department: "operations-delivery", position: "AI 会议", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_office-ppt",
    { department: "product-design", position: "PPT 生成", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_office-task",
    { department: "operations-delivery", position: "AI 任务", reason: "reviewed-stable-role" },
  ],
  [
    "agent:office-suite_office-web",
    { department: "product-design", position: "网页看板", reason: "reviewed-stable-role" },
  ],
  [
    "agent:operations-suite_pulse-orchestrator",
    { department: "operations-delivery", position: "运营主智能体", reason: "reviewed-stable-role" },
  ],
  ["agent:coordinator", { department: "operations-delivery", position: "AI 协调", reason: "reviewed-stable-role" }],
  ["agent:explore", { department: "research", position: "探索研究", reason: "reviewed-stable-role" }],
  ["agent:general", { department: "operations-delivery", position: "通用助理", reason: "reviewed-stable-role" }],
  ["agent:verification", { department: "quality-risk", position: "质量验证", reason: "reviewed-stable-role" }],
])

const organizationDepartmentNameByID: ReadonlyMap<string, { zh: string; en: string }> = new Map(
  Object.entries(organizationDepartmentNames),
)

export function departmentName(id: string, locale: "zh" | "en") {
  return organizationDepartmentNameByID.get(id)?.[locale]
}

export function verifiedRoleExceptions(
  rows: readonly RosterEvidence[],
  pairedAgencyIDs: ReadonlyMap<string, string> = new Map(),
) {
  const prefix = "agent:agency-agents_"
  const exceptions = new Map<string, RosterException>(
    rows.flatMap((row): (readonly [string, RosterException])[] => {
      if (row.platform) return []
      if (row.id.startsWith(prefix) && row.categories?.length === 1) {
        const name = row.id.slice(prefix.length)
        const role = reviewedAgencyRoleByName.get(name)
        if (!role || role.category !== row.categories[0]) return []
        return [[row.id, { department: role.department, reason: "reviewed-stable-role" }] as const]
      }
      const exception = reviewedOtherRoles.get(row.id)
      return exception ? [[row.id, exception] as const] : []
    }),
  )
  for (const [id, agencyID] of pairedAgencyIDs) {
    const exception = exceptions.get(agencyID)
    if (exception) exceptions.set(id, exception)
  }
  return exceptions
}

export function previewOrganizationRoster(
  rows: readonly RosterEvidence[],
  exceptions: ReadonlyMap<string, RosterException>,
) {
  const ids = new Set<string>()
  return rows.map((row) => {
    if (!row.id.trim() || ids.has(row.id)) throw new Error(`Missing or duplicate roster identity: ${row.id}`)
    ids.add(row.id)
    const identity = { id: row.id, name: row.name }
    if (row.platform) return { ...identity, status: "platform" as const, reason: "verified-platform-role" }

    const override = exceptions.get(row.id)
    const categories = [...new Set(row.categories?.map((category) => category.trim().toLowerCase()).filter(Boolean))]
    const matching = categories.map((category) => departmentForCategory.get(category))
    const matched = matching[0]
    const knownDepartment = matched && matching.every((value) => value === matched) ? matched : undefined
    const manualDepartment = row.manual?.department
    const manualPosition = row.manual?.position
    const department =
      manualDepartment === undefined
        ? override?.department === undefined
          ? knownDepartment
          : override.department
        : undefined
    const position =
      manualPosition === undefined
        ? override?.position === undefined
          ? row.position?.trim() || undefined
          : override.position
        : undefined
    const proposed = {
      ...(department !== undefined ? { department } : {}),
      ...(position !== undefined ? { position } : {}),
    }
    const reason = override?.reason ?? (knownDepartment ? "verified-source-category" : "insufficient-category-evidence")
    const review = manualDepartment === undefined && department === undefined
    if (review) return { ...identity, status: "review" as const, reason, proposed }
    if (Object.keys(proposed).length) return { ...identity, status: "suggested" as const, reason, proposed }
    return { ...identity, status: "manual" as const, reason: "preserve-manual-assignment" }
  })
}
