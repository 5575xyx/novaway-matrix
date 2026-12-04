export type OrganizationAssignment = { department?: string | null; position?: string | null }
export type OrganizationDepartment = { id: string; name: string; archived: boolean; parentId?: string }
const assignmentFields = ["department", "position"] as const
type AssignmentField = (typeof assignmentFields)[number]
type AssignmentRow = {
  value: OrganizationAssignment
  revision: number
  fieldRevisions?: Record<AssignmentField, number>
}
type Change = {
  id: string
  before: OrganizationAssignment | null
  after: OrganizationAssignment
  fields?: readonly AssignmentField[]
}
const fieldRevision = (row: AssignmentRow | undefined, field: AssignmentField) =>
  row?.fieldRevisions?.[field] ?? row?.revision ?? 0
const changedFields = (change: Change) =>
  change.fields ?? assignmentFields.filter((field) => change.before?.[field] !== change.after[field])
type BatchAudit = { appliedAt: number; ruleVersion?: string }
type Batch = {
  id: string
  revision: number
  fingerprint: string
  changes: Change[]
  undone: boolean
  audit?: BatchAudit
}

export type OrganizationState = {
  revision: number
  departments: OrganizationDepartment[]
  assignments: [string, AssignmentRow][]
  batches: Batch[]
}

export type OrganizationEdit = { id: string; patch: Partial<OrganizationAssignment> }
export const emptyOrganization = (): OrganizationState => ({
  revision: 0,
  departments: [],
  assignments: [],
  batches: [],
})

export function orphanOrganizationAssignments(state: OrganizationState, activeIDs: ReadonlySet<string>) {
  return state.assignments
    .filter(([id]) => !activeIDs.has(id))
    .map(([id, row]) => ({ id, assignment: row.value }))
    .toSorted((left, right) => left.id.localeCompare(right.id))
}

export type OrganizationConflict =
  | "stale"
  | "invalid"
  | "batch-id"
  | "unknown-batch"
  | "undo-conflict"
  | "department-in-use"
type Result = { state: OrganizationState; changed: number } | { conflict: OrganizationConflict; ids?: string[] }

export function saveDepartment(state: OrganizationState, revision: number, input: OrganizationDepartment): Result {
  if (revision !== state.revision) return { conflict: "stale" }
  const name = input.name.trim()
  const current = state.departments.find((department) => department.id === input.id)
  if (!input.id.trim() || !name || name.length > 80 || (!current && input.archived)) return { conflict: "invalid" }
  if (
    state.departments.some(
      (department) => department.id !== input.id && department.name.toLowerCase() === name.toLowerCase(),
    )
  )
    return { conflict: "invalid" }
  const parentId = (input.parentId === undefined ? current?.parentId : input.parentId) || undefined
  const byId = new Map(state.departments.map((department) => [department.id, department]))
  const visited = new Set([input.id])
  for (let ancestor = parentId; ancestor != null; ) {
    const parent = byId.get(ancestor)
    if (!parent || (!input.archived && parent.archived) || visited.has(ancestor)) return { conflict: "invalid" }
    visited.add(ancestor)
    ancestor = parent.parentId
  }
  if (input.archived && state.departments.some((item) => !item.archived && item.parentId === input.id)) {
    return { conflict: "department-in-use", ids: [] }
  }
  const ids = input.archived
    ? state.assignments.filter((row) => row[1].value.department === input.id).map((row) => row[0])
    : []
  if (ids.length) return { conflict: "department-in-use", ids }
  if (
    current?.name === name &&
    current.archived === input.archived &&
    (current.parentId ?? null) === (parentId ?? null)
  ) {
    return { state, changed: 0 }
  }
  const department = { id: input.id, name, archived: input.archived, ...(parentId ? { parentId } : {}) }
  const departments = current
    ? state.departments.map((item) => (item.id === input.id ? department : item))
    : [...state.departments, department]
  return { state: { ...state, departments, revision: revision + 1 }, changed: 1 }
}

