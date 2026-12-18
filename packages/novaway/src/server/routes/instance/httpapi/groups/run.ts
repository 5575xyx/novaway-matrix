import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiError, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import {
  WorkspaceRoutingMiddleware,
  WorkspaceRoutingQuery,
  WorkspaceRoutingQueryFields,
} from "../middleware/workspace-routing"
import { described } from "./metadata"

const root = "/run"

/** 运行列表的查询：目录过滤之外，还能按团队筛。 */
export const RunListQuery = Schema.Struct({
  ...WorkspaceRoutingQueryFields,
  /**
   * 只看某支团队参与过的运行。
   *
   * 团队页的「最近运行」用它：计划里 `profileID` 记的就是发起时那支团队，
   * 在服务端按计划过滤，界面不必拉全量再自己比对。
   */
  teamID: Schema.optional(Schema.String),
})

/**
 * 运行指标（§12）：本地统计，不上报、不排名。
 *
 * 每个字段都带口径：`unknown` 是「已发生但用量不明」，不并入 `settled`；
 * `failureRate` / `rate` 在分母为零时**不出现**，而不是写成 0；
 * 算不出来的指标列在 `unavailable` 里并写明原因，不编一个数。
 */
export const RunMetricsView = Schema.Struct({
  window: Schema.Struct({
    runs: Schema.Number,
    /** 有事件记录的运行数：百分比类指标的分母是它，不是全部运行。 */
    eventsCovered: Schema.Number,
    from: Schema.optional(Schema.Number),
    to: Schema.optional(Schema.Number),
  }),
  states: Schema.Array(Schema.Struct({ state: Schema.String, runs: Schema.Number })),
  tokens: Schema.Struct({
    settled: Schema.Number,
    /** 用量不明：单独计数，不计入 settled。 */
    unknown: Schema.Number,
    covered: Schema.Number,
    overrunRuns: Schema.Number,
    /** 已结算成本之和；只有带成本数据的运行才计入。 */
    cost: Schema.Number,
    /** 有成本数据的运行数（老运行没有这一项）。 */
    costCovered: Schema.Number,
  }),
  rounds: Schema.Array(Schema.Struct({ round: Schema.Number, runs: Schema.Number })),
  rework: Schema.Struct({
    total: Schema.Number,
    top: Schema.Array(Schema.Struct({ reason: Schema.String, count: Schema.Number })),
  }),
  attempts: Schema.Struct({
    dispatched: Schema.Number,
    failed: Schema.Number,
    failureRate: Schema.optional(Schema.Number),
  }),
  blockers: Schema.Struct({
    runs: Schema.Number,
    rate: Schema.optional(Schema.Number),
    byKind: Schema.Array(Schema.Struct({ kind: Schema.String, count: Schema.Number })),
  }),
  /** 钱花在哪（验证开销占比）：只统计有明细且标注了用途的已结算条目。 */
  spend: Schema.Struct({
    dispatch: Schema.Number,
    verification: Schema.Number,
    /** 老账本没有区分用途的那部分：单列，不并入任何一边。 */
    unspecified: Schema.Number,
    /** 验证 / (派发 + 验证)；分母为零时不出现。 */
    verificationShare: Schema.optional(Schema.Number),
    coveredRuns: Schema.Number,
    partialRuns: Schema.Number,
  }),
  unavailable: Schema.Array(Schema.Struct({ metric: Schema.String, reason: Schema.String })),
}).annotate({ identifier: "RunMetricsView" })

/** 指标的取样窗口：最近 `limit` 次运行（默认 30，最多 100）。 */
export const RunMetricsQuery = Schema.Struct({
  ...RunListQuery.fields,
  limit: Schema.optional(Schema.Number),
})

export const RunReplayStep = Schema.Struct({
  seq: Schema.Number,
  at: Schema.Number,
  /** 事件种类原样保留；不认识的种类也留在链上，只是不带任何 payload。 */
  kind: Schema.String,
  teamID: Schema.optional(Schema.String),
  round: Schema.optional(Schema.Number),
  attempt: Schema.optional(Schema.Number),
  acceptanceID: Schema.optional(Schema.String),
  outcome: Schema.optional(Schema.String),
  snapshotID: Schema.optional(Schema.String),
  verifierVersion: Schema.optional(Schema.String),
  /** 计数类字段（claims / acceptance / merged 条数），具体内容不回放。 */
  count: Schema.optional(Schema.Number),
  reason: Schema.optional(Schema.String),
  leaseEpoch: Schema.optional(Schema.Number),
}).annotate({ identifier: "RunReplayStep" })

/**
 * 决策链回放（§12）：回答「为什么它认为完成了」。
 *
 * 与「重跑」不是一回事（§8.5）：回放只还原当时的事件与证据，
 * 不保证重新执行会得到相同结果。`evidence` 说明结论是否有事件流背书 ——
 * 旧版本运行只有验证表、没有 `verification.recorded` 事件时会是 `absent`。
 */
