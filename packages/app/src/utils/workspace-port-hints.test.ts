import { expect, test } from "bun:test"
import { getWorkspacePortHints, rememberWorkspacePort } from "./workspace-port-hints"

test("tracks only recent local workspace task URL ports", () => {
  rememberWorkspacePort("/workspace/a", "session-a", "http://localhost:5173/path", 1_000_000)
  rememberWorkspacePort("/workspace/a", "session-a", "https://example.com:443", 1_000_000)
  expect(getWorkspacePortHints(1_000_001)).toContainEqual({
    directory: "/workspace/a",
    session: "session-a",
    port: 5173,
    url: "http://localhost:5173",
    seenAt: 1_000_000,
  })
  expect(getWorkspacePortHints(1_000_000 + 86_400_001)).toEqual([])
})
