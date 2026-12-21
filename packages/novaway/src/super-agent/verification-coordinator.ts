import { Effect } from "effect"
import type { Interface as SuperAgentStoreInterface, StoredSuperAgentRun } from "./store"
import { VerifierRegistry } from "./verification"
import { currentVerificationEnvironment, verificationOutcomeAt } from "./validity"
import { canCompleteRun } from "./state"
import type { Verification } from "./types"

/**
 * An explicit artifact verifier may be the first durable record of a side
 * effect after a crash.  In that case the operation is deliberately left in
 * `unknown`/`needs_review` and the task graph can still be pending.  Once the
 * human supplies criterion-scoped passing evidence for that exact task, the
 * evidence is the recovery decision: promote the task to succeeded rather
 * than allowing a passed verification to coexist with an unfinished graph.
 *
 * This is intentionally narrow.  Evidence must be linked to the task and to
 * a passing verification; unscoped evidence never changes task state.
 */
function taskIDsSettledByEvidence(
  evidence: readonly { id: string; taskID?: string; acceptanceIDs?: readonly string[] }[],
  verifications: readonly { outcome: string; acceptanceID: string; evidenceIDs?: readonly string[] }[],
) {
  const taskIDs = new Set<string>()
  for (const item of evidence) {
    if (!item.taskID || !item.acceptanceIDs?.length) continue
    const verified = verifications.some(
      (check) =>
        check.outcome === "pass" &&
        check.evidenceIDs?.includes(item.id) &&
        item.acceptanceIDs?.includes(check.acceptanceID),
    )
    if (verified) taskIDs.add(item.taskID)
  }
  return taskIDs
}

export type VerificationRunResult = {
  run: StoredSuperAgentRun
  verifications: readonly Verification[]
  completed: boolean
}

/** Runs registered verifiers against persisted Evidence and closes the Run only when every required criterion passes. */
export class SuperAgentVerificationCoordinator {
  constructor(
    private readonly store: SuperAgentStoreInterface,
    private readonly verifiers: VerifierRegistry,
  ) {}

