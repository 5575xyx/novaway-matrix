type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => value !== null && typeof value === "object" && !Array.isArray(value)
const row = (value: unknown): Row => (isRow(value) ? value : {})
const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
const choice = (value: unknown, choices: string[]) =>
  typeof value === "string" && choices.includes(value) ? value : "unknown"
const status = (value: unknown) =>
  choice(value, [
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
  ])
const metrics = (value: unknown) =>
  Object.fromEntries(
    ["tokens", "usd", "wallTimeMs", "steps", "toolCalls", "childAgents", "parallelism"].map((key) => [
      key,
      count(row(value)[key]),
    ]),
  )
const digest = async (value: unknown) => {
  if (typeof value !== "string" || !value) return "unknown"
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 24)
}

// Only emit enumerated values, numbers and opaque references. Never serialize raw API objects.
export async function goalDiagnostics(
  id: string,
  platform: { platform: string; version?: string },
  read: (suffix: string) => Promise<unknown>,
) {
  const first = row(await read(""))
  if (first.id !== id) throw new Error("Run mismatch")
  const events: Row[] = []
  let complete = false
  for (let page = 0; page < 20; page++) {
    const batch = await read("/events?after=" + events.length + "&limit=1000")
    if (!Array.isArray(batch)) throw new Error("Invalid events")
    if (batch.some((event, index) => row(event).sequence !== events.length + index + 1 || row(event).runID !== id))
      break
    events.push(...batch.map(row))
    if (batch.length < 1000) {
      complete = true
      break
    }
  }
  const [evidence, checks] = await Promise.all([read("/evidence"), read("/verifications")])
  const run = row(await read(""))
  if (run.id !== id || !Array.isArray(evidence) || !Array.isArray(checks)) throw new Error("Invalid snapshot")
  if ([...evidence, ...checks].some((item) => row(item).runID !== undefined && row(item).runID !== id))
    throw new Error("Mixed runs")
  const created = count(run.createdAt)
  const updated = count(run.updatedAt)
  const indices = new Map<string, number>()
  evidence.map(row).forEach((item, index) => {
    if (typeof item.id === "string") indices.set(item.id, indices.has(item.id) ? -1 : index)
  })
  const criteria = new Map<string, number>()
  checks.map(row).forEach((item) => {
    if (typeof item.acceptanceID === "string" && !criteria.has(item.acceptanceID))
      criteria.set(item.acceptanceID, criteria.size)
  })
  return {
    schema: "novaway.goal.diagnostics.v1",
    runHash: await digest(id),
    client: choice(platform.platform, ["web", "desktop"]),
    version: platform.version?.match(/^\d+\.\d+\.\d+/)?.[0] ?? "unknown",
    modelHash: await digest(run.modelID),
    protocolHash: await digest(run.protocol),
    status: status(run.status),
    error: run.failure
      ? choice(row(run.failure).code, ["timeout", "budget_exhausted", "cancelled", "permission_denied"])
      : undefined,
    elapsedMs: created !== undefined && updated !== undefined && updated >= created ? updated - created : undefined,
    budget: metrics(run.budget),
    usage: metrics(run.usage),
    historyComplete: complete && updated !== undefined && updated === first.updatedAt && first.status === run.status,
    transitions: events
      .filter((event) => event.type === "run_status_changed")
      .map((event) => ({
        sequence: count(event.sequence),
        at: count(event.at),
        from: status(row(event.payload).from),
        to: status(row(event.payload).to),
      })),
    evidence: evidence.map(row).map((item) => ({
      kind: choice(item.kind, ["test", "file", "http", "screenshot", "log", "artifact", "human", "external"]),
      capturedAt: count(item.capturedAt),
      expiresAt: count(item.expiresAt),
    })),
    checks: checks.map(row).map((item) => ({
      criterion: typeof item.acceptanceID === "string" ? criteria.get(item.acceptanceID) : -1,
      at: count(item.createdAt),
      outcome: choice(item.outcome, ["pass", "fail", "unverified", "partial", "needs_review"]),
      evidence: Array.isArray(item.evidenceIDs)
        ? item.evidenceIDs.map((ref) => (typeof ref === "string" ? (indices.get(ref) ?? -1) : -1))
        : [],
    })),
  }
}
