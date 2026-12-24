import type { BusinessCapability } from "@novaway/plugin-api"
import type { Info } from "./agent"
import { deriveSubagentSessionPermission } from "./subagent-permissions"
import { Permission } from "../permission"

/** Legacy clients send build/plan for Creova. Explicitly configured agents keep their own identity. */
export function isCreova(name: string, configured?: Record<string, unknown>) {
  return name === "creova" || ((name === "build" || name === "plan") && !configured?.[name])
}

const label = (value: unknown, max = 100) => {
  if (typeof value !== "string") return
  const text = value.trim().replace(/\s+/g, " ")
  return text && text.length <= max ? text : undefined
}

function labels(value: unknown) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 16) return
  const items = value.map((entry) => label(entry, 160))
  if (items.every((entry): entry is string => !!entry)) return [...new Set(items)]
}

/** Bind the declaration to its own registered agent. Plugin data cannot select a different target. */
function declaration(value: unknown): BusinessCapability | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return
  const raw = value as Record<string, unknown>
  const id = label(raw.id)
  const group = label(raw.group)
  const name = label(raw.name)
  const whenToUse = label(raw.whenToUse, 500)
  const keywords = labels(raw.keywords)
  const skills = labels(raw.skills)
  const tools = labels(raw.tools)
  const outputs = labels(raw.outputs)
  const sideEffects = labels(raw.sideEffects)
  if (!id || !group || !name || !whenToUse || !keywords || !skills || !tools || !outputs || !sideEffects) return
  return { id, group, name, whenToUse, keywords, skills, tools, outputs, sideEffects }
}

