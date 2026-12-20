import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Config } from "../../src/config/config"
import { Memory } from "../../src/memory/service"
import { MemoryEntryTable } from "../../src/memory/memory.sql"
import { MemoryID } from "../../src/memory/schema"
import { ProjectTable } from "../../src/project/project.sql"
import { ProjectID } from "../../src/project/schema"
import { MessageID, SessionID } from "../../src/session/schema"
import { MessageTable, SessionTable } from "../../src/session/session.sql"
import { ModelID, ProviderID } from "../../src/provider/schema"
import { Database, eq } from "../../src/storage/db"
import { testEffect } from "../lib/effect"

function seedProjectID(id: ProjectID) {
  Database.use((db) => db.insert(ProjectTable).values({ id, worktree: "", sandboxes: [] }).onConflictDoNothing().run())
}

function seedSession(id: string) {
  const sessionID = SessionID.make(id)
  Database.use((db) => {
    db.insert(ProjectTable).values({ id: ProjectID.global, worktree: "", sandboxes: [] }).onConflictDoNothing().run()
    db.insert(SessionTable)
      .values({
        id: sessionID,
        project_id: ProjectID.global,
        slug: id,
        directory: "",
        title: id,
        version: "test",
      })
      .onConflictDoNothing()
      .run()
  })
  return sessionID
}

const profiles = testEffect(Layer.mergeAll(
  Memory.defaultLayer,
  Layer.mock(Config.Service, { get: () => Effect.succeed({ memory: { embedding_mode: "off" } }) }),
))

profiles.live("restricts defaults and inferred candidates when global sharing is denied", () =>
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const projectID = ProjectID.make("no-global-defaults")
    const other = ProjectID.make("other-no-global-defaults")
    seedProjectID(projectID)
    seedProjectID(other)
    const sessionID = seedSession("ses_no_global_defaults")
    const userContent = "记住：以后用日语回答，回答简洁一点，不要全局生效"
    const input = { projectID, sessionID, userContent, assistantContent: "" }
    yield* memory.syncTurn(input)
    const rows = yield* memory.list({ projectID, sessionID, includeGlobal: true })
    expect(rows.map((row) => row.scope)).toEqual(["project", "project"])
    const query = "整理订单"
    expect(yield* memory.prefetch({ projectID, sessionID, query })).toContain("日语")
    expect(yield* memory.prefetch({ projectID: other, sessionID, query })).not.toContain("日语")
    const candidates = [{ content: "Prefer concise Japanese replies", scope: "global" as const }]
    const review = { ...input, candidates, skipReviewState: true, dryRun: true }
    expect((yield* memory.review(review)).map((item) => item.scope)).toEqual(["project", "project", "project"])
    expect(yield* memory.review({ ...review, projectID: undefined })).toHaveLength(0)
    for (const row of rows) yield* memory.remove(row.id)
  }),
)

profiles.live("mixed defaults preserve global project and session choices through recall and review", () =>
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const projectID = ProjectID.make("mixed-defaults")
    const other = ProjectID.make("mixed-defaults-other")
    seedProjectID(projectID)
    seedProjectID(other)
    const sessionID = seedSession("ses_mixed_defaults")
    const next = seedSession("ses_mixed_next")
    const userContent = "记住：全局以后用中文回复，本项目以后用英文回复，回答简洁一点，仅本会话以后用日语回答"
    const input = { projectID, sessionID, userContent, assistantContent: "" }
    yield* memory.syncTurn(input)
    const rows = (yield* memory.list({ projectID, includeGlobal: true, visibleTo: sessionID }))
      .filter((row) => row.sessionID === sessionID)
    expect(rows).toHaveLength(4)
    const query = "修复订单导出"
    const local = yield* memory.prefetch({ projectID, sessionID, query })
    expect(local).toContain("日语")
    expect(local).toContain("简洁一点")
    expect(local).not.toContain("英文")
    expect(local).not.toContain("中文")
    const project = yield* memory.prefetch({ projectID, sessionID: next, query })
    expect(project).toContain("英文")
    expect(project).toContain("简洁一点")
    expect(project).not.toContain("日语")
    const outside = yield* memory.prefetch({ projectID: other, sessionID: next, query })
    expect(outside).toContain("中文")
    expect(outside).not.toContain("英文")
    expect(outside).not.toContain("简洁一点")
    const reviewed = yield* memory.review({
      ...input, dryRun: true, skipReviewState: true, candidates: [
        { content: "回答简洁一点", scope: "global" },
        { content: "默认用日语沟通", scope: "global" },
      ],
    })
    expect(reviewed.map((item) => item.scope)).toEqual(["global", "project", "project", "session", "session"])
    for (const row of rows) yield* memory.remove(row.id)
  }),
)