export const RunReplayView = Schema.Struct({
  source: Schema.Literals(["events", "empty"]),
  steps: Schema.Array(RunReplayStep),
  conclusion: Schema.Struct({
    state: Schema.String,
    verdict: Schema.Literals(["complete", "partial", "failed"]),
    deliverable: Schema.Boolean,
    lines: Schema.Array(
      Schema.Struct({
        acceptanceID: Schema.String,
        text: Schema.String,
        /** `unverified` / `stale` 永远不计入通过。 */
        outcome: Schema.String,
        snapshotID: Schema.optional(Schema.String),
        verifierVersion: Schema.optional(Schema.String),
        attempt: Schema.optional(Schema.Number),
        at: Schema.optional(Schema.Number),
      }),
    ),
    counts: Schema.Struct({
      pass: Schema.Number,
      fail: Schema.Number,
      unverified: Schema.Number,
      stale: Schema.Number,
    }),
    evidence: Schema.Literals(["complete", "partial", "absent"]),
    /** 必须照实说的边界，界面直接显示。 */
    notes: Schema.Array(Schema.String),
  }),
}).annotate({ identifier: "RunReplayView" })

export const RunBudget = Schema.Struct({
  tokens: Schema.optional(Schema.Number),
  cost: Schema.optional(Schema.Number),
  /**
   * 墙钟上限（毫秒）。缺省 = 不限；`0` = 一分钟都不给，立刻停。
   * 只在轮次与派发批次之间检查：已经在跑的派发不会被中断（§7.3 硬上限）。
   */
  wallMs: Schema.optional(Schema.Number),
})

export const RunUsageView = Schema.Struct({
  reserved: Schema.Number,
  settled: Schema.Number,
  unknown: Schema.Number,
  /** 已结算成本（提供方权威回报之和）；老运行没有这个字段。 */
  cost: Schema.optional(Schema.Number),
  cap: Schema.Number,
  overrun: Schema.Boolean,
  byActor: Schema.optional(
    Schema.Array(
      Schema.Struct({
        actor: Schema.String,
        teamID: Schema.String,
        employeeID: Schema.optional(Schema.String),
        job: Schema.optional(Schema.String),
        committed: Schema.Number,
        basis: Schema.String,
      }),
    ),
  ),
  byJob: Schema.optional(Schema.Array(Schema.Struct({ job: Schema.String, committed: Schema.Number }))),
}).annotate({ identifier: "RunUsageView" })

/**
 * 用户声明的范围与约束（§5.3 / §13）。
 *
 * 以前这里是 `Schema.Any`：收下就存，从没进过队长的提示词。现在类型化：
 * 已知字段会原样进提示词，字段类型不对就在入口报错；不认识的键按平台默认忽略。
 */
export const RunBrief = Schema.Struct({
  scope: Schema.optional(Schema.Array(Schema.String)),
  files: Schema.optional(Schema.Array(Schema.String)),
  constraints: Schema.optional(Schema.Array(Schema.String)),
  context: Schema.optional(Schema.String),
}).annotate({ identifier: "RunBrief" })

export const RunView = Schema.Struct({
  id: Schema.String,
  sessionID: Schema.String,
  directory: Schema.String,
  /** 所属持久目标（§3.2）；临时任务缺失。 */
  missionID: Schema.optional(Schema.String),
  mode: Schema.Literals(["team", "auto"]),
  goal: Schema.String,
  /** 用户声明的范围与约束（§5.3）：派发时原样进队长提示词，这里可回看。 */
  brief: Schema.optional(RunBrief),
  state: Schema.String,
  phase: Schema.optional(Schema.String),
  planVersion: Schema.Number,
  roundMain: Schema.Number,
  budget: Schema.optional(RunBudget),
  attempts: Schema.Struct({ business: Schema.Number, formatRetry: Schema.Number }),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
  /** 开始执行的时间：头部用它算墙钟（§4.3）。运行过才有。 */
  startedAt: Schema.optional(Schema.Number),
  endedAt: Schema.optional(Schema.Number),
  error: Schema.optional(Schema.String),
  terminalReason: Schema.optional(Schema.String),
  /** 本次运行是否只读；缺省 true（审查运行不能改工作区）。 */
  readOnly: Schema.Boolean,
  /** 用量归属快照（§10.3）：运行结束后写入，运行中可能缺失。 */
  usage: Schema.optional(RunUsageView),
  /**
   * 合并状态（§3.2）：`done` 只说明交付通过验收，合进用户分支是另一个动作。
   * 看板要在刷新之后仍能回答「合没合」，所以它是运行自己的字段，不是一次性提示。
   */
  mergeState: Schema.Literals(["unmerged", "merged", "merge_failed"]),
  /** 合并完成的时间；`merged` 时才有。 */
  mergedAt: Schema.optional(Schema.Number),
}).annotate({ identifier: "RunView" })

/**
 * 团队任务板上的一条（§5.5 / §4.3）。
 *
 * 只回「做什么、到哪一步、谁在做」：任务详情里可能有成员的描述与依赖，
 * 看板需要的不是这些，而是一次能扫完的进度。
 */
export const RunTaskView = Schema.Struct({
  id: Schema.String,
  subject: Schema.String,
  status: Schema.String,
  /** 建单与最后动过的时间：详情里据此判断「这一步停了多久」，不靠猜。 */
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
  /** 认领它的会话；空的表示没有会话在做（看板不假装它在跑）。 */
  owner: Schema.optional(Schema.String),
  /**
   * 认领人是谁（来自名册快照）。图为视图要画「任务 → 人」这条边，
   * 拿会话 id 没法认人；读不到名字时缺省，界面就不编一个。
   */
  ownerName: Schema.optional(Schema.String),
  ownerJob: Schema.optional(Schema.String),
  ownerRole: Schema.optional(Schema.Literals(["captain", "worker"])),
}).annotate({ identifier: "RunTaskView" })

