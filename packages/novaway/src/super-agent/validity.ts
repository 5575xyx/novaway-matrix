import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { Evidence, Verification, VerificationOutcome } from "./types"
import { InstallationChannel, InstallationVersion } from "@novaway/core/installation/version"

export function verificationArtifactIDForPath(artifactPath: string): string | undefined {
  try {
    return "sha256/" + createHash("sha256").update(readFileSync(artifactPath)).digest("hex")
  } catch {
    return undefined
  }
}

function verificationArtifactID(): string | undefined {
  if (InstallationChannel === "local") return "local-worktree"

  const artifactPath = (() => {
    if (process.versions.electron) {
      const resourcesPath: unknown = Reflect.get(process, "resourcesPath")
      const appArchive = typeof resourcesPath === "string" ? join(resourcesPath, "app.asar") : undefined
      if (appArchive && existsSync(appArchive)) return appArchive
      const sidecarBundle = fileURLToPath(import.meta.url)
      return existsSync(sidecarBundle) ? sidecarBundle : undefined
    }

    // A published Bun single-file build is the application artifact. Node-hosted
    // services do not have a stable application-level executable to hash here.
    if (process.versions.bun) return process.execPath
    return undefined
  })()
  if (!artifactPath) return undefined

  return verificationArtifactIDForPath(artifactPath)
}

const verificationArtifact = verificationArtifactID()

export const currentVerificationEnvironment = () => {
  if (!verificationArtifact) return undefined
  return [
    "novaway/" + InstallationVersion,
    "artifact/" + verificationArtifact,
    process.platform + "/" + process.arch,
    "electron/" + (process.versions.electron ?? "none"),
    "node/" + (process.versions.node ?? "unknown"),
    "bun/" + (process.versions.bun ?? "none"),
  ].join(";")
}

export function isWorkspaceEdit(tool: string) {
  return /^(?:write|edit|multiedit|apply_patch)$/.test(tool)
}

export function verificationOutcomeAt(
  verification: Verification,
  evidence: readonly Evidence[],
  at = Date.now(),
): { outcome: VerificationOutcome; reason: string } {
  if (verification.outcome !== "pass") return { outcome: verification.outcome, reason: verification.reason }
  if (!verification.evidenceIDs.length) return { outcome: "unverified", reason: "verification has no evidence" }
  const environmentID = currentVerificationEnvironment()
  if (!environmentID || verification.environmentID !== environmentID)
    return { outcome: "stale", reason: "verification environment changed or was not recorded" }
  const byID = new Map(evidence.map((item) => [item.id, item]))
  // A newer report timestamp cannot refresh an old test. Native writes can
  // affect several criteria, regardless of the IDs assigned by the planner.
  const lastWrite = evidence.reduce((latest, item) =>
    item.runID === verification.runID && item.source.startsWith("tool:") && isWorkspaceEdit(item.source.slice(5))
      ? Math.max(latest, item.capturedAt)
      : latest, -Infinity)
  for (const evidenceID of verification.evidenceIDs) {
    const item = byID.get(evidenceID)
    if (!item) return { outcome: "stale", reason: `evidence missing: ${evidenceID}` }
    if (item.kind === "test" && item.capturedAt <= lastWrite)
      return { outcome: "stale", reason: "rerun tests after the latest workspace edit" }
    if (item.runID !== verification.runID || (verification.taskID && item.taskID !== verification.taskID))
      return { outcome: "stale", reason: "evidence belongs to another run or task" }
    if (item.acceptanceIDs && !item.acceptanceIDs.includes(verification.acceptanceID))
      return { outcome: "stale", reason: "evidence belongs to another criterion" }
    if (item.expiresAt !== undefined && item.expiresAt <= at)
      return { outcome: "stale", reason: `evidence expired: ${evidenceID}` }
    if (item.capturedAt > verification.createdAt)
      return { outcome: "stale", reason: `evidence is newer than verification: ${evidenceID}` }
  }
  if (
    evidence.some(
      (item) =>
        item.runID === verification.runID &&
        (item.acceptanceIDs === undefined || item.acceptanceIDs.includes(verification.acceptanceID)) &&
        item.capturedAt > verification.createdAt,
    )
  )
    return { outcome: "stale", reason: "newer evidence for this criterion requires re-verification" }
  return { outcome: "pass", reason: verification.reason }
}
