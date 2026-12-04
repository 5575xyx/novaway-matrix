import { Schema } from "effect"

const agent = Schema.Struct({
  name: Schema.String,
  native: Schema.optional(Schema.NullOr(Schema.Boolean)),
  hidden: Schema.optional(Schema.NullOr(Schema.Boolean)),
  options: Schema.Record(Schema.String, Schema.Unknown),
})
const file = Schema.Struct({
  name: Schema.String,
  editable: Schema.Boolean,
  data: Schema.Record(Schema.String, Schema.Unknown),
})
const employee = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  job: Schema.String,
  archived: Schema.Boolean,
})

function displayName(name: string, metadata: Record<string, unknown>) {
  return (
    [metadata.displayName, metadata.display_name]
      .find((label): label is string => typeof label === "string" && Boolean(label.trim()))
      ?.trim() ?? name
  )
}

export async function readOrganizationInventory(input: {
  base: URL
  directory: string
  authorization?: string
  request?: (url: URL, options: RequestInit) => Promise<Response>
}) {
  const read = async <A, I>(path: string, schema: Schema.Codec<A, I>) => {
    const url = new URL(path, input.base)
    url.searchParams.set("directory", input.directory)
    const response = await (input.request ?? fetch)(url, {
      method: "GET",
      redirect: "error",
      headers: input.authorization ? { Authorization: input.authorization } : undefined,
    })
    if (!response.ok) throw new Error(`Could not read ${path}: HTTP ${response.status}`)
    return Schema.decodeUnknownSync(schema)(await response.json())
  }
  const result = await Promise.all([
    read("/agent", Schema.Array(agent)),
    read("/settings/agents", Schema.Array(file)),
    read("/team/employee", Schema.Array(employee)),
  ])
  const runtime = new Map(result[0].map((row) => [row.name, row]))
  const files = new Map(result[1].map((row) => [row.name, row]))
  if (runtime.size !== result[0].length || files.size !== result[1].length)
    throw new Error("Duplicate identity in source roster")
  const names = [...runtime.keys()].sort((a, b) => a.localeCompare(b))
  const fileOnlyNames = [...files.keys()].filter((name) => !runtime.has(name)).sort((a, b) => a.localeCompare(b))
  const references = new Map<string, string[]>()
  const ids = new Set<string>()
  const employees = result[2].map((row) => {
    if (ids.has(row.id)) throw new Error(`Duplicate execution employee ID: ${row.id}`)
    ids.add(row.id)
    const id = `employee:${row.id}`
    const linked = runtime.has(row.job)
    if (linked) references.set(row.job, [...(references.get(row.job) ?? []), id])
    return { id, name: row.name, job: row.job, archived: row.archived, agentID: linked ? `agent:${row.job}` : null }
  })
  const rows = names.map((name) => {
    const runtimeAgent = runtime.get(name)!
    const metadata = runtimeAgent.options ?? {}
    const declaredCategory = metadata.agencyCategory
    return {
      id: `agent:${name}`,
      name: displayName(name, metadata),
      source: "runtime" as const,
      hasSettingsFile: files.has(name),
      builtInFilter: runtimeAgent.native === true,
      hidden: runtimeAgent.hidden === true,
      ...(typeof declaredCategory === "string" && declaredCategory.trim() ? { declaredCategory } : {}),
      employeeIDs: references.get(name) ?? [],
    }
  })
  return {
    total: rows.length,
    runtimeTotal: runtime.size,
    settingsFileOnlyTotal: fileOnlyNames.length,
    settingsFileOnly: fileOnlyNames.map((name) => ({
      id: `agent:${name}`,
      name: displayName(name, files.get(name)?.data ?? {}),
    })),
    builtInFilterTotal: rows.filter((row) => row.builtInFilter).length,
    employeeTotal: employees.length,
    unlinkedEmployeeTotal: employees.filter((row) => !row.agentID).length,
    rows,
    employees,
  }
}
