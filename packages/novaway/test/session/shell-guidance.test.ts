import { expect, test } from "bun:test"
import { shellGuidance, shellParameters } from "../../src/session/shell-guidance"

test("shell choices respect overrides and never narrow open permissions", () => {
  const deny = { permission: "*", pattern: "*", action: "deny" as const }
  const allow = { permission: "powershell", pattern: "bun test", action: "allow" as const }
  const rules = [deny, allow, { ...allow, pattern: "npm test" }, { ...deny, pattern: "npm test" }]
  const schema = { properties: { command: { description: "Run" } } }
  const choice = shellGuidance("powershell", rules)
  expect(shellParameters(schema, choice).properties?.command).toMatchObject({ enum: ["bun test"] })
  expect(schema.properties.command).toEqual({ description: "Run" })
  expect(shellGuidance("bash", rules)?.commands).toEqual([])
  expect(shellGuidance("read", rules)).toBeUndefined()
  for (const pattern of ["*", "private args", "bun test *"]) {
    const next = shellGuidance("powershell", [...rules, { ...allow, pattern }])
    expect(shellParameters(schema, next)).toBe(schema)
    expect(JSON.stringify(next ?? {})).not.toContain("private")
  }
})
