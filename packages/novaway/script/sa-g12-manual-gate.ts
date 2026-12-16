import { readFile, readdir, realpath, stat } from "node:fs/promises"
import { createReadStream } from "node:fs"
import { createHash } from "node:crypto"
import path from "node:path"

const root = path.resolve(import.meta.dir, "..")
const recordPath = path.resolve(root, process.env.SA_G12_RECORD ?? ".artifacts/sa-g12-manual-release.json")
const requiredScenarios = [
  "goal_and_acceptance_criteria",
  "dangerous_operation_approval",
  "timeline_and_task_graph_order",
  "pause_refresh_resume",
  "offline_online_recovery",
  "backend_restart_recovery",
  "parallel_agent_partial_failure",
  "plugin_disable_blocks_calls",
  "verification_repair_evidence_completion",
  "secret_token_redaction",
  "timer_listener_child_process_cleanup",
  "provider_judge_and_agent_verifier",
] as const

type Scenario = { observed?: boolean; notes?: string; evidence?: string[] }
type RecordShape = {
  buildRun?: string
  assetSha256?: Record<string, string>
  evidenceSha256?: Record<string, string>
  version?: string
  releaseCandidate?: { binary?: string; sha256?: string; commit?: string }
  environment?: {
    platform?: string
    model?: string
    protocol?: string
    databaseVersion?: string
    operator?: string
    browser?: string
    backendPort?: number
    uiPort?: number
    database?: string
    workspace?: string
  }
  scenarios?: Partial<Record<(typeof requiredScenarios)[number], Scenario>>
  operator?: { name?: string; signature?: string; signedAt?: string; conclusion?: string }
  reviewer?: { name?: string; signature?: string; signedAt?: string; conclusion?: string }
}

const fail = (messages: string[]): never => {
  console.error("SA-G12_MANUAL_ACCEPTANCE=FAIL")
  for (const message of messages) console.error(`- ${message}`)
  process.exit(1)
}
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "")
async function digest(file: string) {
  const info = await stat(file)
  if (!info.isFile() || !info.size) return
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest("hex")
}

let record: RecordShape | undefined
try {
  record = JSON.parse(await readFile(recordPath, "utf8")) as RecordShape
} catch {
  fail([`manual record not found or invalid JSON: ${path.relative(root, recordPath)}`])
}
if (!record) fail([`manual record not found or invalid JSON: ${path.relative(root, recordPath)}`])
const parsedRecord = record!

const errors: string[] = []
const candidateBinary = text(parsedRecord.releaseCandidate?.binary)
const candidateHash = text(parsedRecord.releaseCandidate?.sha256)
const candidateCommit = text(parsedRecord.releaseCandidate?.commit)
if (!text(parsedRecord.version)) errors.push("release candidate version is required")
if (!candidateBinary) errors.push("release candidate binary is required")
if (!/^[a-f0-9]{64}$/i.test(candidateHash)) errors.push("release candidate SHA-256 must be 64 hexadecimal characters")
if (!/^[a-f0-9]{40,64}$/i.test(candidateCommit))
  errors.push("release candidate Git commit must be a full 40–64 character SHA")
