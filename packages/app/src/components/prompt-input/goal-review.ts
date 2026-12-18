type Criterion = { id: string; text: string; required: boolean }
type Verification = {
  acceptanceID: string
  outcome: string
  createdAt: number
  reason?: string
  verifierID?: string
  evidenceIDs?: string[]
}
type Evidence = { id: string; acceptanceIDs?: string[]; capturedAt: number; expiresAt?: number }

export type GoalRunDetail = {
  supportsCriterionReview?: boolean
  id: string
  status: string
  goal?: { acceptanceCriteria?: Criterion[] }
  graph?: { planHash?: string; nodes: { id: string; title: string; status: string }[] }
  currentTaskID?: string
}

export function goalReview(
  evidence: number | Evidence[],
  results: Verification[],
  criteria?: Criterion[],
  now = Date.now(),
) {
  const latest = new Map<string, Verification>()
  for (const result of results) {
    const prior = latest.get(result.acceptanceID)
    if (
      !prior ||
      result.createdAt > prior.createdAt ||
      (result.createdAt === prior.createdAt && result.outcome !== "pass")
    )
      latest.set(result.acceptanceID, result)
  }
  const required = criteria?.filter((item) => item.required) ?? Array.from(latest.keys(), (id) => ({ id, text: id }))
  const pending = required.flatMap((item) => {
    const result = latest.get(item.id)
    if (result?.outcome === "pass") {
      if (typeof evidence === "number") return []
      const valid =
        result.evidenceIDs?.length &&
        result.evidenceIDs.every((id) =>
          evidence.some(
            (entry) =>
              entry.id === id &&
              (entry.expiresAt === undefined || entry.expiresAt > now) &&
              (!entry.acceptanceIDs || entry.acceptanceIDs.includes(item.id)) &&
              entry.capturedAt <= result.createdAt,
          ),
        )
      if (
        valid &&
        !evidence.some((entry) => entry.acceptanceIDs?.includes(item.id) && entry.capturedAt > result.createdAt)
      )
        return []
    }
    return [
      {
        id: item.id,
        text: item.text,
        verifierID: result?.verifierID,
        reason: result?.outcome === "pass" ? undefined : result?.reason,
      },
    ]
  })
  return { evidence: typeof evidence === "number" ? evidence : evidence.length, pending, total: required.length }
}

const stepLabels = {
  pending: "prompt.goal.step.pending",
  ready: "prompt.goal.step.ready",
  running: "prompt.goal.step.running",
  waiting: "prompt.goal.step.waiting",
  retrying: "prompt.goal.step.retrying",
  verifying: "prompt.goal.step.verifying",
  completed: "prompt.goal.step.completed",
  failed: "prompt.goal.step.failed",
  blocked: "prompt.goal.step.blocked",
  needs_review: "prompt.goal.step.needs_review",
} as const

const activeStep = (status: string) => ["running", "retrying", "verifying"].includes(status)

export function goalStepLabel(status: string, runStatus: string | undefined, offline: boolean) {
  if (activeStep(status)) {
    if (offline) return "prompt.goal.step.unknown"
    if (runStatus === "paused") return "prompt.goal.status.paused"
    if (runStatus?.startsWith("waiting_")) return stepLabels.waiting
    if (runStatus === "needs_review") return stepLabels.needs_review
    if (runStatus === "failed") return stepLabels.blocked
  }
  return Object.hasOwn(stepLabels, status) ? stepLabels[status as keyof typeof stepLabels] : "prompt.goal.step.unknown"
}

export function goalSteps(run?: GoalRunDetail) {
  if (!run?.graph?.nodes?.length || run.graph.planHash === "initial" || run.status === "planning") return
  // Keep tool inputs and outputs out of the composer and its polling snapshot.
  const tasks = run.graph.nodes.map((task) => ({
    title: task.title,
    status: task.status === "succeeded" ? "completed" : task.status,
    current: task.id === run.currentTaskID,
  }))
  const active = tasks.filter((task) => activeStep(task.status))
  const current = active.find((task) => task.current) ?? active[0]
  return {
    tasks,
    completed: tasks.filter((task) => task.status === "completed").length,
    current: run.status === "running" ? current?.title : undefined,
  }
}
