import { createHash } from "node:crypto"

const states = new Set([
  "draft",
  "planning",
  "ready",
  "running",
  "waiting_approval",
  "waiting_input",
  "waiting_external",
  "paused",
  "needs_review",
  "verifying",
  "cancelling",
  "cancelled",
  "failed",
  "completed",
  "pending",
  "approved",
  "rejected",
  "blocked",
  "succeeded",
  "retrying",
])
const fields = new Map([
  ["from", states],
  ["to", states],
  ["status", states],
  ["outcome", new Set(["pass", "fail", "partial", "unverified", "needs_review"])],
  ["kind", new Set(["test", "file", "http", "screenshot", "log", "artifact", "human", "external"])],
  ["code", new Set(["planner_failed", "budget_exhausted", "timeout", "permission_denied"])],
])

// Operation keys can embed user-supplied task IDs. Keep generated event IDs stable
// and derive deterministic opaque keys for retries of custom events.
export function publicEvent(event: {
  runID: string
  sequence: number
  eventID: string
  payload: Record<string, unknown>
}) {
  const canonical = event.runID + ":event:" + event.sequence
  const eventID =
    event.eventID === canonical ? canonical : "evt_" + createHash("sha256").update(event.eventID).digest("hex")
  const payload = Object.fromEntries(
    Object.entries(event.payload).filter(([key, value]) => {
      if (typeof value === "number")
        return Number.isSafeInteger(value) && ["version", "graphVersion", "taskCount", "attempt"].includes(key)
      return typeof value === "string" && fields.get(key)?.has(value)
    }),
  )
  return { eventID, payload }
}