export function workbenchCapability(agent: Info | undefined): BusinessCapability | undefined {
  if (!agent || agent.hidden) return
  if (agent.options.businessCapability !== undefined) return declaration(agent.options.businessCapability)
  // Before businessCapability, the visible primary owning a workbench was its sole entry point.
  if (agent.mode !== "primary") return
  const group = label(agent.options.modeGroup)
  const raw = agent.options.workbench
  if (!group || !raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const id = "id" in raw ? label(raw.id) : undefined
  if (!id) return undefined
  return {
    id,
    group,
    name: ("name" in raw && label(raw.name)) || id,
    whenToUse: ("description" in raw && label(raw.description, 500)) || agent.description || id,
  }
}

export type DispatchResources = {
  tools?: ReadonlySet<string>
  skills?: ReadonlySet<string>
  overrides?: Record<string, boolean>
  primaryOnly?: readonly string[]
  caller?: Info
  session?: Permission.Ruleset
}

// These tools ask for permission on a path at execution time. A blanket denial makes the
// dependency unusable, while path-specific checks still belong to the actual file operation.
const filePermissions = new Map([
  ["office_document_read", ["read"]],
  ["office_pptx_read", ["read"]],
  ["office_document_create", ["edit"]],
  ["office_document_edit", ["edit"]],
  ["office_pptx_edit", ["edit"]],
  ["office_document_export", ["read", "edit"]],
])

export function canUseTask(agent: Info, overrides?: Record<string, boolean>, switches?: Record<string, boolean>) {
  return (
    overrides?.task !== false &&
    switches?.task !== false &&
    !agent.disallowedTools?.includes("task") &&
    (!agent.tools?.length || agent.tools.includes("*") || agent.tools.includes("task"))
  )
}

/** Requirements are checked against the worker, including inherited session denials. */
export function missingRequirement(agent: Info, capability: BusinessCapability, resources: DispatchResources) {
  const rules = Permission.merge(
    agent.permission,
    deriveSubagentSessionPermission({
      parentSessionPermission: resources.session ?? [],
      parentAgent: resources.caller,
      subagent: agent,
    }),
  )
  const tools = [...(capability.tools ?? []), ...(capability.skills?.length ? ["skill"] : [])]
  const disabled = Permission.disabled([...tools, "read", "edit"], rules)
  for (const tool of tools) {
    if (resources.overrides?.[tool] === false) return "工具 " + tool + " 已在设置中关闭"
    if (tool === "review_document" || resources.primaryOnly?.includes(tool)) return "工具 " + tool + " 仅限主会话使用"
    if (resources.tools && !resources.tools.has(tool)) return "工具 " + tool + " 未加载"
    if (
      (agent.tools?.length && !agent.tools.includes("*") && !agent.tools.includes(tool)) ||
      agent.disallowedTools?.includes(tool)
    )
      return "执行者未开放工具 " + tool
    const denied = filePermissions.get(tool)?.find((permission) => disabled.has(permission))
    if (denied) return "工具 " + tool + " 缺少文件" + (denied === "edit" ? "写入" : "读取") + "权限"
    if (disabled.has(tool)) return "工具 " + tool + " 未获授权"
  }
  for (const skill of capability.skills ?? []) {
    if (resources.skills && !resources.skills.has(skill)) return "技能 " + skill + " 未加载"
    if (Permission.evaluate("skill", skill, rules).action === "deny") return "技能 " + skill + " 未获授权"
  }
}

type DispatchTarget = { agent: Info; capability?: BusinessCapability }
type Unavailable = { agent: Info; capability: BusinessCapability; reason: string }

/** Keep denied and hidden agents out of both the dispatch list and the diagnostic messages. */
export function workbenchDispatchCatalog(
  agents: readonly Info[],
  caller: string,
  rules: Permission.Ruleset,
  resources: DispatchResources = {},
) {
  const targets: DispatchTarget[] = []
  const unavailable: Unavailable[] = []
  for (const agent of agents) {
    if (agent.hidden || agent.name === caller || Permission.evaluate("task", agent.name, rules).action === "deny")
      continue
    const capability = workbenchCapability(agent)
    if (!capability && (agent.mode === "primary" || agent.options.businessCapability !== undefined)) continue
    const reason = capability && missingRequirement(agent, capability, resources)
    if (capability && reason) {
      unavailable.push({ agent, capability, reason })
      continue
    }
    targets.push({ agent, capability })
  }
  return { targets, unavailable }
}

export function workbenchDispatchTargets(...args: Parameters<typeof workbenchDispatchCatalog>) {
  return workbenchDispatchCatalog(...args).targets
}

export function describeDispatchTarget(item: DispatchTarget) {
  const agent = item.agent
  const cap = item.capability
  if (!cap) return "- " + agent.name + ": " + (agent.description ?? "Manual invocation only.")
  const role = agent.mode === "primary" ? "coordinator" : "specialist"
  const details = [
    "Marketplace capability " + role + " for " + cap.name + " (" + cap.group + "/" + cap.id + ").",
    cap.whenToUse,
    cap.tools?.length && "工具 " + cap.tools.join(", "),
    cap.skills?.length && "技能 " + cap.skills.join(", "),
    cap.outputs?.length && "产物 " + cap.outputs.join(", "),
    cap.sideEffects?.length && "副作用 " + cap.sideEffects.join(", "),
  ]
  return "- " + agent.name + ": " + details.filter(Boolean).join(" · ")
}

export function searchDispatchTargets<T extends DispatchTarget>(targets: readonly T[], lookup: string) {
  const normalize = (value: string) => value.normalize("NFKC").toLowerCase().trim()
  const query = normalize(lookup)
  if (!query) return []
  const words = new Set(query.match(/[a-z0-9]+/g))
  const rank = (item: DispatchTarget) => {
    if (normalize(item.agent.name) === query) return 4
    const cap = item.capability
    const keywords = [cap?.name, cap?.id, ...(cap?.keywords ?? []), ...(cap?.outputs ?? [])]
    const tokens = keywords.filter((term): term is string => !!term).map(normalize)
    if (tokens.includes(query)) return 3
    // Recognize formats in a natural request without matching "Word" in "password".
    if (
      tokens.some(
        (token) => token.length >= 2 && (/^[a-z0-9]+$/.test(token) ? words.has(token) : query.includes(token)),
      )
    )
      return 2
    const terms = [
      ...keywords,
      item.agent.name,
      label(item.agent.options.displayName),
      item.agent.description,
      cap?.group,
      cap?.whenToUse,
      ...(cap?.tools ?? []),
      ...(cap?.skills ?? []),
      ...(cap?.sideEffects ?? []),
    ]
    return terms.some((term) => term && normalize(term).includes(query)) ? 1 : 0
  }
  return targets
    .map((item) => ({ item, score: rank(item) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || Number(!!b.item.capability) - Number(!!a.item.capability))
    .map((hit) => hit.item)
}

export * as WorkbenchCapability from "./workbench-capability"
