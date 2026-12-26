import type { ExpertCardView, ExpertTeamCardView } from "@novaway/sdk/v2"
import { DropdownMenu } from "@novaway/ui/dropdown-menu"
import { HoverCard } from "@novaway/ui/hover-card"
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
import { shouldShowTeamModeAddMenu } from "./prompt-input/add-menu.logic"
import { promptMenuIconColors } from "./prompt-input/icon-colors"

type SelectableExpertView = ExpertCardView & { autoEligible?: boolean }

function TeamOption(props: {
  kind: "auto" | "off" | "expert" | "team"
  name: string
  description: string
  autoEligible?: boolean
  selected: boolean
  inAddMenu?: boolean
  onSelect: () => void
}) {
  const language = useLanguage()
  const content = () => (
    <>
      {props.kind === "expert" || props.kind === "team" ? (
        <ExecutorAvatar kind={props.kind} name={props.name} class="size-6 max-h-6 max-w-6 shrink-0 rounded-md" />
      ) : (
        <span class="grid size-6 shrink-0 place-items-center">
          <Icon name={props.kind === "auto" ? "lu-zap" : "lu-users"} size="small" />
        </span>
      )}
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-1.5">
          <span class="truncate text-13-semibold text-foreground" title={props.name}>
            {props.name}
          </span>
          <Show when={props.kind === "auto"}>
            <span class="shrink-0 text-11-regular text-foreground-subtle">{language.t("team.mode.defaultTag")}</span>
          </Show>
        </div>
        <div class="flex items-center gap-1.5 text-11-regular text-foreground-subtle">
          <span classList={{ truncate: props.kind === "expert" || props.kind === "team" }}>{props.description}</span>
          <Show when={props.autoEligible}>
            <span class="shrink-0">· {language.t("team.mode.autoTag")}</span>
          </Show>
        </div>
      </div>
      <Show when={props.selected}>
        <Icon name="check" size="small" class="team-mode-check" />
      </Show>
    </>
  )
  if (props.inAddMenu) {
    return (
      <button type="button" class="add-menu-row" data-selected={props.selected || undefined} onClick={props.onSelect}>
        {content()}
      </button>
    )
  }
  return (
    <DropdownMenu.Item onSelect={props.onSelect} data-selected={props.selected || undefined}>
      {content()}
    </DropdownMenu.Item>
  )
}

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
  addMenuOpen?: boolean
  onAddMenuOpenChange?: (open: boolean) => void
  onOpenTeamPage?: () => void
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

  const triggerContent = () => (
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
      <span data-slot="add-menu-icon" class="grid size-5 shrink-0 place-items-center">
        <Icon name="lu-users" size="small" style={{ color: promptMenuIconColors.blue }} />
      </span>
      <span class="min-w-0 flex-1">
        <span class="block text-13-medium text-foreground">{language.t("team.run.tool.title")}</span>
        <span data-slot="team-mode-label" class="block truncate text-11-regular text-foreground-subtle">
          {label()}
        </span>
      </span>
      <Icon name="chevron-right" size="small" />
    </Show>
  )

  const handleOpenChange = (open: boolean) => {
    if (open) {
      setQuery("")
      void loadExecutors()
    }
    if (props.inAddMenu) props.onAddMenuOpenChange?.(open)
  }

  const teamMenuContent = () => (
    <>
      <label class="mx-0.5 mt-0.5 mb-1 flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border-weak-base bg-surface px-2 focus-within:border-border-focus">
        <Icon name="magnifying-glass" size="small" />
        <input
          value={query()}
          placeholder={language.t("team.mode.searchExpert")}
          aria-label={language.t("team.mode.searchExpert")}
          class="h-full min-w-0 flex-1 bg-transparent text-12-regular text-foreground outline-none placeholder:text-foreground-subtlest"
          onInput={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={(event) => event.stopPropagation()}
        />
      </label>
      <div class="add-menu-scroll min-h-0 max-h-[min(420px,64vh)]">
        <Show when={catalogLoading() && teams().length === 0 && employees().length === 0}>
          <div class="px-2 py-3 text-center text-11-regular text-foreground-subtlest">
            {language.t("common.loading")}
          </div>
        </Show>
        <Show when={!catalogLoading() && !catalogFailed() && teams().length === 0 && employees().length === 0}>
          <div
            role="status"
            class="mx-1 rounded-lg border border-border bg-surface px-3 py-2.5 text-11-regular leading-4 text-foreground-subtle"
          >
            {language.t("team.mode.emptyCatalog")}
          </div>
        </Show>
        <Show when={catalogFailed()}>
          <div role="alert" class="mx-1 flex items-center justify-between gap-2 rounded-lg bg-critical/5 px-2.5 py-2">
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
        <TeamOption
          kind="auto"
          name={language.t("team.mode.auto")}
          description={language.t("team.mode.autoDescription")}
          selected={current().mode === "auto"}
          inAddMenu={props.inAddMenu}
          onSelect={() => apply({ mode: "auto", teamIDs: [] })}
        />
        <TeamOption
          kind="off"
          name={language.t("team.mode.off")}
          description={language.t("team.mode.offDescription")}
          selected={current().mode === "off"}
          inAddMenu={props.inAddMenu}
          onSelect={() => apply(TEAM_MODE_OFF)}
        />
        <Show when={filteredEmployees().length > 0}>
          <div class="team-mode-heading">
            {language.t("team.mode.experts")} {filteredEmployees().length}
          </div>
          <For each={filteredEmployees()}>
            {(employee) => (
              <TeamOption
                kind="expert"
                name={employee.name}
                description={employee.role ?? language.t("team.mode.expert")}
                autoEligible={employee.autoEligible}
                selected={current().employeeID === employee.id}
                inAddMenu={props.inAddMenu}
                onSelect={() => selectEmployee(employee)}
              />
            )}
          </For>
        </Show>
        <Show when={filteredTeams().length > 0}>
          <div class="team-mode-heading">
            {language.t("team.mode.teams")} {filteredTeams().length}
          </div>
          <For each={filteredTeams()}>
            {(team) => (
              <TeamOption
                kind="team"
                name={team.name}
                description={language.t("team.memberCount", { count: team.memberCount })}
                autoEligible={team.autoEligible}
                selected={current().teamIDs.includes(team.id)}
                inAddMenu={props.inAddMenu}
                onSelect={() => toggleTeam(team)}
              />
            )}
          </For>
        </Show>
        <Show when={query().trim().length > 0 && filteredTeams().length === 0 && filteredEmployees().length === 0}>
          <div role="status" class="px-2 py-3 text-center text-11-regular text-foreground-subtlest">
            {language.t("team.mode.noSearchResults")}
          </div>
        </Show>
      </div>
      <Show when={props.inAddMenu && props.onOpenTeamPage}>
        <div class="mt-1 border-t border-border-weak-base pt-1">
          <button type="button" data-action="team.open" class="add-menu-row" onClick={() => props.onOpenTeamPage?.()}>
            <span data-slot="add-menu-icon" class="grid size-5 shrink-0 place-items-center">
              <Icon name="lu-users" size="small" style={{ color: promptMenuIconColors.blue }} />
            </span>
            <span class="min-w-0 flex-1">
              <span class="block text-13-medium text-foreground">{language.t("team.mode.more")}</span>
              <span class="block text-11-regular text-foreground-subtle">
                {language.t("team.mode.moreDescription")}
              </span>
            </span>
            <Icon name="chevron-right" size="small" />
          </button>
        </div>
      </Show>
    </>
  )

  const triggerClass = () =>
    props.inAddMenu
      ? "add-menu-row"
      : "flex h-7 items-center gap-1.5 rounded-[8px] px-2 text-12-medium transition-colors hover:bg-hover"
  const triggerProps = {
    type: "button" as const,
    "data-action": "prompt-team-mode",
    class: triggerClass(),
    "aria-label": `${language.t("team.mode.label")}: ${label()}`,
    title: label(),
    onPointerDown: (event: PointerEvent & { currentTarget: HTMLButtonElement }) => {
      // 窄窗口里子菜单会覆盖入口，松开鼠标时不能顺带选中下方的员工。
      if (props.inAddMenu && event.button === 0 && event.pointerType !== "touch") {
        event.currentTarget.setPointerCapture(event.pointerId)
      }
    },
  }

  return (
    <Show
      when={
        canConfigure() &&
        shouldShowTeamModeAddMenu({
          inAddMenu: props.inAddMenu,
          switchedOn: switchedOn(),
          teams: teams().length,
          employees: employees().length,
          active: active(),
          failed: catalogFailed(),
        })
      }
    >
      <div data-component="team-mode-select" class={props.inAddMenu ? "w-full" : "flex items-center gap-1.5"}>
        <Show
          when={props.inAddMenu}
          fallback={
            <DropdownMenu gutter={4} placement="top-end" onOpenChange={handleOpenChange}>
              <DropdownMenu.Trigger {...triggerProps} as="button">
                {triggerContent()}
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content ref={props.contentRef} class="add-menu-panel team-mode-menu">
                  {teamMenuContent()}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu>
          }
        >
          <HoverCard
            placement="right-start"
            gutter={12}
            openDelay={120}
            closeDelay={180}
            open={props.addMenuOpen}
            onOpenChange={handleOpenChange}
            contentRef={props.contentRef}
            class="add-menu-panel add-menu-flyout team-mode-menu"
            trigger={<button {...triggerProps}>{triggerContent()}</button>}
          >
            <div class="team-mode-flyout-body">{teamMenuContent()}</div>
          </HoverCard>
        </Show>
      </div>
    </Show>
  )
}
