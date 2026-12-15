import type { Evidence, Verification, VerificationOutcome } from "./types"

export function verificationOutcomeAt(
  verification: Verification,
  evidence: readonly Evidence[],
  at = Date.now(),
): { outcome: VerificationOutcome; reason: string } {
  if (verification.outcome !== "pass") return { outcome: verification.outcome, reason: verification.reason }
  if (!verification.evidenceIDs.length) return { outcome: "unverified", reason: "verification has no evidence" }
  const byID = new Map(evidence.map((item) => [item.id, item]))
  for (const evidenceID of verification.evidenceIDs) {
    const item = byID.get(evidenceID)
    if (!item) return { outcome: "stale", reason: `evidence missing: ${evidenceID}` }
    if (item.runID !== verification.runID || (verification.taskID && item.taskID !== verification.taskID))
      return { outcome: "stale", reason: "evidence belongs to another run or task" }
    if (item.acceptanceIDs && !item.acceptanceIDs.includes(verification.acceptanceID))
      return { outcome: "stale", reason: "evidence belongs to another criterion" }
    if (item.expiresAt !== undefined && item.expiresAt <= at)
      return { outcome: "stale", reason: `evidence expired: ${evidenceID}` }
    if (item.capturedAt > verification.createdAt)
      return { outcome: "stale", reason: `evidence is newer than verification: ${evidenceID}` }
  }
  if (evidence.some((item) => item.runID === verification.runID &&
    item.acceptanceIDs?.includes(verification.acceptanceID) && item.capturedAt > verification.createdAt))
    return { outcome: "stale", reason: "newer evidence for this criterion requires re-verification" }
  return { outcome: "pass", reason: verification.reason }
}
