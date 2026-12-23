import type { BusinessCapability } from "@novaway/plugin-api"
import type { Info } from "./agent"
import { deriveSubagentSessionPermission } from "./subagent-permissions"
import { Permission } from "../permission"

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
  const missingTool = tools.find(
    (tool) =>
      (resources.tools && !resources.tools.has(tool)) ||
      resources.overrides?.[tool] === false ||
      tool === "review_document" ||
      resources.primaryOnly?.includes(tool) ||
      filePermissions.get(tool)?.some((permission) => disabled.has(permission)) ||
      (agent.tools?.length && !agent.tools.includes("*") && !agent.tools.includes(tool)) ||
      agent.disallowedTools?.includes(tool) ||
      disabled.has(tool),
  )
  if (missingTool) return "工具 " + missingTool
  const missingSkill = capability.skills?.find(
    (skill) =>
      (resources.skills && !resources.skills.has(skill)) ||
      Permission.evaluate("skill", skill, rules).action === "deny",
  )
  if (missingSkill) return "技能 " + missingSkill
}

/** Shared by the task description and deferred Agent search. */
export function workbenchDispatchTargets(
  agents: readonly Info[],
  caller: string,
  rules: Permission.Ruleset,
  resources: DispatchResources = {},
) {
  return agents.flatMap((agent) => {
    if (agent.hidden || agent.name === caller || Permission.evaluate("task", agent.name, rules).action === "deny")
      return []
    const capability = workbenchCapability(agent)
    if (!capability && (agent.mode === "primary" || agent.options.businessCapability !== undefined)) return []
    if (capability && missingRequirement(agent, capability, resources)) return []
    return [{ agent, capability }]
  })
}

type DispatchTarget = ReturnType<typeof workbenchDispatchTargets>[number]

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

export function searchDispatchTargets(targets: DispatchTarget[], lookup: string) {
  const query = lookup.trim().toLowerCase()
  const rank = (item: DispatchTarget) => {
    if (item.agent.name.toLowerCase() === query) return 3
    const cap = item.capability
    const keywords = [cap?.name, cap?.id, ...(cap?.keywords ?? []), ...(cap?.outputs ?? [])]
    if (keywords.some((term) => term?.toLowerCase() === query)) return 2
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
    return terms.some((term) => term?.toLowerCase().includes(query)) ? 1 : 0
  }
  return targets
    .map((item) => ({ item, score: rank(item) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || Number(!!b.item.capability) - Number(!!a.item.capability))
    .map((hit) => hit.item)
}

export * as WorkbenchCapability from "./workbench-capability"
