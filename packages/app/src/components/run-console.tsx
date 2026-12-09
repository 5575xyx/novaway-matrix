import type {
  MissionDiffView,
  MissionView,
  RunDetail,
  RunEventView,
  RunMetricsView,
  RunReplayView,
  RunView,
  TeamEmployeeView,
  TeamProfileView,
} from "@novaway/sdk/v2"
import { Button } from "@novaway/ui/button"
import { Icon } from "@novaway/ui/icon"
import { Tag } from "@novaway/ui/tag"
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
  type Accessor,
  type Component,
} from "solid-js"
import { RunGuide, type GuideStep } from "@/components/run-guide"
import { guideStates } from "@/components/run-guide.steps"
import { RunLive } from "@/components/run-live"
import type { LiveTask, LiveTeam } from "@/components/run-live.logic"
import { RunPlanReview, type PlanReviewTeam } from "@/components/run-plan-review"
import { acceptanceForGoal, linesOf } from "@/components/run-task"
import { TaskContextInput } from "@/components/task-context-input"
import { TaskDecisionCard } from "@/components/task-decision-card"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

const TERMINAL = new Set(["done", "partial", "failed", "exceeded", "cancelled"])

type RunAssignmentView = {
  id: string
  taskID: string
  employeeID?: string
  attempt: number | string
  status: string
  objective: string
  leaseUntil?: number | string
  report?: Record<string, unknown>
  verification?: Record<string, unknown>
}

/**
 * 生成的 SDK 把 `Schema.Number` 展开成 `number | "NaN" | "Infinity" | "-Infinity"`。
 * 求和时非数字一律按 0 处理 —— 差异统计出错不该让整行渲染崩掉。
 */
const numeric = (value: number | string) => (typeof value === "number" ? value : 0)

/**
 * 墙钟耗时（毫秒 → 人话）。
 *
 * 只在 `startedAt` 存在时有意义；运行中按当前时间算，终态按 `endedAt` 算。
 * 分钟以上给「N 分 M 秒」，一分钟以内只给秒 —— 看板要的是量级，不是精确到毫秒的假精度。
 */
const elapsed = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return minutes > 0 ? minutes + " 分 " + seconds + " 秒" : seconds + " 秒"
}

/**
 * 「团队运行」页。
 *
 * 它回答的是「这次交付到底成立吗」，而不是「聊到哪了」：
 * 左侧是运行列表，右侧是验收台账 —— 通过、失败、未验证、证据过期
 * 四个数字分开显示，未验证永远不会被并进「通过」。
 * 每个数字都能点开看到对应的验收项与实测结果。
 */
