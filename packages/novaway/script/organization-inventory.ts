import { readOrganizationInventory } from "../src/team/organization-inventory"

const base = Bun.argv[2]
const directory = Bun.argv[3]
if (!base || !directory)
  throw new Error("Usage: bun script/organization-inventory.ts <instance-url> <workspace-directory>")
const url = new URL(base)
if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Expected an HTTP(S) instance URL")
const authorization = process.env.NOVAWAY_INVENTORY_AUTHORIZATION
if (authorization && url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
  throw new Error("HTTPS is required when authorizing a remote inventory request")
const inventory = await readOrganizationInventory({ base: url, directory, authorization })
console.log(JSON.stringify(inventory, null, 2))
