import type { ExpertCardView, ExpertTeamCardView } from "@novaway/sdk/v2"
import { DropdownMenu } from "@novaway/ui/dropdown-menu"
import { Icon } from "@novaway/ui/icon"
import { showToast } from "@novaway/ui/toast"
import { createEffect, createMemo, createSignal, For, onMount, Show, type Component } from "solid-js"
import { useLanguage } from "@/context/language"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { TeamSelection, TEAM_MODE_OFF, type TeamMode, type TeamSelectionValue } from "@/context/team-selection"
import { ExecutorAvatar } from "@/components/executor-avatar"
import {
  assertSessionUpdateSucceeded,
  teamModeCurrentSelection,
  teamModeDefault,
} from "@/components/team-mode-select.logic"

type SelectableExpertView = ExpertCardView & { autoEligible?: boolean }

const sameIDs = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join(",") === [...b].sort().join(",")

/**
 * 输入框里的团队选择器（§4.2–4.3 的团队侧）。
 *
 * 写的是会话字段 `teamMode` / `teamIDs`，内核据此决定注入哪份团队目录、
 * `team_run` 接受谁；界面不另存一份「用户选了什么」，避免两侧漂移。
 *
 * 三个状态：
 * - 不选：用户明确要求主助手直接处理；
 * - 指定：点名的团队或专家可以直接派发；
 * - Auto：主助手按任务需要自行选择专家团队，低风险只读派发自动继续，涉及写入或
 *   外部副作用时才要求用户批准。
 * 没有团队可选的目录不显示这个入口，footer 不该出现一个永远点不出东西的按钮。
 */