/** 名册快照里的人：图视图画「谁参与、谁是队长」，不需要再查员工库。 */
export const RunTeamMemberView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  job: Schema.String,
  role: Schema.Literals(["captain", "worker"]),
}).annotate({ identifier: "RunTeamMemberView" })

export const RunTeamView = Schema.Struct({
  id: Schema.String,
  profileID: Schema.optional(Schema.String),
  /** 复制进这次运行的名册版本（§5.2）：之后改模板不会改变这个数。 */
  profileVersion: Schema.optional(Schema.Number),
  phase: Schema.String,
  roundCaptain: Schema.Number,
  verdict: Schema.optional(Schema.Any),
  dependsOn: Schema.Array(Schema.Number),
  /** 团队 worktree 目录；缺失表示这次运行在会话目录里跑（非 git 仓库等）。 */
  worktree: Schema.optional(Schema.String),

  /**
   * 这次团队声明的任务范围（§11.1）：相对运行目录的路径前缀，只收紧写操作。
   * 缺失表示没声明，不额外限制。
   */
  scope: Schema.optional(Schema.Array(Schema.String)),
  /**
   * 产物与版本（§8.6）：版本由产物内容决定。下游记录的是具体版本，
   * 上游一变，下游的旧结论就失效 —— 界面能看出「它交付的是哪一版」。
   */
  artifacts: Schema.optional(
    Schema.Array(Schema.Struct({ name: Schema.String, version: Schema.String, path: Schema.optional(Schema.String) })),
  ),
  /** 这支队任务板上的条目（§5.5）：看板据此显示「做到哪一步」。 */
  tasks: Schema.optional(Schema.Array(RunTaskView)),
  /** 这次运行实际用到的名册（§5.2 的快照）：参与人与队长，不随模板改名而变。 */
  members: Schema.optional(Schema.Array(RunTeamMemberView)),
  /**
   * 最近一次派发的上下文清单（§6.4）。`brief` 就是模型实际看到的字；
   * `truncated` 为真时界面必须显示 —— 「悄悄少给几条」是不允许的。
   */
  context: Schema.optional(
    Schema.Struct({
      acceptance: Schema.Array(Schema.Struct({ id: Schema.String, version: Schema.Number })),
      rosterVersion: Schema.optional(Schema.String),
      feedback: Schema.Array(Schema.String),
      omitted: Schema.Array(
        Schema.Struct({
          kind: Schema.String,
          count: Schema.Number,
          reason: Schema.String,
        }),
      ),
      truncated: Schema.Boolean,
      builtAt: Schema.Number,
    }),
  ),
}).annotate({ identifier: "RunTeamView" })

/**
 * 验收方式的公开视图：只说「怎么验」，不说「跑什么」。
 *
 * 命令行里经常带着凭据（`curl -H "Authorization: Bearer …"`），所以它既不进响应，
 * 也不进事件与界面 —— 与 hook 命令同一条约束。人能靠「哪条验收、什么超时」认出来即可。
 */
export const RunVerifierView = Schema.Struct({
  kind: Schema.String,
  timeoutMs: Schema.optional(Schema.Number),
}).annotate({ identifier: "RunVerifierView" })

export const RunAcceptanceView = Schema.Struct({
  id: Schema.String,
  taskID: Schema.optional(Schema.String),
  specID: Schema.String,
  version: Schema.Number,
  text: Schema.String,
  kind: Schema.String,
  expected: Schema.optional(Schema.String),
  owner: Schema.optional(Schema.String),
  /** 命令类验收只回 `{ kind, timeoutMs }`；命令原文不出接口。 */
  verifier: Schema.optional(RunVerifierView),
}).annotate({ identifier: "RunAcceptanceView" })

export const RunVerificationView = Schema.Struct({
  id: Schema.String,
  acceptanceID: Schema.String,
  attempt: Schema.Number,
  snapshotID: Schema.String,
  verifierVersion: Schema.String,
  outcome: Schema.Literals(["pass", "fail", "unverified"]),
  measured: Schema.optional(Schema.String),
  /** 验证器给出的修改建议（§6.3）：驳回时要能看到「怎么改」，不只是「哪条没过」。 */
  suggestion: Schema.optional(Schema.String),
  evidenceRef: Schema.optional(Schema.String),
  /** 复用同快照上的已有结论（§19.1）：界面必须标出来，不能当成新验证。 */
  reused: Schema.optional(Schema.Boolean),
  /** 验证档位与判定理由（§19.1）：界面要回答「这一条为什么验得轻 / 重」。 */
  tier: Schema.optional(Schema.Literals(["light", "medium", "heavy"])),
  tierReason: Schema.optional(Schema.String),
  at: Schema.Number,
}).annotate({ identifier: "RunVerificationView" })

