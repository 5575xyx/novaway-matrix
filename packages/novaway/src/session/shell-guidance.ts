import type { JSONSchema7 } from "@ai-sdk/provider"
import { Permission } from "@/permission"
import { Wildcard } from "@/util/wildcard"

// Never copy arbitrary permission patterns (possibly including private arguments)
// into the provider request. An enum is safe only for a closed set of known tests.
const tests = ["bun test", "npm test", "pnpm test", "yarn test", "cargo test", "go test ./...", "pytest"]

export function shellGuidance(name: string, rules: Permission.Ruleset) {
  if (name !== "bash" && name !== "powershell") return
  const relevant = rules.filter((rule) => Wildcard.match(name, rule.permission))
  const index = relevant.findLastIndex((rule) => rule.pattern === "*")
  if (relevant[index]?.action !== "deny") return
  const commands = tests.filter((cmd) => {
    const rule = Permission.evaluate(name, cmd, rules)
    return rule.action === "allow" && rule.pattern === cmd
  })
  const exclusive = commands.length > 0 && relevant.slice(index + 1).every((rule) =>
    rule.action === "deny" || (rule.action === "allow" && tests.includes(rule.pattern)))
  return { commands, exclusive }
}

export function shellParameters(schema: JSONSchema7, guidance: ReturnType<typeof shellGuidance>) {
  const properties = schema.properties
  if (!guidance?.exclusive || !properties || typeof properties.command !== "object") return schema
  return {
    ...schema,
    properties: {
      ...properties,
      command: {
        ...properties.command,
        enum: guidance.commands,
        description: "Use an explicitly permitted command verbatim. No pipes, redirects or added arguments.",
      },
      ...(typeof properties.description === "object"
        ? { description: { ...properties.description, description: "Briefly describe the permitted command." } }
        : {}),
    },
  }
}