if (/^[a-f0-9]{40,64}$/i.test(candidateCommit)) {
  const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root, stdout: "pipe", stderr: "pipe" })
  if (head.exitCode !== 0 || head.stdout.toString().trim().toLowerCase() !== candidateCommit.toLowerCase())
    errors.push("release candidate commit does not match the checked-out source")
  const status = Bun.spawnSync(["git", "status", "--porcelain", "--untracked-files=all"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (status.exitCode !== 0 || status.stdout.toString().trim())
    errors.push("SA-G12 must run from a clean source tree matching the release candidate")
}
if (!text(parsedRecord.environment?.operator)) errors.push("environment.operator is required")
if (!text(parsedRecord.environment?.browser)) errors.push("environment.browser is required")
if (!text(parsedRecord.environment?.database)) errors.push("environment.database is required")
if (
  !Number.isSafeInteger(parsedRecord.environment?.backendPort) ||
  (parsedRecord.environment?.backendPort ?? 0) < 1 ||
  (parsedRecord.environment?.backendPort ?? 0) > 65535
)
  errors.push("environment.backendPort must be a valid port")
if (
  !Number.isSafeInteger(parsedRecord.environment?.uiPort) ||
  (parsedRecord.environment?.uiPort ?? 0) < 1 ||
  (parsedRecord.environment?.uiPort ?? 0) > 65535
)
  errors.push("environment.uiPort must be a valid port")
if (!text(parsedRecord.environment?.workspace)) errors.push("environment.workspace is required")
const physicalRoot = await realpath(root)
const inside = (base: string, file: string) => {
  const relative = path.relative(base, file)
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative)
}
const artifacts = [".artifacts", "test-results"].map((dir) => path.join(physicalRoot, dir))
const binaryPath = await realpath(path.resolve(root, candidateBinary)).catch(() => undefined)
const recordFile = await realpath(recordPath)
for (const scenario of requiredScenarios) {
  const item = parsedRecord.scenarios?.[scenario]
  if (item?.observed !== true) errors.push(`${scenario}: observed=true is required`)
  if (!text(item?.notes)) errors.push(`${scenario}: real observation notes are required`)
  if (!Array.isArray(item?.evidence) || item.evidence.length === 0)
    errors.push(`${scenario}: screenshot, recording, or log evidence is required`)
  for (const entry of Array.isArray(item?.evidence) ? item.evidence : []) {
    const evidence = text(entry)
    if (!evidence) {
      errors.push(`${scenario}: evidence path cannot be empty`)
      continue
    }
    const evidencePath = path.resolve(root, evidence)
    const physical = await realpath(evidencePath).catch(() => undefined)
    if (!physical || !artifacts.some((dir) => inside(dir, physical)) || physical === binaryPath || physical === recordFile) {
      errors.push(`${scenario}: evidence must be stored inside the repository artifact tree`)
      continue
    }
    const expected = text(parsedRecord.evidenceSha256?.[evidence]).toLowerCase()
    if (!/^[a-f0-9]{64}$/.test(expected) || expected !== (await digest(physical).catch(() => undefined)))
      errors.push(`${scenario}: missing or mismatched evidence SHA-256 (${evidence})`)
  }
}
for (const [role, value] of [
  ["operator", parsedRecord.operator],
  ["reviewer", parsedRecord.reviewer],
] as const) {
  if (!text(value?.name)) errors.push(`${role}.name is required`)
  if (!text(value?.signature)) errors.push(`${role}.signature is required`)
  if (!text(value?.signedAt) || !Number.isFinite(Date.parse(text(value?.signedAt))))
    errors.push(`${role}.signedAt must be a valid date`)
  if (value?.conclusion !== "pass") errors.push(`${role}.conclusion must be pass`)
}
if (text(parsedRecord.operator?.name).toLocaleLowerCase() === text(parsedRecord.reviewer?.name).toLocaleLowerCase())
  errors.push("operator and reviewer must be different people")
if (text(parsedRecord.environment?.operator).toLowerCase() !== text(parsedRecord.operator?.name).toLowerCase())
  errors.push("environment.operator must match the signing operator")
if (Date.parse(text(parsedRecord.operator?.signedAt)) > Date.parse(text(parsedRecord.reviewer?.signedAt)))
  errors.push("reviewer cannot sign before the operator")
if (!binaryPath || (await digest(binaryPath).catch(() => undefined)) !== candidateHash.toLowerCase())
  errors.push("release candidate binary is missing, empty, unreadable or has a mismatched SHA-256")
if (process.env.SA_G12_BUILD !== undefined || process.env.SA_G12_VERSION !== undefined) {
  if (!process.env.SA_G12_BUILD || parsedRecord.buildRun !== process.env.SA_G12_BUILD)
    errors.push("review does not match the candidate build run")
  if (!process.env.SA_G12_VERSION || parsedRecord.version !== process.env.SA_G12_VERSION)
    errors.push("review does not match the release version")
  for (const field of ["platform", "model", "protocol", "databaseVersion"] as const)
    if (!text(parsedRecord.environment?.[field])) errors.push(`environment.${field} is required`)
  const dist = path.resolve(root, "../desktop/dist")
  const names = new Set<string>()
  let reviewed = false
  for (const dir of await readdir(dist, { withFileTypes: true })) {
    if (!dir.isDirectory() || !dir.name.startsWith("desktop-")) continue
    const folder = path.join(dist, dir.name)
    for (const file of await readdir(folder, { withFileTypes: true })) {
      if (!file.name.startsWith("novaway-desktop-")) continue
      if (!file.isFile() || names.has(file.name)) {
        errors.push("invalid or duplicate desktop asset")
        continue
      }
      names.add(file.name)
      const location = path.join(folder, file.name)
      const hash = await digest(location)
      if (!hash || hash !== text(parsedRecord.assetSha256?.[file.name]).toLowerCase())
        errors.push(`unreviewed or changed desktop asset: ${file.name}`)
      if (binaryPath === (await realpath(location)) && /\.(exe|zip|dmg|deb|rpm|AppImage)$/.test(file.name))
        reviewed = true
    }
  }
  if (!reviewed || names.size !== Object.keys(parsedRecord.assetSha256 ?? {}).length)
    errors.push("reviewed binary or asset set does not match staged desktop files")
}
if (errors.length > 0) fail(errors)
console.log("SA-G12_MANUAL_ACCEPTANCE=PASS")
console.log(`SA_G12_RECORD=${path.relative(root, recordPath).replaceAll("\\", "/")}`)
