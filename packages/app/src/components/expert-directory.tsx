import { Button } from "@novaway/ui/button"
import { Icon } from "@novaway/ui/icon"
import { createMemo, createSignal, For, onCleanup, onMount, Show, type Component } from "solid-js"
import { ExpertCard, type ExpertCardView } from "@/components/expert-card"
import { ExpertTeamCard, type ExpertTeamCardView } from "@/components/expert-team-card"
import { ExecutorAvatar } from "@/components/executor-avatar"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"

type DirectorySection = "all" | "teams" | "experts"
type ExecutorKind = "teams" | "experts"
type Selected = {
  kind: ExecutorKind
  id: string
  name: string
  team?: ExpertTeamCardView
  expert?: ExpertCardView
}

/** User-facing catalog for choosing a capability before starting a conversation. */
export const ExpertDirectory: Component<{
  directory: string
  initialSection?: DirectorySection
  onBack: () => void
  onManage: (onChanged: () => void) => void
  onCreateTeam?: (onChanged: () => void) => void
  onEditTeam?: (teamID: string, onChanged: () => void) => void
  onOpenSession?: (sessionID: string) => void
}> = (props) => {
  const sdk = useGlobalSDK()
  const language = useLanguage()
  const t = (key: string, vars?: Record<string, unknown>) => language.t(key as never, vars as never)
  const [section, setSection] = createSignal<DirectorySection>(props.initialSection ?? "all")
  const [teams, setTeams] = createSignal<ExpertTeamCardView[]>([])
  const [experts, setExperts] = createSignal<ExpertCardView[]>([])
  const [query, setQuery] = createSignal("")
  const [department, setDepartment] = createSignal("")
  const [loading, setLoading] = createSignal(true)
  const [starting, setStarting] = createSignal<string>()
  const [selected, setSelected] = createSignal<Selected>()
  const [loadFailures, setLoadFailures] = createSignal<ExecutorKind[]>([])
  const [launchFailed, setLaunchFailed] = createSignal(false)
  let search!: HTMLInputElement
  let loadRevision = 0
  let disposed = false
  onCleanup(() => {
    disposed = true
  })

  const [detailsTrigger, setDetailsTrigger] = createSignal<HTMLElement>()
  const openDetails = (item: Selected, trigger: HTMLElement) => {
    setDetailsTrigger(trigger)
    setSelected(item)
  }
  const closeDetails = () => {
    const trigger = detailsTrigger()
    setSelected(undefined)
    setDetailsTrigger(undefined)
    if (trigger?.isConnected) trigger.focus({ preventScroll: true })
  }

  const load = async () => {
    if (disposed) return
    const revision = ++loadRevision
    setLoading(true)
    try {
      const [teamResult, expertResult] = await Promise.allSettled([
        sdk.client.expertCenter.teams({ directory: props.directory }, { throwOnError: true }),
        sdk.client.expertCenter.experts({ directory: props.directory }, { throwOnError: true }),
      ])
      if (disposed || revision !== loadRevision) return
      const failures: ExecutorKind[] = []
      if (teamResult.status === "fulfilled" && teamResult.value.data) {
        setTeams(
          teamResult.value.data.map((team) => ({
            ...team,
            memberCount: typeof team.memberCount === "number" ? team.memberCount : team.memberPreview.length,
          })),
        )
      } else failures.push("teams")
      if (expertResult.status === "fulfilled" && expertResult.value.data) setExperts(expertResult.value.data)
      else failures.push("experts")
      setLoadFailures(failures)
    } finally {
      if (!disposed && revision === loadRevision) setLoading(false)
    }
  }

  const finishCreation = (kind: ExecutorKind) => {
    if (disposed) return
    if (section() !== "all") setSection(kind)
    setQuery("")
    void load()
  }

  const filteredTeams = createMemo(() => {
    const needle = query().trim().toLocaleLowerCase()
    return teams().filter((team) =>
      [team.name, team.description ?? "", ...team.capabilities].join(" ").toLocaleLowerCase().includes(needle),
    )
  })

  const departments = createMemo(() =>
    [
      ...new Map(
        experts().flatMap((expert) => (expert.department ? [[expert.department.id, expert.department] as const] : [])),
      ).values(),
    ].sort((a, b) => a.name.localeCompare(b.name)),
  )
  const departmentFilter = createMemo(() =>
    departments().some((item) => item.id === department()) ? department() : "",
  )
  const filteredExperts = createMemo(() => {
    const needle = query().trim().toLocaleLowerCase()
    return experts().filter(
      (expert) =>
        (!departmentFilter() || expert.department?.id === departmentFilter()) &&
        [
          expert.name,
          expert.position,
          expert.role,
          expert.department?.name,
          expert.description,
          ...(expert.capabilities ?? []),
        ]
          .join(" ")
          .toLocaleLowerCase()
          .includes(needle),
    )
  })
  const startConversation = async (kind: ExecutorKind, id: string, name: string) => {
    if (!props.onOpenSession || starting()) return
    if (kind === "experts" && !experts().some((expert) => expert.id === id && expert.available !== false)) return
    setStarting(id)
    setLaunchFailed(false)
    try {
      const created = await sdk.client.session.create(
        {
          directory: props.directory,
          title: t("expertCenter.directory.conversationTitle", { name }),
          ...(kind === "teams" ? { teamMode: "selected", teamIDs: [id] } : { expertID: id }),
        },
        { throwOnError: true },
      )
      const sessionID = created.data?.id
      if (!sessionID) throw new Error(t("workbench.sessionCreateFailed"))
      if (disposed) return
      setSelected(undefined)
      props.onOpenSession(sessionID)
    } catch {
      if (!disposed) setLaunchFailed(true)
    } finally {
      setStarting(undefined)
    }
  }

  onMount(() => {
    void load()
  })

  const count = () =>
    section() === "teams"
      ? filteredTeams().length
      : section() === "experts"
        ? filteredExperts().length
        : filteredTeams().length + filteredExperts().length

  const launchError = () => (
    <Show when={launchFailed()}>
      <div role="alert" class="mb-3 rounded-lg border border-border bg-surface px-3 py-2 text-ui-xs text-critical-base">
        {t("workbench.sessionCreateFailed")}
      </div>
    </Show>
  )

  return (
    <div
      data-component="expert-directory"
      data-workbench="teams"
      class="@container relative flex h-full min-h-0 min-w-0 flex-col bg-background"
    >
      <header inert={!!selected()} data-wb="topbar" class="shrink-0 border-b border-border px-4 py-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex min-w-0 items-center gap-2">
            <Button variant="ghost" size="small" aria-label={t("common.goBack")} onClick={props.onBack}>
              <Icon name="arrow-left" size="small" />
            </Button>
            <span data-wb="page-icon">
              <Icon name="lu-users" />
            </span>
            <div class="min-w-0">
              <h1>{t("expertCenter.directory.title")}</h1>
              <p class="text-12-regular text-foreground-subtle">{t("expertCenter.directory.hint")}</p>
            </div>
          </div>
          <div class="flex items-center gap-1">
            <Button
              variant="primary"
              size="small"
              data-action="expert-directory-create-team"
              title={t("expertCenter.directory.createTeam")}
              aria-label={t("expertCenter.directory.createTeam")}
              onClick={() => props.onCreateTeam?.(() => finishCreation("teams"))}
            >
              <Icon name="lu-users" size="small" />
              <span class="hidden @3xl:inline">{t("expertCenter.directory.createTeam")}</span>
            </Button>
            <Button
              variant="ghost"
              size="small"
              title={t("expertCenter.directory.refresh")}
              aria-label={t("expertCenter.directory.refresh")}
              disabled={loading()}
              onClick={() => void load()}
            >
              <Icon name="refresh" size="small" class={loading() ? "animate-spin" : undefined} />
            </Button>
            <Button
              variant="ghost"
              size="small"
              data-action="expert-directory-manage"
              title={t("expertCenter.directory.manageExperts")}
              aria-label={t("expertCenter.directory.manageExperts")}
              onClick={() => props.onManage(() => void load())}
            >
              <Icon name="settings-gear" size="small" />
              <span class="hidden @3xl:inline">{t("expertCenter.directory.manageExperts")}</span>
            </Button>
          </div>
        </div>
      </header>
      <div inert={!!selected()} data-wb="directory-tools" class="flex shrink-0 flex-wrap items-center gap-3">
        <div
          data-wb="segments"
          class="max-w-full overflow-x-auto"
          role="tablist"
          aria-label={t("expertCenter.directory.title")}
          onKeyDown={(event) => {
            const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
            const index = tabs.findIndex((tab) => tab === event.target)
            const next = {
              ArrowLeft: (index + tabs.length - 1) % tabs.length,
              ArrowRight: (index + 1) % tabs.length,
              Home: 0,
              End: tabs.length - 1,
            }[event.key]
            if (index < 0 || next === undefined) return
            event.preventDefault()
            tabs[next].click()
            tabs[next].focus()
          }}
        >
          <For
            each={
              [
                ["all", "expertCenter.directory.all", teams().length + experts().length],
                ["teams", "expertCenter.directory.teams", teams().length],
                ["experts", "expertCenter.directory.experts", experts().length],
              ] as const
            }
          >
            {([value, label, total]) => (
              <button
                type="button"
                role="tab"
                aria-selected={section() === value}
                tabIndex={section() === value ? 0 : -1}
                onClick={() => {
                  setSection(value)
                  if (value !== "experts") setDepartment("")
                }}
              >
                <span>{t(label)}</span>
                <span
                  class="tabular-nums"
                  classList={{
                    "text-icon-interactive-base": section() === value,
                    "text-foreground-subtlest": section() !== value,
                  }}
                >
                  {total}
                </span>
              </button>
            )}
          </For>
        </div>
        <Show when={departments().length > 0}>
          <select
            aria-label={t("organization.department")}
            value={departmentFilter()}
            class="h-8 min-w-0 rounded-md border border-border bg-background px-2 text-ui-xs text-foreground"
            onChange={(event) => {
              setDepartment(event.currentTarget.value)
              if (event.currentTarget.value) setSection("experts")
            }}
          >
            <option value="">{t("organization.department")}</option>
            <For each={departments()}>{(item) => <option value={item.id}>{item.name}</option>}</For>
          </select>
        </Show>
        <div class="wb-search">
          <Icon name="magnifying-glass" size="small" />
          <input
            ref={search}
            value={query()}
            placeholder={t("expertCenter.directory.goalSearch")}
            aria-label={t("expertCenter.directory.goalSearch")}
            onInput={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.isComposing || !query()) return
              event.stopPropagation()
              event.preventDefault()
              setQuery("")
            }}
          />
          <Show when={query()}>
            <button
              type="button"
              aria-label={t("knowledge.search.clear")}
              onClick={() => {
                setQuery("")
                search.focus()
              }}
            >
              <Icon name="close" size="small" />
            </button>
          </Show>
        </div>
      </div>
      <div inert={!!selected()} class="min-h-0 flex-1 overflow-y-auto p-4">
        <Show when={loadFailures().length > 0}>
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-3 py-2">
            <span role="alert" class="text-ui-xs text-critical-base">
              {t("expertCenter.directory.loadFailed", {
                resources: loadFailures()
                  .map((kind) => t(`expertCenter.directory.${kind}`))
                  .join(" / "),
              })}
            </span>
            <Button variant="secondary" size="small" disabled={loading()} onClick={() => void load()}>
              {t("expertCenter.directory.retry")}
            </Button>
          </div>
        </Show>
        <Show when={!selected()}>{launchError()}</Show>
        <Show
          when={!loading() || count() > 0}
          fallback={<div class="py-8 text-center text-ui-xs text-foreground-subtle">{t("workbench.loading")}</div>}
        >
          <Show
            when={count() > 0}
            fallback={
              <Show when={loadFailures().length === 0}>
                <div class="flex flex-col items-center gap-2 py-8 text-center text-ui-xs text-foreground-subtle">
                  {t("expertCenter.directory.empty")}
                  <Show when={query().trim() || departmentFilter()}>
                    <Button
                      variant="ghost"
                      size="small"
                      onClick={() => {
                        setQuery("")
                        setDepartment("")
                      }}
                    >
                      {t("expertCenter.directory.resetFilters")}
                    </Button>
                  </Show>
                </div>
              </Show>
            }
          >
            <div data-wb="directory-grid">
              <Show when={section() !== "experts" && filteredTeams().length > 0}>
                <div class="col-span-full flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h2 class="text-14-medium text-foreground">{t("expertCenter.directory.teams")}</h2>
                  <span class="text-12-regular text-foreground-subtle">{t("expertCenter.team.startHint")}</span>
                </div>
                <For each={filteredTeams()}>
                  {(team) => (
                    <ExpertTeamCard
                      team={team}
                      onClick={(trigger) => openDetails({ kind: "teams", id: team.id, name: team.name, team }, trigger)}
                      onStart={() => void startConversation("teams", team.id, team.name)}
                      starting={starting() === team.id}
                      startLabel={t("expertCenter.directory.start")}
                      loadingLabel={t("workbench.loading")}
                    />
                  )}
                </For>
              </Show>
              <Show when={section() !== "teams" && filteredExperts().length > 0}>
                <Show when={section() === "all"}>
                  <div class="col-span-full mt-1 flex items-center gap-3">
                    <h2 class="text-14-medium text-foreground">{t("expertCenter.directory.experts")}</h2>
                    <span class="h-px flex-1 bg-border" />
                  </div>
                </Show>
                <For each={filteredExperts()}>
                  {(expert) => (
                    <ExpertCard
                      expert={expert}
                      onClick={(trigger) =>
                        openDetails({ kind: "experts", id: expert.id, name: expert.name, expert }, trigger)
                      }
                      onStart={() => void startConversation("experts", expert.id, expert.name)}
                      starting={starting() === expert.id}
                      startLabel={t("expertCenter.directory.start")}
                      loadingLabel={t("workbench.loading")}
                    />
                  )}
                </For>
              </Show>
            </div>
          </Show>
        </Show>
      </div>
      <Show when={selected()}>
        {(item) => (
          <div
            class="absolute inset-0 z-20 flex justify-end bg-black/20 backdrop-blur-[2px]"
            onClick={(event) => {
              if (event.target === event.currentTarget) closeDetails()
            }}
          >
            <aside
              aria-label={item().name}
              class="flex h-full w-full max-w-md flex-col overflow-y-auto border-l border-border bg-background p-5 shadow-2xl"
              onKeyDown={(event) => {
                if (event.key !== "Escape") return
                event.preventDefault()
                event.stopPropagation()
                closeDetails()
              }}
            >
              <div data-wb="detail-bar" class="flex items-center justify-between">
                <span class="text-ui-xs font-medium uppercase tracking-[0.12em] text-foreground-subtlest">
                  {t("expertCenter.directory.details")}
                </span>
                <Button
                  variant="ghost"
                  size="small"
                  aria-label={t("expertCenter.directory.close")}
                  title={t("expertCenter.directory.close")}
                  ref={(button: HTMLButtonElement) =>
                    queueMicrotask(() => {
                      if (button.isConnected) button.focus({ preventScroll: true })
                    })
                  }
                  onClick={closeDetails}
                >
                  <Icon name="close" size="small" />
                </Button>
              </div>
              {launchError()}
              <Show when={item().team}>
                {(team) => (
                  <div class="mt-6">
                    <div class="flex items-center gap-3">
                      <ExecutorAvatar kind="team" name={team().name} class="size-16 rounded-full text-lg shadow-lg" />
                      <div class="min-w-0">
                        <h2 class="truncate text-xl font-semibold tracking-[-0.02em] text-foreground">{team().name}</h2>
                        <p class="mt-1 text-ui-xs text-foreground-subtle">
                          {team().memberCount === 1
                            ? t("expertCenter.team.singleMember")
                            : t("expertCenter.team.memberCount", { count: team().memberCount })}
                        </p>
                      </div>
                    </div>
                    <p class="mt-5 text-ui-sm leading-6 text-foreground-subtle">
                      {team().description || t("expertCenter.team.fallback")}
                    </p>
                    <div class="mt-4 flex flex-wrap gap-2">
                      <Button
                        variant="primary"
                        disabled={Boolean(starting())}
                        onClick={() => void startConversation("teams", team().id, team().name)}
                      >
                        <Icon name="arrow-right" size="small" />
                        {starting() === team().id ? t("workbench.loading") : t("expertCenter.directory.start")}
                      </Button>
                      <Show when={props.onEditTeam}>
                        <Button
                          variant="secondary"
                          onClick={() =>
                            props.onEditTeam?.(team().id, () => {
                              setSelected(undefined)
                              void load()
                            })
                          }
                        >
                          <Icon name="settings-gear" size="small" />
                          {t("expertCenter.directory.editTeam")}
                        </Button>
                      </Show>
                    </div>
                    <p class="mt-2 text-ui-xs text-foreground-subtle">{t("expertCenter.directory.launchHint")}</p>
                    <div class="mt-5 grid grid-cols-2 gap-2">
                      <div class="rounded-xl border border-border bg-surface/70 px-3 py-2">
                        <div class="text-[10px] text-foreground-subtlest">{t("expertCenter.detail.members")}</div>
                        <div class="mt-1 text-sm font-semibold text-foreground">{team().memberCount}</div>
                      </div>
                      <div class="rounded-xl border border-border bg-surface/70 px-3 py-2">
                        <div class="text-[10px] text-foreground-subtlest">{t("expertCenter.detail.mode")}</div>
                        <div class="mt-1 text-sm font-semibold text-foreground">
                          {team().autoEligible ? t("expertCenter.team.auto") : t("expertCenter.detail.manual")}
                        </div>
                      </div>
                    </div>
                    <h3 class="mt-6 text-ui-xs font-semibold text-foreground">
                      {t("expertCenter.directory.capabilities")}
                    </h3>
                    <div class="mt-2 flex flex-wrap gap-1.5">
                      <For each={team().capabilities}>
                        {(capability) => (
                          <span class="rounded-full bg-surface px-2.5 py-1 text-ui-xs text-foreground-subtle">
                            {capability}
                          </span>
                        )}
                      </For>
                    </div>
                    <h3 class="mt-6 text-ui-xs font-semibold text-foreground">{t("expertCenter.directory.members")}</h3>
                    <div class="mt-3 flex flex-col gap-2">
                      <For each={team().memberPreview}>
                        {(member) => (
                          <div class="flex items-center gap-2.5 rounded-xl bg-surface px-3 py-2">
                            <ExecutorAvatar kind="expert" name={member.name} class="size-8 rounded-full" />
                            <div class="min-w-0">
                              <div class="truncate text-ui-xs font-medium text-foreground">{member.name}</div>
                              <div class="truncate text-[11px] text-foreground-subtle">{member.role}</div>
                            </div>
                          </div>
                        )}
                      </For>
                    </div>
                  </div>
                )}
              </Show>
              <Show when={item().expert}>
                {(expert) => (
                  <div class="mt-6">
                    <div class="flex items-center gap-3">
                      <ExecutorAvatar
                        kind="expert"
                        name={expert().name}
                        avatarUrl={expert().avatarUrl}
                        class="size-16 rounded-full shadow-lg"
                      />
                      <div class="min-w-0">
                        <h2 class="truncate text-xl font-semibold tracking-[-0.02em] text-foreground">
                          {expert().name}
                        </h2>
                        <p class="mt-1 truncate text-ui-xs text-foreground-subtle">
                          {expert().position || expert().role || t("expertCenter.expert.fallback")}
                        </p>
                      </div>
                    </div>
                    <Show when={expert().department}>
                      {(item) => <p class="mt-2 text-ui-xs text-foreground-subtle">{item().name}</p>}
                    </Show>
                    <p class="mt-5 text-ui-sm leading-6 text-foreground-subtle">
                      {expert().description || t("expertCenter.expert.ready")}
                    </p>
                    <Button
                      variant="primary"
                      class="mt-4"
                      disabled={expert().available === false || Boolean(starting())}
                      onClick={() => void startConversation("experts", expert().id, expert().name)}
                    >
                      <Icon name="arrow-right" size="small" />
                      {starting() === expert().id ? t("workbench.loading") : t("expertCenter.directory.start")}
                    </Button>
                    <p class="mt-2 text-ui-xs text-foreground-subtle">{t("expertCenter.directory.launchHint")}</p>
                    <div class="mt-6 rounded-2xl border border-border bg-surface p-4">
                      <div class="flex items-center gap-2 text-ui-xs font-medium text-foreground">
                        <span
                          class="size-2 rounded-full"
                          classList={{
                            "bg-surface-success-base": expert().available !== false,
                            "bg-foreground-subtlest": expert().available === false,
                          }}
                        />
                        {expert().available === false
                          ? t("expertCenter.expert.unavailable")
                          : t("expertCenter.expert.available")}
                      </div>
                      <div class="mt-2 text-ui-xs leading-5 text-foreground-subtle">
                        {t("expertCenter.expert.ready")}
                      </div>
                    </div>
                  </div>
                )}
              </Show>
            </aside>
          </div>
        )}
      </Show>
    </div>
  )
}
