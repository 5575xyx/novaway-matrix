import { expect, test } from "bun:test"
import { changeOrganization, readOrganization } from "../../src/team/organization-store"
import { orphanOrganizationAssignments } from "../../src/team/organization-state"

const scope = () => `test:${crypto.randomUUID()}`
const research = { id: "research", name: "Research", archived: false }
const eligible = new Set(["agent:one", "agent:two"])

test("persists by scope and applies a selection once, including explicit clears", () => {
  const key = scope()
  const other = scope()
  expect(readOrganization(key).revision).toBe(0)
  expect(changeOrganization(key, { type: "department", revision: 0, department: research })).toMatchObject({
    changed: 1,
  })
  const batch = {
    batchID: "batch",
    revision: 1,
    eligible,
    edits: [
      { id: "agent:one", patch: { department: "research" } },
      { id: "agent:two", patch: { department: null } },
    ],
  }
  expect(changeOrganization(key, { type: "apply", batch })).toMatchObject({ changed: 2 })
  expect(changeOrganization(key, { type: "apply", batch })).toMatchObject({ changed: 0 })
  expect(changeOrganization(key, { type: "apply", batch: { ...batch, edits: batch.edits.slice(1) } })).toEqual({
    conflict: "batch-id",
  })
  expect(readOrganization(key).assignments).toEqual([
    ["agent:one", { value: { department: "research" }, revision: 2, fieldRevisions: { department: 2, position: 0 } }],
    ["agent:two", { value: { department: null }, revision: 2, fieldRevisions: { department: 2, position: 0 } }],
  ])
  expect(readOrganization(other).assignments).toEqual([])
  expect(
    changeOrganization(key, { type: "department", revision: 2, department: { ...research, archived: true } }),
  ).toEqual({ conflict: "department-in-use", ids: ["agent:one"] })
  expect(changeOrganization(key, { type: "undo", batchID: "batch" })).toMatchObject({ changed: 2 })
  expect(changeOrganization(key, { type: "undo", batchID: "batch" })).toMatchObject({ changed: 0 })
  expect(readOrganization(key).assignments).toEqual([])
})

test("rejects stale and partially invalid batches and cannot overwrite a later assignment when undoing", () => {
  const key = scope()
  const batch = {
    batchID: "first",
    revision: 0,
    eligible,
    edits: [{ id: "agent:one", patch: { position: "Reviewer" } }],
  }
  expect(
    changeOrganization(key, {
      type: "apply",
      batch: { ...batch, edits: [...batch.edits, { id: "agent:missing", patch: { position: "Missing" } }] },
    }),
  ).toMatchObject({ conflict: "invalid" })
  expect(readOrganization(key).revision).toBe(0)
  expect(changeOrganization(key, { type: "apply", batch })).toMatchObject({ changed: 1 })
  expect(changeOrganization(key, { type: "apply", batch: { ...batch, batchID: "second" } })).toEqual({
    conflict: "stale",
  })
  expect(
    changeOrganization(key, {
      type: "apply",
      batch: { ...batch, batchID: "second", revision: 1, edits: [{ id: "agent:one", patch: { position: "Auditor" } }] },
    }),
  ).toMatchObject({ changed: 1 })
  expect(changeOrganization(key, { type: "undo", batchID: "first" })).toEqual({
    conflict: "undo-conflict",
    ids: ["agent:one"],
  })
  expect(readOrganization(key).assignments[0][1].value.position).toBe("Auditor")
})

test("department templates are created only with a successful selected batch", () => {
  const key = scope()
  const batch = {
    batchID: "suggestion",
    revision: 0,
    eligible,
    suggestedDepartments: [research],
    edits: [{ id: "agent:one", patch: { department: "research" } }],
  }
  expect(changeOrganization(key, { type: "apply", batch: { ...batch, eligible: new Set() } })).toMatchObject({
    conflict: "invalid",
  })
  expect(readOrganization(key).departments).toEqual([])
  expect(changeOrganization(key, { type: "apply", batch })).toMatchObject({ changed: 1 })
  expect(readOrganization(key).departments).toEqual([research])
  expect(changeOrganization(key, { type: "apply", batch })).toMatchObject({ changed: 0 })
})