export const RunSummaryLine = Schema.Struct({
  acceptanceID: Schema.String,
  text: Schema.String,
  outcome: Schema.String,
  measured: Schema.optional(Schema.String),
  /** 上一轮验证器给出的修改建议；`pass` 时通常没有。 */
  suggestion: Schema.optional(Schema.String),
  snapshotID: Schema.optional(Schema.String),
  /** 验证档位与判定理由：验收行上直接显示，不要求用户展开全部验证记录。 */
  tier: Schema.optional(Schema.Literals(["light", "medium", "heavy"])),
  tierReason: Schema.optional(Schema.String),
}).annotate({ identifier: "RunSummaryLine" })

export const RunSummaryView = Schema.Struct({
  pass: Schema.Number,
  fail: Schema.Number,
  unverified: Schema.Number,
  stale: Schema.Number,
  unresolved: Schema.Number,
  ratio: Schema.Number,
  deliverable: Schema.Boolean,
  verdict: Schema.Literals(["complete", "partial", "failed"]),
  lines: Schema.Array(RunSummaryLine),
}).annotate({ identifier: "RunSummaryView" })

export const RunEventView = Schema.Struct({
  seq: Schema.Number,
  at: Schema.Number,
  kind: Schema.String,
  payload: Schema.optional(Schema.Any),
}).annotate({ identifier: "RunEventView" })

/**
 * 阻塞项（§11.2）：拒绝不能被静默吞掉，界面必须能指出「卡在哪、为什么、换人有没有用」。
 */
export const RunBlockerView = Schema.Struct({
  seq: Schema.Number,
  at: Schema.Number,
  kind: Schema.String,
  tool: Schema.optional(Schema.String),
  taskID: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  teamID: Schema.optional(Schema.String),
  files: Schema.optional(Schema.Number),
  /** 换个人来做能不能解决；权限类不能（换人等于提权）。 */
  swappable: Schema.Boolean,
}).annotate({ identifier: "RunBlockerView" })

/**
 * 一次运行里被用户拒绝过的动作（§11.2）。
 *
 * 只回传工具名与说明，不回传动作原文 —— 被拒的往往是带 token 的命令或 URL，
 * 库里存的也只有哈希（`team_run_denial.action`）。
 */
export const RunDenialView = Schema.Struct({
  tool: Schema.String,
  reason: Schema.optional(Schema.String),
  at: Schema.Number,
}).annotate({ identifier: "RunDenialView" })

export const RunDenialClearResult = Schema.Struct({
  /** 清掉了几条；0 表示本来就没有拒绝记录。 */
  cleared: Schema.Number,
}).annotate({ identifier: "RunDenialClearResult" })

/**
 * 待核对的工具操作（§8.5）。
 *
 * 「这个工具到底执行了没有」只能由人回答。这里只给结构与时间：工具名、归属任务、
 * 会话、开始时刻 —— 参数原文可能带命令与凭据，按既有约束不出接口。
 */
export const RunUnknownOpView = Schema.Struct({
  /** 复核接口用的句柄：没有它，界面上这几行只能看、不能处理。 */
  id: Schema.String,
  tool: Schema.String,
  outcome: Schema.String,
  taskID: Schema.optional(Schema.String),
  sessionID: Schema.optional(Schema.String),
  startedAt: Schema.Number,
}).annotate({ identifier: "RunUnknownOpView" })

export const RunAssignmentView = Schema.Struct({
  id: Schema.String,
  runID: Schema.String,
  taskID: Schema.String,
  employeeID: Schema.optional(Schema.String),
  sessionID: Schema.optional(Schema.String),
  parentAssignmentID: Schema.optional(Schema.String),
  dispatchID: Schema.String,
  attempt: Schema.Number,
  status: Schema.String,
  objective: Schema.String,
  acceptanceIDs: Schema.Array(Schema.String),
  worktree: Schema.optional(Schema.String),
  promptHash: Schema.optional(Schema.String),
  skillManifestHash: Schema.optional(Schema.String),
  permissionHash: Schema.optional(Schema.String),
  leaseUntil: Schema.optional(Schema.Number),
  lastHeartbeatAt: Schema.optional(Schema.Number),
  heartbeatMisses: Schema.Number,
  report: Schema.optional(Schema.Any),
  verification: Schema.optional(Schema.Any),
  error: Schema.optional(Schema.String),
  deliveredAt: Schema.optional(Schema.Number),
  acceptedAt: Schema.optional(Schema.Number),
  startedAt: Schema.optional(Schema.Number),
  reportedAt: Schema.optional(Schema.Number),
  verifiedAt: Schema.optional(Schema.Number),
  cancelledAt: Schema.optional(Schema.Number),
  expiredAt: Schema.optional(Schema.Number),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
}).annotate({ identifier: "RunAssignmentView" })

export const RunAssignmentHeartbeatPayload = Schema.Struct({
  dispatchID: Schema.String,
  attempt: Schema.Number,
  sessionID: Schema.String,
  leaseMs: Schema.optional(Schema.Number),
}).annotate({ identifier: "RunAssignmentHeartbeatPayload" })

export const RunAssignmentReportPayload = Schema.Struct({
  dispatchID: Schema.String,
  attempt: Schema.Number,
  sessionID: Schema.String,
  status: Schema.Literals(["succeeded", "failed", "blocked", "needs_review"]),
  summary: Schema.optional(Schema.String),
  claims: Schema.optional(Schema.Array(Schema.Any)),
  evidence: Schema.optional(Schema.Array(Schema.Any)),
  artifacts: Schema.optional(Schema.Array(Schema.Any)),
  blockers: Schema.optional(Schema.Array(Schema.Any)),
}).annotate({ identifier: "RunAssignmentReportPayload" })

