import { expect, test } from "bun:test"
import { readOrganizationInventory } from "../../src/team/organization-inventory"

test("inventory uses active runtime agents as the roster and reports settings-file-only entries separately", async () => {
  const directory = "E:/workspace with spaces"
  const requested: string[] = []
  const payloads = new Map<string, unknown>([
    [
      "/agent",
      [
        {
          name: "agency-agents_role",
          native: false,
          hidden: false,
          options: { displayName: "Runtime role", agencyCategory: "academic" },
        },
      ],
    ],
    [
      "/settings/agents",
      [
        { name: "agency-agents_role", editable: true, data: { displayName: "File copy" }, content: "secret" },
        { name: "file-only", editable: true, data: { display_name: "Only file" }, content: "secret" },
      ],
    ],
    [
      "/team/employee",
      [
        { id: "one", name: "One", job: "agency-agents_role", archived: false },
        { id: "two", name: "Two", job: "missing", archived: false },
      ],
    ],
  ])
  const inventory = await readOrganizationInventory({
    base: new URL("http://localhost:4096"),
    directory,
    request: async (url, options) => {
      const parsed = new URL(String(url))
      expect(parsed.searchParams.get("directory")).toBe(directory)
      expect(options?.method).toBe("GET")
      requested.push(parsed.pathname)
      return Response.json(payloads.get(parsed.pathname))
    },
  })
  expect(requested.sort()).toEqual([...payloads.keys()].sort())
  expect(inventory).toMatchObject({
    total: 1,
    runtimeTotal: 1,
    settingsFileOnlyTotal: 1,
    builtInFilterTotal: 0,
    employeeTotal: 2,
    unlinkedEmployeeTotal: 1,
  })
  expect(inventory.rows).toMatchObject([
    {
      id: "agent:agency-agents_role",
      name: "Runtime role",
      source: "runtime",
      hasSettingsFile: true,
      declaredCategory: "academic",
      employeeIDs: ["employee:one"],
    },
  ])
  expect(inventory.settingsFileOnly).toEqual([{ id: "agent:file-only", name: "Only file" }])
  expect(inventory.employees[0].agentID).toBe("agent:agency-agents_role")
  expect(inventory.employees[1].agentID).toBeNull()
  expect(JSON.stringify(inventory)).not.toContain("secret")
})

test("inventory rejects partial reads rather than reporting misleading totals", async () => {
  await expect(
    readOrganizationInventory({
      base: new URL("http://localhost:4096"),
      directory: "E:/workspace",
      request: async (url) =>
        new URL(String(url)).pathname === "/settings/agents" ? new Response(null, { status: 403 }) : Response.json([]),
    }),
  ).rejects.toThrow("/settings/agents: HTTP 403")
})
