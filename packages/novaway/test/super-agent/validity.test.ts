import { describe, expect, test } from "bun:test"
import path from "node:path"
import { currentVerificationEnvironment, verificationArtifactIDForPath, verificationOutcomeAt } from "../../src/super-agent"
import type { Evidence, Verification } from "../../src/super-agent"
import { tmpdir } from "../fixture/fixture"

const verification: Verification = {
  id: "v-1",
  runID: "run-1",
  acceptanceID: "checks",
  verifierID: "test",
  verifierVersion: "1",
  environmentID: currentVerificationEnvironment(),
  outcome: "pass",
  evidenceIDs: ["e-1"],
  reason: "passed",
  createdAt: 100,
}
const evidence: Evidence = {
  id: "e-1",
  runID: "run-1",
  taskID: "task-1",
  kind: "test",
  source: "test",
  capturedAt: 90,
  expiresAt: 200,
}

describe("Super-Agent verification validity", () => {
  test("a new report cannot refresh test evidence captured before a workspace edit", () => {
    const edit = { ...evidence, id: "edit", kind: "file" as const, source: "tool:edit", capturedAt: 95, acceptanceIDs: ["other"] }
    for (const source of ["tool:write", "tool:edit", "tool:apply_patch", "tool:multiedit"]) {
      expect(verificationOutcomeAt(verification, [evidence, { ...edit, source }], 150).outcome).toBe("stale")
    }
    expect(verificationOutcomeAt(verification, [evidence, { ...edit, capturedAt: 90 }], 150).outcome).toBe("stale")
    for (const change of [{ capturedAt: 89 }, { source: "tool:read" }, { runID: "other" }])
      expect(verificationOutcomeAt(verification, [evidence, { ...edit, ...change }], 150).outcome).toBe("pass")
  })

  test("rejects unrelated or replaced evidence without invalidating independent criteria", () => {
    for (const change of [{ runID: "other" }, { acceptanceIDs: ["other"] }]) {
      expect(verificationOutcomeAt(verification, [{ ...evidence, ...change }], 150).outcome).toBe("stale")
    }
    const newer = { ...evidence, id: "e-2", capturedAt: 110, acceptanceIDs: ["checks"] }
    expect(verificationOutcomeAt(verification, [evidence, newer], 150).outcome).toBe("stale")
    expect(verificationOutcomeAt(verification, [evidence, { ...newer, acceptanceIDs: ["other"] }], 150).outcome).toBe(
      "pass",
    )
    expect(verificationOutcomeAt(verification, [evidence, { ...newer, acceptanceIDs: undefined }], 150).outcome).toBe(
      "stale",
    )
    expect(verificationOutcomeAt({ ...verification, evidenceIDs: [] }, [], 150).outcome).toBe("unverified")
  })
  test("marks missing and expired evidence stale", () => {
    expect(verificationOutcomeAt(verification, [])).toMatchObject({ outcome: "stale" })
    expect(verificationOutcomeAt(verification, [evidence], 201)).toMatchObject({ outcome: "stale" })
    expect(verificationOutcomeAt(verification, [evidence], 150)).toMatchObject({ outcome: "pass" })
  })
  test("invalidates a pass from a different runtime or application version", () => {
    expect(
      verificationOutcomeAt({ ...verification, environmentID: "novaway/old;windows/x64" }, [evidence], 150),
    ).toEqual({
      outcome: "stale",
      reason: "verification environment changed or was not recorded",
    })
    expect(verificationOutcomeAt({ ...verification, environmentID: undefined }, [evidence], 150).outcome).toBe("stale")
  })
  test("binds published artifact identity to its bytes and fails closed when unavailable", async () => {
    await using tmp = await tmpdir()
    const artifactPath = path.join(tmp.path, "artifact.bin")
    await Bun.write(artifactPath, "candidate-one")
    const first = verificationArtifactIDForPath(artifactPath)
    await Bun.write(artifactPath, "candidate-two")
    const second = verificationArtifactIDForPath(artifactPath)

    expect(first).toStartWith("sha256/")
    expect(second).toStartWith("sha256/")
    expect(second).not.toBe(first)
    expect(verificationArtifactIDForPath(path.join(tmp.path, "missing.bin"))).toBeUndefined()
    expect(verificationOutcomeAt({ ...verification, environmentID: undefined }, [evidence], 150).outcome).toBe("stale")
  })
})
