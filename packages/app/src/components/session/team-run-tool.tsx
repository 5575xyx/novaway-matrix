import { useSessionIdentity } from "@/context/session-identity"
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { useNavigate, useParams } from "@solidjs/router"
import { BasicTool } from "@novaway/ui/message-part"
import { Icon } from "@novaway/ui/icon"
import { Markdown } from "@novaway/ui/markdown"
import { useLanguage } from "@/context/language"
import { useSDK } from "@/context/sdk"
import { ExecutorAvatar } from "@/components/executor-avatar"
import { executorTheme } from "@/utils/executor-theme"
import {
  teamRunApprovalLabelKey,
  teamRunAssignmentDetails,
  teamRunAssignmentLabelKey,
  teamRunAssignmentProgress,
  teamRunDisplayState,
  teamRunExecutor,
  teamRunIsActive,
  teamRunLatestAssignments,
  teamRunNeedsAttention,
  teamRunNeedsSyncAttention,
  teamRunPollDelay,
  teamRunPhaseLabelKey,
  teamRunPolicy,
  teamRunPolicyLabelKey,
  teamRunStateLabelKey,
} from "./team-run-tool.logic"

type TeamRunDetail = {
  run?: {
    state?: string
    phase?: string
    goal?: string
    readOnly?: boolean
    error?: string
    terminalReason?: string
  }
  teams?: Array<{
    id?: string
    profileID?: string
    phase?: string
    members?: Array<{ id?: string; name?: string; role?: string }>
  }>
  assignments?: Array<{
    id?: string
    taskID?: string
    attempt?: number
    updatedAt?: number
    status?: string
    objective?: string
    employeeID?: string
    sessionID?: string
    report?: unknown
    verification?: unknown
  }>
}

/**
 * 聊天里的协作工具行。
 *
 * Claude Code 风格的关键不是把后台表格塞进聊天，而是把协作折叠成主助手的一步：
 * 默认只显示「正在调用专家 / 团队」和一条进度摘要，用户展开后才看名册、派工和
 * 原始报告。这样专家是主助手的执行细节，而不是另一个需要用户操作的后台产品。
 */
