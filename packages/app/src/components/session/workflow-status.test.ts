import { describe, expect, test } from "bun:test"
import {
  deliveryKey,
  mergeWorkflowState,
  patchFrom,
  readWorkflowState,
  turnDeliveryKey,
  updateWorkflowState,
  verificationHistory,
  type WorkflowSDK,
  type WorkflowState,
} from "./workflow-status-state"

const state = (input: Partial<WorkflowState> = {}): WorkflowState => ({
  route: "l1",
  phase: "grill-me",
  verificationStatus: "pending",
  deliveryStatus: "not_started",
  revision: 2,
  ...input,
})

describe("workflow state conflict merge", () => {
  test("delivery history retains retries and excludes other turns, raw logs and unrelated events", () => {
    const row = { session_id: "s", turn_id: "t", type: "verification.changed" }
    const events = [
      { ...row, payload: { status: "failed", fileCount: 3, output: "secret" } },
      { ...row, turn_id: "old", payload: { status: "passed" } },
      { ...row, session_id: "other", payload: { status: "passed" } },
      { ...row, type: "delivery.changed", payload: { status: "completed" } },
      { ...row, payload: { status: "unverified", reason: "partial", fileCount: -2 } },
      { ...row, payload: { status: "passed", reason: "passed", fileCount: 4 } },
    ]
    expect(verificationHistory(events, "s", "t")).toEqual([
      { key: "delivery.failed", count: 3 },
      { key: "delivery.partial", count: undefined },
      { key: "delivery.passed", count: 4 },
    ])
    expect(verificationHistory(null, "s", "t")).toEqual([])
    expect(verificationHistory([{ ...row, payload: { status: "failed", reason: "passed" } }], "s", "t")[0]?.key).toBe(
      "delivery.failed",
    )
  })
  test("a conflict reload stays in the workspace that submitted the patch", async () => {
    const urls: string[] = []
    const sdk = {
      url: "http://localhost",
      directory: "first",
      request: async (url: string) => {
        urls.push(url)
        sdk.directory = "second"
        return urls.length === 1 ? new Response(null, { status: 409 }) : Response.json(state({ revision: 3 }))
      },
    }
    const result = await updateWorkflowState(sdk as unknown as WorkflowSDK, "session", state(), { phase: "plan" })
    expect(result.conflict?.remote.revision).toBe(3)
    expect(urls).toEqual(Array(2).fill("http://localhost/session/session/workflow-state?directory=first"))
  })
  test("only the current verified turn can announce verified completion", () => {
    const result = state({
      turnID: "latest",
      phase: "completed",
      deliveryStatus: "completed",
      verificationStatus: "passed",
    })
    expect(turnDeliveryKey(result, "latest")).toBe("delivery.verified")
    expect(turnDeliveryKey(result, "older")).toBeUndefined()
    expect(turnDeliveryKey(result, undefined)).toBeUndefined()
    expect(deliveryKey({ ...result, verificationStatus: "not_required" })).toBe("delivery.completed")
    expect(deliveryKey({ ...result, deliveryStatus: "blocked" })).toBe("delivery.blocked")
    expect(deliveryKey({ ...result, verificationStatus: "unverified" })).toBe("delivery.unverified")
    expect(deliveryKey({ ...result, verificationStatus: "failed" })).toBe("delivery.failed")
    expect(deliveryKey({ ...result, verificationStatus: "legacy" })).toBe("delivery.blocked")
    expect(deliveryKey(state())).toBeUndefined()
  })

  test("workspace and session are encoded independently for split panes", async () => {
    const directory = "D:/项目/a & b"
    const urls: string[] = []
    const sdk = {
      url: "http://localhost",
      directory,
      request: async (url: RequestInfo | URL) => {
        urls.push(String(url))
        return Response.json(null)
      },
    }
    expect(await readWorkflowState(sdk, "a/b")).toBeUndefined()
    expect(urls).toEqual(["http://localhost/session/a%2Fb/workflow-state?directory=" + encodeURIComponent(directory)])
  })
  test("does not carry an earlier turn's completion into a new task", () => {
    const base = state({ turnID: "earlier" })
    const local = { ...base, phase: "completed", verificationStatus: "passed", deliveryStatus: "completed" }
    const remote = state({ turnID: "new", revision: 3 })
    expect(mergeWorkflowState(base, local, remote)).toEqual(remote)
  })
  test("legacy completed stage cannot hide blocked delivery", async () => {
    const sdk = {
      url: "http://localhost",
      request: async () => Response.json(state({ phase: "completed", deliveryStatus: "blocked" })),
    } as unknown as Parameters<typeof readWorkflowState>[0]
    expect((await readWorkflowState(sdk, "session"))?.phase).toBe("blocked")
  })
  test("preserves a local field when the remote side did not change it", () => {
    const base = state()
    const local = state({ phase: "design" })
    const remote = state({ revision: 3 })
    const merged = mergeWorkflowState(base, local, remote)

    expect(merged.phase).toBe("design")
    expect(patchFrom(remote, merged)).toEqual({ phase: "design" })
  })

  test("does not move a workflow backwards after a conflict", () => {
    const base = state({ phase: "design" })
    const local = state({ phase: "grill-me" })
    const remote = state({ phase: "verification", revision: 3 })
    const merged = mergeWorkflowState(base, local, remote)

    expect(merged.phase).toBe("verification")
    expect(patchFrom(remote, merged)).toEqual({})
  })

  test("keeps the remote value for an actual route conflict", () => {
    const base = state()
    const local = state({ route: "l2" })
    const remote = state({ route: "l3", revision: 3 })
    const merged = mergeWorkflowState(base, local, remote)

    expect(merged.route).toBe("l3")
    expect(patchFrom(remote, merged)).toEqual({})
  })
})