export const TeamModeSelect: Component<{
  sessionID?: string
  inAddMenu?: boolean
  contentRef?: (element: HTMLElement) => void
}> = (props) => {
  const sdk = useSDK()
  const sync = useSync()
  const language = useLanguage()

  const [teams, setTeams] = createSignal<ExpertTeamCardView[]>([])
  const [employees, setEmployees] = createSignal<SelectableExpertView[]>([])
  const [catalogFailed, setCatalogFailed] = createSignal(false)
  const [catalogLoading, setCatalogLoading] = createSignal(false)
  // 总控开关（§13.1）：关闭时入口整个隐藏，而不是点进去才发现派发不了。
  const [switchedOn, setSwitchedOn] = createSignal(true)
  const [query, setQuery] = createSignal("")
  const [optimistic, setOptimistic] = createSignal<{ sessionID?: string; value: TeamSelectionValue } | undefined>(
    undefined,
  )
  let selectionRevision = 0
  let selectionQueue = Promise.resolve(true)

  const info = createMemo(() => (props.sessionID ? sync.session.get(props.sessionID) : undefined))

  const canConfigure = () => {
    if (!props.sessionID) return true
    const session = info()
    return !!session && session.scope !== "global" && !session.parentID && !session.runID
  }

  /**
   * 会话上真实的团队选择；新会话默认走 Auto，符合「先说目标，系统按需协作」模型。
   * 即使员工目录尚未加载，也先把默认选择写入待定槽位，避免首条消息抢在目录请求前创建会话。
   */
  const stored = createMemo<TeamSelectionValue>(() => {
    if (!props.sessionID) {
      const pending = TeamSelection.pending(sdk.directory)
      if (pending) return pending
      return { mode: "auto", teamIDs: [] }
    }
    const mode = (info()?.teamMode ?? "off") as TeamMode
    return {
      mode,
      teamIDs: [...(info()?.teamIDs ?? [])],
      ...(info()?.employeeID ? { employeeID: info()!.employeeID } : {}),
    }
  })

  // 内核值追上刚点的那一档后就把乐观值撤掉，避免它一直盖住真实值。
  createEffect(() => {
    const next = optimistic()
    if (!next) return
    if (next.sessionID !== props.sessionID) {
      setOptimistic(undefined)
      return
    }
    const live = stored()
    if (
      next.value.mode === live.mode &&
      next.value.employeeID === live.employeeID &&
      sameIDs(next.value.teamIDs, live.teamIDs)
    )
      setOptimistic(undefined)
  })

  const current = () =>
    teamModeCurrentSelection({ sessionID: props.sessionID, optimistic: optimistic(), stored: stored() })
  const selectedTeams = () => teams().filter((team) => current().teamIDs.includes(team.id))
  const selectedEmployee = () => employees().find((employee) => employee.id === current().employeeID)
  const filteredTeams = createMemo(() => {
    const needle = query().trim().toLocaleLowerCase()
    if (!needle) return teams()
    return teams().filter((team) =>
      [team.name, team.description ?? "", ...team.capabilities].join(" ").toLocaleLowerCase().includes(needle),
    )
  })
  const filteredEmployees = createMemo(() => {
    const needle = query().trim().toLocaleLowerCase()
    if (!needle) return employees()
    return employees().filter((employee) =>
      [employee.name, employee.role ?? "", employee.category ?? "", employee.description ?? ""]
        .join(" ")
        .toLocaleLowerCase()
        .includes(needle),
    )
  })

  // 首条消息创建会话时也必须写入 Auto；不要等员工目录异步加载完，否则快速发送会落成 off。
  createEffect(() => {
    if (props.sessionID) return
    const enabled = switchedOn()
    const pending = TeamSelection.pending(sdk.directory)
    if (!pending || (!enabled && pending.mode !== "off")) {
      TeamSelection.setPending(sdk.directory, { mode: teamModeDefault(enabled), teamIDs: [] })
    }
  })

  const label = () => {
    const value = current()
    if (value.mode === "auto") return language.t("team.mode.auto")
    if (value.employeeID) return selectedEmployee()?.name ?? language.t("team.mode.expert")
    if (value.mode === "selected") {
      const picked = selectedTeams()
      if (picked.length === 1) return picked[0].name
      if (picked.length > 1) return language.t("team.mode.selectedCount", { count: picked.length })
      return language.t("team.mode.selected")
    }
    return language.t("team.mode.off")
  }

  const active = () => current().mode !== "off"

  const apply = (next: TeamSelectionValue) => {
    if (!props.sessionID) {
      TeamSelection.setPending(sdk.directory, next)
      setOptimistic(undefined)
      return
    }
    const revision = ++selectionRevision
    const sessionID = props.sessionID
    const directory = sdk.directory
    setOptimistic({ sessionID, value: next })
    const update = selectionQueue.then(async () => {
      if (revision !== selectionRevision) return true
      try {
        const result = await sdk.client.session.update({
          directory,
          sessionID,
          teamMode: next.mode,
          ...(next.mode === "selected" ? { teamIDs: next.teamIDs } : {}),
          ...(next.employeeID ? { employeeID: next.employeeID } : { employeeID: undefined }),
        })
        assertSessionUpdateSucceeded(result)
        return true
      } catch {
        if (revision !== selectionRevision) return true
        setOptimistic(undefined)
        showToast({ title: language.t("team.mode.saveFailed"), variant: "error" })
        return false
      }
    })
    selectionQueue = TeamSelection.trackSessionUpdate(directory, sessionID, update)
  }

  const toggleTeam = (team: ExpertTeamCardView) => {
    const picked = current().teamIDs
    const next = picked.includes(team.id) ? picked.filter((id) => id !== team.id) : [...picked, team.id]
    apply(next.length ? { mode: "selected", teamIDs: next } : TEAM_MODE_OFF)
  }

  const selectEmployee = (employee: ExpertCardView) => {
    apply({ mode: "selected", teamIDs: [], employeeID: employee.id })
  }

  let catalogRevision = 0
  let catalogRequest: Promise<void> | undefined
  const loadExecutors = () => {
    if (catalogRequest) return catalogRequest
    const revision = ++catalogRevision
    setCatalogLoading(true)
    const request = Promise.allSettled([
      sdk.client.expertCenter.teams({ directory: sdk.directory }),
      sdk.client.expertCenter.experts({ directory: sdk.directory }),
    ])
      .then(([teamResult, expertResult]) => {
        if (revision !== catalogRevision) return
        const teamsLoaded = teamResult.status === "fulfilled" && teamResult.value.data !== undefined
        const employeesLoaded = expertResult.status === "fulfilled" && expertResult.value.data !== undefined
        setCatalogFailed(!teamsLoaded || !employeesLoaded)
        if (teamResult.status === "fulfilled" && teamResult.value.data) setTeams(teamResult.value.data)
        if (expertResult.status === "fulfilled" && expertResult.value.data) {
          setEmployees(expertResult.value.data.filter((employee) => employee.available))
        }
      })
      .finally(() => {
        if (revision !== catalogRevision) return
        setCatalogLoading(false)
        catalogRequest = undefined
      })
    catalogRequest = request
    return request
  }

  onMount(() => {
    loadExecutors()
    void sdk.client.kernel
      .capabilities({ directory: sdk.directory })
      .then((result) => {
        const feature = (result.data?.features ?? []).find((item) => item.id === "team_orchestration")
        // 老版本内核不报这一项：按开启处理，不因为版本落后就把入口藏掉。
        setSwitchedOn(feature ? feature.enabled : true)
      })
      .catch(() => setSwitchedOn(true))
  })

  return (
    <Show
      when={
        canConfigure() && switchedOn() && (teams().length > 0 || employees().length > 0 || active() || catalogFailed())
      }
    >
      <div data-component="team-mode-select" class={props.inAddMenu ? "w-full" : "flex items-center gap-1.5"}>
        <DropdownMenu
          gutter={4}
          placement={props.inAddMenu ? "right-start" : "top-end"}
          onOpenChange={(open) => {
            if (!open) return
            setQuery("")
            void loadExecutors()
          }}
        >
          <DropdownMenu.Trigger
            as="button"
            type="button"
            data-action="prompt-team-mode"
            class={
              props.inAddMenu
                ? "flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left transition-colors hover:bg-hover"
                : "flex h-7 items-center gap-1.5 rounded-[8px] px-2 text-12-medium transition-colors hover:bg-hover"
            }
            aria-label={`${language.t("team.mode.label")}: ${label()}`}
            title={label()}
          >
            <Show
              when={props.inAddMenu}
              fallback={
                <>
                  <Icon
                    name="lu-users"
                    size="small"
                    class={`shrink-0 ${active() ? "text-icon-interactive-base" : "text-foreground-subtle"}`}
                  />
                  <span
                    data-slot="team-mode-label"
                    class={`max-w-24 truncate ${active() ? "text-foreground" : "text-foreground-subtle"}`}
                    style={{ "font-weight": "var(--font-weight-semibold)" }}
                  >
                    {label()}
                  </span>
                  <Icon name="chevron-down" size="small" class="shrink-0 text-foreground-subtle" />
                </>
              }
            >
              <span class="mt-0.5 grid size-6 shrink-0 place-items-center rounded-[6px] bg-surface text-interactive-base">
                <Icon name="lu-users" size="small" />
              </span>
              <span class="min-w-0 flex-1">
                <span class="block text-13-medium text-foreground">{language.t("team.run.tool.title")}</span>
                <span data-slot="team-mode-label" class="mt-0.5 block truncate text-11-regular text-foreground-subtle">
                  {label()}
                </span>
              </span>
              <Icon name="chevron-right" size="small" class="mt-1 shrink-0 text-foreground-subtlest" />
            </Show>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              ref={props.contentRef}
              style={{ "min-width": "288px", "max-height": "min(480px, 70vh)", overflow: "auto" }}
            >
              <div class="px-2 pb-1.5">
                <input
                  value={query()}
                  placeholder={language.t("team.mode.searchExpert")}
                  aria-label={language.t("team.mode.searchExpert")}
                  class="h-8 w-full rounded-md border border-border bg-background px-2 text-12-regular text-foreground outline-none placeholder:text-foreground-subtlest focus:border-border-focus"
                  onInput={(event) => setQuery(event.currentTarget.value)}
                  onKeyDown={(event) => event.stopPropagation()}
                />
              </div>
              <Show when={!catalogLoading() && !catalogFailed() && teams().length === 0 && employees().length === 0}>
                <div
                  role="status"
                  class="mx-2 mb-1 rounded-md bg-surface px-2 py-1.5 text-11-regular leading-4 text-foreground-subtle"
                >
                  {language.t("team.mode.emptyCatalog")}
                </div>
              </Show>
              <Show when={catalogFailed()}>
                <div
                  role="alert"
                  class="mx-2 mb-1 flex items-center justify-between gap-2 rounded-md bg-critical/5 px-2 py-1.5"
                >
                  <span class="text-11-regular text-critical-base">{language.t("team.mode.catalogLoadFailed")}</span>
                  <button
                    type="button"
                    class="shrink-0 text-11-medium text-foreground underline underline-offset-2"
                    disabled={catalogLoading()}
                    onClick={(event) => {
                      event.stopPropagation()
                      void loadExecutors()
                    }}
                  >
                    {language.t(catalogLoading() ? "workbench.loading" : "team.mode.catalogRetry")}
                  </button>
                </div>
              </Show>
              <DropdownMenu.Item onSelect={() => apply(TEAM_MODE_OFF)}>
                <div class="flex w-full items-start gap-2.5">
                  <Icon name="lu-users" size="small" class="mt-0.5 shrink-0 text-foreground-subtle" />
                  <div class="flex min-w-0 flex-1 flex-col">
                    <span class="text-13-medium text-foreground">{language.t("team.mode.off")}</span>
                    <span class="text-11-regular leading-4 text-foreground-subtle">
                      {language.t("team.mode.offDescription")}
                    </span>
                  </div>
                  <Show when={current().mode === "off"}>
                    <Icon name="check" size="small" class="mt-0.5 shrink-0 text-foreground" />
                  </Show>
                </div>
              </DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => apply({ mode: "auto", teamIDs: [] })}>
                <div class="flex w-full items-start gap-2.5">
                  <Icon name="lu-zap" size="small" class="mt-0.5 shrink-0 text-icon-interactive-base" />
                  <div class="flex min-w-0 flex-1 flex-col">
                    <span class="text-13-medium text-foreground">{language.t("team.mode.auto")}</span>
                    <span class="text-11-regular leading-4 text-foreground-subtle">
                      {language.t("team.mode.autoDescription")}
                    </span>
                  </div>
                  <Show when={current().mode === "auto"}>
                    <Icon name="check" size="small" class="mt-0.5 shrink-0 text-foreground" />
                  </Show>
                </div>
              </DropdownMenu.Item>
              <Show when={filteredEmployees().length > 0}>
                <div class="px-2 pt-1.5 pb-1 text-11-regular leading-4 text-foreground-subtlest">
                  {language.t("team.mode.experts")}
                </div>
                <For each={filteredEmployees()}>
                  {(employee) => (
                    <DropdownMenu.Item onSelect={() => selectEmployee(employee)}>
                      <div class="flex w-full items-start gap-2.5">
                        <ExecutorAvatar kind="expert" name={employee.name} class="mt-0.5 size-6 shrink-0 rounded-md" />
                        <div class="flex min-w-0 flex-1 flex-col">
                          <span class="flex min-w-0 items-center gap-1.5">
                            <span class="truncate text-13-medium text-foreground">{employee.name}</span>
                            <Show when={employee.autoEligible}>
                              <span class="shrink-0 rounded bg-surface px-1 py-px text-10-medium text-foreground-subtlest">
                                {language.t("team.mode.autoTag")}
                              </span>
                            </Show>
                          </span>
                          <span class="truncate text-11-regular leading-4 text-foreground-subtle">
                            {employee.role ?? language.t("team.mode.expert")}
                          </span>
                        </div>
                        <Show when={current().employeeID === employee.id}>
                          <Icon name="check" size="small" class="mt-0.5 shrink-0" />
                        </Show>
                      </div>
                    </DropdownMenu.Item>
                  )}
                </For>
              </Show>
              <Show when={filteredTeams().length > 0}>
                <div class="px-2 pt-1.5 pb-1 text-11-regular leading-4 text-foreground-subtlest">
                  {language.t("team.mode.selectedHint")}
                </div>
              </Show>
              <For each={filteredTeams()}>
                {(team) => (
                  <DropdownMenu.Item onSelect={() => toggleTeam(team)}>
                    <div class="flex w-full items-start gap-2.5">
                      <ExecutorAvatar kind="team" name={team.name} class="mt-0.5 size-6 shrink-0 rounded-md" />
                      <div class="flex min-w-0 flex-1 flex-col">
                        <span class="flex items-center gap-1.5 truncate text-13-medium text-foreground">
                          {team.name}
                          <Show when={team.autoEligible}>
                            <span class="rounded bg-surface px-1 py-px text-10-medium text-foreground-subtlest">
                              {language.t("team.mode.autoTag")}
                            </span>
                          </Show>
                        </span>
                        <span class="truncate text-11-regular leading-4 text-foreground-subtle">
                          {language.t("team.memberCount", { count: team.memberCount })}
                        </span>
                      </div>
                      <Show when={current().teamIDs.includes(team.id)}>
                        <Icon name="check" size="small" class="mt-0.5 shrink-0" />
                      </Show>
                    </div>
                  </DropdownMenu.Item>
                )}
              </For>
              <Show
                when={query().trim().length > 0 && filteredTeams().length === 0 && filteredEmployees().length === 0}
              >
                <div role="status" class="px-2 py-2 text-11-regular text-foreground-subtle">
                  {language.t("team.mode.noSearchResults")}
                </div>
              </Show>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu>
      </div>
    </Show>
  )
}
