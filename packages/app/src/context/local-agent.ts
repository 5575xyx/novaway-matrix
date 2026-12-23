import { DEFAULT_AGENT } from "./agent-permission"

type AgentLike = {
  name: string
  mode: string
  hidden?: boolean
  options?: Record<string, unknown>
}

/** Agent selection is global to the user's workspace, not scoped to an application mode. */
export function visibleAgentList<T extends AgentLike>(agents: readonly T[]) {
  return agents.filter((item) => item.mode !== "subagent" && !item.hidden)
}

/** A saved workbench choice in an old project chat must not pin its next turn to the extension. */
export function workspaceAgent<T extends AgentLike>(visible: readonly T[], saved?: string) {
  const selected = visible.find((item) => item.name === saved)
  if (selected && !selected.options?.modeGroup && !selected.options?.businessCapability) return selected
  return visible.find((item) => item.name === DEFAULT_AGENT) ?? selected ?? visible[0]
}
