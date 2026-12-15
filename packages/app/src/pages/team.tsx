import type {
  Agent,
  TeamEmployeeRecordView,
  TeamEmployeeUsageView,
  TeamEmployeeView,
  TeamProfileDetail,
  TeamProfileView,
} from "@novaway/sdk/v2"
import { Button } from "@novaway/ui/button"
import { Icon } from "@novaway/ui/icon"
import { Tag } from "@novaway/ui/tag"
import { Dialog } from "@novaway/ui/dialog"
import { useDialog } from "@novaway/ui/context/dialog"
import { createMemo, createSignal, For, onMount, Show, type Component } from "solid-js"
import { ExecutorAvatar } from "@/components/executor-avatar"
import { TeamModelPicker } from "@/components/team-model-picker"
import { ExpertDirectory } from "@/components/expert-directory"
import { OrganizationManagement } from "@/components/organization-management"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"
import { agentDisplayName } from "@/utils/agent"
import { agentAvatar } from "@/utils/agent-avatar"

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * AI 员工的展示名。
 *
 * 内置员工的 `options.displayName` 本来就是中文（agency / office 系列都带），
 * 自定义员工则读 `display_name`；两样都没有时才退回本地词表翻译。
 * 团队页所有露出角色名的地方都走它，别再把 `corporate-training-designer`
 * 这种 id 直接摆到用户面前。
 */
const agentLabel = (name: string, agents: readonly Agent[]) =>
  agentDisplayName(name, agents.find((agent) => agent.name === name)?.options)

const agentAvatarOf = (name: string, agents: readonly Agent[]) =>
  agentAvatar(name, agents.find((agent) => agent.name === name)?.options)

const numeric = (value: number | string | undefined) => {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : 0
  return Number.isFinite(parsed) ? parsed : 0
}