export const RunConsole: Component<{
  directory: string
  onOpenSession?: (sessionID: string) => void
  /** 由外层（团队页的工作线列表）指定看哪一次运行。 */
  runID?: string
  /** 把详情回传给外层：团队页用同一份详情画工作线图，不重复拉。 */
  onDetail?: (detail: RunDetail | undefined) => void
  /** 新建表单的展开状态由外层控制（左栏的「新建运行」按钮）。 */
  composing?: boolean
  onComposingChange?: (open: boolean) => void
  /** 刚建好一次运行：外层据此刷新自己的工作线列表并选中它。 */
  onCreated?: (runID: string) => void
  /** 任务工作区使用专家中心用户层动作 API；普通会话仍走兼容的 run API。 */
  userTaskActions?: boolean
}> = (props) => {
  const sdk = useGlobalSDK()
  const language = useLanguage()
  const t = (key: string, vars?: Record<string, unknown>) => language.t(key as never, vars as never)
  type ExpertTaskActionResponse = { data?: { task?: { id?: string } } }
  type ExpertTaskActions = {
    create: (input: unknown) => Promise<ExpertTaskActionResponse>
    approve: (input: unknown) => Promise<ExpertTaskActionResponse>
    pause: (input: unknown) => Promise<ExpertTaskActionResponse>
    resume: (input: unknown) => Promise<ExpertTaskActionResponse>
    retry: (input: unknown) => Promise<ExpertTaskActionResponse>
  }
  const expertTasks = () => (sdk.client.expertCenter as unknown as { tasks2: ExpertTaskActions }).tasks2

  const [selected, setSelected] = createSignal<string | undefined>(undefined)
  const [detail, setDetail] = createSignal<RunDetail | undefined>(undefined)
  const [error, setError] = createSignal("")
  // 成功也要说出来：合并之后用户需要知道合进了哪个分支、是哪个提交。
  const [notice, setNotice] = createSignal("")
  const [busy, setBusy] = createSignal("")
  // 「试跑」：用内置模板直接发起一次运行，不要求用户先去建团队。
  const [profiles, setProfiles] = createSignal<TeamProfileView[]>([])
  const [employees, setEmployees] = createSignal<TeamEmployeeView[]>([])
  // 用哪份模板发起：模板可以有多份，静默取第一份等于替用户选了编制。
  const [profileID, setProfileID] = createSignal("")
  // 专家与专家团互斥：选择具体专家时不再把默认团队一起提交。
  const [employeeID, setEmployeeID] = createSignal("")
  const [composing, setComposing] = createSignal(false)
  const [goal, setGoal] = createSignal("")
  const [criteria, setCriteria] = createSignal("")
  // 相关文件是任务材料的一部分：用户可以只给目标，也可以在高级选项里补充路径。
  const [files, setFiles] = createSignal("")
  // 范围与约束（§5.3 brief）：每行一条，写进队长提示词；不填就是不限定。
  const [scope, setScope] = createSignal("")
  const [constraints, setConstraints] = createSignal("")
  const [budget, setBudget] = createSignal(0)
  // 墙钟上限（分钟）：0 表示不限。超过即停的是新的派发（§7.3）。
  const [wallMinutes, setWallMinutes] = createSignal(0)
  // 成本上限（模型目录的计价单位）：0 表示不限。成本事后才有权威值，所以停的也是新派发。
  const [costCap, setCostCap] = createSignal(0)
  // 持久目标（§3.2）：可选归属。选「新建」时会先建目标再建运行。
  const [missions, setMissions] = createSignal<MissionView[]>([])
  const [missionID, setMissionID] = createSignal("")
  const [missionGoal, setMissionGoal] = createSignal("")
  // 目标累计差异：baseSHA → 当前内容。没有目标时为空。
  const [missionDiff, setMissionDiff] = createSignal<MissionDiffView | undefined>(undefined)
  // 展开中的验收项：点一下看证据，再点一下收起。
  const [openLine, setOpenLine] = createSignal<string | undefined>(undefined)
  // 展开一条员工派工，查看报告声明、证据和独立验证；默认收起，避免运行看板被长文本淹没。
  const [openAssignment, setOpenAssignment] = createSignal<string | undefined>(undefined)
  const [artifactPreview, setArtifactPreview] = createSignal<
    { name: string; path: string; worktree?: string; content: string; type: "text" | "binary" } | undefined
  >(undefined)
  const [artifactDraft, setArtifactDraft] = createSignal("")
  // 通过项默认收起：第一屏只放「需要你看的」，全部通过也不占地方。
  const [showPassed, setShowPassed] = createSignal(false)
  // 次要信息（目标、用量、团队、任务、事件、回放）收进一个折叠区。
  const [showDetails, setShowDetails] = createSignal(false)
  // 新建表单里「范围 / 约束 / 持久目标」是可选的高级项，默认收起。
  const [showNewAdvanced, setShowNewAdvanced] = createSignal(false)
  // 左栏只留主操作；授权、清理、取消这些低频动作收进「更多」。
  const [showMore, setShowMore] = createSignal(false)
  // 命令类验收（§19.1）：命令由人写进去，注册后界面不再回显它。
  const [commandOpen, setCommandOpen] = createSignal(false)
  const [commandText, setCommandText] = createSignal("")
  const [commandRun, setCommandRun] = createSignal("")
  const [commandSeconds, setCommandSeconds] = createSignal(120)
  // 总控开关（§13.1）：关闭时不能启动运行，但历史与计划照旧可以看、可以改。
  const [switchedOn, setSwitchedOn] = createSignal(true)
  // 事件流：按需加载，收起时不发请求。
  const [showEvents, setShowEvents] = createSignal(false)
  const [loadingEvents, setLoadingEvents] = createSignal(false)
  const [events, setEvents] = createSignal<RunEventView[]>([])
  // 指标（§12）：默认收起。收起时不发请求，展开时拉一次由自己的慢轮询刷新。
  const [showMetrics, setShowMetrics] = createSignal(false)
  const [metrics, setMetrics] = createSignal<RunMetricsView | undefined>(undefined)
  const [loadingMetrics, setLoadingMetrics] = createSignal(false)
  // 决策链回放（§12）：按需加载；记住锁属哪次运行，切换运行时不会张冠李戴。
  const [showReplay, setShowReplay] = createSignal(false)
  const [replay, setReplay] = createSignal<RunReplayView | undefined>(undefined)
  const [replayRunID, setReplayRunID] = createSignal<string | undefined>(undefined)
  const [loadingReplay, setLoadingReplay] = createSignal(false)
  const loadingReplayRuns = new Set<string>()
  const NEW_MISSION = "__new"

  /** 新建表单的开关：嵌入时听外层的（团队页左栏的按钮），单页时自己管。 */
  const composingOpen = () => props.composing ?? composing()
  const setComposingOpen = (open: boolean) => {
    setComposing(open)
    props.onComposingChange?.(open)
  }

  const loadDetail = async (runID: string) => {
    try {
      const result = await sdk.client.run.detail({ runID, directory: props.directory })
      if (selected() !== runID) return
      setDetail(result.data ?? undefined)
      setError("")
      const missionID = result.data?.run.missionID
      if (missionID) await loadMissionDiff(missionID)
      else setMissionDiff(undefined)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  /** 目标的累计差异；算不出来就显示原因，不显示「0 个文件」。 */
  const loadMissionDiff = async (missionID: string) => {
    try {
      const result = await sdk.client.mission.diff({ missionID, directory: props.directory })
      setMissionDiff(result.data ?? undefined)
    } catch {
      // 差异只是附加信息：读失败不该盖掉运行本身的错误提示。
      setMissionDiff(undefined)
    }
  }

  /**
   * 运行指标（§12）。
   *
   * 附加信息：读失败不盖掉运行本身的错误提示 —— 指标缺了不影响「这次交付成立吗」。
   * 展开时才拉，且用 15 秒的慢轮询：指标要扫最近若干次运行的事件，不该跟着 3 秒的看板刷新走。
   */
  const loadMetrics = async () => {
    if (loadingMetrics()) return
    setLoadingMetrics(true)
    try {
      const result = await sdk.client.run.metrics({ directory: props.directory })
      setMetrics(result.data ?? undefined)
    } catch {
      setMetrics(undefined)
    } finally {
      setLoadingMetrics(false)
    }
  }

  /**
   * 决策链回放（§12）。
   *
   * 与事件流同一份日志，但回答的是另一个问题：「为什么它认为完成了」。
   * 读失败只影响这个面板，不盖掉运行本身的错误提示 —— 回放是补充证据，不是判据。
   */
  const loadReplay = async (runID: string) => {
    if (loadingReplayRuns.has(runID)) return
    loadingReplayRuns.add(runID)
    setLoadingReplay(true)
    try {
      const result = await sdk.client.run.replay({ runID, directory: props.directory })
      if (selected() !== runID) return
      setReplay(result.data ?? undefined)
      setReplayRunID(runID)
    } catch {
      if (selected() !== runID) return
      setReplay(undefined)
      setReplayRunID(runID)
    } finally {
      loadingReplayRuns.delete(runID)
      setLoadingReplay(loadingReplayRuns.size > 0)
    }
  }

  const toggleReplay = async (runID: string) => {
    if (showReplay()) {
      setShowReplay(false)
      return
    }
    setShowReplay(true)
    if (replayRunID() !== runID) await loadReplay(runID)
  }

  const toggleMetrics = () => {
    const next = !showMetrics()
    setShowMetrics(next)
    if (next) void loadMetrics()
  }

  const reload = async () => {
    const runID = selected()
    if (runID) await loadDetail(runID)
  }

  /**
   * 展开 / 收起事件流。
   *
   * 展开时才拉一次；收起再展开会重新读 —— 运行中事件一直在增长，
   * 缓存一份旧日志只会让人以为「后面什么都没发生」。
   */
  const toggleEvents = async (runID: string) => {
    if (showEvents()) {
      setShowEvents(false)
      return
    }
    setLoadingEvents(true)
    try {
      const result = await sdk.client.run.events({ runID, directory: props.directory })
      // 只留最近 200 条并倒序：看板回答「刚发生了什么」，不是归档。
      setEvents([...(result.data ?? [])].slice(-200).reverse())
      setShowEvents(true)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoadingEvents(false)
    }
  }
  /** 收起时也能看出「有多少条」：否则按钮不说明任何事。 */
  const eventCount = () => (showEvents() ? events().length : 0)

  const act = async (label: string, action: () => Promise<unknown>) => {
    setBusy(label)
    setNotice("")
    try {
      await action()
      await reload()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy("")
    }
  }

  const loadMissions = async () => {
    try {
      const result = await sdk.client.mission.list({ directory: props.directory })
      setMissions(result.data ?? [])
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const loadProfiles = async () => {
    try {
      const result = await sdk.client.profile.list({ directory: props.directory })
      const list = result.data ?? []
      setProfiles(list)
      // 第一份只作为初始值；用户选过之后不再覆盖。
      if (!profileID() && list.length > 0) setProfileID(list[0].id)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const loadEmployees = async () => {
    try {
      const result = await sdk.client.employee.list({ directory: props.directory })
      setEmployees((result.data ?? []).filter((employee) => !employee.archived))
    } catch {
      // 专家目录是可选偏好；读取失败不阻断自动执行任务。
      setEmployees([])
    }
  }

  /**
   * 用内置模板发起运行。
   *
   * 运行只走到 `awaiting_approval`：模板可以替用户编排，不能替用户授权。
   * 交付要求可以由用户补充；未填写时会生成一条可见的目标检查，批准前仍可修改。
   */
  const start = async () => {
    const profile = profiles().find((item) => item.id === profileID()) ?? profiles()[0]
    const text = goal().trim()
    const acceptanceLines = acceptanceForGoal(text, criteria(), t("run.new.generatedAcceptance"))
    const fileLines = linesOf(files())
    const scopeLines = linesOf(scope())
    const constraintLines = linesOf(constraints())
    if ((!props.userTaskActions && !profile) || !text) return
    setBusy("create")
    try {
      if (props.userTaskActions) {
        const session = await sdk.client.session.create({ directory: props.directory, title: text })
        const sessionID = session.data?.id
        if (!sessionID) throw new Error(t("run.new.sessionFailed"))
        const selectedTeamID = showNewAdvanced() && !employeeID() ? profileID() : ""
        const selectedEmployeeID = showNewAdvanced() ? employeeID() : ""
        const created = await expertTasks().create({
          directory: props.directory,
          expertCenterTaskCreatePayload: {
            goal: text,
            mode: selectedTeamID || selectedEmployeeID ? "team" : "auto",
            ...(selectedTeamID ? { teamID: selectedTeamID } : {}),
            ...(selectedEmployeeID ? { employeeID: selectedEmployeeID } : {}),
            sessionID,
            ...(fileLines.length > 0 || scopeLines.length > 0 || constraintLines.length > 0
              ? {
                  brief: {
                    ...(fileLines.length > 0 ? { files: fileLines } : {}),
                    ...(scopeLines.length > 0 ? { scope: scopeLines } : {}),
                    ...(constraintLines.length > 0 ? { constraints: constraintLines } : {}),
                  },
                }
              : {}),
          },
        })
        const taskID = created.data?.task?.id
        if (!taskID) throw new Error(t("run.new.sessionFailed"))
        setComposingOpen(false)
        props.onCreated?.(taskID)
        setGoal("")
        setCriteria("")
        setFiles("")
        setScope("")
        setConstraints("")
        setEmployeeID("")
        return
      }
      // 目标先建：目标准备失败时不该留下一个跑不了的运行。
      let attached = missionID()
      if (attached === NEW_MISSION) {
        const createdMission = await sdk.client.mission.create({
          query_directory: props.directory,
          body_directory: props.directory,
          goal: missionGoal().trim() || text,
        })
        attached = createdMission.data?.id ?? ""
        if (!attached) throw new Error(t("run.new.missionFailed"))
      }
      const session = await sdk.client.session.create({ directory: props.directory, title: text })
      const sessionID = session.data?.id
      if (!sessionID) throw new Error(t("run.new.sessionFailed"))
      const created = await sdk.client.run.create({
        // 请求体里的 directory 和查询参数同名，生成器把它们拆成了 body_directory / query_directory。
        query_directory: props.directory,
        body_directory: props.directory,
        sessionID,
        mode: "team",
        goal: text,
        profileID: profile.id,
        missionID: attached || undefined,
        // 范围与约束原样交给服务端：以前这里不传，用户写了也没人看。
        brief:
          fileLines.length > 0 || scopeLines.length > 0 || constraintLines.length > 0
            ? {
                ...(fileLines.length > 0 ? { files: fileLines } : {}),
                ...(scopeLines.length > 0 ? { scope: scopeLines } : {}),
                ...(constraintLines.length > 0 ? { constraints: constraintLines } : {}),
              }
            : undefined,
        budget: {
          tokens: budget(),
          ...(wallMinutes() > 0 ? { wallMs: Math.round(wallMinutes() * 60_000) } : {}),
          ...(costCap() > 0 ? { cost: costCap() } : {}),
        },
        acceptance: acceptanceLines.map((line, index) => ({ specID: "review-" + (index + 1), text: line })),
      })
      setComposingOpen(false)
      props.onCreated?.(created.data?.run.id ?? "")
      setGoal("")
      setCriteria("")
      setFiles("")
      setScope("")
      setConstraints("")
      setMissionID("")
      setMissionGoal("")
      await loadMissions()
      // 外层会把新运行放回工作线列表并选中它（onCreated）。
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy("")
    }
  }

  const execute = () =>
    act("execute", async () => {
      const runID = selected()
      if (!runID) return
      if (props.userTaskActions) {
        const runState = detail()?.run.state
        if (runState === "blocked") await expertTasks().retry({ taskID: runID, directory: props.directory })
        else await expertTasks().resume({ taskID: runID, directory: props.directory })
        return
      }
      await sdk.client.run.execute({ runID, directory: props.directory })
    })

  /**
   * 清理工作区：只在终态、且确实还有 worktree 时才出现。
   *
   * 集成分支就是这次运行的可交付物 —— 删之前应该已经合并或明确放弃，
   * 所以不做「跑完自动删」，而是留给用户一次明确的点击。
   */
  const cleanup = () =>
    act("cleanup", async () => {
      const runID = selected()
      if (!runID) return
      const result = await sdk.client.run.worktrees.remove({ runID, directory: props.directory })
      const failed = (result.data ?? []).filter((item) => !item.removed)
      if (failed.length > 0)
        setError(failed.map((item) => item.directory + "：" + (item.error ?? "")).join(String.fromCharCode(10)))
    })

  /**
   * 显式放行（§11.2）。
   *
   * 拒绝在本次运行内保持有效，所以「再问一次」必须由人点出来 ——
   * 不做「过一会儿自动重试弹窗」，那等于把用户的拒绝当成噪音。
   */
  const allowDenied = () =>
    act("denials", async () => {
      const runID = selected()
      if (!runID) return
      const result = await sdk.client.run.denials.clear({ runID, directory: props.directory })
      setNotice(t("run.denials.cleared", { count: String(numeric(result.data?.cleared ?? 0)) }))
    })

  /**
   * 复核一条结果不明的工具操作（§8.5）。
   *
   * 人核对完副作用之后的结论只有两种，它们决定的是「同一个调用要不要重跑」：
   * 执行过 → 同键永远跳过；没有执行 → 允许重试。界面不做猜测，也不提供「跳过复核」。
   */
  const reviewOp = (opID: string, verdict: "succeeded" | "abandoned") =>
    act("review", async () => {
      const runID = selected()
      if (!runID) return
      await sdk.client.run.op.review({ runID, opID, directory: props.directory, verdict })
      setNotice(t("run.review.recorded"))
    })

  /**
   * 注册一条命令类验收（§6.2 / §19.1）。
   *
   * 命令只在待人写的这里进入系统：注册之后界面不会再回显它 —— 命令行常带凭据，
   * 之后能看到的只有「这条验收是命令验的、超时多久」。
   */
  const addCommandAcceptance = () =>
    act("acceptance", async () => {
      const runID = selected()
      if (!runID) return
      const text = commandText().trim()
      const run = commandRun().trim()
      if (!text || !run) return
      await sdk.client.run.acceptance.add({
        runID,
        directory: props.directory,
        specID: "cmd-" + Date.now().toString(36),
        text,
        kind: "test",
        verifier: {
          kind: "command",
          run,
          ...(commandSeconds() > 0 ? { timeoutMs: Math.round(commandSeconds() * 1000) } : {}),
        },
      })
      setCommandText("")
      setCommandRun("")
      setCommandOpen(false)
    })

  /**
   * 批准前补一条验收（§4.3）。
   *
   * 计划预览里的验收清单是用户做决定的地方：发现「没有验收标准」时，
   * 最自然的动作是就地补一条，而不是翻到页面底部再找验收台账。
   * 这里只加 `rubric`（一句可复核的话），命令类验收仍走下面的专用入口。
   */
  const addPlanAcceptance = (text: string, owner?: string) =>
    act("acceptance", async () => {
      const run = detail()?.run
      if (!run) return
      await sdk.client.run.acceptance.add({
        runID: run.id,
        directory: props.directory,
        specID: "plan-" + Date.now().toString(36),
        text,
        kind: "rubric",
        ...(owner ? { owner } : {}),
      })
    })

  const acceptanceFor = (acceptanceID: string) => (detail()?.acceptances ?? []).find((item) => item.id === acceptanceID)

  const hasWorktrees = createMemo(() => (detail()?.teams ?? []).some((team) => !!team.worktree))
  const mergeRelevant = createMemo(() => {
    const run = detail()?.run
    return !!run && (!run.readOnly || run.mergeState !== "unmerged")
  })
  const canMergeResult = createMemo(() => {
    const run = detail()?.run
    return (
      !!run &&
      !run.readOnly &&
      hasWorktrees() &&
      run.mergeState !== "merged" &&
      (run.state === "done" || run.state === "partial")
    )
  })
  /** 当前运行属于哪个目标：编号只给人看，悬停给出目标描述。 */
  const currentMission = createMemo(() => missions().find((item) => item.id === detail()?.run.missionID))

  /**
   * 目标的结束只能由用户声明（§3.2）。
   *
   * 运行结束不等于目标完成，目标完成也不会停掉运行 —— 两件事的生命周期是分开的。
   * 所以这里没有「跑完自动完成」的捷径，只有这一下明确的点击。
   */
  /**
   * 放弃的目标才谈得上清理工作区（§3.2）。
   *
   * 活跃目标下次运行还要从这份工作区接着做；已完成的目标还要靠它回答「总共改了什么」。
   * 拒绝的原因要原样显示 —— 「点了没反应」比「不能清」更让人困惑。
   */
  const cleanupMission = () =>
    act("mission", async () => {
      const mission = currentMission()
      if (!mission) return
      const result = await sdk.client.mission.cleanup({ missionID: mission.id, directory: props.directory })
      const data = result.data
      setNotice(data?.removed ? t("run.mission.cleaned") : (data?.reason ?? t("run.mission.cleanupNothing")))
      await loadMissions()
    })

  const setMissionStatus = (status: "active" | "done" | "abandoned") =>
    act("mission", async () => {
      const mission = currentMission()
      if (!mission) return
      await sdk.client.mission.update({ missionID: mission.id, directory: props.directory, status })
      await loadMissions()
    })

  /**
   * 显式合并：把集成分支合进用户当前检出的分支。
   *
   * 它不是运行的收尾动作 —— 跑完不等于要合。合进用户分支是不可撤销地改变
   * 用户的仓库，只能由用户点这一下决定。
   */
  const merge = () =>
    act("merge", async () => {
      const runID = selected()
      if (!runID) return
      const result = await sdk.client.run.merge({ runID, directory: props.directory })
      const data = result.data
      if (data?.merged) {
        // 重复点击不等于又合了一次：这时只说「早就合过了」，并给出当时的分支。
        setNotice(
          data.alreadyMerged
            ? t("run.merge.already", { branch: data.branch ?? "" })
            : t("run.merge.done", { branch: data.branch ?? "", sha: (data.sha ?? "").slice(0, 12) }),
        )
        return
      }
      setNotice("")
      setError(data?.message ?? t("run.merge.failed"))
    })

  const cancel = () =>
    act("cancel", async () => {
      const runID = selected()
      if (!runID) return
      await sdk.client.run.cancel({ runID, directory: props.directory })
    })

  const pause = () =>
    act("pause", async () => {
      const runID = selected()
      if (!runID) return
      if (props.userTaskActions) {
        await expertTasks().pause({ taskID: runID, directory: props.directory })
        return
      }
      await (
        sdk.client.run as unknown as {
          pause: (input: { runID: string; directory: string }) => Promise<unknown>
        }
      ).pause({ runID, directory: props.directory })
    })

  const approve = () =>
    act("approve", async () => {
      const run = detail()?.run
      if (!run) return
      if (props.userTaskActions) {
        await expertTasks().approve({
          taskID: run.id,
          directory: props.directory,
          expertCenterApprovePayload: {
            planVersion: run.planVersion,
            budget: run.budget ?? {},
          },
        })
        return
      }
      await sdk.client.run.approve({
        runID: run.id,
        directory: props.directory,
        planVersion: run.planVersion,
        budget: run.budget ?? {},
        by: "user",
      })
    })

  /**
   * 改授权（§11.1）：只读 ↔ 可写只能在批准之前切换。
   *
   * 这是「放宽必须是显式的」唯一的入口 —— 默认只读，允许改工作区只能由人在
   * 这里点出来；改完版本号递增，刚才的批准作废，要按新授权重新批准。
   */
  const setPolicy = (readOnly: boolean) =>
    act("policy", async () => {
      const run = detail()?.run
      if (!run) return
      await sdk.client.run.policy({ runID: run.id, directory: props.directory, readOnly })
    })

  // 外层指定看哪一次运行（团队页的工作线列表）：选中即刻切换，不等轮询。
  createEffect(() => {
    const id = props.runID
    if (!id || selected() === id) return
    setSelected(id)
    void loadDetail(id)
  })

  // 同一份详情也交给外层画图：团队页不重复请求同一次运行。
  createEffect(() => {
    props.onDetail?.(detail())
  })

  onMount(() => {
    void loadProfiles()
    void loadEmployees()
    void loadMissions()
    void sdk.client.kernel
      .capabilities({ directory: props.directory })
      .then((result) => {
        const feature = (result.data?.features ?? []).find((item) => item.id === "team_orchestration")
        // 老版本内核不报这一项：按开启处理，不因为版本落后就把按钮禁掉。
        setSwitchedOn(feature ? feature.enabled : true)
      })
      .catch(() => setSwitchedOn(true))
    // 运行是后台推进的；没有推送时用串行轮询保证看板不会停在旧状态。
    // 用完成后再排下一次，而不是 setInterval，避免详情/差异请求变慢时堆叠并发请求。
    let disposed = false
    let inFlight = false
    let timer: number | undefined
    const schedule = (delay: number) => {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = window.setTimeout(() => void poll(), delay)
    }
    const poll = async () => {
      if (disposed || inFlight) return
      inFlight = true
      try {
        await reload()
      } finally {
        inFlight = false
        if (!disposed) schedule(document.visibilityState === "visible" ? 3000 : 30_000)
      }
    }
    const onVisibilityChange = () => {
      if (inFlight) return
      schedule(document.visibilityState === "visible" ? 0 : 30_000)
    }
    document.addEventListener("visibilitychange", onVisibilityChange)
    schedule(document.visibilityState === "visible" ? 3000 : 30_000)
    // 指标是慢变量：只在这个面板展开时刷新，且频率比看板低。
    const metricsTimer = setInterval(() => {
      if (document.visibilityState !== "visible") return
      if (showMetrics()) void loadMetrics()
      // 回放会随轮次增长：展开时跟着慢轮询刷新，收起时完全不发请求。
      const runID = selected()
      if (showReplay() && runID) void loadReplay(runID)
    }, 15000)
    onCleanup(() => {
      disposed = true
      document.removeEventListener("visibilitychange", onVisibilityChange)
      if (timer !== undefined) window.clearTimeout(timer)
    })
    onCleanup(() => clearInterval(metricsTimer))
  })

  /**
   * 运行列表里的状态点。
   *
   * 只用一个颜色点，不再加一排标签：列表要能一眼扫过，颜色回答「要不要点开它」。
   * 警示色留给「需要你处理」和「还没跑完」；终态失败是灰的 —— 它不需要你做什么。
   */
  const stateLabel = (state: string) => t(`run.state.${state}`)
  const summary = createMemo(() => detail()?.summary)
  const assignments = createMemo<RunAssignmentView[]>(() => {
    const value = (detail() as unknown as { assignments?: unknown } | undefined)?.assignments
    return Array.isArray(value) ? (value as RunAssignmentView[]) : []
  })
  // Older generated SDKs may not know this additive field yet; the server still returns it.
  const jsonValue = (value: unknown) => {
    if (typeof value === "string") return value
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  const assignmentDetails = (assignment: RunAssignmentView) => {
    const report = assignment.report
    return {
      summary: typeof report?.summary === "string" ? report.summary : "",
      evidence: Array.isArray(report?.evidence) ? report.evidence : [],
      blockers: Array.isArray(report?.blockers) ? report.blockers : [],
      verification: assignment.verification ? jsonValue(assignment.verification) : "",
    }
  }
  /**
   * 验收台账的显示顺序：先看没过的，再看没验的，最后是通过的。
   *
   * 台账原来按注册顺序排，用户要滚过一大片绿色才找到真正要看的那一条。
   * 顺序不影响证据本身，只影响「第一眼看到什么」—— 这正是看板该承担的事。
   */
  const RANK: Record<string, number> = { fail: 0, stale: 1, unverified: 2, pass: 3 }
  const rankedLines = createMemo(() =>
    [...(detail()?.summary.lines ?? [])].sort((a, b) => (RANK[a.outcome] ?? 9) - (RANK[b.outcome] ?? 9)),
  )
  const visibleLines = createMemo(() =>
    showPassed() ? rankedLines() : rankedLines().filter((line) => line.outcome !== "pass"),
  )
  const hiddenPassCount = createMemo(() =>
    showPassed() ? 0 : rankedLines().filter((line) => line.outcome === "pass").length,
  )
  /** 某条验收项的验证记录；按落库顺序显示，最新一次在最后。 */
  const evidenceFor = (acceptanceID: string) =>
    (detail()?.verifications ?? []).filter((record) => record.acceptanceID === acceptanceID)
  /** 上下文被截断的地方：逐条摊开，不让它默默发生（§6.4）。 */
  const truncations = createMemo(() =>
    (detail()?.teams ?? []).flatMap((team) =>
      (team.context?.omitted ?? []).map((item) => ({
        teamID: team.id,
        kind: item.kind,
        count: item.count,
        reason: item.reason,
      })),
    ),
  )
  /** 任务板（§5.5）：按团队摊平，只回答「做什么、到哪一步、谁在做」。 */
  const board = createMemo(() =>
    (detail()?.teams ?? []).flatMap((team) => (team.tasks ?? []).map((task) => ({ teamID: team.id, ...task }))),
  )
  /** 用户层的交付产物：先展示名称和版本，内部 worktree 与调度细节留在高级详情。 */
  const artifacts = createMemo(() =>
    (detail()?.teams ?? []).flatMap((team) =>
      (team.artifacts ?? []).map((artifact) => ({
        ...artifact,
        teamID: team.id,
        worktree: team.worktree,
        teamName: teamName(team),
      })),
    ),
  )
  /**
   * 团队在界面上的名字。
   *
   * 库里的团队行只有模板 id；直接把 `team_xxx` 摆出来，用户没法把它和
   * 「刚才在团队页建的那支队」对上。模板还在就显示模板名，找不到才退回编号。
   */
  const teamName = (team: { id: string; profileID?: string }) =>
    profiles().find((item) => item.id === team.profileID)?.name ??
    t("run.plan.teamFallback", { id: team.profileID ?? team.id })
  const TEAM_PHASES = new Set([
    "queued",
    "running",
    "executing",
    "delivered",
    "rework",
    "failed",
    "exceeded",
    "cancelled",
  ])
  const teamPhaseLabel = (phase: string) => (TEAM_PHASES.has(phase) ? t(`run.team.phase.${phase}`) : phase)
  /** 批准前的计划预览：用运行里已经落库的团队与验收，不额外发请求。 */
  const planTeams = createMemo<PlanReviewTeam[]>(() =>
    (detail()?.teams ?? []).map((team) => {
      const profile = profiles().find((item) => item.id === team.profileID)
      return {
        id: team.id,
        name: teamName(team),
        ...(profile ? { memberCount: profile.memberCount } : {}),
        ...(team.scope?.length ? { scope: team.scope } : {}),
        dependsOn: team.dependsOn,
      }
    }),
  )
  const liveTasks = createMemo<LiveTask[]>(() =>
    board().map((task) => ({
      id: task.id,
      subject: task.subject,
      status: task.status,
      ...(task.owner ? { owner: task.owner } : {}),
    })),
  )
  const liveTeams = createMemo<LiveTeam[]>(() =>
    (detail()?.teams ?? []).map((team) => ({ id: team.id, name: teamName(team), phase: team.phase })),
  )
  /**
   * 左栏「更多」里有没有东西。
   *
   * 没有可选动作时连入口都不出现 —— 一个点开是空的菜单比没有菜单更糟。
   */
  const hasMoreActions = createMemo(() => {
    const run = detail()?.run
    if (!run) return false
    if (canChangePolicy()) return true
    if (run.state === "blocked" || run.state === "needs_review") return true
    if (TERMINAL.has(run.state) && hasWorktrees()) return true
    return !TERMINAL.has(run.state) && !(run.state === "running" && !run.phase)
  })
  /** 只有「等批准」才需要计划预览：批准之后看的是执行进度，不是同一份计划。 */
  const showPlanReview = createMemo(() => detail()?.run.state === "awaiting_approval")
  /**
   * 执行中的实时进度。
   *
   * 正在跑（有 phase）时一定显示；被重启打断后 phase 被清空，但任务板还在，
   * 也把最后的进度留着 —— 不要让人以为「进度没了」。
   * 「已批准但还没开始」不能显示，否则会被读成已经在跑。
   */
  const showLive = createMemo(() => {
    const run = detail()?.run
    if (!run) return false
    if (run.phase) return true
    if (run.state === "paused" || run.state === "blocked" || run.state === "needs_review") return board().length > 0
    return false
  })
  // 与后端同一条规则：批准前、以及批准后还没开工（running 且没有 phase）时可以改授权。
  // 会话里点名的团队会自动批准并落在 running，所以这一段不能漏 —— 否则界面上就没法放宽。
  const canChangePolicy = createMemo(() => {
    const run = detail()?.run
    if (!run) return false
    if (run.state === "planning" || run.state === "awaiting_approval") return true
    return run.state === "running" && !run.phase
  })
  const canExecute = createMemo(() => {
    if (!switchedOn()) return false
    const run = detail()?.run
    if (!run) return false
    // 与后端同一条规则：未批准不跑；已经在执行时也不再显示按钮（重复执行会派发两遍）。
    if (TERMINAL.has(run.state) || run.state === "awaiting_approval") return false
    // 结果不明的工具操作没核对完之前不许续跑（后端同样拒绝）：按钮不出现，
    // 该做的是在上面那几行里核对副作用，而不是再点一次执行。
    if ((detail()?.needsReview?.length ?? 0) > 0) return false
    return !(run.state === "running" && run.phase)
  })

  const canPause = createMemo(() => {
    const run = detail()?.run
    if (!run || TERMINAL.has(run.state)) return false
    if (run.state === "running" && run.phase) return false
    return ["awaiting_approval", "running", "blocked", "needs_review"].includes(run.state)
  })

  /**
   * Retry one failed dispatch without restarting the whole run. The server
   * creates a new attempt and keeps the parent/dispatch audit chain intact.
   */
  const retryAssignment = (assignment: RunAssignmentView) =>
    act("assignment-retry", async () => {
      const runID = selected()
      if (!runID) return
      await sdk.client.run.assignment.retry({
        runID,
        assignmentID: assignment.id,
        directory: props.directory,
      })
      setNotice(t("run.assignments.retryRecorded"))
    })

  const canRetryAssignment = (assignment: RunAssignmentView) =>
    ["failed", "expired", "cancelled", "needs_review"].includes(assignment.status)

  const exportArtifactRecord = (artifact: { name: string; version: string; teamName: string; worktree?: string }) => {
    if (typeof document === "undefined") return
    const payload = JSON.stringify(
      {
        name: artifact.name,
        version: artifact.version,
        source: artifact.teamName,
        ...(artifact.worktree ? { worktree: artifact.worktree } : {}),
      },
      null,
      2,
    )
    const url = URL.createObjectURL(new Blob([payload], { type: "application/json" }))
    const link = document.createElement("a")
    link.href = url
    link.download = `${artifact.name.replace(/[^a-z0-9._-]+/gi, "-")}.artifact.json`
    link.click()
    URL.revokeObjectURL(url)
  }

  const previewArtifact = async (artifact: { name: string; path?: string; worktree?: string }) => {
    if (!artifact.path) return
    setBusy("artifact-preview")
    try {
      const result = await sdk.client.file.read({
        directory: artifact.worktree ?? props.directory,
        path: artifact.path,
      })
      const content = result.data
      if (!content) throw new Error(t("run.artifacts.previewUnavailable"))
      setArtifactPreview({
        name: artifact.name,
        path: artifact.path,
        worktree: artifact.worktree,
        content: content.content,
        type: content.type,
      })
      setArtifactDraft(content.type === "text" ? content.content : "")
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy("")
    }
  }

  const saveArtifact = async () => {
    const preview = artifactPreview()
    if (!preview || preview.type !== "text") return
    setBusy("artifact-save")
    try {
      await sdk.client.file.write({
        directory: preview.worktree ?? props.directory,
        path: preview.path,
        content: artifactDraft(),
      })
      setArtifactPreview({ ...preview, content: artifactDraft() })
      setNotice(t("run.artifacts.saved"))
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy("")
    }
  }

  const downloadArtifact = async (artifact: {
    name: string
    version: string
    teamName: string
    path?: string
    worktree?: string
  }) => {
    if (artifact.path) {
      setBusy("artifact-export")
      try {
        const result = await sdk.client.file.read({
          directory: artifact.worktree ?? props.directory,
          path: artifact.path,
        })
        const content = result.data
        if (!content) throw new Error(t("run.artifacts.previewUnavailable"))
        const blob =
          content.type === "binary"
            ? new Blob([Uint8Array.from(atob(content.content), (char) => char.charCodeAt(0))])
            : new Blob([content.content], { type: "text/plain;charset=utf-8" })
        const url = URL.createObjectURL(blob)
        const link = document.createElement("a")
        link.href = url
        link.download = (artifact.path ?? artifact.name).split(/[\\/]/).pop() || artifact.name
        link.click()
        URL.revokeObjectURL(url)
      } catch (err) {
        setError(errorMessage(err))
      } finally {
        setBusy("")
      }
      return
    }
    exportArtifactRecord(artifact)
  }

  /**
   * 运行状态的人话标签。
   *
   * `running` 同时表示「已批准、还没开始」与「正在执行」。只看状态会把「等人点开始」
   * 说成「执行中」，用户于是以为它已经在跑，也就不明白为什么还要再点一次。
   */
  const runStateLabel = (run: { state: string; phase?: string }) =>
    run.state === "running" && !run.phase ? t("run.state.ready") : t(`run.state.${run.state}`)

  /**
   * 现在该做什么。
   *
   * 看板以前只把状态、轮次、计划版本摆出来，用户得自己推断下一步该点哪里 ——
   * 于是最常见的结果是「点了执行没反应」或者根本不知道还能点。这里把下一步写成
   * 一句话 + 一个按钮，其他地方的动作都是可选的高级操作。
   */
  const nextStep = createMemo(() => {
    const data = detail()
    if (!data) return undefined
    const run = data.run
    const teams = data.teams.length
    const pending = data.needsReview?.length ?? 0
    if (pending > 0)
      return {
        title: t("run.step.reviewTitle", { count: String(pending) }),
        hint: t("run.step.reviewHint"),
      }
    // 计划还没建好时（API / 命令行发起），这里没有按钮可点：先说实话，别落到「失败」。
    if (run.state === "planning") return { title: t("run.step.planningTitle"), hint: t("run.step.planningHint") }
    if (run.state === "awaiting_approval")
      return {
        title: t("run.step.approveTitle", { count: String(teams) }),
        hint: t("run.step.approveHint"),
        action: { label: t("run.action.approve"), busy: "approve", run: approve },
      }
    if (run.state === "running" && !run.phase)
      return {
        title: t("run.step.startTitle", { count: String(teams) }),
        hint: t("run.step.startHint"),
        action: canExecute() ? { label: t("run.action.start"), busy: "execute", run: execute } : undefined,
      }
    if (run.state === "running")
      return {
        title: t("run.step.runningTitle", { round: String(run.roundMain) }),
        hint: t("run.step.runningHint"),
      }
    // `needs_review` 且已没有待核对项：能做的和 `paused` 一样 —— 继续。
    if (run.state === "paused" || run.state === "needs_review")
      return {
        title: t("run.step.resumeTitle"),
        hint: t("run.step.resumeHint"),
        action: canExecute() ? { label: t("run.action.resume"), busy: "execute", run: execute } : undefined,
      }
    if (run.state === "blocked")
      return {
        title: t("run.step.retryTitle"),
        hint: t("run.step.retryHint"),
        action: canExecute() ? { label: t("run.action.retry"), busy: "execute", run: execute } : undefined,
      }
    if (run.state === "done")
      return {
        title: t("run.step.doneTitle"),
        hint:
          run.readOnly && run.mergeState !== "merged"
            ? t("run.step.doneHintReadOnly")
            : !hasWorktrees()
              ? t("run.step.doneHintNoMerge")
              : run.mergeState === "merged"
                ? t("run.step.doneHintMerged")
                : run.mergeState === "merge_failed"
                  ? t("run.step.doneHintMergeFailed")
                  : t("run.step.doneHint"),
        // 合过之后不再提合并：再说一次就是在制造「还能再合一次」的错觉。
        action: canMergeResult() ? { label: t("run.action.merge"), busy: "merge", run: merge } : undefined,
      }
    if (run.state === "partial")
      return {
        title: t("run.step.partialTitle"),
        hint:
          run.mergeState === "merged"
            ? t("run.step.partialHintMerged")
            : run.readOnly
              ? t("run.step.partialHintReadOnly")
              : t("run.step.partialHint"),
        action: canMergeResult() ? { label: t("run.action.merge"), busy: "merge", run: merge } : undefined,
      }
    if (run.state === "exceeded") return { title: t("run.step.exceededTitle"), hint: t("run.step.exceededHint") }
    if (run.state === "cancelled") return { title: t("run.step.cancelledTitle"), hint: t("run.step.cancelledHint") }
    return { title: t("run.step.failedTitle"), hint: t("run.step.failedHint") }
  })

  /**
   * 使用引导的步骤条（§4.3）。
   *
   * 它和「现在该做什么」分工不同：那一句回答「此刻点哪里」，这一条回答
   * 「一共几步、走到哪了、后面还有什么」。状态只影响高亮，说明文字是静态的，
   * 点开就能看到每一步在做什么 —— 新用户不必先去读文档。
   */
  const guideSteps = createMemo<GuideStep[]>(() => {
    const data = detail()
    if (!data) return []
    const run = data.run
    return guideStates({
      state: run.state,
      mergeState: run.mergeState,
      accepted: (data.summary?.lines?.length ?? 0) > 0,
      hasWorktrees: hasWorktrees() && mergeRelevant(),
    }).map((step) => ({
      id: step.id,
      state: step.state,
      title: t("run.guide." + step.id + ".title"),
      hint: t("run.guide." + step.id + ".hint"),
    }))
  })

  /**
   * 空状态的三步：第一条先看有没有团队模板。
   *
   * 没有模板时，新建按钮根本不出现 —— 与其让人点一个不存在的入口，
   * 不如把「先建模板」写成第一步并标成当前。
   */
  const emptySteps = createMemo(() =>
    props.userTaskActions
      ? [
          { text: t("run.empty.auto.step1"), done: true },
          { text: t("run.empty.auto.step2"), done: false },
          { text: t("run.empty.auto.step3"), done: false },
        ]
      : [
          { text: t("run.empty.step1"), done: profiles().length > 0 },
          { text: t("run.empty.step2"), done: false },
          { text: t("run.empty.step3"), done: false },
        ],
  )

  /**
   * 只读提醒：最常见的误解是「跑完了怎么没改我的代码」。
   * 只在开工前说 —— 开工后改授权需要重新批准，说了也做不了。
   */
  const guideNote = createMemo(() => {
    const run = detail()?.run
    if (!run || !canChangePolicy() || !run.readOnly) return undefined
    return t("run.guide.readOnly")
  })

  /**
   * 指标面板。
   *
   * 本地统计、不上报、不排名。算不出来的指标列在 `unavailable` 里并写明原因，
   * 不用 0 冒充「没有这项」——那会让人以为跑得很干净。
   */
  const renderMetrics = (data: RunMetricsView) => (
    <div class="flex flex-col gap-1 px-1 py-1 text-ui-xs leading-relaxed text-foreground-subtle">
      <div>
        {t("run.metrics.window", {
          runs: numeric(data.window.runs),
          covered: numeric(data.window.eventsCovered),
        })}
      </div>
      <div class="flex flex-wrap gap-x-2 gap-y-0.5">
        <For each={data.states}>
          {(entry) => (
            <span>
              {stateLabel(entry.state)} {numeric(entry.runs)}
            </span>
          )}
        </For>
      </div>
      <div class="flex flex-wrap gap-x-2 gap-y-0.5">
        <span>{t("run.metrics.settled", { n: numeric(data.tokens.settled).toLocaleString() })}</span>
        {/* 用量不明单独显示：不并入已结算，也不并进总数。 */}
        <Show when={numeric(data.tokens.unknown) > 0}>
          <span class="text-warning-base">
            {t("run.metrics.unknown", { n: numeric(data.tokens.unknown).toLocaleString() })}
          </span>
        </Show>
        <span class="text-foreground-subtlest">
          {t("run.metrics.coverage", {
            covered: numeric(data.tokens.covered),
            runs: numeric(data.window.runs),
          })}
        </span>
        <Show when={numeric(data.tokens.overrunRuns) > 0}>
          <span class="text-critical-base">{t("run.metrics.overrun", { n: numeric(data.tokens.overrunRuns) })}</span>
        </Show>
        {/* 成本只统计有提供方回报的运行；覆盖率单列，不把缺数据的运行当 0。 */}
        <Show when={numeric(data.tokens.costCovered) > 0}>
          <span title={t("run.metrics.costHint")}>
            {t("run.metrics.cost", {
              n: numeric(data.tokens.cost).toFixed(4),
              runs: numeric(data.tokens.costCovered),
            })}
          </span>
        </Show>
      </div>
      <div class="flex flex-wrap gap-x-2 gap-y-0.5">
        <For each={data.rounds}>
          {(entry) => <span>{t("run.metrics.round", { round: numeric(entry.round), runs: numeric(entry.runs) })}</span>}
        </For>
      </div>
      <Show when={numeric(data.rework.total) > 0}>
        <div class="flex flex-col gap-0.5">
          <span>{t("run.metrics.rework", { n: numeric(data.rework.total) })}</span>
          <For each={data.rework.top}>
            {(entry) => (
              <span class="truncate pl-2 text-foreground-subtlest" title={entry.reason}>
                {entry.reason} × {numeric(entry.count)}
              </span>
            )}
          </For>
        </div>
      </Show>
      <div>
        {data.attempts.failureRate !== undefined
          ? t("run.metrics.failureRate", {
              failed: numeric(data.attempts.failed),
              dispatched: numeric(data.attempts.dispatched),
              percent: Math.round(numeric(data.attempts.failureRate!) * 100),
            })
          : t("run.metrics.failureUnknown")}
      </div>
      <div>
        {data.blockers.rate !== undefined
          ? t("run.metrics.blocked", {
              n: numeric(data.blockers.runs),
              percent: Math.round(numeric(data.blockers.rate!) * 100),
            })
          : t("run.metrics.blockedUnknown")}
      </div>
      {/* 验证开销占比（§12）：只算有用途标注的结算；历史账本单列说明。 */}
      <div>
        {data.spend.verificationShare !== undefined
          ? t("run.metrics.verification", {
              percent: Math.round(numeric(data.spend.verificationShare!) * 100),
              dispatch: numeric(data.spend.dispatch).toLocaleString(),
              verification: numeric(data.spend.verification).toLocaleString(),
            })
          : t("run.metrics.verificationUnknown")}
        <Show when={numeric(data.spend.partialRuns) > 0}>
          <span class="text-foreground-subtlest">
            {" "}
            {t("run.metrics.verificationPartial", { n: numeric(data.spend.partialRuns) })}
          </span>
        </Show>
      </div>
      {/* 算不出来的指标要说出来：空着会被读成「没有这项」。 */}
      <For each={data.unavailable}>
        {(entry) => (
          <div class="text-foreground-subtlest">
            {t("run.metrics.unavailable", { metric: entry.metric, reason: entry.reason })}
          </div>
        )}
      </For>
    </div>
  )

  /**
   * 运行的操作：最上面那一个就是「现在最该做的事」，其余收进「更多」。
   *
   * 只有一处排版（横排在控制台顶部）：以前分页面/嵌入两套，判断逻辑迟早会漂。
   */
  const renderActions = (data: Accessor<RunDetail>) => (
    <>
      <Show when={nextStep()?.action}>
        {(action) => (
          <Button variant="primary" size="small" disabled={busy() !== ""} onClick={() => void action().run()}>
            {busy() === action().busy ? t("run.action.working") : action().label}
          </Button>
        )}
      </Show>
      <Show when={hasMoreActions()}>
        <button
          type="button"
          class="flex items-center gap-1.5 rounded-md px-2 py-1 text-ui-xs text-foreground-subtle transition-colors hover:bg-hover hover:text-foreground"
          onClick={() => setShowMore((open) => !open)}
        >
          <Icon name={showMore() ? "chevron-down" : "chevron-right"} size="small" />
          {t("run.action.more")}
        </button>
      </Show>
      <Show when={showMore()}>
        <div class="flex flex-wrap items-center gap-1.5">
          {/* 授权只能在开工之前改；放开写操作是人的决定，不是默认值。 */}
          <Show when={canChangePolicy()}>
            <Button
              variant="ghost"
              size="small"
              title={t("run.policy.hint")}
              disabled={busy() !== ""}
              onClick={() => void setPolicy(!data().run.readOnly)}
            >
              {data().run.readOnly ? t("run.policy.allowWrites") : t("run.policy.makeReadOnly")}
            </Button>
          </Show>
          <Show when={data().run.state === "blocked" || data().run.state === "needs_review"}>
            <Button
              variant="ghost"
              size="small"
              title={t("run.action.openSessionHint")}
              disabled={!props.onOpenSession}
              onClick={() => props.onOpenSession?.(data().run.sessionID)}
            >
              {t("run.action.openSession")}
            </Button>
          </Show>
          <Show when={canMergeResult()}>
            <Button
              variant="ghost"
              size="small"
              title={t("run.action.mergeHint")}
              disabled={busy() !== ""}
              onClick={() => void merge()}
            >
              {busy() === "merge" ? t("run.action.merging") : t("run.action.merge")}
            </Button>
          </Show>
          <Show when={TERMINAL.has(data().run.state) && hasWorktrees()}>
            <Button
              variant="ghost"
              size="small"
              title={t("run.action.cleanupHint")}
              disabled={busy() !== ""}
              onClick={() => void cleanup()}
            >
              {busy() === "cleanup" ? t("run.action.cleaning") : t("run.action.cleanup")}
            </Button>
          </Show>
          <Show when={canPause()}>
            <Button
              variant="ghost"
              size="small"
              title={t("run.action.pauseHint")}
              disabled={busy() !== ""}
              onClick={() => void pause()}
            >
              {busy() === "pause" ? t("run.action.pausing") : t("run.action.pause")}
            </Button>
          </Show>
          <Show when={!TERMINAL.has(data().run.state) && !(data().run.state === "running" && !data().run.phase)}>
            <Button variant="ghost" size="small" disabled={busy() !== ""} onClick={() => void cancel()}>
              {t("run.action.cancel")}
            </Button>
          </Show>
        </div>
      </Show>
    </>
  )

  return (
    <div class="flex h-full min-h-0 flex-col bg-background">
      {/* 不再有页头：这个控制台嵌在团队页里，页头与返回都属于团队页。 */}

      <Show when={error()}>
        <div class="shrink-0 border-b border-border px-4 py-1.5 text-ui-xs text-critical-base">{error()}</div>
      </Show>

      <Show when={notice()}>
        <div class="shrink-0 border-b border-border px-4 py-1.5 text-ui-xs text-success-base">{notice()}</div>
      </Show>

      {/* 关闭 ≠ 删数据、也不停已在跑的运行：页面照旧可看可改，只是不能开始新的执行。 */}
      <Show when={!switchedOn()}>
        <div class="shrink-0 border-b border-border px-4 py-1.5 text-ui-xs text-warning-base">
          {t("run.switch.off")}
        </div>
      </Show>

      <div class="flex min-h-0 flex-1 flex-col">
        {/* 操作条横在内容上方：左栏是团队列表与工作线，这里不再塞第二列。 */}
        <div class="shrink-0 border-b border-border px-3 py-1.5">
          <div class="flex flex-wrap items-center gap-1.5">
            <Button variant="ghost" size="small" onClick={() => void reload()}>
              <Icon name="refresh" size="small" />
              {t("run.action.refresh")}
            </Button>
            <Show when={profiles().length > 0}>
              <Button
                variant="ghost"
                size="small"
                title={t("run.action.newHint")}
                onClick={() => setComposingOpen(true)}
              >
                <Icon name="plus" size="small" />
                {t("run.action.new")}
              </Button>
            </Show>
            <Show when={detail()}>{(data) => renderActions(data)}</Show>
            {/* 指标（§12）：本地统计，不上报、不排名。默认收起，展开时才拉一次。 */}
            <Button variant="ghost" size="small" title={t("run.metrics.hint")} onClick={toggleMetrics}>
              <Icon size="small" name={showMetrics() ? "chevron-down" : "chevron-right"} />
              {t("run.metrics.title")}
            </Button>
          </div>
          <Show when={showMetrics()}>
            <div class="mt-2 border-t border-border px-1 pt-2">
              <Show
                when={metrics()}
                fallback={
                  <div class="px-1 py-1 text-ui-xs text-foreground-subtlest">
                    {loadingMetrics() ? t("run.metrics.loading") : t("run.metrics.empty")}
                  </div>
                }
              >
                {(data) => (
                  <Show
                    when={numeric(data().window.runs) > 0}
                    fallback={<div class="px-1 py-1 text-ui-xs text-foreground-subtlest">{t("run.metrics.empty")}</div>}
                  >
                    {renderMetrics(data())}
                  </Show>
                )}
              </Show>
            </div>
          </Show>
        </div>

        <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
          <Show when={composingOpen()}>
            <div class="flex flex-col gap-3 p-4">
              <div>
                <div class="text-15-medium text-foreground">{t("run.new.title")}</div>
                <div class="mt-1 text-ui-xs text-foreground-subtle">{t("run.new.hint")}</div>
                {/* 先说清顺序：创建 ≠ 开始跑。不写这一步，用户填完表单会以为活已经派下去了。 */}
                <ol class="mt-2 flex flex-col gap-1.5 rounded-md border border-border bg-surface px-2.5 py-2 text-ui-xs leading-relaxed text-foreground-subtle">
                  <For each={[t("run.new.step1"), t("run.new.step2"), t("run.new.step3")]}>
                    {(text, index) => (
                      <li class="flex items-start gap-2">
                        <span class="mt-px grid size-4 shrink-0 place-items-center rounded-full bg-surface-interactive-weak text-[10px] text-text-interactive-base">
                          {index() + 1}
                        </span>
                        <span>{text}</span>
                      </li>
                    )}
                  </For>
                </ol>
              </div>
              <Show when={showNewAdvanced()}>
                <label class="flex flex-col gap-1">
                  <span class="text-ui-xs text-foreground-subtle">{t("run.new.template")}</span>
                  <select
                    class="h-9 w-full rounded-md border border-border bg-surface px-2 text-ui-base text-foreground outline-none"
                    value={profileID()}
                    onChange={(event) => {
                      setProfileID(event.currentTarget.value)
                      setEmployeeID("")
                    }}
                  >
                    <For each={profiles()}>
                      {(profile) => (
                        <option value={profile.id}>
                          {profile.name} · {t("team.profiles.memberCount", { count: profile.memberCount })}
                        </option>
                      )}
                    </For>
                  </select>
                  <span class="text-ui-xs text-foreground-subtlest">{t("run.new.templateHint")}</span>
                </label>
                <Show when={employees().length > 0}>
                  <label class="flex flex-col gap-1">
                    <span class="text-ui-xs text-foreground-subtle">{t("run.new.expert")}</span>
                    <select
                      class="h-9 w-full rounded-md border border-border bg-surface px-2 text-ui-base text-foreground outline-none"
                      value={employeeID()}
                      onChange={(event) => setEmployeeID(event.currentTarget.value)}
                    >
                      <option value="">{t("run.new.expertAuto")}</option>
                      <For each={employees()}>
                        {(employee) => (
                          <option value={employee.id}>
                            {employee.name} · {employee.job}
                          </option>
                        )}
                      </For>
                    </select>
                    <span class="text-ui-xs text-foreground-subtlest">{t("run.new.expertHint")}</span>
                  </label>
                </Show>
              </Show>
              <label class="flex flex-col gap-1">
                <span class="text-ui-xs text-foreground-subtle">{t("run.new.goal")}</span>
                <textarea
                  class="min-h-16 resize-none rounded-md border border-border bg-surface px-2 py-1.5 text-ui-base text-foreground outline-none placeholder:text-foreground-subtle focus:border-border-focus"
                  rows={2}
                  value={goal()}
                  placeholder={t("run.new.goalPlaceholder")}
                  onInput={(event) => setGoal(event.currentTarget.value)}
                />
              </label>
              <label class="flex flex-col gap-1">
                <span class="text-ui-xs text-foreground-subtle">{t("run.new.acceptance")}</span>
                <textarea
                  class="min-h-24 resize-none rounded-md border border-border bg-surface px-2 py-1.5 text-ui-base text-foreground outline-none placeholder:text-foreground-subtle focus:border-border-focus"
                  rows={4}
                  value={criteria()}
                  placeholder={t("run.new.acceptancePlaceholder")}
                  onInput={(event) => setCriteria(event.currentTarget.value)}
                />
                <span class="text-ui-xs text-foreground-subtlest">{t("run.new.acceptanceHint")}</span>
              </label>
              {/*
                范围、约束、持久目标都是「有就写，没有也能跑」的可选项。
                默认展开会让第一次用的人以为全都要填；收起来，需要时再点开。
              */}
              <button
                type="button"
                class="flex items-center gap-1.5 self-start text-ui-xs text-foreground-subtle transition-colors hover:text-foreground"
                onClick={() => setShowNewAdvanced((open) => !open)}
              >
                <Icon name={showNewAdvanced() ? "chevron-down" : "chevron-right"} size="small" />
                {showNewAdvanced() ? t("run.new.advancedHide") : t("run.new.advanced")}
              </button>
              <Show when={showNewAdvanced()}>
                <TaskContextInput value={files()} onInput={setFiles} />
                <div class="grid gap-3 sm:grid-cols-2">
                  <label class="flex flex-col gap-1">
                    <span class="text-ui-xs text-foreground-subtle">{t("run.new.scope")}</span>
                    <textarea
                      class="min-h-16 resize-none rounded-md border border-border bg-surface px-2 py-1.5 text-ui-base text-foreground outline-none placeholder:text-foreground-subtle focus:border-border-focus"
                      rows={2}
                      value={scope()}
                      placeholder={t("run.new.scopePlaceholder")}
                      onInput={(event) => setScope(event.currentTarget.value)}
                    />
                  </label>
                  <label class="flex flex-col gap-1">
                    <span class="text-ui-xs text-foreground-subtle">{t("run.new.constraints")}</span>
                    <textarea
                      class="min-h-16 resize-none rounded-md border border-border bg-surface px-2 py-1.5 text-ui-base text-foreground outline-none placeholder:text-foreground-subtle focus:border-border-focus"
                      rows={2}
                      value={constraints()}
                      placeholder={t("run.new.constraintsPlaceholder")}
                      onInput={(event) => setConstraints(event.currentTarget.value)}
                    />
                  </label>
                </div>
                <span class="-mt-2 text-ui-xs text-foreground-subtlest">{t("run.new.briefHint")}</span>
                <label class="flex flex-col gap-1">
                  <span class="text-ui-xs text-foreground-subtle">{t("run.new.mission")}</span>
                  <select
                    class="h-8 rounded-md border border-border bg-surface px-2 text-ui-base text-foreground outline-none focus:border-border-focus"
                    value={missionID()}
                    onChange={(event) => setMissionID(event.currentTarget.value)}
                  >
                    <option value="">{t("run.new.missionNone")}</option>
                    <For each={missions()}>
                      {(mission) => <option value={mission.id}>{mission.label + " · " + mission.goal}</option>}
                    </For>
                    <option value={NEW_MISSION}>{t("run.new.missionNew")}</option>
                  </select>
                  <Show when={missionID() === NEW_MISSION}>
                    <input
                      class="h-8 rounded-md border border-border bg-surface px-2 text-ui-base text-foreground outline-none placeholder:text-foreground-subtle focus:border-border-focus"
                      value={missionGoal()}
                      placeholder={t("run.new.missionGoalPlaceholder")}
                      onInput={(event) => setMissionGoal(event.currentTarget.value)}
                    />
                  </Show>
                  <span class="text-ui-xs text-foreground-subtlest">{t("run.new.missionHint")}</span>
                </label>
              </Show>
              <div class="flex flex-wrap items-center gap-3">
                <label class="flex items-center gap-2">
                  <span class="text-ui-xs text-foreground-subtle">{t("run.new.budget")}</span>
                  <input
                    type="number"
                    min="0"
                    step="1000"
                    class="h-8 w-32 rounded-md border border-border bg-surface px-2 text-ui-base text-foreground outline-none focus:border-border-focus"
                    value={budget()}
                    onInput={(event) => setBudget(Number(event.currentTarget.value) || 0)}
                  />
                  <span class="text-ui-xs text-foreground-subtlest">{t("run.new.budgetHint")}</span>
                </label>
                {/* 墙钟上限（§7.3）：0 表示不限；超过即停的是新的派发，不是正在跑的。 */}
                <label class="flex items-center gap-2">
                  <span class="text-ui-xs text-foreground-subtle">{t("run.new.wall")}</span>
                  <input
                    type="number"
                    min="0"
                    step="5"
                    class="h-8 w-24 rounded-md border border-border bg-surface px-2 text-ui-base text-foreground outline-none focus:border-border-focus"
                    value={wallMinutes()}
                    onInput={(event) => setWallMinutes(Number(event.currentTarget.value) || 0)}
                  />
                </label>
                {/* 成本上限（§7.3）：同样 0 表示不限；成本只在调用返回后才有权威值。 */}
                <label class="flex items-center gap-2">
                  <span class="text-ui-xs text-foreground-subtle">{t("run.new.cost")}</span>
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    class="h-8 w-24 rounded-md border border-border bg-surface px-2 text-ui-base text-foreground outline-none focus:border-border-focus"
                    value={costCap()}
                    onInput={(event) => setCostCap(Number(event.currentTarget.value) || 0)}
                  />
                </label>
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <Button
                  variant="primary"
                  size="small"
                  disabled={busy() !== "" || !goal().trim()}
                  onClick={() => void start()}
                >
                  {busy() === "create" ? t("run.new.creating") : t("run.new.start")}
                </Button>
                <Button variant="ghost" size="small" onClick={() => setComposingOpen(false)}>
                  {t("run.new.cancel")}
                </Button>
                <span class="text-ui-xs text-foreground-subtlest">{t("run.new.approvalHint")}</span>
              </div>
            </div>
          </Show>
          <Show when={!composingOpen()}>
            <Show
              when={detail()}
              fallback={
                <div class="flex h-full items-center justify-center p-6">
                  <div class="w-full max-w-md rounded-xl border border-border bg-surface p-5 text-center">
                    <div class="text-15-medium text-foreground">{t("run.empty.title")}</div>
                    <div class="mt-1 text-ui-xs leading-relaxed text-foreground-subtle">
                      {t(props.userTaskActions ? "run.empty.auto.hint" : "run.empty.hint")}
                    </div>
                    <div class="mt-3 text-left text-ui-xs text-foreground-subtle">
                      {t(props.userTaskActions ? "run.empty.auto.steps" : "run.empty.steps")}
                    </div>
                    <ol class="mt-1 flex flex-col gap-1.5 text-left text-ui-xs leading-relaxed text-foreground-subtle">
                      <For each={emptySteps()}>
                        {(step, index) => (
                          <li class="flex items-start gap-2">
                            <span
                              class="mt-px grid size-4 shrink-0 place-items-center rounded-full text-[10px]"
                              classList={{
                                "bg-surface-success-weak text-success-base": step.done,
                                "bg-surface-interactive-weak text-text-interactive-base":
                                  !step.done && index() === (props.userTaskActions ? 1 : profiles().length > 0 ? 1 : 0),
                                "bg-border text-foreground-subtle":
                                  !step.done && index() !== (props.userTaskActions ? 1 : profiles().length > 0 ? 1 : 0),
                              }}
                            >
                              <Show when={step.done} fallback={index() + 1}>
                                <Icon name="circle-check" size="small" />
                              </Show>
                            </span>
                            <span>{step.text}</span>
                          </li>
                        )}
                      </For>
                    </ol>
                    <Show
                      when={props.userTaskActions || profiles().length > 0}
                      fallback={
                        <div class="mt-3 text-ui-xs leading-relaxed text-foreground-subtlest">
                          {t("run.empty.noProfile")}
                        </div>
                      }
                    >
                      <Button variant="primary" size="small" class="mt-3" onClick={() => setComposingOpen(true)}>
                        {t(props.userTaskActions ? "run.empty.auto.action" : "run.empty.action")}
                      </Button>
                    </Show>
                  </div>
                </div>
              }
            >
              {(data) => (
                <div class="flex flex-col gap-3 p-4">
                  {/*
                    「现在该做什么」放在最上面：一个标题、一句解释、一个按钮。
                    看板的其他部分都是证据与细节，不该让人先读一遍才知道下一步点哪里。
                  */}
                  <Show when={nextStep()}>
                    {(step) => (
                      <div class="flex flex-col gap-2 rounded-lg border border-border bg-surface px-3 py-2">
                        {/* 目标在最上面：先确认「这次在做什么」，再看步骤与下一步。 */}
                        <div class="flex items-start gap-2">
                          <div class="min-w-0 flex-1">
                            <div class="truncate text-15-medium text-foreground">{data().run.goal}</div>
                            {/* 用户自己声明的范围与约束（§5.3）：它们确实进了队长提示词，这里可回看。 */}
                            <Show when={data().run.brief}>
                              {(brief) => (
                                <div
                                  class="mt-0.5 truncate text-ui-xs text-foreground-subtle"
                                  title={[brief().scope?.join("、"), brief().constraints?.join("、"), brief().context]
                                    .filter(Boolean)
                                    .join(" ｜ ")}
                                >
                                  {t("run.brief", {
                                    scope: (brief().scope ?? []).join("、") || t("run.brief.none"),
                                    constraints: (brief().constraints ?? []).join("、") || t("run.brief.none"),
                                  })}
                                  <Show when={(brief().files ?? []).length > 0}>
                                    <span class="ml-1">
                                      · {t("run.brief.files", { files: (brief().files ?? []).join("、") })}
                                    </span>
                                  </Show>
                                </div>
                              )}
                            </Show>
                            <div class="mt-1 flex flex-wrap items-center gap-1.5">
                              <Tag>{runStateLabel(data().run)}</Tag>
                              {/*
                                §4.3：头部要同时给运行状态与当前阶段。阶段只做展示
                                （调度器不拿它做判断），但它回答「现在卡在哪一步」。
                              */}
                              <Show when={data().run.phase}>
                                {(phase) => <Tag title={t("run.phaseHint")}>{t(`run.phase.${phase()}`)}</Tag>}
                              </Show>
                              {/*
                                模式、授权、轮次、计划版本不再占用头部：它们回答的是「这次运行是怎么配的」，
                                不是「现在该做什么」。放进下面的详情区，需要时再看。
                              */}
                              {/*
                                合并状态单独一颗标签（§4.3）：`done` 说的是「交付通过验收」，
                                不是「已经合进你的分支」。没有这一颗，刷新之后看板就答不上「合没合」。
                              */}
                              <Show
                                when={
                                  mergeRelevant() &&
                                  (TERMINAL.has(data().run.state) || data().run.mergeState !== "unmerged")
                                }
                              >
                                <Tag
                                  class={data().run.mergeState === "merge_failed" ? "text-critical-base" : undefined}
                                  title={t("run.merge.stateHint")}
                                >
                                  {t(`run.merge.state.${data().run.mergeState}`)}
                                </Tag>
                              </Show>
                              {/*
                                §4.3：头部要同时给「预算用了多少 / 上限」与墙钟。
                                预算按承诺量（已结算 + 用量不明 + 在途预占）算 —— 只报已结算会让
                                「还剩多少」在运行中一直是假的。
                              */}
                              <Show when={data().run.usage}>
                                {(usage) => (
                                  <Tag title={t("run.usage.capHint")}>
                                    {t("run.usage.cap", {
                                      used: (
                                        numeric(usage().reserved) +
                                        numeric(usage().settled) +
                                        numeric(usage().unknown)
                                      ).toLocaleString(),
                                      cap: numeric(usage().cap).toLocaleString(),
                                    })}
                                  </Tag>
                                )}
                              </Show>
                              <Show when={data().run.startedAt}>
                                {(started) => (
                                  <Tag title={t("run.wall.hint")}>
                                    {t("run.wall", {
                                      time: elapsed(numeric(data().run.endedAt ?? Date.now()) - numeric(started())),
                                    })}
                                  </Tag>
                                )}
                              </Show>
                            </div>
                            {/*
                              终态/阻塞的原因：接口一直有 `run.error`，界面却从不显示 ——
                              用户只看到「失败」两个字，不知道是名册坏了、集成冲突还是没交付。
                              这里只放内核写下的那句总结（团队 id / 原因），不放任何事件原文。
                            */}
                            <Show when={data().run.error}>
                              {(reason) => (
                                <div class="mt-1 text-ui-xs text-foreground-subtle" title={reason()}>
                                  {t("run.reason", { reason: reason() })}
                                </div>
                              )}
                            </Show>
                          </div>
                        </div>
                        {/* 步骤条：先让人看到全局，再读「现在该做什么」。 */}
                        <RunGuide steps={guideSteps()} />
                        <div class="flex flex-col gap-2 border-t border-border pt-2">
                          <div class="min-w-0">
                            <div class="text-15-medium text-foreground">{step().title}</div>
                            <div class="mt-0.5 text-ui-xs leading-relaxed text-foreground-subtle">{step().hint}</div>
                            <Show when={guideNote()}>
                              {(note) => <div class="mt-1 text-ui-xs leading-relaxed text-warning-base">{note()}</div>}
                            </Show>
                          </div>
                          {/*
                            批准前先把计划摊开：谁来做、怎样算做到、能不能改文件、花多少预算。
                            没有这一块，「批准」就只是一个让人心里没底的按钮。
                          */}
                          <Show when={showPlanReview()}>
                            <RunPlanReview
                              planVersion={data().run.planVersion}
                              teams={planTeams()}
                              acceptances={data().acceptances}
                              readOnly={data().run.readOnly}
                              budgetTokens={data().run.budget?.tokens}
                              busy={busy() === "acceptance"}
                              onAddAcceptance={addPlanAcceptance}
                            />
                          </Show>
                          {/* 执行中：第几轮、做到多少、此刻在做什么。 */}
                          <Show when={showLive()}>
                            <RunLive
                              state={data().run.state}
                              {...(data().run.phase ? { phase: data().run.phase } : {})}
                              round={data().run.roundMain}
                              updatedAt={data().run.updatedAt}
                              tasks={liveTasks()}
                              teams={liveTeams()}
                            />
                          </Show>
                          <Show when={step().action}>
                            {(action) => (
                              <div class="flex justify-end">
                                <Button
                                  variant="primary"
                                  size="small"
                                  disabled={busy() !== ""}
                                  onClick={() => void action().run()}
                                >
                                  {busy() === action().busy ? t("run.action.working") : action().label}
                                </Button>
                              </div>
                            )}
                          </Show>
                        </div>
                      </div>
                    )}
                  </Show>
                  <Show when={!showPlanReview()}>
                    {/*
                    结论只占一行：通过 / 失败 / 未验证 / 过期。
                    四块大卡片占了半屏却只说了四个数字；未验证与过期本来也不是「通过」，
                    所以它们直接写在同一条里，靠颜色区分，不靠格子大小。
                  */}
                    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-border bg-surface px-3 py-2 text-ui-xs">
                      <span class="text-foreground-subtle" title={t("run.metric.passHint")}>
                        {t("run.metric.pass")} <b class="text-success-base">{summary()?.pass ?? 0}</b>
                      </span>
                      <span class="text-foreground-subtle" title={t("run.metric.failHint")}>
                        {t("run.metric.fail")} <b class="text-critical-base">{summary()?.fail ?? 0}</b>
                      </span>
                      <span class="text-foreground-subtle" title={t("run.metric.unverifiedHint")}>
                        {t("run.metric.unverified")} <b class="text-warning-base">{summary()?.unverified ?? 0}</b>
                      </span>
                      <span class="text-foreground-subtle" title={t("run.metric.staleHint")}>
                        {t("run.metric.stale")} <b class="text-warning-base">{summary()?.stale ?? 0}</b>
                      </span>
                      <span class="ml-auto text-foreground-subtlest">
                        {t(`run.verdict.${summary()?.verdict ?? "pending"}`)}
                      </span>
                    </div>
                  </Show>

                  <Show
                    when={
                      (data().needsReview?.length ?? 0) > 0 ||
                      (data().denials?.length ?? 0) > 0 ||
                      (data().blockers?.length ?? 0) > 0
                    }
                  >
                    <TaskDecisionCard
                      count={
                        (data().needsReview?.length ?? 0) +
                        (data().denials?.length ?? 0) +
                        (data().blockers?.length ?? 0)
                      }
                      onOpenDetails={() => setShowDetails(true)}
                    />
                  </Show>

                  <Show when={artifacts().length > 0}>
                    <div class="flex flex-col gap-1.5 rounded-lg border border-border bg-surface px-3 py-2">
                      <div class="flex items-center gap-2 text-ui-xs">
                        <Icon name="file-tree" size="small" class="text-foreground-subtle" />
                        <span class="text-foreground">{t("run.artifacts.title")}</span>
                        <span class="text-foreground-subtlest">
                          {t("run.artifacts.count", { count: String(artifacts().length) })}
                        </span>
                      </div>
                      <div class="flex flex-wrap gap-1.5">
                        <For each={artifacts()}>
                          {(artifact) => (
                            <div class="flex items-center gap-1.5 rounded-md border border-border bg-background px-1.5 py-1">
                              <Tag title={t("run.artifacts.hint", { team: artifact.teamName })}>
                                {artifact.name}@{artifact.version}
                              </Tag>
                              <span class="max-w-[140px] truncate text-ui-xs text-foreground-subtlest">
                                {t("run.artifacts.source", { team: artifact.teamName })}
                              </span>
                              <Show when={artifact.worktree}>
                                {(worktree) => (
                                  <span
                                    class="max-w-[180px] truncate text-ui-xs text-foreground-subtlest"
                                    title={worktree()}
                                  >
                                    {worktree()}
                                  </span>
                                )}
                              </Show>
                              <Show when={props.onOpenSession}>
                                <Button
                                  variant="ghost"
                                  size="small"
                                  title={t("run.artifacts.openHint")}
                                  onClick={() => props.onOpenSession?.(data().run.sessionID)}
                                >
                                  {t("run.artifacts.open")}
                                </Button>
                              </Show>
                              <Show when={artifact.path}>
                                <Button
                                  variant="ghost"
                                  size="small"
                                  disabled={busy() !== ""}
                                  title={t("run.artifacts.previewHint")}
                                  onClick={() => void previewArtifact(artifact)}
                                >
                                  {busy() === "artifact-preview"
                                    ? t("run.artifacts.previewing")
                                    : t("run.artifacts.preview")}
                                </Button>
                              </Show>
                              <Button
                                variant="ghost"
                                size="small"
                                disabled={busy() !== ""}
                                title={t("run.artifacts.exportHint")}
                                onClick={() => void downloadArtifact(artifact)}
                              >
                                {busy() === "artifact-export"
                                  ? t("run.artifacts.exporting")
                                  : t("run.artifacts.export")}
                              </Button>
                            </div>
                          )}
                        </For>
                      </div>
                      <Show when={artifactPreview()}>
                        {(preview) => (
                          <div class="flex flex-col gap-1 rounded-md border border-border bg-background px-2 py-1.5">
                            <div class="flex items-center justify-between gap-2 text-ui-xs text-foreground-subtle">
                              <span class="truncate">{preview().path}</span>
                              <Button variant="ghost" size="small" onClick={() => setArtifactPreview(undefined)}>
                                {t("run.artifacts.closePreview")}
                              </Button>
                            </div>
                            <Show
                              when={preview().type === "text"}
                              fallback={
                                <div class="text-ui-xs text-foreground-subtlest">
                                  {t("run.artifacts.binaryPreview")}
                                </div>
                              }
                            >
                              <textarea
                                class="min-h-32 w-full resize-y rounded bg-surface p-2 font-mono text-ui-xs text-foreground-subtle outline-none focus:border-border"
                                value={artifactDraft()}
                                onInput={(event) => setArtifactDraft(event.currentTarget.value)}
                              />
                              <Button
                                variant="primary"
                                size="small"
                                disabled={busy() !== ""}
                                onClick={() => void saveArtifact()}
                              >
                                {busy() === "artifact-save" ? t("run.artifacts.saving") : t("run.artifacts.save")}
                              </Button>
                            </Show>
                          </div>
                        )}
                      </Show>
                    </div>
                  </Show>
                  <Show when={(data().needsReview ?? []).length > 0}>
                    <div class="flex flex-col gap-1 rounded-lg border border-warning-base bg-surface px-3 py-2">
                      <div class="text-ui-xs text-warning-base" title={t("run.review.hint")}>
                        {t("run.review.title", { count: String(data().needsReview.length) })}
                      </div>
                      <For each={data().needsReview}>
                        {(op) => (
                          <div class="flex flex-wrap items-center gap-1.5 text-ui-xs text-foreground-subtle">
                            <Tag>{op.tool}</Tag>
                            <Tag>{op.outcome}</Tag>
                            <span class="min-w-0 flex-1 truncate">
                              {t("run.review.startedAt", { time: new Date(numeric(op.startedAt)).toLocaleString() })}
                            </span>
                            {/* 核对结论要能写回去：否则这个面板只能看、不能处理，运行永远续不上。 */}
                            <Button
                              variant="ghost"
                              size="small"
                              disabled={busy() !== ""}
                              title={t("run.review.happenedHint")}
                              onClick={() => void reviewOp(op.id, "succeeded")}
                            >
                              {t("run.review.happened")}
                            </Button>
                            <Button
                              variant="ghost"
                              size="small"
                              disabled={busy() !== ""}
                              title={t("run.review.missedHint")}
                              onClick={() => void reviewOp(op.id, "abandoned")}
                            >
                              {t("run.review.missed")}
                            </Button>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>
                  <Show when={(assignments() ?? []).length > 0}>
                    <div class="flex flex-col gap-1 rounded-lg border border-border bg-surface px-3 py-2">
                      <div class="flex items-center gap-2 text-ui-xs text-foreground-subtle">
                        <span>{t("run.assignments.title")}</span>
                        <span class="min-w-0 flex-1 truncate text-foreground-subtlest">
                          {t("run.assignments.hint")}
                        </span>
                      </div>
                      <For each={assignments()}>
                        {(assignment) => (
                          <div class="flex flex-col gap-1 text-ui-xs text-foreground-subtle">
                            <button
                              type="button"
                              class="flex w-full flex-wrap items-center gap-1.5 rounded-md px-1 py-1 text-left transition-colors hover:bg-hover"
                              aria-expanded={openAssignment() === assignment.id}
                              onClick={() =>
                                setOpenAssignment(openAssignment() === assignment.id ? undefined : assignment.id)
                              }
                            >
                              <Tag
                                class={
                                  assignment.status === "needs_review" || assignment.status === "expired"
                                    ? "text-warning-base"
                                    : assignment.status === "succeeded"
                                      ? "text-success-base"
                                      : undefined
                                }
                              >
                                {assignment.status}
                              </Tag>
                              <span class="min-w-0 flex-1 truncate">{assignment.objective}</span>
                              <span class="shrink-0 text-foreground-subtlest">
                                {t("run.assignments.attempt", { attempt: String(assignment.attempt) })}
                              </span>
                              <Show when={assignment.employeeID}>{(employee) => <Tag>{employee()}</Tag>}</Show>
                              <Show
                                when={
                                  assignment.leaseUntil !== undefined &&
                                  !["succeeded", "failed", "cancelled", "expired", "needs_review"].includes(
                                    assignment.status,
                                  )
                                }
                              >
                                <span class="shrink-0 text-foreground-subtlest">
                                  {t("run.assignments.lease", {
                                    time: new Date(numeric(assignment.leaseUntil!)).toLocaleTimeString(),
                                  })}
                                </span>
                              </Show>
                              <Show when={assignment.status === "needs_review" || assignment.status === "expired"}>
                                <span class="text-warning-base">{t("run.assignments.needsReview")}</span>
                              </Show>
                              <Icon name="chevron-down" size="small" class="shrink-0 text-foreground-subtlest" />
                            </button>
                            <Show when={openAssignment() === assignment.id}>
                              <div class="ml-2 flex flex-col gap-1 rounded-md border border-border bg-background px-2.5 py-2 text-ui-xs">
                                <Show when={assignmentDetails(assignment).summary}>
                                  {(summary) => (
                                    <div>
                                      <span class="text-foreground-subtlest">{t("run.assignments.report")}: </span>
                                      <span class="whitespace-pre-wrap text-foreground-subtle">{summary()}</span>
                                    </div>
                                  )}
                                </Show>
                                <Show when={assignmentDetails(assignment).evidence.length > 0}>
                                  <div>
                                    <span class="text-foreground-subtlest">{t("run.assignments.evidence")}: </span>
                                    <span class="text-foreground-subtle">
                                      {assignmentDetails(assignment)
                                        .evidence.map((item) => jsonValue(item))
                                        .join(" · ")}
                                    </span>
                                  </div>
                                </Show>
                                <Show when={assignmentDetails(assignment).blockers.length > 0}>
                                  <div class="text-warning-base">
                                    <span>{t("run.assignments.blockers")}: </span>
                                    {assignmentDetails(assignment)
                                      .blockers.map((item) => jsonValue(item))
                                      .join(" · ")}
                                  </div>
                                </Show>
                                <Show when={assignmentDetails(assignment).verification}>
                                  {(verification) => (
                                    <div>
                                      <span class="text-foreground-subtlest">
                                        {t("run.assignments.verification")}:{" "}
                                      </span>
                                      <span class="text-foreground-subtle">{verification()}</span>
                                    </div>
                                  )}
                                </Show>
                                <Show
                                  when={
                                    canRetryAssignment(assignment) &&
                                    !TERMINAL.has(data().run.state) &&
                                    data().run.state !== "running"
                                  }
                                >
                                  <Button
                                    variant="ghost"
                                    size="small"
                                    disabled={busy() !== ""}
                                    title={t("run.assignments.retryHint")}
                                    onClick={() => void retryAssignment(assignment)}
                                  >
                                    {busy() === "assignment-retry"
                                      ? t("run.assignments.retrying")
                                      : t("run.assignments.retry")}
                                  </Button>
                                </Show>
                                <Show
                                  when={
                                    !assignmentDetails(assignment).summary &&
                                    assignmentDetails(assignment).evidence.length === 0 &&
                                    assignmentDetails(assignment).blockers.length === 0 &&
                                    !assignmentDetails(assignment).verification &&
                                    !canRetryAssignment(assignment)
                                  }
                                >
                                  <span class="text-foreground-subtlest">{t("run.assignments.noDetails")}</span>
                                </Show>
                              </div>
                            </Show>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>
                  <Show when={(data().denials ?? []).length > 0}>
                    <div class="flex flex-col gap-1 rounded-lg border border-border bg-surface px-3 py-2">
                      <div class="flex items-center justify-between gap-2">
                        <div class="text-ui-xs text-warning-base" title={t("run.denials.hint")}>
                          {t("run.denials.title", { count: String(data().denials.length) })}
                        </div>
                        {/* 放行是人的决定：模型没有接口把自己被拒的动作重新打开。 */}
                        <Button
                          variant="ghost"
                          size="small"
                          disabled={busy() !== ""}
                          onClick={() => void allowDenied()}
                        >
                          {t("run.denials.clear")}
                        </Button>
                      </div>
                      <For each={data().denials}>
                        {(denial) => (
                          <div class="flex flex-wrap items-center gap-1.5 text-ui-xs text-foreground-subtle">
                            <Tag>{denial.tool}</Tag>
                            <span class="min-w-0 flex-1 truncate">{denial.reason ?? ""}</span>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>
                  <Show when={(data().blockers ?? []).length > 0}>
                    <div class="flex flex-col gap-1 rounded-lg border border-border bg-surface px-3 py-2">
                      <div class="text-ui-xs text-critical-base">
                        {t("run.blocked.title", { count: String((data().blockers ?? []).length) })}
                      </div>
                      <For each={data().blockers ?? []}>
                        {(blocker) => (
                          <div class="flex flex-wrap items-center gap-1.5 text-ui-xs text-foreground-subtle">
                            <Tag>{blocker.kind}</Tag>
                            <Show when={blocker.tool}>{(tool) => <Tag>{tool()}</Tag>}</Show>
                            <span class="min-w-0 flex-1 truncate">{blocker.reason ?? ""}</span>
                            <span class={blocker.swappable ? "text-foreground-subtlest" : "text-warning-base"}>
                              {blocker.swappable ? t("run.blocked.swappable") : t("run.blocked.noSwap")}
                            </span>
                            {/* §4.3：每个阻塞都能一键跳到对应会话处理，看板只给结论。 */}
                            <Show when={props.onOpenSession}>
                              <Button
                                variant="ghost"
                                size="small"
                                title={t("run.action.openSessionHint")}
                                onClick={() => props.onOpenSession?.(data().run.sessionID)}
                              >
                                {t("run.blocked.addInput")}
                              </Button>
                            </Show>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>

                  <Show when={!showPlanReview()}>
                    <div class="flex flex-col gap-1.5">
                      <div class="flex items-center justify-between gap-2">
                        <div class="flex items-center gap-1.5 text-ui-xs">
                          <Icon name="checklist" size="small" class="text-foreground-subtle" />
                          <span class="text-foreground">{t("run.page.about")}</span>
                          <span class="text-foreground-subtlest">
                            {t("run.acceptance.count", { count: String(rankedLines().length) })}
                          </span>
                        </div>
                        {/*
                        命令类验收（§19.1）：退出码就是结论，不交给模型去评。
                        命令由人写、由人负责；写完之后界面不再回显它。
                      */}
                        <Button
                          variant="ghost"
                          size="small"
                          title={t("run.acceptance.commandHint")}
                          onClick={() => setCommandOpen((open) => !open)}
                        >
                          {t("run.acceptance.command")}
                        </Button>
                      </div>
                      <Show when={commandOpen()}>
                        <div class="flex flex-col gap-1.5 rounded-lg border border-border bg-surface px-3 py-2">
                          <div class="text-ui-xs text-foreground-subtlest">{t("run.acceptance.commandHint")}</div>
                          <input
                            class="h-8 rounded-md border border-border bg-surface px-2 text-ui-base text-foreground outline-none placeholder:text-foreground-subtle focus:border-border-focus"
                            value={commandText()}
                            placeholder={t("run.acceptance.commandText")}
                            onInput={(event) => setCommandText(event.currentTarget.value)}
                          />
                          <input
                            class="h-8 rounded-md border border-border bg-surface px-2 font-mono text-ui-base text-foreground outline-none placeholder:text-foreground-subtle focus:border-border-focus"
                            value={commandRun()}
                            placeholder={t("run.acceptance.commandRun")}
                            onInput={(event) => setCommandRun(event.currentTarget.value)}
                          />
                          <div class="flex flex-wrap items-center gap-2">
                            <span class="text-ui-xs text-foreground-subtle">{t("run.acceptance.commandTimeout")}</span>
                            <input
                              type="number"
                              min="0"
                              step="10"
                              class="h-8 w-24 rounded-md border border-border bg-surface px-2 text-ui-base text-foreground outline-none focus:border-border-focus"
                              value={commandSeconds()}
                              onInput={(event) => setCommandSeconds(Number(event.currentTarget.value) || 0)}
                            />
                            <Button
                              variant="primary"
                              size="small"
                              disabled={busy() !== "" || !commandText().trim() || !commandRun().trim()}
                              onClick={() => void addCommandAcceptance()}
                            >
                              {t("run.acceptance.commandAdd")}
                            </Button>
                          </div>
                        </div>
                      </Show>
                      <Show
                        when={rankedLines().length > 0}
                        fallback={
                          <div class="rounded-lg border border-dashed border-border px-3 py-2 text-ui-xs text-foreground-subtlest">
                            {t("run.acceptance.empty")}
                          </div>
                        }
                      >
                        <Show when={visibleLines().length === 0}>
                          <div class="flex items-center gap-1.5 text-ui-xs text-success-base">
                            <Icon name="circle-check" size="small" />
                            {t("run.acceptance.allPassed", { count: String(rankedLines().length) })}
                          </div>
                        </Show>
                        <For each={visibleLines()}>
                          {(line) => (
                            <div class="rounded-lg border border-border">
                              {/*
                              每个结论都能点开：验证器、绑定快照、实测值、证据引用。
                              「通过」若看不到依据，就只是一个颜色。
                            */}
                              <button
                                type="button"
                                class="flex w-full items-start gap-2 px-3 py-2 text-left"
                                title={t("run.evidence.hint")}
                                onClick={() =>
                                  setOpenLine((current) =>
                                    current === line.acceptanceID ? undefined : line.acceptanceID,
                                  )
                                }
                              >
                                <span
                                  classList={{
                                    "mt-1 size-2 shrink-0 rounded-full": true,
                                    "bg-surface-success-base": line.outcome === "pass",
                                    "bg-surface-critical-base": line.outcome === "fail",
                                    "bg-surface-warning-base": line.outcome !== "pass" && line.outcome !== "fail",
                                  }}
                                />
                                <div class="min-w-0 flex-1">
                                  <div class="text-ui-base text-foreground">{line.text}</div>
                                  <div class="mt-0.5 flex flex-wrap items-center gap-1.5 text-ui-xs text-foreground-subtle">
                                    <Tag>{line.outcome}</Tag>
                                    {/* 档位由调度器按改动面判定：点开提示能看到它为什么验得轻 / 重（§19.1）。 */}
                                    <Show when={line.tier}>
                                      {(tier) => (
                                        <Tag title={line.tierReason ?? t("run.tierHint")}>
                                          {t(`run.tier.${tier()}`)}
                                        </Tag>
                                      )}
                                    </Show>
                                    <Show when={acceptanceFor(line.acceptanceID)?.verifier}>
                                      {(verifier) => (
                                        <Tag title={t("run.acceptance.commandTagHint")}>
                                          {t("run.acceptance.commandTag", {
                                            seconds: String(Math.round(numeric(verifier().timeoutMs ?? 0) / 1000)),
                                          })}
                                        </Tag>
                                      )}
                                    </Show>
                                    <Show when={line.measured}>{(measured) => <span>{measured()}</span>}</Show>
                                    {/* 驳回时的「建议」是下一步动作，和实测值一样要紧（§4.3）。 */}
                                    <Show when={line.suggestion}>
                                      {(suggestion) => (
                                        <span class="text-foreground-subtle">
                                          {t("run.evidence.suggestion", { text: suggestion() })}
                                        </span>
                                      )}
                                    </Show>
                                    <Show when={line.snapshotID}>
                                      {(snapshot) => <span class="truncate">{snapshot()}</span>}
                                    </Show>
                                  </div>
                                </div>
                              </button>
                              <Show when={openLine() === line.acceptanceID}>
                                <div class="flex flex-col gap-1 border-t border-border px-3 py-2">
                                  <div class="text-ui-xs text-foreground-subtle">{t("run.evidence.title")}</div>
                                  <Show
                                    when={evidenceFor(line.acceptanceID).length > 0}
                                    fallback={<div class="text-ui-xs text-warning-base">{t("run.evidence.empty")}</div>}
                                  >
                                    <For each={evidenceFor(line.acceptanceID)}>
                                      {(record) => (
                                        <div class="flex flex-wrap items-center gap-1.5 text-ui-xs text-foreground-subtle">
                                          <Tag>{t("run.evidence.attempt", { n: record.attempt })}</Tag>
                                          <Tag>{record.outcome}</Tag>
                                          <Show when={record.tier}>
                                            {(tier) => (
                                              <Tag title={record.tierReason ?? t("run.tierHint")}>
                                                {t(`run.tier.${tier()}`)}
                                              </Tag>
                                            )}
                                          </Show>
                                          <span class="truncate">{record.verifierVersion}</span>
                                          <span class="truncate">{record.snapshotID}</span>
                                          <Show when={record.measured}>
                                            {(measured) => <span class="truncate">{measured()}</span>}
                                          </Show>
                                          <Show when={record.suggestion}>
                                            {(suggestion) => (
                                              <span class="min-w-0 truncate">
                                                {t("run.evidence.suggestion", { text: suggestion() })}
                                              </span>
                                            )}
                                          </Show>
                                          <Show when={record.evidenceRef}>
                                            {(ref) => <span class="min-w-0 truncate">{ref()}</span>}
                                          </Show>
                                          {/* 缓存命中也算证据，但必须看得出它不是这次新验的（§19.1）。 */}
                                          <Show when={record.reused}>
                                            <Tag class="text-warning-base" title={t("run.evidence.reusedHint")}>
                                              {t("run.evidence.reused")}
                                            </Tag>
                                          </Show>
                                        </div>
                                      )}
                                    </For>
                                  </Show>
                                </div>
                              </Show>
                            </div>
                          )}
                        </For>
                        <Show when={hiddenPassCount() > 0 || showPassed()}>
                          <button
                            type="button"
                            class="self-start text-ui-xs text-foreground-subtle hover:text-foreground"
                            onClick={() => setShowPassed((open) => !open)}
                          >
                            {showPassed()
                              ? t("run.acceptance.hidePassed")
                              : t("run.acceptance.showPassed", { count: String(hiddenPassCount()) })}
                          </button>
                        </Show>
                      </Show>
                    </div>
                  </Show>

                  <div class="flex items-center gap-1.5">
                    <Button
                      variant="ghost"
                      size="small"
                      class="justify-start"
                      onClick={() => setShowDetails((open) => !open)}
                    >
                      <Icon name={showDetails() ? "chevron-down" : "chevron-right"} size="small" />
                      {showDetails() ? t("run.details.hide") : t("run.details.show")}
                    </Button>
                  </div>
                  <Show when={showDetails()}>
                    <div class="flex flex-col gap-3">
                      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-xs text-foreground-subtle">
                        <span>{t("run.info.mode", { mode: data().run.mode })}</span>
                        <span title={t("run.policy.hint")}>
                          {data().run.readOnly ? t("run.policy.readOnly") : t("run.policy.write")}
                        </span>
                        <span>{t("run.info.round", { round: String(data().run.roundMain) })}</span>
                        <Show when={Number(data().run.planVersion) > 0}>
                          <span>{t("run.info.plan", { version: String(data().run.planVersion) })}</span>
                        </Show>
                        <Show when={currentMission()}>
                          {(mission) => <span title={mission().goal}>{mission().label}</span>}
                        </Show>
                      </div>
                      <Show when={currentMission()}>
                        {(mission) => (
                          <div class="flex flex-col gap-1 rounded-lg border border-border px-3 py-2">
                            <div class="flex flex-wrap items-center gap-1.5 text-ui-xs text-foreground-subtle">
                              <span>{t("run.mission.title", { label: mission().label })}</span>
                              <Tag title={t("run.mission.statusHint")}>
                                {t(`run.mission.status.${mission().status}`)}
                              </Tag>
                              <Show when={missionDiff()?.skippedReason}>
                                {(reason) => <span class="text-warning-base">{reason()}</span>}
                              </Show>
                              <Show when={missionDiff()?.head}>
                                {(head) => (
                                  <span class="text-foreground-subtlest">
                                    {t("run.mission.head", { sha: head().slice(0, 7) })}
                                  </span>
                                )}
                              </Show>
                              <div class="ml-auto flex items-center gap-1">
                                <Show when={mission().status !== "done"}>
                                  <Button
                                    variant="ghost"
                                    size="small"
                                    disabled={busy() === "mission"}
                                    onClick={() => void setMissionStatus("done")}
                                  >
                                    {t("run.mission.markDone")}
                                  </Button>
                                </Show>
                                <Show when={mission().status !== "abandoned"}>
                                  <Button
                                    variant="ghost"
                                    size="small"
                                    disabled={busy() === "mission"}
                                    onClick={() => void setMissionStatus("abandoned")}
                                  >
                                    {t("run.mission.abandon")}
                                  </Button>
                                </Show>
                                <Show when={mission().status !== "active"}>
                                  <Button
                                    variant="ghost"
                                    size="small"
                                    disabled={busy() === "mission"}
                                    onClick={() => void setMissionStatus("active")}
                                  >
                                    {t("run.mission.reopen")}
                                  </Button>
                                </Show>
                                <Show when={mission().status === "abandoned" && !!mission().worktree}>
                                  <Button
                                    variant="ghost"
                                    size="small"
                                    disabled={busy() === "mission"}
                                    onClick={() => void cleanupMission()}
                                  >
                                    {t("run.mission.cleanup")}
                                  </Button>
                                </Show>
                              </div>
                            </div>
                            <Show when={missionDiff()?.files?.length}>
                              <div class="flex flex-wrap items-center gap-1.5">
                                <Tag class="text-success-base">
                                  {"+" +
                                    (missionDiff()?.files ?? []).reduce((sum, file) => sum + numeric(file.added), 0)}
                                </Tag>
                                <Tag class="text-critical-base">
                                  {"-" +
                                    (missionDiff()?.files ?? []).reduce((sum, file) => sum + numeric(file.removed), 0)}
                                </Tag>
                                <span class="text-ui-xs text-foreground-subtle">
                                  {t("run.mission.files", { count: String((missionDiff()?.files ?? []).length) })}
                                </span>
                              </div>
                            </Show>
                            <For each={(missionDiff()?.files ?? []).slice(0, 5)}>
                              {(file) => (
                                <div class="flex items-center gap-1.5 text-ui-xs text-foreground-subtle">
                                  <span class="min-w-0 flex-1 truncate">{file.path}</span>
                                  <span class="shrink-0 text-success-base">{"+" + numeric(file.added)}</span>
                                  <span class="shrink-0 text-critical-base">{"-" + numeric(file.removed)}</span>
                                </div>
                              )}
                            </For>
                            <Show when={(missionDiff()?.files ?? []).length > 5 || missionDiff()?.truncated}>
                              <span class="text-ui-xs text-foreground-subtlest">{t("run.mission.more")}</span>
                            </Show>
                            {/* 未跟踪文件不是已交付：单独说清楚，不并进上面的改动数字。 */}
                            <Show when={(missionDiff()?.untracked ?? []).length > 0}>
                              <span class="text-ui-xs text-warning-base">
                                {t("run.mission.untracked", { count: String((missionDiff()?.untracked ?? []).length) })}
                              </span>
                            </Show>
                          </div>
                        )}
                      </Show>

                      {/*
                    截断必须可见（§6.4）：自己少给了模型几条，就不能在复盘时怪模型没看到。
                    清单在每次派发时落库，这里只显示「哪一队、少了什么、为什么」。
                  */}
                      <Show when={truncations().length > 0}>
                        <div class="flex flex-col gap-1 rounded-lg border border-border bg-surface px-3 py-2">
                          <div class="text-ui-xs text-warning-base">
                            {t("run.context.truncated", { count: String(truncations().length) })}
                          </div>
                          <For each={truncations()}>
                            {(item) => (
                              <div class="text-ui-xs text-foreground-subtle">
                                {item.teamID +
                                  " · " +
                                  item.kind +
                                  " " +
                                  t("run.context.omitted", { count: String(item.count) })}
                                <span class="text-foreground-subtlest">{" " + item.reason}</span>
                              </div>
                            )}
                          </For>
                          <div class="text-ui-xs text-foreground-subtlest">{t("run.context.hint")}</div>
                        </div>
                      </Show>

                      {/*
                    阻塞与拒绝（§11.2）：拒绝不能被静默吞掉。权限类要标出「换成别人也没用」——
                    换一个「权限更高」的人做同一件事就是提权，只能由用户放行。
                  */}
                      {/*
                    待核对的操作（§8.5）：重启时有工具停在「已开始、结果未写回」。
                    在清空之前，这次运行不能自动续跑 —— 先把副作用（文件 / 进程 / 提交）核对掉。
                    只显示工具名与开始时间：参数里常有命令与凭据。
                  */}
                      {/* 成本分两列：已结算只算提供方回报的用量，用量不明单独一列，不冒充实际花费。 */}
                      <Show when={data().run.usage}>
                        {(usage) => (
                          <div class="flex flex-col gap-1 rounded-lg border border-border px-3 py-2">
                            <div class="flex flex-wrap items-center gap-1.5 text-ui-xs">
                              <span class="text-foreground-subtle">{t("run.usage.budget")}</span>
                              <Tag title={t("run.usage.capHint")}>
                                {t("run.usage.cap", {
                                  used: (
                                    numeric(usage().reserved) +
                                    numeric(usage().settled) +
                                    numeric(usage().unknown)
                                  ).toLocaleString(),
                                  cap: numeric(usage().cap).toLocaleString(),
                                })}
                              </Tag>
                              <Show when={usage().overrun}>
                                <Tag class="text-critical-base">{t("run.usage.overrun")}</Tag>
                              </Show>
                            </div>
                            <div class="flex flex-wrap items-center gap-1.5 text-ui-xs text-foreground-subtle">
                              <span>{t("run.usage.settled", { n: numeric(usage().settled).toLocaleString() })}</span>
                              <span>{t("run.usage.unknown", { n: numeric(usage().unknown).toLocaleString() })}</span>
                              <span>{t("run.usage.reserved", { n: numeric(usage().reserved).toLocaleString() })}</span>
                              {/* 成本只在提供方回报时出现：老运行与免费模型不该显示一个假的 0。 */}
                              <Show when={usage().cost !== undefined}>
                                <span title={t("run.usage.costHint")}>
                                  {t("run.usage.cost", { n: numeric(usage().cost ?? 0).toFixed(4) })}
                                </span>
                              </Show>
                            </div>
                          </div>
                        )}
                      </Show>

                      <Show when={(data().run.usage?.byJob ?? []).length > 0}>
                        <div class="flex flex-col gap-1.5">
                          <div class="text-ui-xs text-foreground-subtle">{t("run.usage.title")}</div>
                          <div class="flex flex-wrap items-center gap-1.5">
                            <For each={data().run.usage?.byJob ?? []}>
                              {(item) => (
                                <Tag title={t("run.usage.hint")}>
                                  {item.job + " · " + item.committed.toLocaleString()}
                                </Tag>
                              )}
                            </For>
                          </div>
                          <div class="text-ui-xs text-foreground-subtlest">{t("run.usage.hint")}</div>
                        </div>
                      </Show>

                      <div class="flex flex-wrap items-center gap-1.5">
                        <For each={data().teams}>
                          {(team) => (
                            // 有 worktree 就把它挂在提示里：证据绑定的是那个目录的快照；
                            // 有产物就连版本一起显示 —— 下游依赖的是具体版本，不是「大概那一版」。
                            <Tag
                              title={[
                                team.worktree ?? "",
                                (team.artifacts ?? []).map((item) => item.name + "@" + item.version).join(" "),
                                // 任务范围（§11.1）：越界写会被拦下，界面要能回答「为什么」。
                                team.scope?.length ? t("run.team.scope", { paths: (team.scope ?? []).join("、") }) : "",
                              ]
                                .filter(Boolean)
                                .join(String.fromCharCode(10))}
                            >
                              {teamName(team) + " · " + teamPhaseLabel(team.phase)}
                              {team.dependsOn.length > 0
                                ? " · " +
                                  t("run.team.deps", {
                                    deps: team.dependsOn.map((dep) => "#" + (numeric(dep) + 1)).join("、"),
                                  })
                                : ""}
                            </Tag>
                          )}
                        </For>
                      </div>

                      {/*
                    任务板（§5.5 / §4.3）：只显示做法与进度。
                    任务存在不代表有会话正在做 —— 界面上也不替它做这个暗示。
                  */}
                      <Show when={board().length > 0}>
                        <div class="flex flex-col gap-1 rounded-lg border border-border px-3 py-2">
                          <div class="flex items-center gap-2 text-ui-xs text-foreground-subtle">
                            <span class="text-foreground-subtlest">
                              {t("run.tasks.title", { count: String(board().length) })}
                            </span>
                            <span class="min-w-0 flex-1 truncate text-foreground-subtlest">{t("run.tasks.hint")}</span>
                          </div>
                          <For each={board()}>
                            {(task) => (
                              <div class="flex flex-wrap items-center gap-1.5 text-ui-xs text-foreground-subtle">
                                <Tag>{task.status}</Tag>
                                <span class="min-w-0 flex-1 truncate">{task.subject}</span>
                                <span class="shrink-0 text-foreground-subtlest">
                                  {t("run.tasks.owner", { owner: task.owner ?? "—" })}
                                </span>
                              </div>
                            )}
                          </For>
                        </div>
                      </Show>

                      {/*
                    事件流（§4.3 / §12）：只读、可展开、按需加载。
                    只显示种类与时间，不展开 payload —— 里面可能有命令与路径，
                    它们属于「要复跑时去本地读」的那一类，不该直接铺在界面上。
                  */}
                      <div class="flex flex-col gap-1.5">
                        <Button
                          variant="ghost"
                          size="small"
                          class="justify-start"
                          disabled={loadingEvents()}
                          onClick={() => void toggleEvents(data().run.id)}
                        >
                          <Icon name={showEvents() ? "chevron-down" : "chevron-right"} size="small" />
                          {showEvents() ? t("run.events.toggleCount", { count: eventCount() }) : t("run.events.toggle")}
                        </Button>
                        <Show when={showEvents()}>
                          <div class="flex flex-col gap-1 rounded-lg border border-border px-3 py-2">
                            <Show
                              when={events().length > 0}
                              fallback={<div class="text-ui-xs text-foreground-subtlest">{t("run.events.empty")}</div>}
                            >
                              <For each={events()}>
                                {(event) => (
                                  <div class="flex items-center gap-2 text-ui-xs text-foreground-subtle">
                                    <span class="w-10 shrink-0 text-foreground-subtlest">{"#" + event.seq}</span>
                                    <span class="min-w-0 flex-1 truncate">{event.kind}</span>
                                    <span class="shrink-0 text-foreground-subtlest">
                                      {new Date(Number(event.at) || 0).toLocaleTimeString()}
                                    </span>
                                  </div>
                                )}
                              </For>
                            </Show>
                            <div class="text-ui-xs text-foreground-subtlest">{t("run.events.hint")}</div>
                          </div>
                        </Show>
                      </div>
                      {/*
                    决策链回放（§12）：回答「为什么它认为完成了」。
                    和「重跑」不是一回事（§8.5）—— 文案里不承诺重新执行会得到同样结果。
                  */}
                      <div class="flex flex-col gap-1.5">
                        <Button
                          variant="ghost"
                          size="small"
                          class="justify-start"
                          disabled={loadingReplay()}
                          onClick={() => void toggleReplay(data().run.id)}
                        >
                          <Icon name={showReplay() ? "chevron-down" : "chevron-right"} size="small" />
                          {t("run.replay.toggle")}
                        </Button>
                        <Show when={showReplay() && replayRunID() === data().run.id && replay()}>
                          {(chain) => (
                            <div class="flex flex-col gap-2 rounded-lg border border-border px-3 py-2">
                              <div class="flex flex-wrap items-center gap-1.5">
                                <Tag>{stateLabel(chain().conclusion.state)}</Tag>
                                <Tag>{t(`run.replay.verdict.${chain().conclusion.verdict}`)}</Tag>
                                <span class="text-ui-xs text-foreground-subtle">
                                  {t("run.replay.counts", {
                                    pass: numeric(chain().conclusion.counts.pass),
                                    fail: numeric(chain().conclusion.counts.fail),
                                    unverified: numeric(chain().conclusion.counts.unverified),
                                    stale: numeric(chain().conclusion.counts.stale),
                                  })}
                                </span>
                              </div>
                              {/* 必须照实说的边界：未验证/过期不计入通过、结论是否有事件背书。 */}
                              <For each={chain().conclusion.notes}>
                                {(note) => <div class="text-ui-xs text-warning-base">{note}</div>}
                              </For>
                              <Show when={chain().steps.length > 0}>
                                <div class="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
                                  <For each={chain().steps}>
                                    {(step) => (
                                      <div class="flex items-center gap-2 text-ui-xs text-foreground-subtle">
                                        <span class="w-10 shrink-0 text-foreground-subtlest">
                                          {"#" + numeric(step.seq)}
                                        </span>
                                        <span class="min-w-0 flex-1 truncate">{step.kind}</span>
                                        <Show when={step.teamID}>
                                          {(teamID) => (
                                            <span class="shrink-0 text-foreground-subtlest">{teamID()}</span>
                                          )}
                                        </Show>
                                        <Show when={step.round !== undefined}>
                                          <span class="shrink-0 text-foreground-subtlest">
                                            {t("run.replay.round", { round: numeric(step.round!) })}
                                          </span>
                                        </Show>
                                        <Show when={step.outcome}>{(outcome) => <Tag>{outcome()}</Tag>}</Show>
                                      </div>
                                    )}
                                  </For>
                                </div>
                              </Show>
                              <div class="text-ui-xs text-foreground-subtlest">{t("run.replay.hint")}</div>
                            </div>
                          )}
                        </Show>
                      </div>
                    </div>
                  </Show>
                </div>
              )}
            </Show>
          </Show>
        </div>
      </div>
    </div>
  )
}