export const RunAssignmentVerifyPayload = Schema.Struct({
  outcome: Schema.Literals(["succeeded", "failed", "needs_review"]),
  verification: Schema.Record(Schema.String, Schema.Any),
  error: Schema.optional(Schema.String),
}).annotate({ identifier: "RunAssignmentVerifyPayload" })

export const RunAssignmentCancelPayload = Schema.Struct({
  reason: Schema.optional(Schema.String),
}).annotate({ identifier: "RunAssignmentCancelPayload" })

export const RunAssignmentRetryPayload = Schema.Struct({
  objective: Schema.optional(Schema.String),
  leaseMs: Schema.optional(Schema.Number),
}).annotate({ identifier: "RunAssignmentRetryPayload" })

export const RunAssignmentRetryResult = Schema.Struct({
  assignment: RunAssignmentView,
  previousAssignmentID: Schema.String,
}).annotate({ identifier: "RunAssignmentRetryResult" })

export const RunDetail = Schema.Struct({
  run: RunView,
  teams: Schema.Array(RunTeamView),
  acceptances: Schema.Array(RunAcceptanceView),
  verifications: Schema.Array(RunVerificationView),
  summary: RunSummaryView,
  blockers: Schema.Array(RunBlockerView),
  assignments: Schema.Array(RunAssignmentView),
  /** 拒绝在本次运行内保持有效：这些动作不会再次弹窗，直到用户显式放行。 */
  denials: Schema.Array(RunDenialView),
  /** 结果不明的工具操作：未清空之前，这次运行不能自动续跑。 */
  needsReview: Schema.Array(RunUnknownOpView),
}).annotate({ identifier: "RunDetail" })

export const RunCreatePayload = Schema.Struct({
  sessionID: Schema.String,
  directory: Schema.String,
  mode: Schema.Literals(["team", "auto"]),
  goal: Schema.String,
  brief: Schema.optional(RunBrief),
  acceptance: Schema.optional(Schema.Array(Schema.Any)),
  budget: Schema.optional(RunBudget),
  /**
   * 用团队模板发起（§4.5 的「试跑」）：名册会作为快照复制进运行，
   * 计划直接用模板名建好，用户只需批准并启动。
   */
  profileID: Schema.optional(Schema.String),
  /** 归入一个持久目标（§3.2）；省略表示这次运行是一次性任务。 */
  missionID: Schema.optional(Schema.String),
  /**
   * 是否允许本次运行改工作区。缺省 false（只读审查）；放开写操作必须显式写出来，
   * 而且它属于计划的一部分——改它等于改计划，要重新批准。
   */
  readOnly: Schema.optional(Schema.Boolean),
})

export const RunPlanPayload = Schema.Struct({
  teams: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      profileID: Schema.optional(Schema.String),
      profileVersion: Schema.optional(Schema.Number),
      scope: Schema.optional(Schema.Array(Schema.String)),
      acceptance: Schema.optional(Schema.Array(Schema.String)),
      dependsOn: Schema.optional(Schema.Array(Schema.Number)),
    }),
  ),
  notes: Schema.optional(Schema.String),
  /** 同 `RunCreatePayload.readOnly`：缺省只读。 */
  readOnly: Schema.optional(Schema.Boolean),
})

export const RunApprovePayload = Schema.Struct({
  planVersion: Schema.Number,
  budget: RunBudget,
  by: Schema.optional(Schema.Literals(["user", "main"])),
})

/**
 * 授权（§11.1）。缺省的只读不是提示词约定，而是工具入口的硬拦截；
 * 放宽只能由人在批准之前显式改。
 */
export const RunPolicyPayload = Schema.Struct({
  readOnly: Schema.Boolean,
})

/**
 * 复核结果不明的工具操作（§8.5）。
 *
 * 只有两种结论，因为它们对应两种不同的重试语义：
 * `succeeded` = 调用落地了（同键永不重跑）；`abandoned` = 没有落地（同键可以执行）。
 */
export const RunOpReviewPayload = Schema.Struct({
  verdict: Schema.Literals(["succeeded", "abandoned"]),
})