profiles.live("standing preferences follow the user across unrelated tasks with private and project overrides", () =>
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const projectID = ProjectID.make("profile-alpha")
    const other = ProjectID.make("profile-beta")
    seedProjectID(projectID)
    seedProjectID(other)
    const a = seedSession("ses_profile_alpha")
    const b = seedSession("ses_profile_beta")
    const sync = (userContent: string) =>
      memory.syncTurn({ projectID, sessionID: a, userContent, assistantContent: "" })
    const recall = (project = projectID, sessionID = b) =>
      memory.prefetch({ projectID: project, sessionID, query: "检查订单导出异常" })
    yield* sync("以后都用中文回复，回答简洁一点，先给结论，再说原因")
    yield* sync("这次用英文回答")
    yield* sync("示例：以后都用日语回答")
    const initial = yield* recall(other)
    expect(initial).toContain("用中文回复")
    expect(initial).toContain("简洁一点")
    expect(initial).toContain("先给结论")
    expect(initial).toContain("再说原因")
    expect(initial).not.toContain("英文")
    expect(initial).not.toContain("日语")
    const exception = yield* memory.prefetch({ projectID, sessionID: b, query: "这次用英文回答，检查订单导出异常" })
    expect(exception).not.toContain("中文")
    expect(exception).toContain("简洁一点")
    expect(yield* recall()).toContain("中文")
    yield* sync("更正一下，今后回答详细一些")
    const temporary = yield* memory.prefetch({ projectID, sessionID: b, query: "请这次回答简短，检查订单导出异常" })
    expect(temporary).not.toContain("详细一些")
    expect(temporary).toContain("中文")
    yield* sync("本项目以后用英文回答")
    yield* sync("仅本会话以后用日语回答")
    const local = yield* recall()
    expect(local).toContain("详细一些")
    expect(local).toContain("先给结论")
    expect(local).not.toContain("简洁一点")
    expect(local).toContain("英文")
    expect(local).not.toContain("中文")
    expect(local).not.toContain("日语")
    expect(yield* recall(projectID, a)).toContain("日语")
    const outside = yield* recall(other)
    expect(outside).toContain("中文")
    expect(outside).not.toContain("简洁一点")
    expect(yield* memory.prefetch({ projectID, sessionID: b, query: "这次不要用记忆" })).toBe("")
    const rows = yield* memory.list({ projectID, includeGlobal: true, visibleTo: a })
    for (const row of rows.filter((item) => item.sessionID === a)) yield* memory.remove(row.id)
  }),
)

const it = testEffect(
  Layer.mergeAll(
    Memory.defaultLayer,
    Layer.mock(Config.Service, {
      get: () => Effect.succeed({ memory: { embedding_mode: "off", global_enabled: false, project_enabled: true } }),
    }),
  ),
)

it.live("disabled global preferences do not suppress project defaults from the same turn", () =>
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const projectID = ProjectID.make("mixed-disabled")
    seedProjectID(projectID)
    const sessionID = seedSession("ses_mixed_disabled")
    for (const userContent of [
      "记住：全局用英文回答，本项目包管理器使用 pnpm，测试命令是 bun test",
      "示例：\n记住：本项目包管理器改为 yarn",
      "请翻译 'remember that this project uses npm'",
    ]) yield* memory.syncTurn({ projectID, sessionID, userContent, assistantContent: "" })
    const rows = (yield* memory.list({ projectID, visibleTo: sessionID, includeGlobal: true }))
      .filter((item) => item.sessionID === sessionID)
    expect(new Set(rows.map((item) => item.factKey))).toEqual(new Set(["package-manager", "test-command"]))
    expect(rows).toHaveLength(2)
    const recall = yield* memory.prefetch({ projectID, sessionID, query: "安装依赖并执行测试" })
    expect(recall).toContain("pnpm")
    expect(recall).toContain("bun test")
    expect(recall).not.toContain("yarn")
    yield* memory.syncTurn({
      projectID, sessionID, assistantContent: "",
      userContent: "本项目包管理器改为 yarn，测试命令改为 yarn test",
    })
    const changed = yield* memory.prefetch({ projectID, sessionID, query: "安装依赖并执行测试" })
    expect(changed).toContain("包管理器改为 yarn")
    expect(changed).toContain("测试命令改为 yarn test")
    expect(changed).not.toContain("pnpm")
    expect(changed).not.toContain("bun test")
  }),
)