export function applyOrganizationBatch(
  state: OrganizationState,
  input: {
    batchID: string
    revision: number
    edits: readonly OrganizationEdit[]
    eligible: ReadonlySet<string>
    suggestedDepartments?: readonly OrganizationDepartment[]
    audit?: BatchAudit
  },
): Result {
  const fingerprint = JSON.stringify([
    input.audit?.ruleVersion ?? null,
    input.suggestedDepartments?.length
      ? input.suggestedDepartments.map((item) => [item.id, item.name]).sort((a, b) => a[0].localeCompare(b[0]))
      : [],
    input.edits
      .map((edit) => [
        edit.id,
        edit.patch.department === undefined ? [] : [edit.patch.department],
        edit.patch.position === undefined ? [] : [edit.patch.position],
      ])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  ])
  const previous = state.batches.find((batch) => batch.id === input.batchID)
  if (previous) return previous.fingerprint === fingerprint ? { state, changed: 0 } : { conflict: "batch-id" }
  if (state.revision !== input.revision) return { conflict: "stale" }
  if (!input.batchID.trim() || input.edits.length === 0) return { conflict: "invalid" }
  const departments = [
    ...state.departments,
    ...(input.suggestedDepartments ?? []).filter(
      (item) =>
        !state.departments.some(
          (existing) => existing.id === item.id || existing.name.toLowerCase() === item.name.toLowerCase(),
        ),
    ),
  ]
  const assignments = new Map(state.assignments)
  const active = new Set(departments.filter((department) => !department.archived).map((department) => department.id))
  const ids = new Set<string>()
  const changes: Change[] = []
  const revision = state.revision + 1
  for (const edit of input.edits) {
    if (ids.has(edit.id) || !input.eligible.has(edit.id)) return { conflict: "invalid", ids: [edit.id] }
    ids.add(edit.id)
    const current = assignments.get(edit.id)
    const before = current?.value ?? null
    const department = edit.patch.department === undefined ? before?.department : edit.patch.department
    const position = edit.patch.position === undefined ? before?.position : edit.patch.position?.trim() || null
    if ((department != null && !active.has(department)) || (position != null && position.length > 120))
      return { conflict: "invalid", ids: [edit.id] }
    if (before?.department === department && before?.position === position) continue
    const after = {
      ...(department !== undefined ? { department } : {}),
      ...(position !== undefined ? { position } : {}),
    }
    const fields = assignmentFields.filter((field) => before?.[field] !== after[field])
    assignments.set(edit.id, {
      value: after,
      revision,
      fieldRevisions: {
        department: fields.includes("department") ? revision : fieldRevision(current, "department"),
        position: fields.includes("position") ? revision : fieldRevision(current, "position"),
      },
    })
    changes.push({ id: edit.id, before, after, fields })
  }
  return {
    changed: changes.length,
    state: {
      ...state,
      revision,
      assignments: [...assignments],
      departments,
      batches: [
        ...state.batches,
        { id: input.batchID, revision, fingerprint, changes, undone: false, audit: input.audit },
      ],
    },
  }
}

export function undoOrganizationBatch(state: OrganizationState, batchID: string): Result {
  const batch = state.batches.find((item) => item.id === batchID)
  if (!batch) return { conflict: "unknown-batch" }
  if (batch.undone) return { state, changed: 0 }
  const active = new Set(
    state.departments.filter((department) => !department.archived).map((department) => department.id),
  )
  const assignments = new Map(state.assignments)
  const ids = batch.changes
    .filter(
      (change) =>
        changedFields(change).some((field) => fieldRevision(assignments.get(change.id), field) !== batch.revision) ||
        (changedFields(change).includes("department") &&
          change.before?.department != null &&
          !active.has(change.before.department)),
    )
    .map((change) => change.id)
  if (ids.length) return { conflict: "undo-conflict", ids }
  const revision = state.revision + 1
  for (const change of batch.changes) {
    const current = assignments.get(change.id)
    const fields = changedFields(change)
    const value = { ...current?.value }
    for (const field of fields) {
      const before = change.before?.[field]
      if (before === undefined) delete value[field]
      else value[field] = before
    }
    if (!Object.keys(value).length) assignments.delete(change.id)
    else
      assignments.set(change.id, {
        value,
        revision,
        fieldRevisions: {
          department: fields.includes("department") ? revision : fieldRevision(current, "department"),
          position: fields.includes("position") ? revision : fieldRevision(current, "position"),
        },
      })
  }
  return {
    changed: batch.changes.length,
    state: {
      ...state,
      revision,
      assignments: [...assignments],
      batches: state.batches.map((item) => (item.id === batchID ? { ...item, undone: true } : item)),
    },
  }
}
