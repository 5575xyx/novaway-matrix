import type { Agent, Config, Project, ProviderListResponse } from "@novaway/sdk/v2/client"
import { isDeepEqual } from "remeda"
export { pathKey as directoryKey, type PathKey as DirectoryKey } from "@/utils/path-key"

export const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

function isAgent(input: unknown): input is Agent {
  if (!input || typeof input !== "object") return false
  const item = input as { name?: unknown; mode?: unknown }
  if (typeof item.name !== "string") return false
  return item.mode === "subagent" || item.mode === "primary" || item.mode === "all"
}

export function normalizeAgentList(input: unknown): Agent[] {
  if (Array.isArray(input)) return input.filter(isAgent)
  if (isAgent(input)) return [input]
  if (!input || typeof input !== "object") return []
  return Object.values(input).filter(isAgent)
}

// The server always replaces the complete catalog. Solid treats class instances
// as atomic values, so query notifications and project overrides only track a
// reference change instead of unwrapping thousands of nested model records.
class ProviderCatalog implements ProviderListResponse {
  readonly all
  readonly connected
  readonly default

  constructor(input: ProviderListResponse) {
    this.connected = input.connected
    this.default = input.default
    this.all = input.all.map((provider) => {
      const models = Object.entries(provider.models)
      const available = models.filter(([, info]) => info.status !== "deprecated")
      if (available.length === models.length) return provider
      return { ...provider, models: Object.fromEntries(available) }
    })
  }
}

// /config contains the merged configuration, including inherited providers.
export function projectProviderOverride(config: Config, global: Config) {
  return (
    !isDeepEqual(config.enabled_providers, global.enabled_providers) ||
    !isDeepEqual(config.disabled_providers, global.disabled_providers) ||
    !isDeepEqual(config.provider ?? {}, global.provider ?? {})
  )
}

export function normalizeProviderList(input: ProviderListResponse): ProviderListResponse {
  return new ProviderCatalog(input)
}

export function sanitizeProject(project: Project) {
  if (!project.icon?.url && !project.icon?.override) return project
  return {
    ...project,
    icon: {
      ...project.icon,
      url: undefined,
      override: undefined,
    },
  }
}
