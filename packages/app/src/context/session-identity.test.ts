import { expect, test } from "bun:test"
import { createComponent, createRoot, createSignal } from "solid-js"
import { pluginSessionID, SessionIdentityContext, useSessionIdentity } from "./session-identity"

test("a business view can resume only its own project's conversation", () => {
  const state = { workspaceSession: { dir: "abc", id: "ses_original" } }
  expect(pluginSessionID("abc", state)).toBe("ses_original")
  expect(pluginSessionID("other", state)).toBeUndefined()
  expect(pluginSessionID("abc", { workspaceSession: { dir: "abc", id: "ses_a/../b" } })).toBeUndefined()
  expect(pluginSessionID("abc", null)).toBeUndefined()
})

test("sibling panes read their own reactive identity without router state", () => {
  createRoot((dispose) => {
    const [first, setFirst] = createSignal({ dir: "workspace-key", id: "a" })
    const [second] = createSignal({ dir: "workspace-key", id: "b" })
    const reads: ReturnType<typeof useSessionIdentity>[] = []
    for (const value of [first, second]) {
      createComponent(SessionIdentityContext.Provider, {
        value,
        get children() {
          reads.push(
            useSessionIdentity(() => {
              throw new Error("Expected pane identity")
            }),
          )
          return undefined
        },
      })
    }
    expect(reads.map((identity) => identity.id)).toEqual(["a", "b"])
    setFirst({ dir: "another-workspace", id: "c" })
    expect(reads.map((identity) => [identity.dir, identity.id])).toEqual([
      ["another-workspace", "c"],
      ["workspace-key", "b"],
    ])
    dispose()
  })
})