test("undo only restores fields touched by the batch and retains later changes to other fields", () => {
  const key = scope()
  expect(changeOrganization(key, { type: "department", revision: 0, department: research })).toMatchObject({
    changed: 1,
  })
  expect(
    changeOrganization(key, {
      type: "apply",
      batch: {
        batchID: "dept",
        eligible,
        revision: 1,
        edits: [{ id: "agent:one", patch: { department: "research" } }],
      },
    }),
  ).toMatchObject({ changed: 1 })
  expect(
    changeOrganization(key, {
      type: "apply",
      batch: {
        batchID: "position",
        eligible,
        revision: 2,
        edits: [{ id: "agent:one", patch: { position: "Analyst" } }],
      },
    }),
  ).toMatchObject({ changed: 1 })
  expect(changeOrganization(key, { type: "undo", batchID: "dept" })).toMatchObject({ changed: 1 })
  expect(readOrganization(key).assignments[0][1].value).toEqual({ position: "Analyst" })
  expect(changeOrganization(key, { type: "undo", batchID: "position" })).toMatchObject({ changed: 1 })
  expect(readOrganization(key).assignments).toEqual([])
})

test("persists nested departments and rejects missing parents, cycles and archiving active parents", () => {
  const key = scope()
  const child = { id: "field", name: "Field Research", archived: false, parentId: research.id }
  const grandchild = { id: "east", name: "East", archived: false, parentId: child.id }
  const save = (revision: number, department: typeof research & { parentId?: string }) =>
    changeOrganization(key, { type: "department", revision, department })
  expect(save(0, child)).toMatchObject({ conflict: "invalid" })
  expect(save(0, research)).toMatchObject({ changed: 1 })
  expect(save(1, child)).toMatchObject({ changed: 1 })
  expect(save(2, grandchild)).toMatchObject({ changed: 1 })
  expect(save(3, { ...research, parentId: grandchild.id })).toMatchObject({ conflict: "invalid" })
  expect(save(3, { ...child, parentId: child.id })).toMatchObject({ conflict: "invalid" })
  expect(save(3, { ...child, archived: true })).toMatchObject({ conflict: "department-in-use" })
  expect(readOrganization(key).departments).toEqual([research, child, grandchild])
  expect(save(3, { ...grandchild, archived: true })).toMatchObject({ changed: 1 })
  expect(save(4, { ...child, parentId: grandchild.id })).toMatchObject({ conflict: "invalid" })
  expect(save(4, { ...child, parentId: "" })).toMatchObject({ changed: 1 })
  expect(readOrganization(key).departments.find((item) => item.id === child.id)).not.toHaveProperty("parentId")
})

test("reports assignments for missing runtime identities without deleting or relinking them", () => {
  const key = scope()
  changeOrganization(key, { type: "department", revision: 0, department: research })
  changeOrganization(key, {
    type: "apply",
    batch: {
      batchID: "historical",
      revision: 1,
      eligible: new Set(["agent:gone", "agent:active"]),
      edits: [
        { id: "agent:gone", patch: { department: "research", position: "Researcher" } },
        { id: "agent:active", patch: { position: "Analyst" } },
      ],
    },
  })
  const before = readOrganization(key)
  expect(orphanOrganizationAssignments(before, new Set(["agent:active"]))).toEqual([
    { id: "agent:gone", assignment: { department: "research", position: "Researcher" } },
  ])
  expect(readOrganization(key)).toEqual(before)
  expect(orphanOrganizationAssignments(before, new Set(["agent:gone", "agent:active"]))).toEqual([])
})
