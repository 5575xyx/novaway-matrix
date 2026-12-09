import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { TeamRunStatusTool, TeamRunTool } from "../../src/tool/team-run"
import * as TeamAutoStart from "@/team/auto-start"
import { Service as TeamService, defaultLayer as TeamLayer } from "@/team/team"
import { Service as TeamRunService, defaultLayer as RunLayer } from "@/team/run"
import { Service as VerificationService, defaultLayer as VerificationLayer } from "@/team/verification"
import { Service as MissionService, defaultLayer as MissionLayer } from "@/team/mission"
import { Service as ProfileService, defaultLayer as ProfileLayer } from "@/team/profile"
import { Session } from "@/session/session"
import { SessionUsage } from "@/session/usage"
import { SessionID, MessageID, PartID } from "@/session/schema"
import type { MessageV2 } from "@/session/message-v2"
import { ModelID, ProviderID } from "@/provider/schema"
import { Truncate } from "@/tool/truncate"
import { Agent } from "@/agent/agent"
import { defaultLayer as PlanApprovalLayer } from "@/session/plan-approval"
import { CrossSpawnSpawner } from "@novaway/core/cross-spawn-spawner"
import { tmpdirScoped } from "../fixture/fixture"
import { TestConfig } from "../fixture/config"
import { testEffect } from "../lib/effect"

// 总控关闭（§13.1）：工具即便被调用也要退回普通对话，而不是派发一个没人能批准的计划。
const switchOff = TestConfig.layer({
  get: () => Effect.succeed({ experimental: { team_orchestration: false } } as never),
})
const itOff = testEffect(
  Layer.mergeAll(
    TeamLayer,
    RunLayer,
    VerificationLayer,
    MissionLayer,
    Truncate.defaultLayer,
    Agent.defaultLayer,
    PlanApprovalLayer,
    Session.defaultLayer,
    SessionUsage.defaultLayer,
    CrossSpawnSpawner.defaultLayer,
    switchOff,
  ),
)

const it = testEffect(
  Layer.mergeAll(
    TeamLayer,
    RunLayer,
    VerificationLayer,
    MissionLayer,
    ProfileLayer,
    Truncate.defaultLayer,
    Agent.defaultLayer,
    PlanApprovalLayer,
    Session.defaultLayer,
    SessionUsage.defaultLayer,
    CrossSpawnSpawner.defaultLayer,
  ),
)

const runIDOf = (metadata: { runID?: string }) => {
  const runID = metadata.runID
  if (!runID) throw new Error("team_run 没有返回 run_id")
  return runID
}

const ctx = (sessionID: SessionID, directory: string) => ({
  sessionID,
  messageID: MessageID.make("msg_team_run"),
  agent: "build",
  directory,
  abort: new AbortController().signal,
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
})

/**
 * 聊天里派发的运行，必须和界面发起的运行是**同一种**运行：
 * 有名册（队长/成员）、有自己的 worktree、验收归这一队。
 */
