import type { SettingsOrganizationRosterResponse } from "@novaway/sdk/v2"
import { Button } from "@novaway/ui/button"
import { Dialog } from "@novaway/ui/dialog"
import { IconButton } from "@novaway/ui/icon-button"
import { Icon } from "@novaway/ui/icon"
import { createEffect, createMemo, createResource, For, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { ExecutorAvatar } from "@/components/executor-avatar"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"

type Roster = SettingsOrganizationRosterResponse & {
  orphanAssignments?: { id: string; assignment: { department?: string; position?: string } }[]
}
type Department = SettingsOrganizationRosterResponse["departments"][number]
type Row = SettingsOrganizationRosterResponse["rows"][number]
type Edit = { id: string; patch: { department?: string; position?: string } }
const pageSize = 25
const chooseDepartment = "__choose_department__"

const templateLabels = new Map<string, string>(
  Object.entries({
    research: "organization.template.research",
    "product-design": "organization.template.productDesign",
    engineering: "organization.template.engineering",
    "quality-risk": "organization.template.qualityRisk",
    "market-growth": "organization.template.marketGrowth",
    sales: "organization.template.sales",
    "operations-delivery": "organization.template.operationsDelivery",
    finance: "organization.template.finance",
    games: "organization.template.games",
  }),
)

export function OrganizationManagement(props: {
  directory: string
  onChanged: () => void
  onDispatch: () => void
  avatarForAgent?: (name: string) => string | undefined
}) {
  const api = useGlobalSDK().client.settings.organization
  const language = useLanguage()
  const t = language.t
  const options = { throwOnError: true } as const
  const [roster, controls] = createResource(
    () => props.directory,
    async (directory): Promise<Roster | undefined> => {
      const result = await api.roster({ directory }, options)
      return result.data
    },
  )
  const [state, set] = createStore({
    query: "",
    group: "",
    source: "",
    classification: "",
    page: 0,
    selected: [] as string[],
    clearedSelectionCount: 0,
    department: chooseDepartment,
    departmentName: "",
    departmentParent: "",
    departmentEditorID: "",
    expanded: [] as string[],
    includeSubdepartments: true,
    departmentQuery: "",
    editing: undefined as Row | undefined,
    employeeDepartment: "",
    position: "",
    showSuggestions: false,
    suggestionSelected: [] as string[],
    confirmation: undefined as
      | { edits: Edit[]; id: string; revision: number; rosterVersion: string; suggestionLocale?: "zh" | "en" }
      | undefined,
    exporting: false,
    undoBatchID: "",
    historyLimit: 5,
    busy: false,
    notice: "",
    changed: undefined as number | undefined,
    error: false,
  })
  const loadStatus = () => {
    const error: unknown = roster.error
    const cause: unknown = error instanceof Error ? error.cause : undefined
    if (!cause || typeof cause !== "object" || !("status" in cause)) return undefined
    return typeof cause.status === "number" && cause.status >= 400 && cause.status <= 599 ? cause.status : undefined
  }
  const data = () => (roster.error ? undefined : roster())
  const rowsByID = createMemo(() => new Map(data()?.rows.map((row) => [row.id, row])))
  const people = createMemo(() => data()?.rows.filter((row) => !row.platform) ?? [])
  const departments = createMemo(() => data()?.departments.filter((department) => !department.archived) ?? [])
  const departmentTree = createMemo(() => {
    const active = new Set(departments().map((item) => item.id))
    const children = new Map<string, Department[]>()
    for (const item of departments()) {
      const parent = item.parentId && active.has(item.parentId) ? item.parentId : ""
      const siblings = children.get(parent) ?? []
      siblings.push(item)
      children.set(parent, siblings)
    }
    const ordered: { item: Department; ancestors: string[]; path: string; hasChildren: boolean }[] = []
    const pending = (children.get("") ?? [])
      .toReversed()
      .map((item) => ({ item, ancestors: [] as string[], path: item.name }))
    while (pending.length) {
      const entry = pending.pop()!
      const descendants = children.get(entry.item.id) ?? []
      ordered.push({ ...entry, hasChildren: descendants.length > 0 })
      for (const child of descendants.toReversed()) {
        pending.push({
          item: child,
          ancestors: [...entry.ancestors, entry.item.id],
          path: `${entry.path} / ${child.name}`,
        })
      }
    }
    return ordered
  })
  const departmentQuery = () => state.departmentQuery.trim().toLocaleLowerCase()
  const departmentMatches = createMemo(() => {
    const query = departmentQuery()
    if (!query) return undefined
    const tokens = query.split(/\s+/)
    return new Set(
      departmentTree().flatMap((entry) => {
        const path = entry.path.toLocaleLowerCase()
        return tokens.every((token) => path.includes(token)) ? [...entry.ancestors, entry.item.id] : []
      }),
    )
  })
  const departmentBranches = createMemo(() =>
    departmentTree()
      .filter((entry) => entry.hasChildren)
      .map((entry) => entry.item.id),
  )
  const expandedDepartments = createMemo(() => new Set(state.expanded))
  const allBranchesExpanded = () => departmentBranches().every((id) => expandedDepartments().has(id))
  const groupIDs = createMemo(
    () =>
      new Set([
        state.group,
        ...departmentTree()
          .filter((entry) => entry.ancestors.includes(state.group))
          .map((entry) => entry.item.id),
      ]),
  )
  const selectedDepartment = () => departmentTree().find((entry) => entry.item.id === state.group)
  const departmentByID = createMemo(() => new Map(departmentTree().map((entry) => [entry.item.id, entry])))
  const parentDepartment = () => departmentByID().get(state.departmentParent)
  const toggleDepartment = (id: string) => {
    if (!expandedDepartments().has(id)) {
      set("expanded", [...state.expanded, id])
      return
    }
    set(
      "expanded",
      state.expanded.filter((item) => item !== id),
    )
    if (selectedDepartment()?.ancestors.includes(id)) filter("group", id)
  }
  const toggleAllDepartments = () => {
    if (!allBranchesExpanded()) {
      set("expanded", departmentBranches())
      return
    }
    set("expanded", [])
    const root = selectedDepartment()?.ancestors[0]
    if (root) filter("group", root)
  }
  let departmentNavigation: HTMLElement | undefined
  let departmentDialogTrigger: HTMLElement | undefined
  const revealDepartment = (id: string) => {
    const ancestors = departmentByID().get(id)?.ancestors ?? []
    set("expanded", [...new Set([...state.expanded, ...ancestors])])
    queueMicrotask(() => {
      const nav = departmentNavigation
      const row = nav?.querySelector<HTMLElement>('button[data-department-row][aria-pressed="true"]')
      if (!nav || !row) return
      const bounds = nav.getBoundingClientRect()
      const target = row.getBoundingClientRect()
      if (target.top < bounds.top) nav.scrollTop += target.top - bounds.top
      if (target.bottom > bounds.bottom) nav.scrollTop += target.bottom - bounds.bottom
    })
  }
  const selectDepartment = (id: string) => {
    filter("group", id)
    if (departmentQuery()) revealDepartment(id)
  }
  const editingDepartment = () => departmentTree().find((entry) => entry.item.id === state.departmentEditorID)
  const counts = createMemo(() => {
    const totals = new Map<string, number>()
    for (const person of people()) {
      const id = person.assignment.department ?? "unassigned"
      totals.set(id, (totals.get(id) ?? 0) + 1)
    }
    return totals
  })
  const scopedRows = createMemo(() => {
    if (state.group === "platform") return data()?.rows.filter((row) => row.platform) ?? []
    if (!state.group) return people()
    return people().filter((row) => {
      const department = row.assignment.department ?? "unassigned"
      return state.includeSubdepartments ? groupIDs().has(department) : department === state.group
    })
  })
  const rosterHasFilters = () =>
    Boolean(state.query.trim() || state.source || (state.group !== "platform" && state.classification))
  const visible = createMemo(() => {
    const terms = state.query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
    return scopedRows().filter((row) => {
      if (state.source && state.source !== row.source) return false
      if (state.classification && !row.platform && state.classification !== row.suggestion?.status) return false
      if (!terms.length) return true
      const searchable = `${row.name} ${row.id} ${row.assignment.position ?? ""}`.toLocaleLowerCase()
      return terms.every((term) => searchable.includes(term))
    })
  })
  const totalPages = () => Math.ceil(visible().length / pageSize)
  const page = createMemo(() => visible().slice(state.page * pageSize, (state.page + 1) * pageSize))
  const resetRosterScope = () =>
    set({
      clearedSelectionCount: state.selected.length || state.clearedSelectionCount,
      page: 0,
      selected: [],
      department: chooseDepartment,
      editing: undefined,
      confirmation: undefined,
    })
  const clearRosterFilters = () => {
    resetRosterScope()
    set({ query: "", source: "", classification: "" })
  }
  const selected = createMemo(() => new Set(state.selected))
  const selectedOnPage = () => page().filter((row) => selected().has(row.id)).length
  const allOnPage = () => page().length > 0 && selectedOnPage() === page().length
  const updateSelection = (ids: string[]) =>
    set({
      selected: ids,
      clearedSelectionCount: 0,
      confirmation: undefined,
      ...(!ids.length ? { department: chooseDepartment } : {}),
    })
  const batchEdits = createMemo(() => {
    const department = state.department
    if (department === chooseDepartment) return []
    return state.selected.flatMap((id) => {
      const row = rowsByID().get(id)
      return row && !row.platform && (row.assignment.department ?? "") !== department
        ? [{ id, patch: { department } }]
        : []
    })
  })
  const filter = (key: "query" | "group" | "source" | "classification", value: string) => {
    if (state[key] === value) return
    resetRosterScope()
    set(key, value)
    if (key === "group") set("includeSubdepartments", true)
  }
  const suggested = createMemo(
    () => data()?.rows.filter((row) => row.suggestion?.status === "suggested" && row.suggestion.proposed) ?? [],
  )
  const needsReview = createMemo(() => data()?.rows.filter((row) => row.suggestion?.status === "review") ?? [])
  const departmentLabel = (id?: string) =>
    departments().find((department) => department.id === id)?.name ??
    (id && templateLabels.has(id) ? t(templateLabels.get(id)!) : t("organization.unassigned"))
  const prepare = (edits: Edit[], suggestionLocale?: "zh" | "en") => {
    const current = data()
    if (!current || !edits.length) return
    set("confirmation", {
      edits,
      id: crypto.randomUUID(),
      revision: current.revision,
      rosterVersion: current.rosterVersion,
      suggestionLocale,
    })
  }
  const removeEdit = (id: string) => {
    if (state.busy || !state.confirmation) return
    const edits = state.confirmation.edits.filter((edit) => edit.id !== id)
    set("confirmation", edits.length ? { ...state.confirmation, edits, id: crypto.randomUUID() } : undefined)
  }
  const reviseEdit = (id: string, field: "department" | "position", value: string) => {
    if (state.busy || !state.confirmation) return
    const index = state.confirmation.edits.findIndex((edit) => edit.id === id)
    if (index < 0) return
    set("confirmation", "edits", index, "patch", field, value)
    set("confirmation", "id", crypto.randomUUID())
  }
  const mutate = async (command: () => Promise<{ data?: { changed: number | string } }>, preserveOnError = false) => {
    if (state.busy) return
    set({ busy: true, notice: "", error: false, changed: undefined })
    await command()
      .then(
        async (result) => {
          set({
            selected: [],
            clearedSelectionCount: 0,
            department: chooseDepartment,
            suggestionSelected: [],
            showSuggestions: false,
            editing: undefined,
            confirmation: undefined,
            page: 0,
            notice: t("organization.saved"),
            changed: result.data ? Number(result.data.changed) : undefined,
          })
          props.onChanged()
          await Promise.resolve(controls.refetch()).catch(() => undefined)
        },
        (error: unknown) => {
          const cause: unknown = error instanceof Error ? error.cause : undefined
          const body = cause && typeof cause === "object" && "body" in cause ? cause.body : error
          const reason = body && typeof body === "object" && "reason" in body ? body.reason : undefined
          const ids =
            body && typeof body === "object" && "ids" in body && Array.isArray(body.ids)
              ? body.ids.filter((id): id is string => typeof id === "string")
              : []
          const message =
            reason === "undo-conflict"
              ? t("organization.undoConflict")
              : reason === "department-in-use"
                ? t("organization.departmentInUse")
                : t("organization.conflict")
          const names = new Map(data()?.rows.map((row) => [row.id, row.name]))
          set({
            notice: ids.length ? `${message} ${ids.map((id) => names.get(id) ?? id).join(" · ")}` : message,
            error: true,
          })
          if (!preserveOnError) set("confirmation", undefined)
        },
      )
      .finally(() => set("busy", false))
  }
  const exportRoster = async () => {
    if (state.exporting) return
    set("exporting", true)
    await api
      .roster({ directory: props.directory }, options)
      .then((result) => {
        if (!result.data) return
        const roster: Roster = result.data
        const payload = JSON.stringify(
          {
            format: "novaway-organization-roster-v1",
            revision: roster.revision,
            rosterVersion: roster.rosterVersion,
            total: roster.rows.length,
            departments: roster.departments,
            orphanAssignments: roster.orphanAssignments ?? [],
            rows: roster.rows,
            batches: roster.batches,
          },
          null,
          2,
        )
        const url = URL.createObjectURL(new Blob([payload], { type: "application/json" }))
        const anchor = document.createElement("a")
        anchor.href = url
        anchor.download = "novaway-organization-roster.json"
        anchor.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      })
      .catch(() => set({ notice: t("organization.exportFailed"), error: true, changed: undefined }))
      .finally(() => set("exporting", false))
  }
  let departmentDialog!: HTMLDialogElement
  const openDepartment = (item?: Department, trigger?: HTMLElement) => {
    departmentDialogTrigger =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : undefined)
    set({
      departmentEditorID: item?.id ?? "",
      departmentName: item?.name ?? "",
      departmentParent: item
        ? (item.parentId ?? "")
        : data()?.departmentHierarchy
          ? (selectedDepartment()?.item.id ?? "")
          : "",
      notice: "",
      error: false,
    })
    departmentDialog.showModal()
  }
  const closeDepartmentDialog = () => {
    departmentDialog.close()
    queueMicrotask(() => departmentDialogTrigger?.focus())
  }
  const saveDepartment = async (archived = false) => {
    const current = data()
    if (!current || state.busy) return
    const id = state.departmentEditorID || crypto.randomUUID()
    const parentId = (archived ? editingDepartment()?.item.parentId : state.departmentParent) || ""
    await mutate(() =>
      api.department(
        {
          directory: props.directory,
          revision: current.revision,
          department: {
            id,
            name: archived ? (editingDepartment()?.item.name ?? state.departmentName) : state.departmentName,
            archived,
            parentId,
          },
        },
        options,
      ),
    )
    if (state.error) return
    const saved = data()?.departments.find((item) => item.id === id)
    if (!saved || (saved.parentId ?? "") !== parentId || saved.archived !== archived) {
      set({ notice: t("organization.departmentNotVerified"), error: true })
      return
    }
    if (archived) filter("group", parentId)
    if (!archived) {
      set("departmentQuery", "")
      filter("group", id)
      revealDepartment(id)
    }
    departmentDialog.close()
  }
  const batchHistory = createMemo(() => (data()?.batches ?? []).filter((batch) => Number(batch.count) > 0).toReversed())
  const undoBatch = () => batchHistory().find((batch) => batch.id === state.undoBatchID && !batch.undone)
  let undoDialog!: HTMLDialogElement
  let historyHeading: HTMLHeadingElement | undefined
  const openUndo = (id: string) => {
    set({ undoBatchID: id, notice: "", error: false, changed: undefined })
    undoDialog.showModal()
  }
  const confirmUndo = async () => {
    const batch = undoBatch()
    if (!batch || state.busy) return
    await mutate(() => api.undo({ directory: props.directory, batchID: batch.id }, options))
    if (state.error) return
    undoDialog.close()
    queueMicrotask(() => historyHeading?.focus())
  }
  let employeeDialog!: HTMLDialogElement
  let confirmationPanel: HTMLDivElement | undefined
  const openEmployee = (row: Row) => {
    set({ editing: row, employeeDepartment: row.assignment.department ?? "", position: row.assignment.position ?? "" })
    employeeDialog.showModal()
  }
  const employeeEdit = createMemo(() => {
    const row = state.editing
    if (!row) return undefined
    const patch: Edit["patch"] = {
      ...(state.employeeDepartment !== (row.assignment.department ?? "")
        ? { department: state.employeeDepartment }
        : {}),
      ...(state.position.trim() !== (row.assignment.position ?? "") ? { position: state.position.trim() } : {}),
    }
    return Object.keys(patch).length ? { id: row.id, patch } : undefined
  })
  const classificationLabels = {
    suggested: "organization.hasSuggestion",
    review: "organization.needsReview",
    manual: "organization.manualAssignment",
    platform: "organization.platform",
  } as const
  const departmentRow =
    "min-w-0 flex-1 rounded-md px-2 py-1.5 text-left text-ui-xs hover:bg-background aria-pressed:bg-background aria-pressed:font-semibold aria-pressed:text-icon-interactive-base"
  const control =
    "min-w-0 rounded-lg border border-border bg-background px-3 py-2 text-ui-xs text-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
  const employeeAvatar = (row: Row) => {
    const name = row.id.startsWith("agent:") ? row.id.slice("agent:".length) : row.name
    return (
      <ExecutorAvatar
        kind="expert"
        name={name}
        avatarUrl={row.id.startsWith("agent:") ? props.avatarForAgent?.(name) : undefined}
        class="size-8 shrink-0 rounded-full bg-surface ring-1 ring-border"
      />
    )
  }

  return (
    <Dialog class="wb-dialog" size="x-large" title={t("expertCenter.directory.manageExperts")}>
      <dialog
        ref={departmentDialog}
        data-nested-dialog
        aria-labelledby="organization-department-editor-title"
        onCancel={(event) => {
          if (state.busy) event.preventDefault()
          else queueMicrotask(() => departmentDialogTrigger?.focus())
        }}
        class="fixed inset-0 m-auto max-h-[90dvh] w-full max-w-[min(26rem,calc(100%-2rem))] overflow-auto p-0 text-foreground"
      >
        <form
          class="grid gap-4 p-5"
          onSubmit={(event) => {
            event.preventDefault()
            void saveDepartment()
          }}
        >
          <h2 id="organization-department-editor-title" class="text-ui-sm font-semibold">
            {t(state.departmentEditorID ? "organization.editDepartment" : "organization.addDepartment")}
          </h2>
          <label class="grid gap-1 text-ui-xs">
            {t("organization.departmentName")}
            <input
              autofocus
              required
              class={control}
              maxLength={80}
              value={state.departmentName}
              onInput={(event) => set("departmentName", event.currentTarget.value)}
            />
          </label>
          <label class="grid min-w-0 gap-1 text-ui-xs">
            {t("organization.parentDepartment")}
            <select
              class={control}
              value={state.departmentParent}
              disabled={!data()?.departmentHierarchy}
              onChange={(event) => set("departmentParent", event.currentTarget.value)}
            >
              <option value="">{t("organization.rootDepartment")}</option>
              <For
                each={departmentTree().filter(
                  (entry) =>
                    entry.item.id !== state.departmentEditorID && !entry.ancestors.includes(state.departmentEditorID),
                )}
              >
                {(entry) => <option value={entry.item.id}>{entry.path}</option>}
              </For>
            </select>
          </label>
          <div class="flex min-w-0 items-start gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-ui-xs text-foreground-subtle">
            <Icon name="folder" size="small" class="shrink-0 text-icon-interactive-base" />
            <div class="min-w-0">
              <span class="block font-semibold text-foreground">
                {t("organization.departmentLevel", { count: (parentDepartment()?.ancestors.length ?? -1) + 2 })}
              </span>
              <span class="break-words">
                {parentDepartment() ? `${parentDepartment()!.path} / ` : ""}
                {state.departmentName.trim() || t("organization.departmentName")}
              </span>
            </div>
          </div>
          <Show when={!data()?.departmentHierarchy}>
            <p class="text-ui-xs text-foreground-subtle">{t("organization.hierarchyUnavailable")}</p>
          </Show>
          <Show when={state.error}>
            <p role="alert" class="text-ui-xs">
              {state.notice}
            </p>
          </Show>
          <div class="flex flex-wrap justify-end gap-2">
            <Show when={editingDepartment()}>
              {(entry) => (
                <Button
                  type="button"
                  size="small"
                  variant="ghost"
                  disabled={state.busy || entry().hasChildren || Boolean(counts().get(entry().item.id))}
                  onClick={() => void saveDepartment(true)}
                >
                  {t("organization.archive")}
                </Button>
              )}
            </Show>
            <Button
              type="button"
              size="small"
              variant="secondary"
              disabled={state.busy}
              onClick={closeDepartmentDialog}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" size="small" variant="primary" disabled={state.busy || !state.departmentName.trim()}>
              {t("organization.saveDepartment")}
            </Button>
          </div>
        </form>
      </dialog>
      <dialog
        ref={employeeDialog}
        data-nested-dialog
        aria-labelledby="organization-employee-editor-title"
        class="fixed inset-0 m-auto max-h-[90dvh] w-full max-w-[min(29rem,calc(100%-2rem))] overflow-auto p-0 text-foreground"
      >
        <Show when={state.editing}>
          {(row) => (
            <form
              class="grid gap-4 p-5"
              onSubmit={(event) => {
                event.preventDefault()
                const edit = employeeEdit()
                if (!edit || state.busy) return
                prepare([edit])
                employeeDialog.close()
                queueMicrotask(() => confirmationPanel?.focus())
              }}
            >
              <div class="flex min-w-0 items-center gap-3">
                {employeeAvatar(row())}
                <div class="min-w-0">
                  <h2 id="organization-employee-editor-title" class="text-ui-sm font-semibold">
                    {t("organization.editEmployee")}
                  </h2>
                  <p class="break-words text-ui-xs text-foreground-subtle">{row().name}</p>
                </div>
              </div>
              <label class="grid min-w-0 gap-1 text-ui-xs">
                {t("organization.department")}
                <select
                  class={control}
                  value={state.employeeDepartment}
                  onChange={(event) => set("employeeDepartment", event.currentTarget.value)}
                >
                  <option value="">{t("organization.unassigned")}</option>
                  <For each={departmentTree()}>{(entry) => <option value={entry.item.id}>{entry.path}</option>}</For>
                  <Show when={row().assignment.department && !departmentByID().has(row().assignment.department!)}>
                    <option value={row().assignment.department}>{departmentLabel(row().assignment.department)}</option>
                  </Show>
                </select>
              </label>
              <label class="grid gap-1 text-ui-xs">
                {t("organization.position")}
                <input
                  autofocus
                  class={control}
                  maxLength={120}
                  value={state.position}
                  onInput={(event) => set("position", event.currentTarget.value)}
                />
              </label>
              <div class="flex justify-end gap-2">
                <Button type="button" size="small" variant="secondary" onClick={() => employeeDialog.close()}>
                  {t("common.cancel")}
                </Button>
                <Button type="submit" size="small" variant="primary" disabled={!employeeEdit() || state.busy}>
                  {t("organization.preview")}
                </Button>
              </div>
            </form>
          )}
        </Show>
      </dialog>
      <dialog
        ref={undoDialog}
        data-nested-dialog
        aria-labelledby="organization-undo-title"
        onCancel={(event) => {
          if (state.busy) event.preventDefault()
        }}
        class="fixed inset-0 m-auto max-h-[90dvh] w-full max-w-[min(26rem,calc(100%-2rem))] overflow-auto p-0 text-foreground"
      >
        <form
          class="grid gap-4 p-5"
          onSubmit={(event) => {
            event.preventDefault()
            void confirmUndo()
          }}
        >
          <h2 id="organization-undo-title" class="text-ui-sm font-semibold">
            {t("organization.confirmUndo")}
          </h2>
          <p class="text-ui-xs text-foreground-subtle">
            {t("organization.undoDescription", { count: Number(undoBatch()?.count ?? 0) })}
          </p>
          <Show when={state.error}>
            <p role="alert" class="break-words text-ui-xs">
              {state.notice}
            </p>
          </Show>
          <div class="flex justify-end gap-2">
            <Button
              autofocus
              type="button"
              size="small"
              variant="secondary"
              disabled={state.busy}
              onClick={() => undoDialog.close()}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" size="small" variant="primary" disabled={state.busy || !undoBatch()}>
              {t("organization.confirmUndo")}
            </Button>
          </div>
        </form>
      </dialog>
      <div class="grid w-full min-w-0 grid-cols-[minmax(0,1fr)] gap-4 p-4 sm:p-5">
        <div class="flex min-w-0 flex-wrap items-center gap-2 border-b border-border pb-4">
          <p class="mr-auto max-w-full text-ui-xs text-foreground-subtle sm:basis-full lg:basis-auto">
            {t("organization.hint")}
          </p>
          <Show when={data()?.rows.some((row) => row.suggestion)}>
            <Button
              size="small"
              variant="secondary"
              aria-expanded={state.showSuggestions}
              onClick={() =>
                set({ showSuggestions: !state.showSuggestions, confirmation: undefined, suggestionSelected: [] })
              }
            >
              {t("organization.suggestions")}
            </Button>
          </Show>
          <Button
            variant="secondary"
            size="small"
            disabled={state.exporting || state.busy || !data()}
            onClick={() => void exportRoster()}
          >
            {t("organization.export")}
          </Button>
          <Show when={batchHistory().length}>
            <Button
              variant="secondary"
              size="small"
              onClick={() => historyHeading?.focus()}
              aria-controls="organization-history-title"
            >
              <Icon name="lu-clock" size="small" />
              {t("organization.batchHistory")}
            </Button>
          </Show>
          <Button variant="secondary" size="small" onClick={props.onDispatch}>
            {t("organization.dispatch")}
          </Button>
        </div>
        <Show when={roster.loading}>
          <p role="status">{t("workbench.loading")}</p>
        </Show>
        <Show when={roster.error}>
          <p role="alert">
            {t("organization.loadFailed")}
            <Show when={loadStatus()}>{(status) => <> (HTTP {status()})</>}</Show>
          </p>
        </Show>
        <Show when={state.notice}>
          <div class="flex items-center gap-2 text-ui-xs" role={state.error ? "alert" : "status"}>
            <span>{state.notice}</span>
            <Show when={state.changed !== undefined}>
              <span>{t("organization.changedCount", { count: state.changed ?? 0 })}</span>
            </Show>
            <Show when={state.error || roster.error}>
              <Button
                size="small"
                variant="secondary"
                onClick={() => {
                  set({
                    confirmation: undefined,
                    selected: [],
                    department: chooseDepartment,
                    suggestionSelected: [],
                    showSuggestions: false,
                    page: 0,
                    notice: "",
                    error: false,
                    editing: undefined,
                  })
                  void controls.refetch()
                }}
              >
                {t("expertCenter.directory.retry")}
              </Button>
            </Show>
          </div>
        </Show>
        <Show when={roster.error && !state.notice}>
          <Button class="justify-self-start" size="small" variant="secondary" onClick={() => void controls.refetch()}>
            {t("expertCenter.directory.retry")}
          </Button>
        </Show>
        <Show when={data()}>
          {(current) => (
            <div class="grid min-w-0 gap-4 sm:grid-cols-[12rem_minmax(0,1fr)]">
              <Show when={current().orphanAssignments?.length}>
                <details class="grid gap-2 rounded-lg border border-border bg-surface/40 p-3 text-ui-xs sm:col-span-2">
                  <summary class="cursor-pointer font-medium">
                    {t("organization.orphanCount", { count: current().orphanAssignments?.length ?? 0 })}
                  </summary>
                  <p class="text-foreground-subtle">{t("organization.orphanHint")}</p>
                  <ul class="grid gap-1.5">
                    <For each={current().orphanAssignments ?? []}>
                      {(item) => (
                        <li class="flex flex-wrap gap-x-3 gap-y-1 border-t border-border pt-1.5">
                          <code class="text-foreground">{item.id}</code>
                          <span>{departmentLabel(item.assignment.department)}</span>
                          <Show when={item.assignment.position}>
                            <span>{item.assignment.position}</span>
                          </Show>
                        </li>
                      )}
                    </For>
                  </ul>
                </details>
              </Show>
              <Show when={state.showSuggestions}>
                <section
                  class="grid min-w-0 gap-2 rounded-lg border border-border p-3 text-ui-xs sm:col-span-2"
                  aria-label={t("organization.suggestions")}
                >
                  <div class="flex flex-wrap justify-between gap-2">
                    <strong>{t("organization.suggestionCount", { count: suggested().length })}</strong>
                    <span>{t("organization.reviewCount", { count: needsReview().length })}</span>
                    <span>
                      {t("organization.manualCount", {
                        count: current().rows.filter((row) => row.suggestion?.status === "manual").length,
                      })}
                    </span>
                    <span>
                      {t("organization.platformCount", { count: current().rows.filter((row) => row.platform).length })}
                    </span>
                  </div>
                  <div class="max-h-44 overflow-y-auto">
                    <For each={suggested()}>
                      {(row) => (
                        <label class="flex items-start gap-2 border-t border-border py-2">
                          <input
                            type="checkbox"
                            checked={state.suggestionSelected.includes(row.id)}
                            onChange={(event) =>
                              set(
                                "suggestionSelected",
                                event.currentTarget.checked
                                  ? [...state.suggestionSelected, row.id]
                                  : state.suggestionSelected.filter((id) => id !== row.id),
                              )
                            }
                          />
                          <span>
                            {row.name} <span class="text-foreground-subtle">({row.id})</span> ·{" "}
                            {departmentLabel(row.assignment.department)} →{" "}
                            {departmentLabel(row.suggestion?.proposed?.department ?? row.assignment.department)}
                            {row.suggestion?.proposed?.position ? ` · ${row.suggestion.proposed.position}` : ""}
                            <br />
                            {t(
                              row.suggestion?.reason === "reviewed-stable-role"
                                ? "organization.reviewedEvidence"
                                : "organization.sourceEvidence",
                            )}
                          </span>
                        </label>
                      )}
                    </For>
                  </div>
                  <Show when={needsReview().length}>
                    <details>
                      <summary>{t("organization.reviewCount", { count: needsReview().length })}</summary>
                      <ul class="max-h-28 overflow-y-auto">
                        <For each={needsReview()}>
                          {(row) => (
                            <li>
                              {row.name} ({row.id}) · {t("organization.insufficientEvidence")}
                            </li>
                          )}
                        </For>
                      </ul>
                    </details>
                  </Show>
                  <div class="flex flex-wrap gap-2">
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={!suggested().length}
                      onClick={() =>
                        set(
                          "suggestionSelected",
                          suggested().map((row) => row.id),
                        )
                      }
                    >
                      {t("organization.selectMatching", { count: suggested().length })}
                    </Button>
                    <Button
                      size="small"
                      variant="secondary"
                      disabled={!state.suggestionSelected.length}
                      onClick={() => {
                        const selected = new Set(state.suggestionSelected)
                        prepare(
                          suggested().flatMap((row) =>
                            row.suggestion?.proposed && selected.has(row.id)
                              ? [{ id: row.id, patch: row.suggestion.proposed }]
                              : [],
                          ),
                          language.locale() === "zh" ? "zh" : "en",
                        )
                      }}
                    >
                      {t("organization.preview")}
                    </Button>
                  </div>
                </section>
              </Show>
              <aside
                aria-label={t("organization.department")}
                class="grid min-w-0 content-start gap-3 self-start rounded-xl border border-border bg-surface p-3"
              >
                <div class="flex items-center gap-2">
                  <Icon name="folder" size="small" class="shrink-0 text-icon-interactive-base" />
                  <span class="min-w-0 flex-1 text-ui-sm font-semibold">{t("organization.department")}</span>
                  <span class="whitespace-nowrap text-ui-xs tabular-nums text-foreground-subtle">
                    {t("organization.departmentTotal", { count: departments().length })}
                  </span>
                  <IconButton
                    icon="plus"
                    size="small"
                    variant="ghost"
                    aria-label={t("organization.addDepartment")}
                    title={t("organization.addDepartment")}
                    onClick={(event) => openDepartment(undefined, event.currentTarget)}
                  />
                </div>
                <Show when={departments().length}>
                  <input
                    type="search"
                    class={`${control} w-full`}
                    aria-label={t("organization.searchDepartments")}
                    placeholder={t("organization.searchDepartments")}
                    value={state.departmentQuery}
                    onInput={(event) => set("departmentQuery", event.currentTarget.value)}
                  />
                </Show>
                <nav
                  ref={departmentNavigation}
                  aria-label={t("organization.department")}
                  on:keydown={(event) => {
                    if (
                      !(event.target instanceof HTMLButtonElement) ||
                      !event.target.hasAttribute("data-department-row")
                    )
                      return
                    const rows = Array.from(
                      departmentNavigation?.querySelectorAll<HTMLButtonElement>("button[data-department-row]") ?? [],
                    )
                    const index = rows.indexOf(event.target)
                    const target =
                      event.key === "ArrowDown"
                        ? rows[index + 1]
                        : event.key === "ArrowUp"
                          ? rows[index - 1]
                          : event.key === "Home"
                            ? rows[0]
                            : event.key === "End"
                              ? rows.at(-1)
                              : undefined
                    if (target) {
                      event.preventDefault()
                      target.focus()
                      return
                    }
                    const entry = departmentByID().get(event.target.dataset.departmentRow!)
                    if (!entry || (event.key !== "ArrowRight" && event.key !== "ArrowLeft")) return
                    event.preventDefault()
                    const isExpanded = expandedDepartments().has(entry.item.id)
                    if (event.key === "ArrowRight" && entry.hasChildren && !isExpanded) {
                      toggleDepartment(entry.item.id)
                      return
                    }
                    if (event.key === "ArrowRight" && isExpanded) {
                      const child = departmentTree().find((item) => item.ancestors.at(-1) === entry.item.id)
                      departmentNavigation
                        ?.querySelector<HTMLButtonElement>(
                          `button[data-department-row="${CSS.escape(child?.item.id ?? "")}"]`,
                        )
                        ?.focus()
                      return
                    }
                    if (event.key === "ArrowLeft" && entry.hasChildren && isExpanded) {
                      toggleDepartment(entry.item.id)
                      return
                    }
                    if (event.key === "ArrowLeft" && entry.ancestors.length) {
                      departmentNavigation
                        ?.querySelector<HTMLButtonElement>(
                          `button[data-department-row="${CSS.escape(entry.ancestors.at(-1)!)}"]`,
                        )
                        ?.focus()
                    }
                  }}
                  class="grid max-h-[min(24rem,45vh)] content-start gap-0.5 overflow-y-auto overscroll-contain pr-1 [scrollbar-gutter:stable]"
                >
                  <For
                    each={[
                      { id: "", label: t("organization.allEmployees") },
                      { id: "unassigned", label: t("organization.unassigned") },
                    ]}
                  >
                    {(item) => (
                      <button
                        type="button"
                        class={`${departmentRow} truncate`}
                        aria-pressed={state.group === item.id}
                        onClick={() => filter("group", item.id)}
                      >
                        {item.label}
                      </button>
                    )}
                  </For>
                  <For each={departmentTree()}>
                    {(entry) => (
                      <Show
                        when={
                          departmentMatches()?.has(entry.item.id) ??
                          entry.ancestors.every((id) => expandedDepartments().has(id))
                        }
                      >
                        <div
                          class="relative flex min-w-0 items-center gap-0.5"
                          style={{ "padding-inline-start": `${Math.min(entry.ancestors.length, 6) * 8}px` }}
                        >
                          <Show when={entry.ancestors.length}>
                            <span
                              aria-hidden="true"
                              class="pointer-events-none absolute inset-y-0 border-l border-border"
                              style={{ "inset-inline-start": `${Math.min(entry.ancestors.length, 6) * 8 - 4}px` }}
                            />
                          </Show>
                          <Show when={entry.hasChildren && !departmentQuery()} fallback={<span class="w-6 shrink-0" />}>
                            <IconButton
                              icon={expandedDepartments().has(entry.item.id) ? "chevron-down" : "chevron-right"}
                              size="small"
                              variant="ghost"
                              aria-expanded={expandedDepartments().has(entry.item.id)}
                              aria-label={t("organization.toggleDepartment", { name: entry.item.name })}
                              onClick={() => toggleDepartment(entry.item.id)}
                            />
                          </Show>
                          <button
                            type="button"
                            class={`${departmentRow} flex items-center gap-1.5`}
                            data-department-row={entry.item.id}
                            title={entry.path}
                            aria-pressed={state.group === entry.item.id}
                            onClick={() => selectDepartment(entry.item.id)}
                          >
                            <Icon name="folder" size="small" class="shrink-0 opacity-70" />
                            <span class="truncate">{entry.item.name}</span>
                          </button>
                        </div>
                      </Show>
                    )}
                  </For>
                  <Show when={departmentMatches()?.size === 0}>
                    <p role="status" class="px-2 py-1.5 text-ui-xs text-foreground-subtle">
                      {t("organization.noDepartmentMatches")}
                    </p>
                  </Show>
                  <button
                    type="button"
                    class={`${departmentRow} truncate`}
                    aria-pressed={state.group === "platform"}
                    onClick={() => filter("group", "platform")}
                  >
                    {t("organization.platform")}
                  </button>
                </nav>
                <Show when={!departmentQuery() && departmentBranches().length}>
                  <Button
                    type="button"
                    size="small"
                    variant="ghost"
                    class="justify-self-start"
                    onClick={toggleAllDepartments}
                  >
                    {t(allBranchesExpanded() ? "organization.collapseDepartments" : "organization.expandDepartments")}
                  </Button>
                </Show>
              </aside>
              <section class="grid min-w-0 content-start gap-2">
                <Show when={selectedDepartment()}>
                  {(entry) => (
                    <div class="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2">
                      <div class="min-w-0 flex-1">
                        <nav
                          aria-label={t("organization.departmentPath")}
                          class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-ui-xs"
                        >
                          <For each={entry().ancestors}>
                            {(id) => (
                              <>
                                <button
                                  type="button"
                                  class="max-w-full break-words text-foreground-subtle hover:underline"
                                  onClick={() => filter("group", id)}
                                >
                                  {departmentByID().get(id)?.item.name}
                                </button>
                                <Icon name="chevron-right" size="small" class="shrink-0 text-foreground-subtle" />
                              </>
                            )}
                          </For>
                          <span aria-current="location" class="break-words font-semibold">
                            {entry().item.name}
                          </span>
                        </nav>
                        <Show when={entry().hasChildren}>
                          <label class="mt-1 inline-flex items-center gap-1.5 text-ui-xs text-foreground-subtle">
                            <input
                              type="checkbox"
                              checked={state.includeSubdepartments}
                              onChange={(event) => {
                                resetRosterScope()
                                set("includeSubdepartments", event.currentTarget.checked)
                              }}
                            />
                            {t("organization.includesSubdepartments")}
                          </label>
                        </Show>
                      </div>
                      <div class="flex shrink-0 items-center gap-1">
                        <Show when={data()?.departmentHierarchy}>
                          <IconButton
                            icon="folder-add-left"
                            size="small"
                            variant="ghost"
                            aria-label={t("organization.addSubdepartment")}
                            title={t("organization.addSubdepartment")}
                            onClick={(event) => openDepartment(undefined, event.currentTarget)}
                          />
                        </Show>
                        <IconButton
                          icon="pencil-line"
                          size="small"
                          variant="ghost"
                          aria-label={t("organization.editDepartment")}
                          title={t("organization.editDepartment")}
                          onClick={(event) => openDepartment(entry().item, event.currentTarget)}
                        />
                      </div>
                    </div>
                  )}
                </Show>
                <div class="flex flex-wrap items-center gap-2">
                  <input
                    class={`${control} flex-1`}
                    type="search"
                    aria-label={t("organization.search")}
                    placeholder={t("organization.search")}
                    value={state.query}
                    onInput={(event) => filter("query", event.currentTarget.value)}
                  />
                  <select
                    class={control}
                    aria-label={t("organization.source")}
                    value={state.source}
                    onChange={(event) => filter("source", event.currentTarget.value)}
                  >
                    <option value="">{t("organization.source")}</option>
                    <option value="built-in">{t("organization.builtIn")}</option>
                    <option value="custom">{t("organization.custom")}</option>
                  </select>
                  <Show when={state.group !== "platform" && data()?.rows.some((row) => row.suggestion)}>
                    <select
                      class={control}
                      aria-label={t("organization.classification")}
                      value={state.classification}
                      onChange={(event) => filter("classification", event.currentTarget.value)}
                    >
                      <option value="">{t("organization.classification")}</option>
                      <option value="suggested">{t("organization.hasSuggestion")}</option>
                      <option value="review">{t("organization.needsReview")}</option>
                      <option value="manual">{t("organization.manualAssignment")}</option>
                    </select>
                  </Show>
                  <Show when={rosterHasFilters()}>
                    <Button type="button" size="small" variant="ghost" onClick={clearRosterFilters}>
                      {t("organization.clearRosterFilters")}
                    </Button>
                  </Show>
                  <div
                    class="ml-auto flex flex-wrap items-center gap-x-2 text-ui-xs tabular-nums text-foreground-subtle"
                    role="status"
                  >
                    <span>
                      {t(state.group === "platform" ? "organization.platformCount" : "organization.employeeTotal", {
                        count: visible().length,
                      })}
                    </span>
                    <Show when={scopedRows().length !== visible().length}>
                      <span>{t("organization.scopeTotal", { count: scopedRows().length })}</span>
                    </Show>
                  </div>
                </div>
                <div role="status" class="text-ui-xs text-foreground-subtle empty:hidden">
                  <Show when={state.clearedSelectionCount}>
                    <span>{t("organization.selectionClearedByScope", { count: state.clearedSelectionCount })}</span>
                  </Show>
                </div>
                <Show when={state.selected.length}>
                  <div class="grid gap-2 rounded-lg border border-border bg-surface p-3 text-ui-xs">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="mr-auto font-semibold" role="status">
                        {t("organization.selected", { count: state.selected.length })}
                      </span>
                      <Show when={visible().length > page().length}>
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={state.busy || state.selected.length === visible().length}
                          onClick={() => updateSelection(visible().map((row) => row.id))}
                        >
                          {t("organization.selectMatching", { count: visible().length })}
                        </Button>
                      </Show>
                      <Button size="small" variant="ghost" disabled={state.busy} onClick={() => updateSelection([])}>
                        {t("organization.clearSelection")}
                      </Button>
                    </div>
                    <div class="flex flex-wrap items-center gap-2">
                      <select
                        class={`${control} max-w-full`}
                        aria-label={t("organization.target")}
                        value={state.department}
                        disabled={state.busy}
                        onChange={(event) => set({ department: event.currentTarget.value, confirmation: undefined })}
                      >
                        <option value={chooseDepartment} disabled>
                          {t("organization.chooseTarget")}
                        </option>
                        <option value="">{t("organization.unassigned")}</option>
                        <For each={departmentTree()}>
                          {(entry) => <option value={entry.item.id}>{entry.path}</option>}
                        </For>
                      </select>
                      <Button
                        size="small"
                        variant="primary"
                        disabled={state.busy || !batchEdits().length}
                        onClick={() => {
                          prepare(batchEdits())
                          queueMicrotask(() => confirmationPanel?.focus())
                        }}
                      >
                        {t("organization.preview")}
                      </Button>
                      <Show when={state.department !== chooseDepartment && batchEdits().length < state.selected.length}>
                        <span class="text-foreground-subtle">
                          {t("organization.unchangedBatch", { count: state.selected.length - batchEdits().length })}
                        </span>
                      </Show>
                    </div>
                  </div>
                </Show>
                <div
                  role="region"
                  aria-label={t("organization.rosterRegion")}
                  tabIndex={0}
                  ref={(element) => {
                    createEffect(() => {
                      page()
                      element.scrollTop = 0
                    })
                  }}
                  class="min-w-0 max-h-[min(32rem,55vh)] overflow-auto overscroll-contain rounded-lg border border-border [scrollbar-gutter:stable] focus-visible:outline-2"
                >
                  <table class="w-full min-w-[34rem] table-fixed text-left text-ui-xs">
                    <colgroup>
                      <col class="w-9" />
                      <col class="w-[30%]" />
                      <col />
                      <col class="w-[18%]" />
                      <col class="w-16" />
                      <col class="w-28" />
                    </colgroup>
                    <thead class="sticky top-0 z-10 bg-surface text-foreground-subtle shadow-sm">
                      <tr>
                        <th scope="col" class="p-2">
                          <Show when={state.group !== "platform"}>
                            <input
                              type="checkbox"
                              aria-label={t("organization.selectPage")}
                              checked={allOnPage()}
                              ref={(input) => {
                                createEffect(() => {
                                  input.indeterminate = selectedOnPage() > 0 && !allOnPage()
                                })
                              }}
                              disabled={state.busy || !page().length}
                              onChange={(event) => {
                                const ids = new Set(page().map((row) => row.id))
                                updateSelection(
                                  event.currentTarget.checked
                                    ? [...new Set([...state.selected, ...ids])]
                                    : state.selected.filter((id) => !ids.has(id)),
                                )
                              }}
                            />
                          </Show>
                        </th>
                        <th scope="col" class="p-2">
                          {t("expertCenter.directory.experts")}
                        </th>
                        <th scope="col" class="p-2">
                          {t("organization.position")}
                        </th>
                        <th scope="col" class="p-2">
                          {t("organization.department")}
                        </th>
                        <th scope="col" class="p-2">
                          {t("organization.source")}
                        </th>
                        <th scope="col" class="p-2">
                          {t("organization.classification")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <For
                        each={page()}
                        fallback={
                          <tr>
                            <td colSpan={6} class="p-4 text-center">
                              {t(
                                rosterHasFilters() && scopedRows().length
                                  ? "organization.noRosterMatches"
                                  : state.group === "platform"
                                    ? "organization.noPlatformRoles"
                                    : state.group === "unassigned"
                                      ? "organization.noUnassignedEmployees"
                                      : selectedDepartment()
                                        ? state.includeSubdepartments
                                          ? "organization.emptyDepartment"
                                          : "organization.noDirectEmployees"
                                        : "expertCenter.directory.empty",
                              )}
                            </td>
                          </tr>
                        }
                      >
                        {(row) => (
                          <tr class="border-t border-border transition-colors hover:bg-surface has-[:checked]:bg-surface">
                            <td class="p-2">
                              <Show when={!row.platform}>
                                <input
                                  type="checkbox"
                                  aria-label={row.name}
                                  checked={selected().has(row.id)}
                                  disabled={state.busy}
                                  onChange={(event) =>
                                    updateSelection(
                                      event.currentTarget.checked
                                        ? [...state.selected, row.id]
                                        : state.selected.filter((id) => id !== row.id),
                                    )
                                  }
                                />
                              </Show>
                            </td>
                            <td class="p-2">
                              <Show
                                when={!row.platform}
                                fallback={
                                  <div class="flex items-center gap-2.5">
                                    {employeeAvatar(row)}
                                    <span class="min-w-0 break-words">{row.name}</span>
                                  </div>
                                }
                              >
                                <button
                                  type="button"
                                  class="flex w-full items-center gap-2.5 rounded-md text-left font-semibold underline-offset-2 hover:underline focus-visible:outline-2"
                                  onClick={() => openEmployee(row)}
                                >
                                  {employeeAvatar(row)}
                                  <span class="min-w-0 break-words">{row.name}</span>
                                </button>
                              </Show>
                            </td>
                            <td class="break-words p-2 text-foreground-subtle">{row.assignment.position ?? "—"}</td>
                            <td class="break-words p-2">
                              {departments().find((department) => department.id === row.assignment.department)?.name ??
                                (row.platform ? "—" : t("organization.unassigned"))}
                            </td>
                            <td class="p-2">
                              {row.source === "built-in" ? t("organization.builtIn") : t("organization.custom")}
                            </td>
                            <td class="p-2">
                              <Show when={row.platform ? "platform" : row.suggestion?.status} fallback="—">
                                {(status) => (
                                  <span class="inline-block rounded-md bg-surface px-1.5 py-0.5 text-foreground-subtle">
                                    {t(classificationLabels[status()])}
                                  </span>
                                )}
                              </Show>
                            </td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                </div>
                <Show when={totalPages() > 1}>
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <span role="status" class="text-ui-xs tabular-nums text-foreground-subtle">
                      {t("organization.rosterPage", {
                        first: state.page * pageSize + 1,
                        last: Math.min((state.page + 1) * pageSize, visible().length),
                        total: visible().length,
                      })}
                    </span>
                    <div class="flex gap-2">
                      <Button
                        size="small"
                        variant="secondary"
                        disabled={state.page === 0}
                        onClick={() => set("page", state.page - 1)}
                      >
                        {t("organization.previous")}
                      </Button>
                      <Button
                        size="small"
                        variant="secondary"
                        disabled={state.page + 1 >= totalPages()}
                        onClick={() => set("page", state.page + 1)}
                      >
                        {t("organization.next")}
                      </Button>
                    </div>
                  </div>
                </Show>
                <Show when={state.confirmation}>
                  {(confirmation) => (
                    <div
                      ref={confirmationPanel}
                      role="region"
                      tabIndex={-1}
                      aria-labelledby="organization-confirmation-title"
                      class="grid scroll-m-4 gap-2 rounded-md border border-border p-2 text-ui-xs focus-visible:outline-2"
                    >
                      <strong id="organization-confirmation-title">
                        {t("organization.confirm", { count: confirmation().edits.length })}
                      </strong>
                      <ul class="max-h-52 overflow-y-auto">
                        <For each={confirmation().edits}>
                          {(edit) => {
                            const before = () => rowsByID().get(edit.id)?.assignment
                            return (
                              <li class="grid gap-2 border-t border-border py-2">
                                <div class="flex flex-wrap items-center justify-between gap-2">
                                  <strong>{rowsByID().get(edit.id)?.name ?? edit.id}</strong>
                                  <Show when={confirmation().suggestionLocale}>
                                    <Button
                                      size="small"
                                      variant="ghost"
                                      disabled={state.busy}
                                      onClick={() => removeEdit(edit.id)}
                                    >
                                      {t("organization.exclude")}
                                    </Button>
                                  </Show>
                                </div>
                                <Show when={edit.patch.department !== undefined}>
                                  <div>
                                    {t("organization.department")}: {departmentLabel(before()?.department)} →{" "}
                                    {departmentLabel(edit.patch.department)}
                                  </div>
                                  <Show when={confirmation().suggestionLocale}>
                                    <label class="grid gap-1">
                                      {t("organization.target")}
                                      <select
                                        class={control}
                                        value={edit.patch.department ?? ""}
                                        disabled={state.busy}
                                        onChange={(event) =>
                                          reviseEdit(edit.id, "department", event.currentTarget.value)
                                        }
                                      >
                                        <option value="">{t("organization.unassigned")}</option>
                                        <For each={departments()}>
                                          {(item) => <option value={item.id}>{item.name}</option>}
                                        </For>
                                        <For
                                          each={[...templateLabels.keys()].filter(
                                            (id) => !current().departments.some((item) => item.id === id),
                                          )}
                                        >
                                          {(id) => <option value={id}>{departmentLabel(id)}</option>}
                                        </For>
                                      </select>
                                    </label>
                                  </Show>
                                </Show>
                                <Show when={edit.patch.position !== undefined}>
                                  <div>
                                    {t("organization.position")}: {before()?.position || "—"} →{" "}
                                    {edit.patch.position || "—"}
                                  </div>
                                  <Show when={confirmation().suggestionLocale}>
                                    <label class="grid gap-1">
                                      {t("organization.targetPosition")}
                                      <input
                                        class={control}
                                        value={edit.patch.position ?? ""}
                                        maxLength={120}
                                        disabled={state.busy}
                                        onInput={(event) => reviseEdit(edit.id, "position", event.currentTarget.value)}
                                      />
                                    </label>
                                  </Show>
                                </Show>
                              </li>
                            )
                          }}
                        </For>
                      </ul>
                      <div class="flex gap-2">
                        <Button
                          size="small"
                          variant="primary"
                          disabled={state.busy}
                          onClick={() =>
                            void mutate(
                              () =>
                                api.apply(
                                  {
                                    directory: props.directory,
                                    batchID: confirmation().id,
                                    rosterVersion: confirmation().rosterVersion,
                                    revision: confirmation().revision,
                                    edits: confirmation().edits,
                                    suggestionLocale: confirmation().suggestionLocale,
                                  },
                                  options,
                                ),
                              true,
                            )
                          }
                        >
                          {t("organization.apply")}
                        </Button>
                        <Button
                          size="small"
                          variant="secondary"
                          disabled={state.busy}
                          onClick={() => set("confirmation", undefined)}
                        >
                          {t("common.cancel")}
                        </Button>
                      </div>
                    </div>
                  )}
                </Show>
                <Show when={batchHistory().length}>
                  <section
                    aria-labelledby="organization-history-title"
                    class="grid gap-2 rounded-lg border border-border bg-surface p-3"
                  >
                    <div class="flex items-center gap-2">
                      <Icon name="lu-clock" size="small" class="shrink-0 text-foreground-subtle" />
                      <h3
                        id="organization-history-title"
                        ref={historyHeading}
                        tabIndex={-1}
                        class="text-ui-xs font-semibold"
                      >
                        {t("organization.batchHistory")}
                      </h3>
                    </div>
                    <ul class="grid gap-1">
                      <For each={batchHistory().slice(0, state.historyLimit)}>
                        {(batch) => (
                          <li class="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2 text-ui-xs">
                            <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                              <span>{t("organization.batchEmployees", { count: Number(batch.count) })}</span>
                              <span class="text-foreground-subtle" title={batch.id}>
                                #{batch.id.slice(0, 8)}
                              </span>
                            </div>
                            <Show
                              when={!batch.undone}
                              fallback={<span class="text-foreground-subtle">{t("organization.batchUndone")}</span>}
                            >
                              <Button
                                size="small"
                                variant="secondary"
                                disabled={state.busy}
                                onClick={() => openUndo(batch.id)}
                              >
                                {t("organization.undo", { count: Number(batch.count) })}
                              </Button>
                            </Show>
                          </li>
                        )}
                      </For>
                    </ul>
                    <Show when={batchHistory().length > state.historyLimit}>
                      <Button
                        size="small"
                        variant="ghost"
                        class="justify-self-start"
                        onClick={() => set("historyLimit", state.historyLimit + 5)}
                      >
                        {t("organization.moreBatches")}
                      </Button>
                    </Show>
                  </section>
                </Show>
              </section>
            </div>
          )}
        </Show>
      </div>
    </Dialog>
  )
}