  verifyAndFinish(input: { runID: string; verifierID: string; summary: string; acceptanceID?: string }) {
    const store = this.store
    const verifiers = this.verifiers
    return Effect.gen(function* () {
      const run = yield* store.get(input.runID)
      if (!run) return yield* Effect.fail(new Error(`run not found: ${input.runID}`))
      const required = run.goal.acceptanceCriteria.filter((item) => item.required)
      if (input.acceptanceID !== undefined && required.filter((item) => item.id === input.acceptanceID).length !== 1)
        return yield* Effect.fail(new Error("Unknown or ambiguous required criterion"))
      if (run.status === "completed") {
        return {
          run,
          verifications: yield* store.verifications(run.id),
          completed: true,
        }
      }
      const verifier = verifiers.resolve(input.verifierID)
      if (!verifier) return yield* Effect.fail(new Error(`verifier not found: ${input.verifierID}`))
      if (input.acceptanceID !== undefined && run.status !== "needs_review")
        return yield* Effect.fail(new Error("Targeted verification requires a run awaiting review"))
      const verifying =
        run.status === "verifying"
          ? { run }
          : yield* store.transitionWithEvent(run.id, "verifying", {
              type: "verification_started",
              at: Date.now(),
              payload: { verifierID: input.verifierID, acceptanceID: input.acceptanceID },
            }, { status: run.status, version: run.graph.version })
      if (!verifying) return yield* Effect.fail(new Error("Run changed before verification started"))
      const evidence = yield* store.evidences(run.id)
      const existing = yield* store.verifications(run.id)
      const verifications: Verification[] = []
      const pending = new Set<Verification>()
      for (const criterion of required) {
        const previous = existing
          .filter((item) => item.acceptanceID === criterion.id)
          .sort((a, b) => b.createdAt - a.createdAt || Number(a.outcome === "pass") - Number(b.outcome === "pass"))[0]
        const selected = input.acceptanceID === criterion.id
        const untouched = input.acceptanceID !== undefined && !selected
        if (untouched) {
          if (!previous) continue
          const version = verifiers.resolve(previous.verifierID)?.version
          const validity =
            version === previous.verifierVersion
              ? verificationOutcomeAt(previous, evidence)
              : { outcome: "stale" as const, reason: "Verifier version changed" }
          verifications.push({ ...previous, ...validity })
          continue
        }
        if (previous) {
          const validity = verificationOutcomeAt(previous, evidence)
          const newerEvidence = evidence.some(
            (item) =>
              item.capturedAt > previous.createdAt &&
              (item.acceptanceIDs === undefined || item.acceptanceIDs.includes(criterion.id)),
          )
          // Failed/unverified/stale results must be re-evaluated after repair.
          // Even a previous pass is not reusable once newer criterion-scoped
          // evidence exists.
          if (
            !selected &&
            previous.verifierID === verifier.id &&
            previous.verifierVersion === verifier.version &&
            validity.outcome === "pass" &&
            !newerEvidence
          ) {
            verifications.push(previous)
            continue
          }
        }
        const scoped = selected ? evidence.filter((item) => item.acceptanceIDs?.includes(criterion.id)) : evidence
        const result = yield* Effect.tryPromise(() =>
          verifier.verify({ runID: run.id, criterion, evidence: scoped }),
        ).pipe(
          Effect.orElseSucceed(() => ({
            outcome: "unverified" as const,
            evidenceIDs: [],
            measured: undefined,
            reason: "Verifier unavailable. Retry after the connection is restored.",
          })),
        )
        const verification: Verification = {
          id: previous
            ? `${run.id}:verification:${criterion.id}:${verifier.id}:retry:${Date.now()}:${verifications.length}`
            : `${run.id}:verification:${criterion.id}:${verifier.id}`,
          runID: run.id,
          acceptanceID: criterion.id,
          verifierID: verifier.id,
          verifierVersion: verifier.version,
          environmentID: currentVerificationEnvironment(),
          outcome: result.outcome,
          evidenceIDs: result.evidenceIDs,
          reason: result.reason,
          ...(result.measured ? { measured: result.measured } : {}),
          createdAt: Math.max(Date.now(), (previous?.createdAt ?? 0) + 1),
        }
        // A targeted verifier may cite only its own input. Check freshness
        // against all writes, including those made while the verifier ran.
        const validity = verificationOutcomeAt(verification, scoped)
        if (validity.outcome !== verification.outcome) {
          verification.outcome = validity.outcome
          verification.reason = validity.reason
        }
        pending.add(verification)
        verifications.push(verification)
      }
      // Recheck the entire batch together. A late edit can invalidate an
      // earlier criterion while a slower verifier is still running.
      const current = yield* store.get(run.id)
      if (current?.status !== "verifying" || current.graph.version !== verifying.run.graph.version)
        return yield* Effect.fail(new Error("Run changed during verification"))
      const latest = yield* store.evidences(run.id)
      for (const verification of verifications) {
        const validity = verificationOutcomeAt(verification, latest)
        if (validity.outcome !== verification.outcome) Object.assign(verification, validity)
        if (!pending.has(verification)) continue
        yield* store.verification(verification)
        yield* store.appendEvent({
          runID: run.id,
          type: "verification_recorded",
          at: verification.createdAt,
          payload: {
            verificationID: verification.id,
            acceptanceID: verification.acceptanceID,
            outcome: verification.outcome,
            environmentID: verification.environmentID,
          },
        })
      }
      const passed =
        required.length > 0 &&
        verifications.length === required.length &&
        verifications.every((item) => item.outcome === "pass")
      let verificationRun = verifying.run
      if (passed) {
        const settledTaskIDs = taskIDsSettledByEvidence(evidence, verifications)
        const now = Date.now()
        const promoted = verificationRun.graph.nodes.map((task) =>
          settledTaskIDs.has(task.id) && !["succeeded", "completed"].includes(task.status)
            ? {
                ...task,
                status: "succeeded" as const,
                updatedAt: now,
                output: task.output ?? { verifiedEvidence: true },
              }
            : task,
        )
        if (promoted.some((task, index) => task !== verificationRun.graph.nodes[index])) {
          const updated = yield* store.updateGraph(
            verificationRun.id,
            { ...verificationRun.graph, nodes: promoted },
            verificationRun.graph.version,
            undefined,
            "verifying",
          )
          if (!updated) return yield* Effect.fail(new Error("Run changed during verification"))
          verificationRun = updated
          yield* store.appendEvent({
            runID: verificationRun.id,
            type: "tasks_settled_by_verification",
            at: now,
            payload: { taskIDs: [...settledTaskIDs] },
          })
        }
      }
      const completionGuard = canCompleteRun({ ...verificationRun, status: "verifying" }, verifications)
      const completed = passed && completionGuard.ok
      const finalStatus = completed ? "completed" : "needs_review"
      const final = yield* store.transitionWithEvent(run.id, finalStatus, {
        type: completed ? "run_completed" : "completion_rejected",
        at: Date.now(),
        payload: completed
          ? { summary: input.summary }
          : { reason: completionGuard.reason ?? "required verification did not pass" },
      }, { status: "verifying", version: verificationRun.graph.version })
      if (!final) return yield* Effect.fail(new Error("Run changed before verification finished"))
      return { run: final.run, verifications, completed }
    })
  }
}