export const RunAcceptancePayload = Schema.Struct({
  taskID: Schema.optional(Schema.String),
  specID: Schema.String,
  text: Schema.String,
  kind: Schema.Literals(["test", "diff", "file", "rubric", "human"]),
  expected: Schema.optional(Schema.String),
  /** 团队 ID；省略表示全局验收（合并快照上重验）。 */
  owner: Schema.optional(Schema.String),
  /**
   * 命令类验收（§6.2 / §19.1）：给了就直接跑命令看退出码，不交给模型判断。
   * 命令是**人**声明的受控配置 —— 模型没有等价的写入通道。
   */
  verifier: Schema.optional(
    Schema.Struct({
      kind: Schema.Literals(["command"]),
      run: Schema.String,
      timeoutMs: Schema.optional(Schema.Number),
      /** Exact repository-relative paths whose changes invalidate this criterion. */
      paths: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
})

/**
 * 执行的高级选项（全是可选的）。
 *
 * 界面上点「执行」就是一个空 POST：所以这个结构总是和 `Schema.Null` 一起挂在
 * 同一 content-type 下（见 executeRun 的 payload），两个都可选，空请求体才解得出来。
 */
export const RunExecutePayload = Schema.Struct({
  /** 队长使用的 agent 名；缺省用默认 agent。 */
  captain: Schema.optional(Schema.String),
  /** 验证使用的 agent 名；缺省用队长 agent。 */
  verifier: Schema.optional(Schema.String),
  maxRounds: Schema.optional(Schema.Number),
  maxBusinessAttempts: Schema.optional(Schema.Number),
  reserveTokens: Schema.optional(Schema.Number),
  concurrency: Schema.optional(Schema.Number),
  /**
   * 单次队长 / 验证器调用的零进展上限（毫秒）。缺省 30 分钟 / 10 分钟。
   * 它是「还活着吗」的兜底，不是成本控制 —— 成本上限是预算里的 `wallMs`。
   */
  callTimeoutMs: Schema.optional(Schema.Number),
})

export const RunWorktreeCleanup = Schema.Struct({
  directory: Schema.String,
  removed: Schema.Boolean,
  error: Schema.optional(Schema.String),
}).annotate({ identifier: "RunWorktreeCleanup" })

/**
 * 显式合并的结果。
 *
 * 拒绝合并也算正常结果（`merged: false`）而不是 400：拒绝的原因是
 * 「工作区不干净」「没有集成分支」这类用户需要读到并处理的事实。
 */
export const RunMergeResult = Schema.Struct({
  merged: Schema.Boolean,
  branch: Schema.optional(Schema.String),
  sha: Schema.optional(Schema.String),
  files: Schema.optional(Schema.Array(Schema.String)),
  message: Schema.optional(Schema.String),
  /**
   * 这次运行之前已经合并过：`merged: true` 但**没有发生新的合并**。
   * 重复点「合并」不该再报一次「已合并到 xxx」，那是把旧动作说成新动作。
   */
  alreadyMerged: Schema.optional(Schema.Boolean),
}).annotate({ identifier: "RunMergeResult" })

export const RunApi = HttpApiGroup.make("run")
  .add(
    HttpApiEndpoint.get("listRuns", root, {
      query: RunListQuery,
      success: described(Schema.Array(RunView), "Runs"),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.list",
        summary: "List team runs",
        description: "List orchestration runs in this workspace; `teamID` narrows it to one team's runs.",
      }),
    ),
    HttpApiEndpoint.post("createRun", root, {
      query: WorkspaceRoutingQuery,
      payload: RunCreatePayload,
      success: described(RunDetail, "Created run"),
      error: [HttpApiError.BadRequest],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.create",
        summary: "Create a run",
        description: "Create a team orchestration run in planning state.",
      }),
    ),
    HttpApiEndpoint.get("runMetrics", `${root}/metrics`, {
      query: RunMetricsQuery,
      success: described(RunMetricsView, "Aggregated run metrics"),
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.metrics",
        summary: "Aggregated run metrics",
        description:
          "Local aggregate over the most recent runs in this workspace: state counts, settled vs unknown usage, round distribution, top rejection reasons, dispatch failure rate and blocked-run rate. Percentages are omitted when their denominator is zero, and metrics that cannot be derived are listed in `unavailable` with a reason. Nothing is uploaded.",
      }),
    ),
    HttpApiEndpoint.get("runDetail", `${root}/:runID`, {
      params: { runID: Schema.String },
      query: WorkspaceRoutingQuery,
      success: described(RunDetail, "Run detail"),
      error: [HttpApiError.NotFound],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.detail",
        summary: "Run detail",
        description: "Run, teams, acceptance lines, verifications and the folded summary.",
      }),
    ),
    HttpApiEndpoint.get("listRunAssignments", `${root}/:runID/assignments`, {
      params: { runID: Schema.String },
      query: WorkspaceRoutingQuery,
      success: described(Schema.Array(RunAssignmentView), "Run assignments"),
      error: [HttpApiError.NotFound],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.assignments.list",
        summary: "List employee assignments",
        description: "List durable employee dispatch attempts for a run.",
      }),
    ),
    HttpApiEndpoint.get("getRunAssignment", `${root}/:runID/assignments/:assignmentID`, {
      params: { runID: Schema.String, assignmentID: Schema.String },
      query: WorkspaceRoutingQuery,
      success: described(RunAssignmentView, "Run assignment"),
      error: [HttpApiError.NotFound],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.assignment.get",
        summary: "Get an employee assignment",
        description: "Read one durable employee dispatch attempt.",
      }),
    ),
    HttpApiEndpoint.post("heartbeatRunAssignment", `${root}/:runID/assignments/:assignmentID/heartbeat`, {
      params: { runID: Schema.String, assignmentID: Schema.String },
      query: WorkspaceRoutingQuery,
      payload: RunAssignmentHeartbeatPayload,
      success: described(RunAssignmentView, "Assignment heartbeat"),
      error: [HttpApiError.BadRequest, HttpApiError.NotFound, HttpApiError.Conflict],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.assignment.heartbeat",
        summary: "Renew an employee assignment lease",
        description: "Renew a live assignment lease using its central dispatch identity.",
      }),
    ),
    HttpApiEndpoint.post("reportRunAssignment", `${root}/:runID/assignments/:assignmentID/report`, {
      params: { runID: Schema.String, assignmentID: Schema.String },
      query: WorkspaceRoutingQuery,
      payload: RunAssignmentReportPayload,
      success: described(RunAssignmentView, "Assignment report"),
      error: [HttpApiError.BadRequest, HttpApiError.NotFound, HttpApiError.Conflict],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.assignment.report",
        summary: "Submit an employee assignment report",
        description: "Record a worker report; verification is a separate operation and is never implied by this call.",
      }),
    ),
    HttpApiEndpoint.post("verifyRunAssignment", `${root}/:runID/assignments/:assignmentID/verify`, {
      params: { runID: Schema.String, assignmentID: Schema.String },
      query: WorkspaceRoutingQuery,
      payload: RunAssignmentVerifyPayload,
      success: described(RunAssignmentView, "Assignment verification"),
      error: [HttpApiError.BadRequest, HttpApiError.NotFound, HttpApiError.Conflict],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.assignment.verify",
        summary: "Verify an employee assignment",
        description: "Apply an independent verification outcome to a reported assignment.",
      }),
    ),
    HttpApiEndpoint.post("cancelRunAssignment", `${root}/:runID/assignments/:assignmentID/cancel`, {
      params: { runID: Schema.String, assignmentID: Schema.String },
      query: WorkspaceRoutingQuery,
      payload: RunAssignmentCancelPayload,
      success: described(RunAssignmentView, "Cancelled assignment"),
      error: [HttpApiError.BadRequest, HttpApiError.NotFound, HttpApiError.Conflict],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.assignment.cancel",
        summary: "Cancel an employee assignment",
        description: "Cancel a live assignment without pretending that its external side effects are known.",
      }),
    ),
    HttpApiEndpoint.post("retryRunAssignment", `${root}/:runID/assignments/:assignmentID/retry`, {
      params: { runID: Schema.String, assignmentID: Schema.String },
      query: WorkspaceRoutingQuery,
      payload: RunAssignmentRetryPayload,
      success: described(RunAssignmentRetryResult, "Retried assignment"),
      error: [HttpApiError.BadRequest, HttpApiError.NotFound, HttpApiError.Conflict],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.assignment.retry",
        summary: "Create a new assignment attempt",
        description: "Create an explicit new attempt after a human-reviewed or terminal assignment result.",
      }),
    ),
    HttpApiEndpoint.post("setRunPlan", `${root}/:runID/plan`, {
      params: { runID: Schema.String },
      query: WorkspaceRoutingQuery,
      payload: RunPlanPayload,
      success: described(RunDetail, "Updated run"),
      error: [HttpApiError.BadRequest, HttpApiError.NotFound],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.plan",
        summary: "Set the plan",
        description: "Replace the plan and bump its version. Previous approvals become stale.",
      }),
    ),
    HttpApiEndpoint.post("approveRun", `${root}/:runID/approve`, {
      params: { runID: Schema.String },
      query: WorkspaceRoutingQuery,
      payload: RunApprovePayload,
      success: described(RunDetail, "Approved run"),
      error: [HttpApiError.BadRequest, HttpApiError.NotFound, HttpApiError.Conflict],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.approve",
        summary: "Approve the plan",
        description: "Approve a specific plan version with its budget, then start the run.",
      }),
    ),
    /**
     * 改变授权（只读 ↔ 可写）。
     *
     * 授权属于计划的一部分，所以改它等于改计划：版本号递增、回到 `awaiting_approval`。
     * 这条路径存在的意义是「放宽必须是显式的」—— 默认只读，允许写操作只能由人在
     * 批准之前点出来，模型没有接口把自己提权。
     */
    HttpApiEndpoint.post("setRunPolicy", `${root}/:runID/policy`, {
      params: { runID: Schema.String },
      query: WorkspaceRoutingQuery,
      payload: RunPolicyPayload,
      success: described(RunDetail, "Updated run"),
      error: [HttpApiError.BadRequest, HttpApiError.NotFound, HttpApiError.Conflict],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.policy",
        summary: "Change the run policy",
        description:
          "Switch between read-only and writable before the run starts. Bumps the plan version, so any previous approval becomes stale.",
      }),
    ),
    HttpApiEndpoint.post("addRunAcceptance", `${root}/:runID/acceptance`, {
      params: { runID: Schema.String },
      query: WorkspaceRoutingQuery,
      payload: RunAcceptancePayload,
      success: described(RunAcceptanceView, "Registered acceptance"),
      error: [HttpApiError.BadRequest, HttpApiError.NotFound],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.acceptance.add",
        summary: "Add an acceptance line",
        description: "Register one verifiable acceptance line for this run.",
      }),
    ),
    HttpApiEndpoint.post("executeRun", `${root}/:runID/execute`, {
      params: { runID: Schema.String },
      query: WorkspaceRoutingQuery,
      /**
       * 请求体可以不带：界面上的「执行」就是一个空 POST。
       *
       * 把 `Schema.Null` 与选项结构一起挂在同一 content-type 下，空请求体才会解码成
       * `null`（否则解码器抛「Expected object, got undefined」，常规路径直接走不通）；
       * 带选项的调用照旧解析成结构。两者都可选，顺序不影响结果。
       */
      payload: [Schema.Null, RunExecutePayload],
      success: described(RunView, "Running"),
      error: [HttpApiError.BadRequest, HttpApiError.NotFound],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.execute",
        summary: "Execute the run",
        description:
          "Dispatch to captains in the background and poll run detail for progress. The request body is optional: every tuning field in it is optional too.",
      }),
    ),
    HttpApiEndpoint.delete("removeRunWorktrees", `${root}/:runID/worktrees`, {
      params: { runID: Schema.String },
      query: WorkspaceRoutingQuery,
      success: described(Schema.Array(RunWorktreeCleanup), "Cleaned worktrees"),
      error: [HttpApiError.BadRequest, HttpApiError.NotFound],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.worktrees.remove",
        summary: "Remove a finished run's worktrees",
        description:
          "Deletes the team worktrees and the integration worktree of a terminal run. The integration branch is the deliverable — merge or discard it first.",
      }),
    ),
    HttpApiEndpoint.post("mergeRun", `${root}/:runID/merge`, {
      params: { runID: Schema.String },
      query: WorkspaceRoutingQuery,
      success: described(RunMergeResult, "Merge result"),
      error: [HttpApiError.BadRequest, HttpApiError.NotFound],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.merge",
        summary: "Merge the run's integration branch",
        description:
          "Explicitly merges novaway/integrate/<run> into the branch the user currently has checked out. Refuses when the run is not finished, when there is no integration commit, or when the working tree is dirty.",
      }),
    ),
    HttpApiEndpoint.delete("clearRunDenials", `${root}/:runID/denials`, {
      params: { runID: Schema.String },
      query: WorkspaceRoutingQuery,
      success: described(RunDenialClearResult, "Cleared denials"),
      error: [HttpApiError.NotFound],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.denials.clear",
        summary: "Allow denied actions again",
        description:
          "Clears this run's permission denials. Denials are kept for the rest of the run so the same action is never asked twice; clearing them is the explicit human override.",
      }),
    ),
    HttpApiEndpoint.post("pauseRun", `${root}/:runID/pause`, {
      params: { runID: Schema.String },
      query: WorkspaceRoutingQuery,
      success: described(RunDetail, "Paused run"),
      error: [HttpApiError.BadRequest, HttpApiError.Conflict, HttpApiError.NotFound],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.pause",
        summary: "Pause a run",
        description:
          "Pause a run at a safe boundary. A run that is already dispatching must be cancelled instead; it is never silently relabeled as paused while work is in flight.",
      }),
    ),
    HttpApiEndpoint.post("cancelRun", `${root}/:runID/cancel`, {
      params: { runID: Schema.String },
      query: WorkspaceRoutingQuery,
      success: described(RunDetail, "Cancelled run"),
      error: [HttpApiError.NotFound],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.cancel",
        summary: "Cancel the run",
        description: "Stop dispatching, keep what already happened, then settle the run as cancelled.",
      }),
    ),
    /**
     * 复核一条结果不明的工具操作（§8.5）。
     *
     * `needs_review` 的出路不能只有取消：人核对完副作用之后，要能把这个结论写回去，
     * 否则「执行了没有」在系统里永远没有答案，运行也永远回不到可续跑的状态。
     */
    HttpApiEndpoint.post("reviewRunOp", `${root}/:runID/ops/:opID/review`, {
      params: { runID: Schema.String, opID: Schema.String },
      query: WorkspaceRoutingQuery,
      payload: RunOpReviewPayload,
      success: described(RunDetail, "Reviewed run"),
      error: [HttpApiError.BadRequest, HttpApiError.NotFound],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.op.review",
        summary: "Resolve an unknown tool operation",
        description:
          "Record the human verdict for an operation whose outcome is unknown: 'succeeded' (it happened; the same call is never re-run) or 'abandoned' (it did not happen; a retry may run). Only unknown/started operations can be reviewed.",
      }),
    ),
    HttpApiEndpoint.get("runEvents", `${root}/:runID/events`, {
      params: { runID: Schema.String },
      query: WorkspaceRoutingQuery,
      success: described(Schema.Array(RunEventView), "Events"),
      error: [HttpApiError.NotFound],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.events",
        summary: "Run events",
        description: "Append-only event log used for replay and audit.",
      }),
    ),
    HttpApiEndpoint.get("runReplay", `${root}/:runID/replay`, {
      params: { runID: Schema.String },
      query: WorkspaceRoutingQuery,
      success: described(RunReplayView, "Decision chain and its evidence"),
      error: [HttpApiError.NotFound],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "run.replay",
        summary: "Replay the decision chain",
        description:
          "Rebuilds, from the append-only event log plus the verification table, why this run reached its verdict: ordered steps, per-acceptance evidence (pass / fail / unverified / stale kept apart), and whether every pass is backed by an event. This is replay, not re-execution: it never claims a re-run would produce the same result.",
      }),
    ),
  )
  /**
   * 运行接口要读实例状态（总控开关、快照、会话），必须声明实例上下文中间件。
   *
   * 少了它，`/run/:id/execute` 里的 `config.get()` 会以「InstanceRef not provided」
   * 直接 500 —— 其余团队接口只读库，所以这个洞一直没被发现（见 httpapi-team-run.test.ts）。
   */
  .middleware(InstanceContextMiddleware)
  .middleware(WorkspaceRoutingMiddleware)
  .annotateMerge(OpenApi.annotations({ title: "Team runs" }))