export function TeamRunToolComponent(props: {
  input: Record<string, any>
  metadata: Record<string, any>
  output?: string
  status?: string
}) {
  const language = useLanguage()
  const sdk = useSDK()
  const navigate = useNavigate()
  const params = useSessionIdentity(useParams)
  const [detail, setDetail] = createSignal<TeamRunDetail>()
  const [syncStatus, setSyncStatus] = createSignal<"loading" | "ready" | "stale" | "unavailable">("loading")
  const [showRoster, setShowRoster] = createSignal(false)
  const [showOutput, setShowOutput] = createSignal(false)
  const runID = createMemo(() => (typeof props.metadata?.runID === "string" ? props.metadata.runID : ""))
  const run = createMemo(() => detail()?.run)
  const teams = createMemo(() => detail()?.teams ?? [])
  const employeeNames = createMemo(
    () =>
      new Map(
        teams().flatMap((team) =>
          (team.members ?? []).flatMap((member) =>
            member.id && member.name ? [[member.id, member.name] as const] : [],
          ),
        ),
      ),
  )
  const assignments = createMemo(() => detail()?.assignments ?? [])
  const latestAssignments = createMemo(() => teamRunLatestAssignments(assignments()))
  const assignmentProgress = createMemo(() => teamRunAssignmentProgress(latestAssignments()))
  const activeAssignments = createMemo(
    () =>
      latestAssignments().filter(
        (item) => item.status === "running" || item.status === "accepted" || item.status === "delivered",
      ).length,
  )
  const title = createMemo(() => {
    const target = typeof props.input?.expert === "string" ? props.input.expert : props.input?.team
    return target || language.t("team.run.tool.title")
  })
  const state = createMemo(() =>
    teamRunDisplayState({ run: run(), metadataState: props.metadata?.state, toolStatus: props.status }),
  )
  const phase = createMemo(() => run()?.phase)
  const executor = createMemo(() => teamRunExecutor(props.input ?? {}))
  const theme = createMemo(() => executorTheme(title()))
  const policy = createMemo(() =>
    teamRunPolicy({
      readOnly: run()?.readOnly ?? props.metadata?.readOnly,
      allowWrites: props.input?.allowWrites,
    }),
  )
  const policyLabel = createMemo(() => language.t(teamRunPolicyLabelKey(policy())))
  const stateLabel = createMemo(() => language.t(teamRunStateLabelKey(state())))
  const approvalLabel = createMemo(() => language.t(teamRunApprovalLabelKey({ state: state(), policy: policy() })))
  const needsAttention = createMemo(() => teamRunNeedsAttention(state()))
  const toolStatus = createMemo(() => {
    if (teamRunIsActive(state())) return "running"
    if (state() === "failed" || state() === "exceeded" || state() === "cancelled") return "error"
    return "completed"
  })
  createEffect(() => {
    if (teamRunIsActive(state()) && (teams().length > 0 || assignments().length > 0)) setShowRoster(true)
  })

  createEffect(() => {
    const id = runID()
    const directory = sdk.directory
    setDetail(undefined)
    setSyncStatus("loading")
    if (!id) {
      setSyncStatus("ready")
      return
    }
    let disposed = false
    let inFlight = false
    let timer: number | undefined
    let consecutiveFailures = 0
    const load = async () => {
      if (inFlight) return false
      inFlight = true
      try {
        const result = await sdk.client.run.detail({ runID: id, directory })
        if (disposed) return false
        if (result.data) {
          setDetail(result.data as TeamRunDetail)
          setSyncStatus("ready")
          return true
        }
        setSyncStatus(detail() ? "stale" : "unavailable")
        return false
      } catch {
        if (!disposed) setSyncStatus(detail() ? "stale" : "unavailable")
        return false
      } finally {
        inFlight = false
      }
    }
    const delay = () =>
      teamRunPollDelay(
        state(),
        typeof detail()?.run?.state === "string",
        consecutiveFailures,
        document.visibilityState === "visible",
      )
    const schedule = (wait: number) => {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = window.setTimeout(() => void poll(), wait)
    }
    const onVisibilityChange = () => {
      // Let the active request schedule the next tick using the new visibility state.
      // Scheduling another timer here would race with it and count the skipped poll as a failure.
      if (inFlight) return
      const wait = delay()
      if (wait === undefined) return
      if (document.visibilityState === "visible") {
        // A timer only exists between requests, so foregrounding can safely refresh immediately.
        schedule(0)
        return
      }
      schedule(wait)
    }
    const poll = async () => {
      const loaded = await load()
      if (disposed) return
      consecutiveFailures = loaded ? 0 : consecutiveFailures + 1
      const wait = delay()
      if (wait === undefined) return
      schedule(wait)
    }
    document.addEventListener("visibilitychange", onVisibilityChange)
    void poll()
    onCleanup(() => {
      disposed = true
      document.removeEventListener("visibilitychange", onVisibilityChange)
      if (timer !== undefined) window.clearTimeout(timer)
    })
  })

  return (
    <BasicTool
      {...props}
      icon="lu-users"
      badge={{
        color:
          state() === "failed" || state() === "exceeded" || state() === "cancelled"
            ? "red"
            : ["partial", "needs_review", "awaiting_approval", "queued", "paused", "blocked"].includes(state())
              ? "orange"
              : "violet",
      }}
      status={toolStatus()}
      statusLabel={stateLabel()}
      statusTooltip={run()?.error ?? run()?.terminalReason}
      showStatus
      forceOpen={needsAttention() || teamRunIsActive(state()) || teamRunNeedsSyncAttention(runID(), syncStatus())}
      autoCollapseOnComplete={state() === "done"}
      trigger={{
        title: language.t("team.run.tool.title"),
        subtitle: title(),
        detail: (
          <span
            data-slot="team-run-collaborator"
            class="inline-flex items-center gap-1.5 text-11-regular text-foreground-subtle"
          >
            <ExecutorAvatar kind={executor()} name={title()} class="size-4 rounded-md" />
            {language.t(executor() === "expert" ? "team.run.tool.executor.expert" : "team.run.tool.executor.team")}
          </span>
        ),
        args: [
          language.t(executor() === "expert" ? "team.run.tool.executor.expert" : "team.run.tool.executor.team"),
          phase() ? language.t(teamRunPhaseLabelKey(phase())) : undefined,
          policyLabel(),
        ].filter((item): item is string => !!item),
      }}
    >
      <div
        class="flex w-full min-w-0 max-w-full flex-col gap-2 overflow-hidden rounded-xl border border-border/70 p-2"
        style={{
          background: theme().gradient,
          "border-left": `3px solid ${theme().accent}`,
        }}
        data-component="team-run-tool"
      >
        <div
          class="flex flex-wrap items-center gap-x-3 gap-y-1 text-11-regular text-foreground-subtle"
          data-slot="team-run-summary"
        >
          <span class="inline-flex items-center gap-1.5" data-slot="team-run-identity">
            <ExecutorAvatar kind={executor()} name={title()} class="size-6 rounded-lg" />
            <span class="max-w-40 truncate text-foreground">{title()}</span>
          </span>
          <span
            class="inline-flex items-center gap-1 rounded-full border border-border/70 bg-surface/70 px-1.5 py-0.5"
            data-slot="team-run-state"
            data-state={state()}
          >
            <Icon
              name={teamRunIsActive(state()) ? "lu-loader" : state() === "awaiting_approval" ? "lu-clock" : "check"}
              size="small"
              class={teamRunIsActive(state()) ? "animate-spin" : undefined}
            />
            {stateLabel()}
          </span>
          <span
            class="rounded-full border border-border/60 px-1.5 py-0.5"
            data-slot="team-run-policy"
            data-policy={policy()}
          >
            {policyLabel()}
          </span>
          <span
            class="rounded-full border border-border/60 px-1.5 py-0.5"
            data-slot="team-run-approval"
            data-approval={state() === "awaiting_approval" || state() === "needs_review" ? "attention" : "guarded"}
          >
            {approvalLabel()}
          </span>
          <Show when={phase()}>
            <span>{language.t(teamRunPhaseLabelKey(phase()))}</span>
          </Show>

          <Show when={teams().length > 0}>
            <span>{language.t("team.run.tool.teams", { count: teams().length })}</span>
          </Show>
          <Show when={activeAssignments() > 0}>
            <span>{language.t("team.run.tool.assignments", { count: activeAssignments() })}</span>
          </Show>
        </div>

        <Show when={run()?.goal}>
          <div class="min-w-0 rounded-md bg-surface/50 px-2 py-1.5" data-slot="team-run-goal">
            <span class="mr-1 text-10-medium text-foreground-subtlest">{language.t("team.run.tool.goalLabel")}</span>
            <span
              class="line-clamp-2 break-words text-11-regular text-foreground-subtle"
              style={{ "overflow-wrap": "anywhere" }}
            >
              {run()?.goal}
            </span>
          </div>
        </Show>

        <Show when={assignmentProgress().total > 0}>
          <div class="flex min-w-0 flex-col gap-1" data-slot="team-run-progress">
            <div class="flex flex-wrap justify-between gap-x-3 gap-y-0.5 text-11-regular text-foreground-subtle">
              <span>
                {language.t("team.run.tool.progress", {
                  done: assignmentProgress().done,
                  total: assignmentProgress().total,
                })}
              </span>
              <Show when={assignmentProgress().attention > 0}>
                <span class="text-warning-base">
                  {language.t("team.run.tool.progressAttention", { count: assignmentProgress().attention })}
                </span>
              </Show>
            </div>
            <div
              class="h-1.5 w-full overflow-hidden rounded-full bg-surface/80"
              role="progressbar"
              aria-label={language.t("team.run.tool.progress", {
                done: assignmentProgress().done,
                total: assignmentProgress().total,
              })}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={assignmentProgress().percent}
            >
              <div
                class="h-full rounded-full bg-icon-interactive-base transition-[width] duration-300"
                style={{ width: `${assignmentProgress().percent}%` }}
              />
            </div>
          </div>
        </Show>

        <Show when={run()?.error}>
          <div
            role="alert"
            data-slot="team-run-error"
            class="rounded-lg border border-critical/30 bg-critical/5 px-2.5 py-2 text-11-regular text-critical-base"
          >
            {run()?.error}
          </div>
        </Show>

        <Show when={syncStatus() === "stale" || syncStatus() === "unavailable"}>
          <div
            role="status"
            aria-live="polite"
            data-slot="team-run-sync-status"
            data-sync-state={syncStatus()}
            class="rounded-md bg-surface/70 px-2 py-1.5 text-10-regular text-foreground-subtle"
          >
            {language.t(syncStatus() === "stale" ? "team.run.tool.syncStale" : "team.run.tool.syncUnavailable")}
          </div>
        </Show>

        <Show when={teams().length > 0 || assignments().length > 0}>
          <button
            type="button"
            data-action="team-run-toggle-roster"
            class="self-start rounded-md px-2 py-1 text-11-medium text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
            onClick={() => setShowRoster(!showRoster())}
          >
            {showRoster() ? language.t("team.run.tool.hideRoster") : language.t("team.run.tool.showRoster")}
          </button>
          <Show when={showRoster()}>
            <div class="flex w-full min-w-0 max-w-full flex-col gap-1 overflow-hidden" data-slot="team-run-roster">
              <For each={teams()}>
                {(team) => (
                  <div class="flex w-full min-w-0 max-w-full items-start justify-between gap-2 overflow-hidden rounded-md bg-surface/60 px-2 py-1 text-11-regular">
                    <span class="min-w-0 break-words text-foreground" style={{ "overflow-wrap": "anywhere" }}>
                      {team.members?.find((member) => member.role === "captain")?.name ??
                        team.members?.[0]?.name ??
                        team.profileID ??
                        language.t("team.run.tool.unknownExecutor")}
                    </span>
                    <span class="shrink-0 text-foreground-subtle">{language.t(teamRunPhaseLabelKey(team.phase))}</span>
                  </div>
                )}
              </For>
              <For each={latestAssignments()}>
                {(assignment) => {
                  const details = teamRunAssignmentDetails(assignment.report, assignment.verification)
                  return (
                    <div class="flex w-full min-w-0 max-w-full flex-col gap-1 overflow-hidden rounded-md px-2 py-1 text-11-regular text-foreground-subtle">
                      <div class="flex w-full min-w-0 items-start justify-between gap-2">
                        <span
                          class="flex min-w-0 flex-wrap items-start gap-x-1.5 gap-y-0.5"
                          style={{ "overflow-wrap": "anywhere" }}
                        >
                          <Show when={assignment.employeeID && employeeNames().get(assignment.employeeID)}>
                            {(name) => <span class="shrink-0 text-foreground">{name()}</span>}
                          </Show>
                          <span>{assignment.objective ?? assignment.employeeID}</span>
                          <Show when={(assignment.attempt ?? 1) > 1}>
                            <span class="shrink-0 rounded bg-surface/70 px-1 text-10-regular">
                              {language.t("team.run.tool.attempt", { count: assignment.attempt ?? 1 })}
                            </span>
                          </Show>
                        </span>
                        <span class="flex shrink-0 items-center gap-2">
                          <span>{language.t(teamRunAssignmentLabelKey(assignment.status))}</span>
                          <Show when={params.dir && assignment.sessionID}>
                            <button
                              type="button"
                              class="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-10-medium text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
                              aria-label={language.t("team.run.tool.openEmployeeSession")}
                              title={language.t("team.run.tool.openEmployeeSession")}
                              onClick={(event) => {
                                event.stopPropagation()
                                navigate(`/${params.dir}/session/${assignment.sessionID}`)
                              }}
                            >
                              <Icon name="lu-arrow-up-right" size="small" />
                              {language.t("team.run.tool.openSessionShort")}
                            </button>
                          </Show>
                        </span>
                      </div>
                      <Show
                        when={
                          details.summary ||
                          details.verificationOutcome ||
                          details.verificationSummary ||
                          details.blockers > 0
                        }
                      >
                        <div class="flex min-w-0 flex-col gap-1 border-l border-border-base pl-2 text-10-regular text-foreground-subtle">
                          <Show when={details.summary}>
                            {(summary) => (
                              <p class="m-0 line-clamp-2 break-words" style={{ "overflow-wrap": "anywhere" }}>
                                {summary()}
                              </p>
                            )}
                          </Show>
                          <Show when={details.blockers > 0}>
                            <span class="text-critical-base">
                              {language.t("team.run.tool.reportBlockers", {
                                count: details.blockers,
                              })}
                            </span>
                          </Show>
                          <For each={details.blockerDetails}>
                            {(blocker) => (
                              <p
                                class="m-0 line-clamp-2 break-words text-critical-base/90"
                                style={{ "overflow-wrap": "anywhere" }}
                              >
                                {blocker}
                              </p>
                            )}
                          </For>
                          <Show when={details.verificationOutcome}>
                            {(outcome) => (
                              <span>
                                {language.t("team.run.tool.verification", {
                                  outcome: language.t(`team.run.tool.verificationOutcome.${outcome()}`),
                                })}
                              </span>
                            )}
                          </Show>
                          <Show when={details.verificationSummary}>
                            {(summary) => (
                              <p class="m-0 line-clamp-2 break-words" style={{ "overflow-wrap": "anywhere" }}>
                                {summary()}
                              </p>
                            )}
                          </Show>
                        </div>
                      </Show>
                    </div>
                  )
                }}
              </For>
            </div>
          </Show>
        </Show>

        <Show when={props.output}>
          <button
            type="button"
            data-action="team-run-toggle-output"
            class="self-start rounded-md px-2 py-1 text-11-medium text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
            onClick={() => setShowOutput(!showOutput())}
          >
            {showOutput() ? language.t("team.run.tool.hideDetails") : language.t("team.run.tool.showDetails")}
          </button>
          <Show when={showOutput()}>
            <div data-component="tool-output" data-scrollable>
              <Markdown text={props.output!} />
            </div>
          </Show>
        </Show>
      </div>
    </BasicTool>
  )
}
