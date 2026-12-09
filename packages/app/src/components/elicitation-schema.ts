export type ElicitationField = {
  name: string
  label: string
  description?: string
  type: "string" | "number" | "integer" | "boolean"
  options?: string[]
  value: unknown
  required: boolean
}

export function fieldsOf(requestedSchema: unknown): ElicitationField[] {
  const schema = requestedSchema as { properties?: Record<string, unknown>; required?: unknown } | undefined
  if (!schema?.properties || typeof schema.properties !== "object") return []
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : [])
  const fields: ElicitationField[] = []
  for (const [name, raw] of Object.entries(schema.properties)) {
    if (!raw || typeof raw !== "object") continue
    const prop = raw as { type?: string; title?: string; description?: string; enum?: unknown[]; default?: unknown }
    const type = prop.type === "boolean" || prop.type === "number" || prop.type === "integer" ? prop.type : "string"
    fields.push({
      name,
      label: prop.title || name,
      ...(prop.description ? { description: prop.description } : {}),
      type,
      ...(Array.isArray(prop.enum) ? { options: prop.enum.map((item) => String(item)) } : {}),
      value: prop.default ?? (type === "boolean" ? false : ""),
      required: required.has(name),
    })
  }
  return fields
}