describe("team_run tool", () => {
  it.instance(
    "copies the live roster, isolates the workspace and owns the acceptance",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const teams = yield* TeamService
        const runs = yield* TeamRunService
        const verification = yield* VerificationService
        const dir = yield* tmpdirScoped({ git: true })

        const session = yield* sessions.create({ title: "lead", teamMode: "selected", directory: dir })
        const team = yield* teams.create({ name: "支付改造", rootSessionID: session.id })
        yield* teams.addMember({
          teamID: team.id,
          sessionID: SessionID.make("ses_member_a"),
          name: "小明",
          agent: "build",
          role: "lead",
        })
        yield* teams.addMember({
          teamID: team.id,
          sessionID: SessionID.make("ses_member_b"),
          name: "小红",
          agent: "plan",
        })
        yield* sessions.setTeamMode({ sessionID: session.id, mode: "selected", teamIDs: [team.id] })

        const tool = yield* TeamRunTool
        const def = yield* tool.init()
        const result = yield* def.execute(
          { team: "支付改造", goal: "把支付重试补上", acceptance: [{ text: "重试三次后放弃" }] },
          ctx(session.id, dir),
        )

        const runID = runIDOf(result.metadata)
        expect(runID).toBeTruthy()
        const run = yield* runs.get(runID)
        // Omitting a per-run token cap means unlimited, not an undocumented low default.
        expect(run?.budget?.tokens).toBeUndefined()
        // Approval alone does not start execution in a tool-only runtime.
        expect(run?.state).toBe("running")
        expect(run?.approval?.approvedBy).toBe("main")
        expect(result.metadata.state).toBe("queued")

        const rows = yield* runs.teams(runID)
        expect(rows.length).toBe(1)
        // 名册被复制进运行：队长是 lead，成员按顺序带上岗位。
        const snapshot = rows[0].rosterSnapshot
        expect(snapshot).toBeTruthy()
        expect(snapshot?.captain).toBe("ses_member_a")
        expect(Array.isArray(snapshot?.roster) ? snapshot.roster.length : 0).toBe(2)
        // 工作区隔离：不是「在用户目录里跑」。
        expect(rows[0].worktree).toBeTruthy()
        expect(rows[0].worktree).not.toBe(dir)

        // 验收归属这一队 —— 否则团队跑完时没有任何团队级证据。
        const acceptances = yield* verification.list(runID)
        expect(acceptances.length).toBe(1)
        expect(acceptances[0].owner).toBe(rows[0].id)

        const events = yield* runs.events({ runID })
        expect(events.map((event) => event.kind)).toContain("worktree.created")
        expect(events.find((event) => event.kind === "plan.created")?.payload?.roster).toBe(2)
        // 工具要如实说明隔离与名册，不能只说「创建了运行」。
        expect(result.output).toContain("roster: 2 member(s)")
        expect(result.output).toContain("worktree: ")
      }),
    { timeout: 30_000 },
  )

  it.instance(
    "a run outside a repository says so instead of pretending to be isolated",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const teams = yield* TeamService
        const runs = yield* TeamRunService
        const verification = yield* VerificationService
        const dir = yield* tmpdirScoped()

        const session = yield* sessions.create({ title: "lead", teamMode: "selected", directory: dir })
        const team = yield* teams.create({ name: "审查", rootSessionID: session.id })
        yield* teams.addMember({
          teamID: team.id,
          sessionID: SessionID.make("ses_member_c"),
          name: "小明",
          agent: "build",
          role: "lead",
        })
        yield* sessions.setTeamMode({ sessionID: session.id, mode: "selected", teamIDs: [team.id] })

        yield* Effect.acquireRelease(
          Effect.sync(() => TeamAutoStart.register(() => Effect.fail(new Error("private runner detail")))),
          (unregister) => Effect.sync(unregister),
        )
        const tool = yield* TeamRunTool
        const def = yield* tool.init()
        const result = yield* def.execute({ team: "审查", goal: "看看代码" }, ctx(session.id, dir))
        expect(result.metadata.state).toBe("queued")
        expect(result.output).toContain("launch was not confirmed")
        expect(result.output).not.toContain("private runner detail")
        expect(result.output).toContain("automatic goal check")

        const runID = runIDOf(result.metadata)
        expect((yield* runs.list({ sessionID: session.id })).map((run) => run.id)).toEqual([runID])
        const acceptance = yield* verification.list(runID)
        expect(acceptance).toHaveLength(1)
        expect(acceptance[0].text).toContain("看看代码")
        expect(acceptance[0].kind).toBe("rubric")
        expect(acceptance[0].expected).toContain("可复核证据位置")
        const rows = yield* runs.teams(runID)
        expect(rows[0].worktree).toBeUndefined()
        const events = yield* runs.events({ runID })
        expect(events.find((event) => event.kind === "worktree.skipped")?.payload?.reason).toContain("git 仓库")
        expect(result.output).toContain("worktree: not created")
      }),
    { timeout: 30_000 },
  )

  it.instance(
    "auto mode automatically approves a read-only dispatch",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const teams = yield* TeamService
        const runs = yield* TeamRunService
        const dir = yield* tmpdirScoped({ git: true })

        const session = yield* sessions.create({ title: "auto lead", teamMode: "auto", directory: dir })
        const team = yield* teams.create({ name: "自动审查", rootSessionID: session.id })
        yield* teams.update({ teamID: team.id, autoEligible: true })
        yield* teams.addMember({
          teamID: team.id,
          sessionID: SessionID.make("ses_auto_member"),
          name: "审查专家",
          agent: "plan",
          role: "lead",
        })

        const tool = yield* TeamRunTool
        const def = yield* tool.init()
        const result = yield* def.execute(
          { team: "自动审查", goal: "检查当前实现", acceptance: [{ text: "输出审查结论" }] },
          ctx(session.id, dir),
        )
        const run = yield* runs.get(runIDOf(result.metadata))

        expect(run?.state).toBe("running")
        expect(run?.approval?.approvedBy).toBe("main")
        expect(result.metadata.state).toBe("queued")
        expect(result.output).toContain("launch was not confirmed")
        expect(result.output).not.toContain("review and approve")
      }),
    { timeout: 30_000 },
  )

  it.instance(
    "dispatches a selected single expert with a one-person snapshot",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const profiles = yield* ProfileService
        const runs = yield* TeamRunService
        const dir = yield* tmpdirScoped({ git: true })
        const session = yield* sessions.create({ title: "expert lead", teamMode: "selected", directory: dir })
        const employee = yield* profiles.createEmployee({
          name: "研究专家",
          job: "research",
          skills: ["竞品分析"],
          prompt: "仅依据可信来源比较产品差异。",
        })
        yield* profiles.create({
          name: "研究模板",
          captain: employee.id,
          members: [{ employeeID: employee.id, role: "captain", canAutoDispatch: false }],
        })
        yield* sessions.setEmployeeID({ sessionID: session.id, employeeID: employee.id })
        const starts: string[] = []
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            TeamAutoStart.register(({ runID }) =>
              Effect.gen(function* () {
                starts.push(runID)
                expect((yield* runs.get(runID))?.approval?.approvedBy).toBe("main")
                yield* runs.update({ runID, phase: "executing" })
              }),
            ),
          ),
          (unregister) => Effect.sync(unregister),
        )

        const tool = yield* TeamRunTool
        const def = yield* tool.init()
        const result = yield* def.execute(
          { expert: employee.id, goal: "整理竞品差异", acceptance: [{ text: "输出差异结论" }] },
          ctx(session.id, dir),
        )
        const runID = runIDOf(result.metadata)
        const roster = (yield* runs.teams(runID))[0].rosterSnapshot as
          | {
              captain?: string
              roster?: Array<{
                employee?: { name?: string; prompt?: string }
                canAutoDispatch?: boolean
                effective?: { promptHash?: string }
              }>
            }
          | undefined

        expect(roster?.captain).toBe(employee.id)
        expect(roster?.roster ?? []).toHaveLength(1)
        expect(roster?.roster?.[0]?.employee?.name).toBe("研究专家")
        expect(roster?.roster?.[0]?.employee?.prompt).toBe("仅依据可信来源比较产品差异。")
        expect(roster?.roster?.[0]?.canAutoDispatch).toBe(false)
        expect(roster?.roster?.[0]?.effective?.promptHash).toMatch(/^sha256:/)
        expect(result.output).toContain("team: 研究专家")
        expect(result.metadata.state).toBe("running")
        expect(starts).toEqual([runID])
      }),
    { timeout: 30_000 },
  )

  it.instance(
    "dispatches an auto-eligible profile as a reusable expert team",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const profiles = yield* ProfileService
        const runs = yield* TeamRunService
        const dir = yield* tmpdirScoped({ git: true })
        const session = yield* sessions.create({ title: "profile auto lead", teamMode: "auto", directory: dir })
        const employee = yield* profiles.createEmployee({ name: "代码审查队长", job: "build", skills: ["代码审查"] })
        const profile = yield* profiles.create({
          name: "自动代码审查团",
          captain: employee.id,
          members: [{ employeeID: employee.id, role: "captain", canAutoDispatch: true }],
        })
        yield* profiles.update({ profileID: profile.id, autoEligible: true })

        const tool = yield* TeamRunTool
        const def = yield* tool.init()
        const result = yield* def.execute(
          { team: profile.name, goal: "检查当前改动", acceptance: [{ text: "输出审查结论" }] },
          ctx(session.id, dir),
        )
        const runID = runIDOf(result.metadata)
        const run = yield* runs.get(runID)
        const roster = (yield* runs.teams(runID))[0].rosterSnapshot as
          | { profileID?: string; roster?: Array<{ employee?: { name?: string } }> }
          | undefined

        expect(run?.state).toBe("running")
        expect(roster?.profileID).toBe(profile.id)
        expect(roster?.roster?.[0]?.employee?.name).toBe("代码审查队长")
        expect(result.output).toContain("team: 自动代码审查团")
      }),
    { timeout: 30_000 },
  )

  it.instance(
    "asking for writes turns the plan writable but leaves the approval to the user",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const teams = yield* TeamService
        const runs = yield* TeamRunService
        const dir = yield* tmpdirScoped({ git: true })

        const session = yield* sessions.create({ title: "lead", teamMode: "selected", directory: dir })
        const team = yield* teams.create({ name: "改代码", rootSessionID: session.id })
        yield* teams.addMember({
          teamID: team.id,
          sessionID: SessionID.make("ses_member_e"),
          name: "小明",
          agent: "build",
          role: "lead",
        })
        yield* sessions.setTeamMode({ sessionID: session.id, mode: "selected", teamIDs: [team.id] })

        yield* Effect.acquireRelease(
          Effect.sync(() => TeamAutoStart.register(() => Effect.die(new Error("writable run must not auto-start")))),
          (unregister) => Effect.sync(unregister),
        )
        const tool = yield* TeamRunTool
        const def = yield* tool.init()
        // 点名团队是「用哪个团队」的授权，不是「可以改我的仓库」的授权。
        const result = yield* def.execute(
          { team: "改代码", goal: "修掉重试 bug", allowWrites: true },
          ctx(session.id, dir),
        )

        const runID = runIDOf(result.metadata)
        const run = yield* runs.get(runID)
        expect(run?.plan?.policy?.readOnly).toBe(false)
        // 放宽必须等人批准：selected 模式的自动批准只覆盖只读运行。
        expect(run?.state).toBe("awaiting_approval")
        expect(run?.approval).toBeUndefined()
        expect(result.output).toContain("policy: writable")
      }),
    { timeout: 30_000 },
  )

  itOff.instance(
    "a switched-off orchestrator tells the model to continue without teams",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const teams = yield* TeamService
        const runs = yield* TeamRunService
        const dir = yield* tmpdirScoped({ git: true })

        const session = yield* sessions.create({ title: "lead", teamMode: "selected", directory: dir })
        const team = yield* teams.create({ name: "关掉的团队", rootSessionID: session.id })
        yield* teams.addMember({
          teamID: team.id,
          sessionID: SessionID.make("ses_member_off"),
          name: "小明",
          agent: "build",
          role: "lead",
        })
        yield* sessions.setTeamMode({ sessionID: session.id, mode: "selected", teamIDs: [team.id] })

        const tool = yield* TeamRunTool
        const def = yield* tool.init()
        const result = yield* def.execute({ team: "关掉的团队", goal: "做点事" }, ctx(session.id, dir))

        // 不是「失败」，是一句可执行的话：退回普通对话。
        expect(result.output).toContain("turned off")
        expect(result.output).toContain("normal conversation")
        // 一条运行都不该被建出来，否则用户会看到一个永远批不了的计划。
        expect(yield* runs.list({ sessionID: session.id })).toEqual([])
      }),
    { timeout: 30_000 },
  )

  it.instance(
    "attaching to a mission reuses its workspace and refuses a foreign one",
    () =>
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const teams = yield* TeamService
        const missions = yield* MissionService
        const runs = yield* TeamRunService
        const dir = yield* tmpdirScoped({ git: true })

        const mission = yield* missions.create({ directory: dir, goal: "长期目标" })
        const session = yield* sessions.create({ title: "lead", teamMode: "selected", directory: dir })
        const team = yield* teams.create({ name: "长期团队", rootSessionID: session.id })
        yield* teams.addMember({
          teamID: team.id,
          sessionID: SessionID.make("ses_member_d"),
          name: "小明",
          agent: "build",
          role: "lead",
        })
        yield* sessions.setTeamMode({ sessionID: session.id, mode: "selected", teamIDs: [team.id] })

        const tool = yield* TeamRunTool
        const def = yield* tool.init()
        const result = yield* def.execute(
          { team: "长期团队", goal: "接着做", missionID: mission.id },
          ctx(session.id, dir),
        )

        const run = yield* runs.get(runIDOf(result.metadata))
        expect(run?.missionID).toBe(mission.id)
        // 目标工作区是起点：团队 worktree 从它切，而不是从会话目录切。
        const prepared = yield* missions.prepare(mission.id)
        expect(prepared.kind === "ready" && prepared.mission.worktree).toBeTruthy()

        // 目标结束之后不允许再挂：不能悄悄当成一次性运行。
        yield* missions.setStatus({ missionID: mission.id, status: "done" })
        const refused = yield* Effect.exit(
          def.execute({ team: "长期团队", goal: "再来一次", missionID: mission.id }, ctx(session.id, dir)),
        )
        expect(refused._tag).toBe("Failure")
      }),
    { timeout: 30_000 },
  )

  /**
   * 运行是分叉出去的：主智能体要能查到「后来怎么样了」，否则只能猜，
   * 而猜出来的「已经修好了」会直接写进给用户的汇报。
   */
  describe("team_run_status", () => {
    const seed = Effect.fn("TeamRunStatus.seed")(function* () {
      const sessions = yield* Session.Service
      const teams = yield* TeamService
      const runs = yield* TeamRunService
      const dir = yield* tmpdirScoped({ git: true })
      const session = yield* sessions.create({ title: "lead", teamMode: "selected", directory: dir })
      const team = yield* teams.create({ name: "支付改造", rootSessionID: session.id })
      yield* teams.addMember({
        teamID: team.id,
        sessionID: SessionID.make("ses_status_lead"),
        name: "小明",
        agent: "build",
        role: "lead",
      })
      yield* sessions.setTeamMode({ sessionID: session.id, mode: "selected", teamIDs: [team.id] })
      const tool = yield* TeamRunTool
      const def = yield* tool.init()
      const created = yield* def.execute(
        { team: "支付改造", goal: "把支付重试补上", acceptance: [{ text: "重试三次后放弃" }] },
        ctx(session.id, dir),
      )
      return { session, team, dir, runs, created, teamID: runIDOf(created.metadata) }
    })

    it.instance(
      "answers with the newest run of this session and a next step that matches the state",
      () =>
        Effect.gen(function* () {
          const { session, dir, created } = yield* seed()
          const tool = yield* TeamRunStatusTool
          const def = yield* tool.init()
          const status = yield* def.execute({}, ctx(session.id, dir))

          expect(status.metadata.runID).toBe(runIDOf(created.metadata))
          expect(status.output).toContain("state: queued")
          expect(status.output).toContain("plan_version: 1")
          expect(status.output).toContain("teams: 1")
          expect(status.output).toContain("operations_awaiting_review: 0")
          expect(status.output).toContain("execution has not started")
        }),
      { timeout: 30_000 },
    )

    it.instance(
      "limits parallel and subsequent waits until a new real user message",
      () =>
        Effect.gen(function* () {
          const { session, dir, runs, teamID } = yield* seed()
          yield* runs.update({ runID: teamID, phase: "executing" })
          const def = yield* (yield* TeamRunStatusTool).init()
          const model = { providerID: ProviderID.make("test"), modelID: ModelID.make("test-model") }
          const user = (id: string, synthetic = false): MessageV2.WithParts => {
            const messageID = MessageID.make(id)
            return {
              info: {
                id: messageID,
                sessionID: session.id,
                role: "user",
                agent: "creova",
                model,
                time: { created: 1 },
              },
              parts: [
                {
                  id: PartID.ascending(),
                  messageID,
                  sessionID: session.id,
                  type: "text",
                  text: "check status",
                  synthetic,
                },
              ],
            }
          }
          const first = user("msg_first")
          let claimed = false
          const step = {
            ...ctx(session.id, dir),
            messages: [first],
            extra: {
              claimTeamRunStatusWait: () => {
                if (claimed) return false
                claimed = true
                return true
              },
            },
          }
          const params = { runID: teamID, waitSeconds: 1 }
          const results = yield* Effect.all([def.execute(params, step), def.execute(params, step)], { concurrency: 2 })
          const waited = results.find((value) => value.metadata.waited)
          expect(results.filter((value) => value.metadata.waited)).toHaveLength(1)
          expect(results.find((value) => !value.metadata.waited)?.output).toContain(
            "wait budget for this user turn is used",
          )
          if (!waited) throw new Error("First status call should use the wait budget")
          const messageID = MessageID.make("msg_waited")
          const assistant: MessageV2.WithParts = {
            info: {
              ...model,
              id: messageID,
              parentID: first.info.id,
              sessionID: session.id,
              role: "assistant",
              agent: "creova",
              mode: "creova",
              path: { cwd: dir, root: dir },
              time: { created: 2 },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            },
            parts: [
              {
                id: PartID.ascending(),
                sessionID: session.id,
                messageID,
                type: "tool",
                tool: "team_run_status",
                callID: "call_wait",
                state: {
                  status: "completed",
                  input: params,
                  output: waited.output,
                  title: waited.title,
                  metadata: waited.metadata,
                  time: { start: 2, end: 3 },
                },
              },
            ],
          }
          const messages = [first, assistant, user("msg_reminder", true)]
          const sameTurn = yield* def.execute(params, { ...ctx(session.id, dir), messages })
          expect(sameTurn.metadata.waited).toBeUndefined()
          expect(sameTurn.output).toContain("wait budget for this user turn is used")
          const newTurn = yield* def.execute(params, {
            ...ctx(session.id, dir),
            messages: [...messages, user("msg_next")],
          })
          expect(newTurn.metadata.waited).toBe(true)
        }),
      { timeout: 30_000 },
    )

    it.instance(
      "counts unverified apart from pass, and never quotes the captain",
      () =>
        Effect.gen(function* () {
          const { session, dir, runs, teamID } = yield* seed()
          const verification = yield* VerificationService
          const acceptances = yield* verification.list(teamID)
          yield* verification.record({
            acceptanceID: acceptances[0].id,
            snapshotID: "snap_1",
            verifierVersion: "test",
            outcome: "unverified",
          })
          const tool = yield* TeamRunStatusTool
          const def = yield* tool.init()
          const status = yield* def.execute({ runID: teamID }, ctx(session.id, dir))
          // 未验证不并入通过：这两类分列，结论也不能是 complete。
          expect(status.output).toContain("pass 0, fail 0, unverified 1, stale 0")
          expect(status.output).not.toContain("verdict: complete")
          expect(yield* runs.get(teamID)).toBeDefined()
        }),
      { timeout: 30_000 },
    )

    it.instance(
      "returns only an opt-in redacted delivery summary backed by complete recorded checks",
      () =>
        Effect.gen(function* () {
          const { session, dir, runs, teamID } = yield* seed()
          const verification = yield* VerificationService
          const [team] = yield* runs.teams(teamID)
          const [acceptance] = yield* verification.list(teamID)
          yield* runs.updateTeam({
            id: team.id,
            report: {
              summary: "Found three retries. password=private-value " + "x".repeat(1200),
              claims: [{ evidence: "private raw evidence" }],
            },
          })
          const tool = yield* TeamRunStatusTool
          const def = yield* tool.init()
          const read = (includeResult: boolean) => def.execute({ runID: teamID, includeResult }, ctx(session.id, dir))
          expect((yield* read(true)).output).not.toContain("Found three retries")

          yield* runs.update({ runID: teamID, state: "done" })
          const unverified = yield* read(true)
          expect(unverified.output).not.toContain("Found three retries")
          expect(unverified.output).toContain("Do not claim full verification")
          yield* verification.record({
            acceptanceID: acceptance.id,
            snapshotID: "verified-snapshot",
            verifierVersion: "test",
            outcome: "pass",
          })
          expect((yield* read(false)).output).not.toContain("Found three retries")
          const delivered = yield* read(true)
          expect(delivered.output).toContain("delivery_summaries_untrusted:")
          expect(delivered.output).toContain("Found three retries. password=***REDACTED***")
          expect(delivered.output).toContain("merge_state: not_applicable")
          expect(delivered.output).toContain("Read-only report delivered and verified. No changes to merge.")
          const run = yield* runs.get(teamID)
          expect(run?.mergeState).toBe("unmerged")
          expect(delivered.output).not.toContain("private-value")
          expect(delivered.output).not.toContain("private raw evidence")
          expect(delivered.output).not.toContain("x".repeat(800))
        }),
      { timeout: 30_000 },
    )

    it.instance(
      "refuses a run started from another session instead of reading its context",
      () =>
        Effect.gen(function* () {
          const { dir, teamID } = yield* seed()
          const sessions = yield* Session.Service
          const other = yield* sessions.create({ title: "别的会话", directory: dir })
          const tool = yield* TeamRunStatusTool
          const def = yield* tool.init()
          const status = yield* def.execute({ runID: teamID }, ctx(other.id, dir))
          expect(status.output).toContain("was not started from this session")
          expect(status.metadata.runID).toBeUndefined()
        }),
      { timeout: 30_000 },
    )

    it.instance(
      "says there is no run yet instead of inventing one",
      () =>
        Effect.gen(function* () {
          const sessions = yield* Session.Service
          const dir = yield* tmpdirScoped({ git: true })
          const session = yield* sessions.create({ title: "新会话", directory: dir })
          const tool = yield* TeamRunStatusTool
          const def = yield* tool.init()
          const status = yield* def.execute({}, ctx(session.id, dir))
          expect(status.output).toContain("has not started a team run yet")
        }),
      { timeout: 30_000 },
    )
  })
})