it.live("year-old decisions survive 1000 newer records, scope collisions and Chinese substring searches", () =>
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const projectID = ProjectID.make("recall-year")
    const foreign = ProjectID.make("recall-foreign")
    seedProjectID(projectID)
    seedProjectID(foreign)
    const now = Date.now()
    const base = { project_id: projectID, target: "memory", scope: "project", source: "manual" } as const
    const id = MemoryID.ascending()
    Database.transaction((db) => {
      db.insert(MemoryEntryTable).values({
        ...base, id, content: "heliotrope release 本项目要求蓝鲸发布前运行回归",
        tags: ["memory-kind:decision", "entity:project:Alpha"], time_updated: now - 365 * 86_400_000,
      }).run()
      for (let i = 0; i < 10; i++) {
        db.insert(MemoryEntryTable).values(Array.from({ length: 100 }, () => ({
          ...base, id: MemoryID.ascending(), project_id: i < 5 ? foreign : projectID,
          content: i < 5 ? "heliotrope" : "unrelated meeting",
          time_updated: now,
        }))).run()
      }
      db.insert(MemoryEntryTable).values([
        { ...base, id: MemoryID.ascending(), content: "heliotrope", valid_from: now + 86_400_000 },
        { ...base, id: MemoryID.ascending(), content: "heliotrope", valid_to: now - 1 },
      ]).run()
    })
    for (const search of ["heliotrope", "蓝鲸发布", "蓝鲸", "meeting 蓝鲸"]) {
      const found = yield* memory.list({ projectID, search, limit: 1 })
      expect(found.map((item) => item.id)).toEqual([id])
    }
    expect(yield* memory.list({ projectID, search: "heliotrope", kind: "goal" })).toEqual([])
    expect(yield* memory.list({ projectID, search: "heliotrope", entities: [{ name: "Beta" }] })).toEqual([])
    expect((yield* memory.list({ projectID, entities: [{ name: "alpha" }], limit: 1 }))[0]?.id).toBe(id)
    const index = yield* memory.prefetch({
      projectID, sessionID: SessionID.make("ses_recall"), query: "蓝鲸发布", maxChars: 120,
    })
    expect(index).toContain("蓝鲸发布")
    expect(index).toContain("先核实")
    expect(index.length).toBeLessThanOrEqual(120)
    expect(index).not.toContain("unrelated")
  }),
)

it.live("private facts survive another session using the same key and stay out of its retrieval", () =>
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const projectID = ProjectID.make("memory-private-turns")
    seedProjectID(projectID)
    const a = seedSession("ses_private_turn_a")
    const b = seedSession("ses_private_turn_b")
    const save = (sessionID: SessionID, content: string) => memory.add({
      projectID, sessionID, scope: "session", target: "memory", kind: "relationship", content, factKey: "active-client",
      entities: [{ name: "Aurora", type: "organization" }, { name: content, type: "person" }],
    })
    const first = yield* save(a, "Aurora contact Alice")
    const second = yield* save(b, "Aurora contact Bao")
    expect(second.supersedesID).toBeUndefined()
    expect(yield* memory.read({ projectID, sessionID: a, id: first.id })).toBeDefined()
    expect(yield* memory.read({ projectID, sessionID: b, id: first.id })).toBeUndefined()
    const list = yield* memory.list({ projectID, visibleTo: b, search: "Aurora contact" })
    expect(list.map((item) => item.id)).toEqual([second.id])
    const relations = yield* memory.listRelations({ projectID, visibleTo: b, entity: "Aurora" })
    expect(relations.map((item) => item.memoryID)).toEqual([second.id])
    const index = yield* memory.prefetch({ projectID, sessionID: b, query: "Aurora contact" })
    expect(index).toContain("Bao")
    expect(index).not.toContain("Alice")
  }),
)