function compactTokens(value: number | string | undefined) {
  const total = numeric(value)
  if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(1)}M`
  if (total >= 1_000) return `${(total / 1_000).toFixed(1)}k`
  return String(total)
}

/** Directory page: users pick a reusable expert or expert team and start a conversation. */
type TeamPageProps = {
  directory: string
  onBack: () => void
  onOpenSession: (sessionID: string) => void
}

export const TeamPage: Component<TeamPageProps> = (props) => {
  const sdk = useGlobalSDK()
  const dialog = useDialog()
  const [directoryAgents, setDirectoryAgents] = createSignal<Agent[]>([])
  const directoryAgentOptions = createMemo(() => new Map(directoryAgents().map((agent) => [agent.name, agent.options])))

  const loadDirectoryAgents = async () => {
    try {
      const result = await sdk.client.app.agents()
      const list = (result.data ?? []).filter((agent) => !agent.hidden)
      setDirectoryAgents(list)
      return list
    } catch {
      // Use the built-in build role if the role catalog is temporarily unavailable.
      return directoryAgents()
    }
  }

  const manageExperts = async (onChanged: () => void) => {
    const agents = await loadDirectoryAgents()
    dialog.show(() => <DialogEmployees directory={props.directory} agents={agents} onChanged={onChanged} />)
  }

  return (
    <ExpertDirectory
      directory={props.directory}
      onBack={props.onBack}
      onManage={(onChanged) => {
        void loadDirectoryAgents()
        dialog.show(() => (
          <OrganizationManagement
            directory={props.directory}
            onChanged={onChanged}
            onDispatch={() => void manageExperts(onChanged)}
            avatarForAgent={(name) => agentAvatar(name, directoryAgentOptions().get(name))}
          />
        ))
      }}
      onCreateTeam={(onChanged) => {
        void loadDirectoryAgents().then((agents) =>
          dialog.show(() => (
            <DialogProfiles
              directory={props.directory}
              agents={agents}
              employees={[]}
              createOnly
              onChanged={onChanged}
            />
          )),
        )
      }}
      onEditTeam={(teamID, onChanged) => {
        void loadDirectoryAgents().then((agents) =>
          dialog.show(() => (
            <DialogProfiles
              directory={props.directory}
              agents={agents}
              employees={[]}
              initialProfileID={teamID}
              onChanged={onChanged}
            />
          )),
        )
      }}
      onOpenSession={props.onOpenSession}
    />
  )
}

/**
 * 员工库（§3.1 / §4.5）。
 *
 * 「人」是模板引用的一层：没有它，模板只能引用播种出来的五个内置员工。
 * 归档的语义写清楚在界面上 —— 不在新团队里出现，但已经建好的模板与已跑的运行不受影响。
 */
function DialogEmployees(props: { directory: string; agents: Agent[]; onChanged: () => void }) {
  const dialog = useDialog()
  const language = useLanguage()
  const sdk = useGlobalSDK()
  const t = (key: string, vars?: Record<string, unknown>) => language.t(key as never, vars as never)

  const [list, setList] = createSignal<TeamEmployeeView[]>([])
  const [name, setName] = createSignal("")
  const [chosenJob, setJob] = createSignal<string>()
  const job = () =>
    chosenJob() ?? props.agents.find((agent) => agent.name === "build")?.name ?? props.agents[0]?.name ?? "build"
  const [model, setModel] = createSignal("")
  const [skills, setSkills] = createSignal("")
  const [duty, setDuty] = createSignal("")
  const [tier, setTier] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")
  // 编辑中的行：不弹第二层对话框，展开在原行下面，改完就能看到同一份列表。
  const [editing, setEditing] = createSignal<string>()
  const [draft, setDraft] = createSignal({ name: "", job: "", model: "", skills: "", prompt: "", tier: "" })
  // 用途量回答「这个人花了多少」；未归属单列，不能摊到他头上。
  const [usage, setUsage] = createSignal<Record<string, TeamEmployeeUsageView>>({})
  // 事实记录（§12.1）：参与、团队驳回、团队一次通过率；只记录，不排名。
  const [facts, setFacts] = createSignal<Record<string, TeamEmployeeRecordView>>({})

  const loadUsage = async (employees: TeamEmployeeView[]) => {
    const entries = await Promise.all(
      employees.map(async (employee) => {
        try {
          const [usage, record] = await Promise.all([
            sdk.client.employee.usage({ directory: props.directory, employeeID: employee.id }),
            sdk.client.employee.record({ directory: props.directory, employeeID: employee.id }),
          ])
          return [employee.id, usage.data, record.data] as const
        } catch {
          // 用量或记录读不出来不影响员工库本身：行照常显示，只是少了那行小字。
          return [employee.id, undefined, undefined] as const
        }
      }),
    )
    const nextUsage: Record<string, TeamEmployeeUsageView> = {}
    const nextFacts: Record<string, TeamEmployeeRecordView> = {}
    for (const [id, usage, record] of entries) {
      if (usage) nextUsage[id] = usage
      if (record) nextFacts[id] = record
    }
    setUsage(nextUsage)
    setFacts(nextFacts)
  }

  const load = async () => {
    try {
      const result = await sdk.client.employee.list({ directory: props.directory })
      const employees = (result.data ?? []) as TeamEmployeeView[]
      setList(employees)
      await loadUsage(employees)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  onMount(() => {
    void load()
  })

  const create = async () => {
    if (busy()) return
    if (!name().trim() || !job().trim()) {
      setError(t("team.employees.nameRequired"))
      return
    }
    setBusy(true)
    try {
      await sdk.client.employee.create({
        directory: props.directory,
        name: name().trim(),
        job: job().trim(),
        // 创建时即可配置完整的覆盖项，避免用户必须先添加再编辑一次。
        model: model().trim() || undefined,
        skills: skills()
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
        // 职责/提示词是可选的覆盖项：写在这里的东西会进这个人的提示词。
        prompt: duty().trim() || undefined,
        tier: tier().trim() || undefined,
      })
      setName("")
      setModel("")
      setSkills("")
      setDuty("")
      setTier("")
      setError("")
      await load()
      props.onChanged()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const startEdit = (employee: TeamEmployeeView) => {
    setEditing(employee.id)
    setDraft({
      name: employee.name,
      job: employee.job,
      model: employee.model ?? "",
      // 技能在库里是数组，界面上用逗号串更省事；保存时再拆回去。
      skills: (employee.skills ?? []).join(", "),
      prompt: employee.prompt ?? "",
      tier: employee.tier ?? "",
    })
  }

  const save = async () => {
    const employeeID = editing()
    if (!employeeID) return
    const value = draft()
    if (!value.name.trim() || !value.job.trim()) {
      setError(t("team.employees.nameRequired"))
      return
    }
    setBusy(true)
    try {
      await sdk.client.employee.update({
        directory: props.directory,
        employeeID,
        name: value.name.trim(),
        job: value.job.trim(),
        // 留空 = 清掉这条覆盖。空串与空数组就是这个意思，不需要额外协议。
        model: value.model.trim(),
        skills: value.skills
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
        prompt: value.prompt.trim(),
        tier: value.tier.trim(),
      })
      setEditing(undefined)
      setError("")
      await load()
      props.onChanged()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const toggleArchived = async (employee: TeamEmployeeView) => {
    setBusy(true)
    try {
      await sdk.client.employee.update({
        directory: props.directory,
        employeeID: employee.id,
        archived: !employee.archived,
      })
      // 归档要让模板列表也跟着刷新：名册里会显示这个人的状态。
      setError("")
      await load()
      props.onChanged()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  /**
   * 事实记录的一行文案（§12.1）。
   *
   * 未给比率时写「暂无」而不是 0%：0 条验收不等于一次都没通过。
   * 这里的数字全是「所在团队」的事实，tooltip 里原样带出内核给的口径说明。
   */
  const factsLine = (entry: TeamEmployeeRecordView) => {
    const rate = entry.firstPass.rate
    return t("team.employees.facts", {
      runs: numeric(entry.participations.runs),
      teams: numeric(entry.participations.teams),
      rework: numeric(entry.rework.total),
      rate: rate === undefined ? t("team.employees.factsNoRate") : Math.round(numeric(rate) * 100) + "%",
    })
  }
  const factsHint = (entry: TeamEmployeeRecordView) => entry.caveats.join("，")

  return (
    <Dialog class="wb-dialog" title={t("team.employees.title")}>
      <div class="flex max-h-[70vh] min-w-0 max-w-full flex-col gap-4 overflow-x-hidden overflow-y-auto p-5">
        <div class="text-12-regular leading-relaxed text-foreground-subtle">{t("team.employees.hint")}</div>
        <Show when={error()}>
          <div role="alert" class="text-12-regular text-critical-base">
            {error()}
          </div>
        </Show>

        <div class="flex flex-col gap-2">
          <For each={list()}>
            {(employee) => (
              <div class="rounded-lg border border-border">
                <div class="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2">
                  <ExecutorAvatar
                    kind="expert"
                    name={employee.name}
                    avatarUrl={agentAvatarOf(employee.name, props.agents)}
                    class="size-8 shrink-0 rounded-lg"
                  />
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-1.5">
                      <span
                        classList={{ "truncate text-14-regular": true, "text-foreground-subtlest": employee.archived }}
                      >
                        {employee.name}
                      </span>
                      <Tag>{agentLabel(employee.job, props.agents)}</Tag>
                      <Show when={employee.tier}>{(tier) => <Tag>{tier()}</Tag>}</Show>
                      <Show when={employee.archived}>
                        <Tag class="text-foreground-subtlest">{t("team.employees.archived")}</Tag>
                      </Show>
                    </div>
                    <Show when={employee.prompt}>
                      {(text) => <div class="mt-0.5 truncate text-ui-xs text-foreground-subtle">{text()}</div>}
                    </Show>
                    {/* 事实记录（§12.1）：参与次数与「所在团队」的驳回/一次通过率。 */}
                    <Show when={facts()[employee.id]}>
                      {(entry) => (
                        <Show when={numeric(entry().participations.runs) > 0}>
                          <div class="mt-0.5 text-ui-xs text-foreground-subtlest" title={factsHint(entry())}>
                            {factsLine(entry())}
                          </div>
                        </Show>
                      )}
                    </Show>
                    <Show when={usage()[employee.id]}>
                      {(entry) => (
                        <div class="mt-0.5 text-ui-xs text-foreground-subtlest" title={t("team.employees.usageHint")}>
                          {numeric(entry().totals.sessions) > 0
                            ? t("team.employees.usage", {
                                n: compactTokens(entry().totals.tokens),
                                runs: entry().runs.length,
                              })
                            : t("team.employees.usageEmpty")}
                          <Show when={numeric(entry().unattributed.tokens) > 0}>
                            {" · " +
                              t("team.employees.usageUnattributed", {
                                n: compactTokens(entry().unattributed.tokens),
                              })}
                          </Show>
                        </div>
                      )}
                    </Show>
                  </div>
                  <Button variant="ghost" size="small" disabled={busy()} onClick={() => startEdit(employee)}>
                    {t("team.employees.edit")}
                  </Button>
                  <Button variant="ghost" size="small" disabled={busy()} onClick={() => void toggleArchived(employee)}>
                    {employee.archived ? t("team.employees.restore") : t("team.employees.archive")}
                  </Button>
                </div>
                <Show when={editing() === employee.id}>
                  <div class="flex flex-col gap-2 border-t border-border px-3 py-2">
                    <div class="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        class="h-9 w-full min-w-0 rounded-[8px] border border-border bg-surface px-3 text-14-regular text-foreground outline-none focus:border-interactive-focus"
                        value={draft().name}
                        placeholder={t("team.employees.namePlaceholder")}
                        onInput={(event) => setDraft({ ...draft(), name: event.currentTarget.value })}
                      />
                      <select
                        class="h-9 w-full min-w-0 max-w-full rounded-[8px] border border-border bg-surface px-2 text-14-regular text-foreground outline-none"
                        value={draft().job}
                        onChange={(event) => setDraft({ ...draft(), job: event.currentTarget.value })}
                      >
                        <For each={props.agents}>
                          {(agent) => <option value={agent.name}>{agentLabel(agent.name, props.agents)}</option>}
                        </For>
                      </select>
                      <select
                        class="h-9 w-full min-w-0 max-w-full rounded-[8px] border border-border bg-surface px-2 text-14-regular text-foreground outline-none"
                        value={draft().tier}
                        onChange={(event) => setDraft({ ...draft(), tier: event.currentTarget.value })}
                      >
                        <option value="">{t("team.employees.tier.none")}</option>
                        <option value="fast">{t("team.employees.tier.fast")}</option>
                        <option value="standard">{t("team.employees.tier.standard")}</option>
                        <option value="deep">{t("team.employees.tier.deep")}</option>
                      </select>
                    </div>
                    {/* 和对话框同一个选择器：员工覆盖项不该靠手写 provider/model。 */}
                    <div class="min-w-0 max-w-full">
                      <TeamModelPicker
                        value={draft().model || undefined}
                        label={t("team.model")}
                        inheritLabel={t("team.model.system")}
                        onSelect={(model) => setDraft({ ...draft(), model: model ?? "" })}
                      />
                    </div>
                    <input
                      class="flex h-9 w-full rounded-[8px] border border-border bg-surface px-3 text-14-regular text-foreground outline-none focus:border-interactive-focus"
                      value={draft().skills}
                      placeholder={t("team.employees.skillsPlaceholder")}
                      onInput={(event) => setDraft({ ...draft(), skills: event.currentTarget.value })}
                    />
                    <textarea
                      class="min-h-20 w-full resize-y rounded-[8px] border border-border bg-surface px-3 py-2 text-14-regular text-foreground outline-none focus:border-interactive-focus"
                      value={draft().prompt}
                      placeholder={t("team.employees.dutyPlaceholder")}
                      onInput={(event) => setDraft({ ...draft(), prompt: event.currentTarget.value })}
                    />
                    <div class="flex items-center justify-end gap-1.5">
                      <Button variant="ghost" size="small" onClick={() => setEditing(undefined)}>
                        {t("common.cancel")}
                      </Button>
                      <Button variant="primary" size="small" disabled={busy()} onClick={() => void save()}>
                        {t("common.save")}
                      </Button>
                    </div>
                  </div>
                </Show>
              </div>
            )}
          </For>
        </div>

        <form
          class="flex flex-col gap-2 border-t border-border pt-3"
          onSubmit={(event) => {
            event.preventDefault()
            void create()
          }}
        >
          <span class="text-13-medium text-foreground">{t("team.employees.add")}</span>
          <div class="flex gap-2">
            <input
              class="flex h-9 min-w-0 flex-1 rounded-[8px] border border-border bg-surface px-3 text-14-regular text-foreground outline-none focus:border-interactive-focus"
              value={name()}
              placeholder={t("team.employees.namePlaceholder")}
              aria-label={t("team.employees.nameLabel")}
              onInput={(event) => setName(event.currentTarget.value)}
            />
            <select
              class="h-9 shrink-0 rounded-[8px] border border-border bg-surface px-2 text-14-regular text-foreground outline-none"
              aria-label={t("team.employees.jobLabel")}
              value={job()}
              onChange={(event) => setJob(event.currentTarget.value)}
            >
              <For each={props.agents} fallback={<option value="build">{agentLabel("build", props.agents)}</option>}>
                {(agent) => (
                  <option value={agent.name} selected={agent.name === job()}>
                    {agentLabel(agent.name, props.agents)}
                  </option>
                )}
              </For>
            </select>
          </div>
          <div class="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
            <div class="min-w-0 flex-1">
              <TeamModelPicker
                value={model() || undefined}
                label={t("team.model")}
                inheritLabel={t("team.model.system")}
                onSelect={(value) => setModel(value ?? "")}
              />
            </div>
            <select
              class="h-8 min-w-0 rounded-[8px] border border-border bg-surface px-2 text-ui-xs text-foreground outline-none focus:border-interactive-focus"
              aria-label={t("team.employees.tier.label")}
              value={tier()}
              onChange={(event) => setTier(event.currentTarget.value)}
            >
              <option value="">{t("team.employees.tier.none")}</option>
              <option value="fast">{t("team.employees.tier.fast")}</option>
              <option value="standard">{t("team.employees.tier.standard")}</option>
              <option value="deep">{t("team.employees.tier.deep")}</option>
            </select>
          </div>
          <input
            class="flex h-9 w-full rounded-[8px] border border-border bg-surface px-3 text-14-regular text-foreground outline-none focus:border-interactive-focus"
            value={skills()}
            placeholder={t("team.employees.skillsPlaceholder")}
            aria-label={t("team.employees.skillsLabel")}
            onInput={(event) => setSkills(event.currentTarget.value)}
          />
          <textarea
            class="min-h-20 w-full resize-y rounded-[8px] border border-border bg-surface px-3 py-2 text-14-regular text-foreground outline-none focus:border-interactive-focus"
            value={duty()}
            placeholder={t("team.employees.dutyPlaceholder")}
            aria-label={t("team.employees.dutyLabel")}
            onInput={(event) => setDuty(event.currentTarget.value)}
          />
          <div class="flex items-center justify-end gap-1.5">
            <Button type="button" variant="ghost" size="small" onClick={() => dialog.close()}>
              {t("common.close")}
            </Button>
            <Button type="submit" variant="primary" size="small" disabled={busy()}>
              {t("team.employees.addAction")}
            </Button>
          </div>
        </form>
      </div>
    </Dialog>
  )
}

/**
 * 团队模板（§4.1 / §5.2）。
 *
 * 模板是「编制」：谁当队长、队里有谁、每个人在这支队里的职责。它是可复用的资产，
 * 不是某一次运行的一部分 —— 改了模板，已经在跑的运行仍按发起时的快照解释自己。
 *
 * 界面只做三件事：建、改、删。版本号可见，但不提供「回滚」：历史运行自带快照，
 * 想比较版本去运行详情，不在这里另起一套版本管理。
 */
function DialogProfiles(props: {
  directory: string
  agents: Agent[]
  employees: TeamEmployeeView[]
  createOnly?: boolean
  initialProfileID?: string
  onChanged: () => void
}) {
  const dialog = useDialog()
  const language = useLanguage()
  const sdk = useGlobalSDK()
  const t = (key: string, vars?: Record<string, unknown>) => language.t(key as never, vars as never)

  const [list, setList] = createSignal<TeamProfileView[]>([])
  // 员工可能刚在员工库里建好：对话框自己再拉一次，不依赖页面打开那一刻的快照。
  const [people, setPeople] = createSignal<TeamEmployeeView[]>(props.employees)
  const [form, setForm] = createSignal(Boolean(props.createOnly || props.initialProfileID))
  const [peopleLoading, setPeopleLoading] = createSignal(true)
  const [peopleFailed, setPeopleFailed] = createSignal(false)
  const [editing, setEditing] = createSignal<string>()
  const [draft, setDraft] = createSignal({
    name: "",
    description: "",
    captain: "",
    roster: [] as Array<{ employeeID: string; duty: string }>,
  })
  const [confirming, setConfirming] = createSignal<string>()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal("")

  const load = async () => {
    setPeopleLoading(true)
    try {
      const [result, employees] = await Promise.all([
        props.createOnly ? undefined : sdk.client.profile.list({ directory: props.directory }),
        sdk.client.employee.list({ directory: props.directory }),
      ])
      setList((result?.data ?? []) as TeamProfileView[])
      setPeople((employees.data ?? []) as TeamEmployeeView[])
      setPeopleFailed(false)
      setError("")
    } catch (err) {
      setPeopleFailed(true)
      setError(errorMessage(err))
    } finally {
      setPeopleLoading(false)
    }
  }

  const person = (employeeID: string) => people().find((item) => item.id === employeeID)
  const picked = (employeeID: string) => draft().roster.some((entry) => entry.employeeID === employeeID)
  const dutyOf = (employeeID: string) => draft().roster.find((entry) => entry.employeeID === employeeID)?.duty ?? ""

  const openCreate = () => {
    setEditing(undefined)
    setDraft({ name: "", description: "", captain: "", roster: [] })
    setError("")
    setForm(true)
  }

  const openEdit = async (profile: TeamProfileView) => {
    setBusy(true)
    try {
      const result = await sdk.client.profile.detail({ directory: props.directory, profileID: profile.id })
      const detail = result.data as TeamProfileDetail | undefined
      setEditing(profile.id)
      setDraft({
        name: detail?.profile.name ?? profile.name,
        description: detail?.profile.description ?? "",
        captain: detail?.profile.captainMember ?? profile.captainMember,
        roster: (detail?.members ?? []).map((member) => ({ employeeID: member.employeeID, duty: member.duty ?? "" })),
      })
      setError("")
      setForm(true)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  onMount(() => {
    void (async () => {
      await load()
      if (!props.initialProfileID) return
      const profile = list().find((item) => item.id === props.initialProfileID)
      if (profile) await openEdit(profile)
      else setError(t("team.profiles.notFound"))
    })()
  })

  const toggleMember = (employeeID: string) => {
    const current = draft()
    if (picked(employeeID)) {
      // 队长被移出名单时一起清掉：不能提交一个「队长不在名册里」的模板。
      setDraft({
        ...current,
        roster: current.roster.filter((entry) => entry.employeeID !== employeeID),
        captain: current.captain === employeeID ? "" : current.captain,
      })
      return
    }
    setDraft({ ...current, roster: [...current.roster, { employeeID, duty: "" }] })
  }

  const setDuty = (employeeID: string, duty: string) => {
    const current = draft()
    setDraft({
      ...current,
      roster: current.roster.map((entry) => (entry.employeeID === employeeID ? { ...entry, duty } : entry)),
    })
  }

  const submit = async () => {
    if (busy() || peopleLoading() || peopleFailed()) return
    const dialogID = dialog.active?.id
    const value = draft()
    const name = value.name.trim()
    if (!name || !value.captain) {
      setError(t("team.profiles.required"))
      return
    }
    setBusy(true)
    try {
      const members = value.roster.map((entry) => ({
        employeeID: entry.employeeID,
        duty: entry.duty.trim() || undefined,
      }))
      if (editing()) {
        await sdk.client.profile.update({
          directory: props.directory,
          profileID: editing()!,
          name,
          // 空串就是清空描述；版本只在真改了东西时递增（内核的语义）。
          description: value.description.trim(),
          captain: value.captain,
          members,
        })
      } else {
        await sdk.client.profile.create({
          directory: props.directory,
          name,
          description: value.description.trim() || undefined,
          captain: value.captain,
          members,
        })
      }
      setError("")
      if (props.createOnly || props.initialProfileID) {
        if (dialog.active?.id === dialogID) dialog.close()
      } else {
        setForm(false)
        await load()
      }
      props.onChanged()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (profileID: string) => {
    const dialogID = dialog.active?.id
    setBusy(true)
    try {
      await sdk.client.profile.remove({ directory: props.directory, profileID })
      setConfirming(undefined)
      setError("")
      props.onChanged()
      if (props.initialProfileID) {
        if (dialog.active?.id === dialogID) dialog.close()
      } else await load()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      class="wb-dialog"
      title={t(
        props.createOnly
          ? "expertCenter.directory.createTeam"
          : props.initialProfileID
            ? "expertCenter.directory.editTeam"
            : "team.profiles.title",
      )}
    >
      <div class="flex max-h-[70vh] min-w-0 max-w-full flex-col gap-4 overflow-x-hidden overflow-y-auto p-5">
        <div class="text-12-regular leading-relaxed text-foreground-subtle">{t("team.profiles.hint")}</div>
        <Show when={error()}>
          <div role="alert" class="text-12-regular text-critical-base">
            {error()}
          </div>
        </Show>

        <Show when={!form()}>
          <Show
            when={list().length > 0}
            fallback={<div class="text-ui-xs text-foreground-subtle">{t("team.profiles.empty")}</div>}
          >
            <div class="flex flex-col gap-2">
              <For each={list()}>
                {(profile) => (
                  <div class="rounded-lg border border-border">
                    <div class="flex min-w-0 flex-wrap items-center gap-2 px-3 py-2">
                      <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5">
                          <span class="truncate text-14-regular">{profile.name}</span>
                          <Tag>{t("team.profiles.version", { version: profile.version })}</Tag>
                          <Tag>{t("team.profiles.memberCount", { count: profile.memberCount })}</Tag>
                          <Show when={profile.autoEligible}>
                            <Tag>{t("team.profiles.auto")}</Tag>
                          </Show>
                        </div>
                        <Show when={profile.description}>
                          {(text) => <div class="mt-0.5 truncate text-ui-xs text-foreground-subtle">{text()}</div>}
                        </Show>
                      </div>
                      <Show
                        when={confirming() === profile.id}
                        fallback={
                          <>
                            <Button
                              variant="ghost"
                              size="small"
                              disabled={busy()}
                              onClick={() => void openEdit(profile)}
                            >
                              {t("team.profiles.edit")}
                            </Button>
                            <Button
                              variant="ghost"
                              size="small"
                              disabled={busy()}
                              onClick={() => setConfirming(profile.id)}
                            >
                              {t("team.profiles.remove")}
                            </Button>
                          </>
                        }
                      >
                        <span class="shrink-0 text-ui-xs text-foreground-subtle">
                          {t("team.profiles.confirmRemove")}
                        </span>
                        <Button
                          variant="ghost"
                          size="small"
                          class="text-critical-base"
                          disabled={busy()}
                          onClick={() => void remove(profile.id)}
                        >
                          {t("team.profiles.remove")}
                        </Button>
                        <Button variant="ghost" size="small" onClick={() => setConfirming(undefined)}>
                          {t("common.cancel")}
                        </Button>
                      </Show>
                    </div>
                  </div>
                )}
              </For>
            </div>
          </Show>
          <div class="flex items-center justify-end gap-1.5 border-t border-border pt-3">
            <Button variant="ghost" size="small" onClick={() => dialog.close()}>
              {t("common.close")}
            </Button>
            <Button variant="primary" size="small" disabled={busy()} onClick={openCreate}>
              {t("team.profiles.new")}
            </Button>
          </div>
        </Show>

        <Show when={form()}>
          <form
            class="flex flex-col gap-3 border-t border-border pt-3"
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            <div class="flex flex-col gap-1">
              <label class="text-13-medium text-foreground" for="profile-name">
                {t("team.profiles.name")}
              </label>
              <input
                id="profile-name"
                autofocus={props.createOnly}
                class="flex h-9 w-full rounded-[8px] border border-border bg-surface px-3 text-14-regular text-foreground outline-none focus:border-interactive-focus"
                value={draft().name}
                placeholder={t("team.profiles.namePlaceholder")}
                onInput={(event) => setDraft({ ...draft(), name: event.currentTarget.value })}
              />
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-13-medium text-foreground">{t("team.profiles.description")}</label>
              <input
                class="flex h-9 w-full rounded-[8px] border border-border bg-surface px-3 text-14-regular text-foreground outline-none focus:border-interactive-focus"
                value={draft().description}
                placeholder={t("team.profiles.descriptionPlaceholder")}
                onInput={(event) => setDraft({ ...draft(), description: event.currentTarget.value })}
              />
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-13-medium text-foreground">{t("team.profiles.members")}</label>
              <div class="text-ui-xs text-foreground-subtle">{t("team.profiles.membersHint")}</div>
              <Show
                when={!peopleLoading() && !peopleFailed() && people().length > 0}
                fallback={
                  <Show
                    when={!peopleLoading() && peopleFailed()}
                    fallback={
                      <div class="text-ui-xs text-foreground-subtle" role="status">
                        {t(peopleLoading() ? "workbench.loading" : "team.profiles.noEmployees")}
                      </div>
                    }
                  >
                    <Button type="button" variant="secondary" size="small" onClick={() => void load()}>
                      {t("expertCenter.directory.retry")}
                    </Button>
                  </Show>
                }
              >
                <div class="flex max-h-64 flex-col gap-1 overflow-y-auto rounded-lg border border-border p-2">
                  <For each={people()}>
                    {(employee) => (
                      <div class="flex items-center gap-2">
                        <input
                          type="checkbox"
                          class="shrink-0"
                          aria-label={employee.name}
                          checked={picked(employee.id)}
                          disabled={employee.archived && !picked(employee.id)}
                          onChange={() => toggleMember(employee.id)}
                        />
                        <ExecutorAvatar
                          kind="expert"
                          name={employee.name}
                          avatarUrl={agentAvatarOf(employee.name, props.agents)}
                          class="size-6 shrink-0 rounded-md"
                        />
                        <span
                          classList={{
                            "min-w-0 flex-1 truncate text-14-regular": true,
                            "text-foreground-subtlest": employee.archived,
                          }}
                        >
                          {employee.name}
                        </span>
                        <Tag>{agentLabel(employee.job, props.agents)}</Tag>
                        <Show when={employee.archived}>
                          <Tag class="text-foreground-subtlest">{t("team.employees.archived")}</Tag>
                        </Show>
                        <Show when={picked(employee.id)}>
                          <input
                            class="h-8 w-40 shrink-0 rounded-[8px] border border-border bg-surface px-2 text-ui-xs text-foreground outline-none focus:border-interactive-focus"
                            value={dutyOf(employee.id)}
                            placeholder={t("team.profiles.dutyPlaceholder")}
                            onInput={(event) => setDuty(employee.id, event.currentTarget.value)}
                          />
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-13-medium text-foreground" for="profile-captain">
                {t("team.profiles.captain")}
              </label>
              <select
                id="profile-captain"
                class="h-9 w-full rounded-[8px] border border-border bg-surface px-2 text-14-regular text-foreground outline-none"
                value={draft().captain}
                onChange={(event) => setDraft({ ...draft(), captain: event.currentTarget.value })}
              >
                <option value="">{t("team.profiles.captainPlaceholder")}</option>
                <For each={draft().roster}>
                  {(entry) => (
                    <option value={entry.employeeID}>{person(entry.employeeID)?.name ?? entry.employeeID}</option>
                  )}
                </For>
              </select>
            </div>
            <div class="flex items-center justify-between gap-2">
              <Show when={props.initialProfileID}>
                <Show
                  when={confirming() === props.initialProfileID}
                  fallback={
                    <Button
                      type="button"
                      variant="ghost"
                      size="small"
                      class="text-critical-base"
                      disabled={busy()}
                      onClick={() => setConfirming(props.initialProfileID)}
                    >
                      {t("team.profiles.remove")}
                    </Button>
                  }
                >
                  <div class="flex items-center gap-1.5">
                    <span class="text-ui-xs text-foreground-subtle">{t("team.profiles.confirmRemove")}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="small"
                      class="text-critical-base"
                      disabled={busy()}
                      onClick={() => void remove(props.initialProfileID!)}
                    >
                      {t("team.profiles.remove")}
                    </Button>
                  </div>
                </Show>
              </Show>
              <div class="ml-auto flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="small"
                  onClick={() => (props.createOnly || props.initialProfileID ? dialog.close() : setForm(false))}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="small"
                  disabled={busy() || peopleLoading() || peopleFailed()}
                >
                  {editing() ? t("common.save") : t("team.profiles.create")}
                </Button>
              </div>
            </div>
          </form>
        </Show>
      </div>
    </Dialog>
  )
}