it.live("late completions and replays cannot undo newer project corrections or confirmations", () =>
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const projectID = ProjectID.make("reverse-completion")
    seedProjectID(projectID)
    const sessions = [seedSession("ses_reverse_a"), seedSession("ses_reverse_b")]
    const turns = ["z", "y", "x", "w", "v", "u", "t"].map((suffix, index) => ({
      id: MessageID.make("msg_reverse_" + suffix),
      session_id: sessions[index % 2],
      time_created: 100 + index,
      data: {
        role: "user" as const, agent: "build", time: { created: 100 + index },
        model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
      },
    }))
    Database.use((db) => db.insert(MessageTable).values(turns).run())
    const sync = (index: number, command: string) => memory.syncTurn({
      projectID, sessionID: turns[index].session_id, originMessageID: turns[index].id,
      userContent: "本项目测试命令改为 " + command, assistantContent: "",
    })
    yield* Effect.all([sync(0, "npm test"), sync(1, "bun test")], { concurrency: "unbounded" })
    yield* sync(3, "bun test")
    yield* sync(2, "yarn test")
    yield* sync(0, "npm test")
    const rows = yield* memory.list({ projectID })
    expect(rows).toHaveLength(1)
    expect(rows[0].content).toContain("bun test")
    expect(rows[0].originMessageID).toBe(turns[3].id)
    expect(yield* memory.prefetch({ projectID, sessionID: sessions[0], query: "运行测试" })).toContain("bun test")
    yield* memory.update({ id: rows[0].id, archived: true })
    yield* sync(3, "bun test")
    yield* sync(2, "yarn test")
    expect(yield* memory.list({ projectID })).toHaveLength(0)
    yield* sync(4, "bun test")
    const restored = yield* memory.list({ projectID })
    expect(restored).toHaveLength(1)
    const edited = yield* memory.update({ id: restored[0].id, content: "本项目测试命令改为 pnpm test" })
    expect(edited?.source).toBe("manual")
    yield* sync(5, "npm test")
    expect((yield* memory.list({ projectID }))[0].content).toContain("pnpm test")
    Database.use((db) => db.update(MessageTable).set({ time_created: edited!.time.updated + 1 })
      .where(eq(MessageTable.id, turns[6].id)).run())
    yield* sync(6, "yarn test")
    const corrected = yield* memory.list({ projectID })
    expect(corrected).toHaveLength(1)
    expect(corrected[0].content).toContain("yarn test")
  }),
)

it.live("pruning source messages cannot revive stale preferences or block later corrections", () =>
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const projectID = ProjectID.make("pruned-source")
    seedProjectID(projectID)
    const sessionID = seedSession("ses_pruned_source")
    const request = (suffix: string, created: number) => {
      const id = MessageID.make("msg_pruned_" + suffix)
      Database.use((db) => db.insert(MessageTable).values({
        id, session_id: sessionID, time_created: created,
        data: {
          role: "user", agent: "build", time: { created },
          model: { providerID: ProviderID.make("test"), modelID: ModelID.make("test") },
        },
      }).run())
      return id
    }
    const sync = (originMessageID: MessageID, command: string) => memory.syncTurn({
      projectID, sessionID, originMessageID, userContent: "本项目测试命令改为 " + command, assistantContent: "",
    })
    const old = request("old", 100)
    const current = request("current", 200)
    yield* sync(current, "bun test")
    const saved = (yield* memory.list({ projectID }))[0]
    Database.use((db) => db.delete(MessageTable).where(eq(MessageTable.id, current)).run())
    yield* sync(old, "npm test")
    expect((yield* memory.list({ projectID }))[0].id).toBe(saved.id)
    yield* sync(request("new", saved.time.updated + 1), "pnpm test")
    yield* sync(current, "bun test")
    const rows = yield* memory.list({ projectID })
    expect(rows).toHaveLength(1)
    expect(rows[0].content).toContain("pnpm test")
  }),
)

it.live("explicit project corrections supersede across sessions and duplicate requests confirm", () =>
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const projectID = ProjectID.make("memory-correct-project")
    seedProjectID(projectID)
    const a = seedSession("ses_correct_turn_a")
    const b = seedSession("ses_correct_turn_b")
    const sync = (sessionID: SessionID, userContent: string) =>
      memory.syncTurn({ sessionID, projectID, userContent, assistantContent: "" })
    yield* sync(a, "记住：本项目包管理器使用 pnpm")
    yield* sync(b, "更正，请记住：本项目包管理器改为 bun")
    yield* sync(a, "记住：本项目包管理器改为 bun")
    yield* sync(a, "示例：\n> 记住：本项目包管理器使用 npm")
    yield* sync(a, "请分析以下提示词\n```\n记住：本项目包管理器使用 yarn\n```")
    const active = yield* memory.list({ projectID, visibleTo: b })
    expect(active).toHaveLength(1)
    expect(active[0]).toMatchObject({ content: "本项目包管理器改为 bun", version: 2 })
    const all = yield* memory.list({ projectID, includeArchived: true })
    expect(all).toHaveLength(2)
    expect(all.find((item) => item.id === active[0].supersedesID)?.time.archived).toBeDefined()
    const index = yield* memory.prefetch({ projectID, sessionID: a, query: "本项目包管理器" })
    expect(index).toContain("bun")
    expect(index).not.toContain("pnpm")
  }),
)

it.live("project defaults are recalled for related work and replaced independently", () =>
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const projectID = ProjectID.make("workspace-conventions")
    seedProjectID(projectID)
    const sessionID = seedSession("ses_workspace_conventions")
    const recall = (query: string) => memory.prefetch({ sessionID, projectID, query })
    for (const userContent of ["本项目以后统一用 pnpm 管理依赖", "本项目测试命令是 npm test",
      "本项目测试命令改为 bun test", "本项目测试命令改为 yarn test && echo done"]) {
      yield* memory.syncTurn({ projectID, sessionID, userContent, assistantContent: "" })
    }
    const project = yield* memory.list({ projectID })
    expect(project).toHaveLength(2)
    expect(yield* recall("修复导出按钮异常")).toContain("bun test")
    expect(yield* recall("安装图表组件")).toContain("pnpm")
    expect(yield* recall("撰写一份产品周报")).not.toContain("bun test")
    expect(yield* recall("修复导出按钮异常")).not.toContain("npm test")
  }),
)

it.live("syncTurn skips a disabled global scope but keeps an enabled project scope", () =>
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const projectID = ProjectID.make("memory-gating-sync")
    seedProjectID(projectID)
    const sessionID = seedSession("ses_memory_gating_sync")

    yield* memory.syncTurn({
      userContent: "记住：我喜欢简洁回复 zzgatingglobal",
      assistantContent: "好的",
      projectID,
      sessionID,
    })
    yield* memory.syncTurn({
      userContent: "记住：本项目用 bun 跑测试 zzgatingproject",
      assistantContent: "好的",
      projectID,
      sessionID,
    })

    const global = yield* memory.list({ projectID, includeGlobal: true, scope: "global", limit: 1000 })
    const project = yield* memory.list({ projectID, scope: "project", limit: 1000 })
    expect(global.some((item) => item.content.includes("zzgatingglobal"))).toBe(false)
    expect(project.some((item) => item.content.includes("zzgatingproject"))).toBe(true)
  }),
)

it.live("auto-apply respects a disabled global scope while manual apply still writes", () =>
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const projectID = ProjectID.make("memory-gating-apply")
    seedProjectID(projectID)

    const candidates = yield* memory.review({
      userContent: "remember this globally across projects: reply in Simplified Chinese zzgatingapply",
      projectID,
      candidates: [{ content: "Reply in Simplified Chinese zzgatingapply.", scope: "global" }],
    })
    const candidate = candidates[0]
    expect(candidate.scope).toBe("global")

    const auto = yield* memory.applyReviewCandidate(candidate.id, undefined, { auto: true })
    expect(auto).toBeUndefined()

    const manual = yield* memory.applyReviewCandidate(candidate.id)
    expect(manual?.scope).toBe("global")
    expect(manual?.content).toContain("zzgatingapply")
  }),
)
