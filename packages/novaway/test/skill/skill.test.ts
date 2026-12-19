import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { Skill, fitListingBudget, rankByUsage, usageScore } from "../../src/skill"
import * as Usage from "../../src/skill/usage"
import { Discovery } from "../../src/skill/discovery"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { Bus } from "../../src/bus"
import { Config } from "../../src/config/config"
import { CrossSpawnSpawner } from "@novaway/core/cross-spawn-spawner"
import { AppFileSystem } from "@novaway/core/filesystem"
import { Global } from "@novaway/core/global"
import { provideInstance, provideTmpdirInstance, tmpdir } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import path from "path"
import fs from "fs/promises"

const node = CrossSpawnSpawner.defaultLayer

const it = testEffect(Layer.mergeAll(Skill.defaultLayer, node))
const itWithoutClaudeCodeSkills = testEffect(
  Layer.mergeAll(
    Skill.layer.pipe(
      Layer.provide(Discovery.defaultLayer),
      Layer.provide(Config.defaultLayer),
      Layer.provide(Bus.layer),
      Layer.provide(AppFileSystem.defaultLayer),
      Layer.provide(Global.layer),
      Layer.provide(RuntimeFlags.layer({ disableClaudeCodeSkills: true })),
    ),
    node,
  ),
)
const itWithoutExternalSkills = testEffect(
  Layer.mergeAll(
    Skill.layer.pipe(
      Layer.provide(Discovery.defaultLayer),
      Layer.provide(Config.defaultLayer),
      Layer.provide(Bus.layer),
      Layer.provide(AppFileSystem.defaultLayer),
      Layer.provide(Global.layer),
      Layer.provide(RuntimeFlags.layer({ disableExternalSkills: true })),
    ),
    node,
  ),
)

async function createGlobalSkill(homeDir: string) {
  const skillDir = path.join(homeDir, ".claude", "skills", "global-test-skill")
  await fs.mkdir(skillDir, { recursive: true })
  await Bun.write(
    path.join(skillDir, "SKILL.md"),
    `---
name: global-test-skill
description: A global skill from ~/.claude/skills for testing.
---

# Global Test Skill

This skill is loaded from the global home directory.
`,
  )
}

const withHome = <A, E, R>(home: string, self: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const prev = process.env.NOVAWAY_TEST_HOME
      process.env.NOVAWAY_TEST_HOME = home
      return prev
    }),
    () => self,
    (prev) =>
      Effect.sync(() => {
        process.env.NOVAWAY_TEST_HOME = prev
      }),
  )

describe("skill ranking and prompt budget", () => {
  test("skill feedback is bounded, session-deduplicated and scoped to the loaded revision", async () => {
    await using dir = await tmpdir()
    const skill = { name: "fix", content: "v1" }
    const other = { name: "other", content: "" }
    const input = { directory: dir.path, name: skill.name, revision: Usage.revision(skill) }
    await Usage.record({ ...input, now: 10 })
    const regress = (sessionID: string) => Usage.observe({ ...input, sessionID, change: "regression" })
    await Promise.all([regress("one"), regress("one")])
    expect(usageScore((await Usage.read(dir.path)).fix, 10)).toBe(1)
    await regress("two")
    const ledger = await Usage.read(dir.path)
    expect(rankByUsage([skill, other], ledger, 10)[0]).toBe(other)
    const updated = { ...skill, content: "v2" }
    expect(rankByUsage([updated, other], ledger, 10)[0]).toBe(updated)
    await Promise.all(Array.from({ length: 10 }, (_, i) =>
      Usage.observe({ ...input, sessionID: "session-" + i, change: "recovery" })))
    const usage = (await Usage.read(dir.path)).fix
    expect(usage.observations).toHaveLength(8)
    expect(usageScore(usage, 10)).toBe(1.25)
    expect(JSON.stringify(usage)).not.toContain("session-")
    await Usage.record({ ...input, revision: Usage.revision(updated) })
    await regress("late")
    expect((await Usage.read(dir.path)).fix.observations).toBeUndefined()
  })

  test("decays usage by half each week and uses name as a stable tie-breaker", () => {
    const now = 100 * 24 * 60 * 60 * 1000
    expect(usageScore({ count: 8, lastUsed: now - 7 * 24 * 60 * 60 * 1000 }, now)).toBe(4)
    expect(
      rankByUsage(
        [{ name: "zeta" }, { name: "alpha" }, { name: "recent" }],
        {
          zeta: { count: 4, lastUsed: now },
          alpha: { count: 4, lastUsed: now },
          recent: { count: 5, lastUsed: now },
        },
        now,
      ).map((item) => item.name),
    ).toEqual(["recent", "alpha", "zeta"])
  })

  test("keeps a listing within its character budget", () => {
    const result = fitListingBudget("A skill listing that is too long", 20)
    expect(result.length).toBeLessThanOrEqual(20)
    expect(result).toHaveLength(20)
    expect(fitListingBudget("long", 0)).toBe("")
  })
})

describe("skill", () => {
  it.live("includes root utility skills as built-in skills", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const skill = yield* Skill.Service
          const list = yield* skill.all()
          const find = list.find((item) => item.name === "find-skills")
          const create = list.find((item) => item.name === "skill-creator")

          expect(find).toBeDefined()
          expect(find!.location).toBe("<built-in>")
          expect(find!.description).toContain("discover and install")
          expect(find!.content.startsWith("# Find Skills")).toBe(true)

          expect(create).toBeDefined()
          expect(create!.location).toBe("<built-in>")
          expect(create!.description).toContain("Create new skills")
          expect(create!.content.startsWith("# Skill Creator")).toBe(true)
        }),
      { git: true },
    ),
  )

  it.live("ships the Android emulator testing skill by default", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const skill = yield* Skill.Service
          const item = (yield* skill.all()).find((entry) => entry.name === "android-emulator_android-testing")
          expect(item).toBeDefined()
          expect(item!.builtIn).toBe(true)
          expect(item!.description).toContain("ADB")
          expect(item!.content).toContain("adb devices -l")
          expect(item!.content).toContain("Never wipe an AVD")
        }),
      { git: true },
    ),
  )

  it.live("registers the social-media skills as built-ins with their reference files", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const skill = yield* Skill.Service
          const list = yield* skill.all()
          const names = ["media-ops", "topic-radar", "humanize-writing", "account-review"]

          for (const name of names) {
            const item = list.find((entry) => entry.name === name)
            expect(item).toBeDefined()
            expect(item!.builtIn).toBe(true)
            expect(item!.description?.length ?? 0).toBeGreaterThan(20)
            // 带 references/ 的技能必须给出真实目录 —— 模型靠这个路径读配套资料。
            expect(item!.location).not.toBe("<built-in>")
          }

          // 技能正文应指向配套资料，否则模型不会去读。
          expect(list.find((entry) => entry.name === "media-ops")!.content).toContain("references/platform-playbook.md")
          expect(list.find((entry) => entry.name === "account-review")!.content).toContain(
            "references/data-playbook.md",
          )
        }),
      { git: true },
    ),
  )

  it.live("discovers skills from .novaway/skill/ directory", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Bun.write(
              path.join(dir, ".novaway", "skill", "test-skill", "SKILL.md"),
              `---
name: test-skill
description: A test skill for verification.
---

# Test Skill

Instructions here.
`,
            ),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter((s) => !s.builtIn)
          expect(list.length).toBe(1)
          const item = list.find((x) => x.name === "test-skill")
          expect(item).toBeDefined()
          expect(item!.description).toBe("A test skill for verification.")
          expect(item!.location).toContain(path.join("skill", "test-skill", "SKILL.md"))
        }),
      { git: true },
    ),
  )

  it.live("carries auto-skill provenance from frontmatter", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Promise.all([
              Bun.write(
                path.join(dir, ".novaway", "skill", "auto-made", "SKILL.md"),
                `---
name: auto-made
description: Extracted automatically from a long tool session.
source: auto-skill
---

# Auto Made
`,
              ),
              Bun.write(
                path.join(dir, ".novaway", "skill", "hand-made", "SKILL.md"),
                `---
name: hand-made
description: Written by a human.
---

# Hand Made
`,
              ),
            ]),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter((s) => !s.builtIn)
          const auto = list.find((s) => s.name === "auto-made")
          const hand = list.find((s) => s.name === "hand-made")

          // 自动生成的技能要在运行时带着来源标记，供进化 write-once 与设置页保护使用。
          expect(auto?.source).toBe("auto-skill")
          expect(hand?.source).toBeUndefined()
        }),
      { git: true },
    ),
  )

  it.live("returns skill directories from Skill.dirs", () =>
    provideTmpdirInstance(
      (dir) =>
        withHome(
          dir,
          Effect.gen(function* () {
            yield* Effect.promise(() =>
              Bun.write(
                path.join(dir, ".novaway", "skill", "dir-skill", "SKILL.md"),
                `---
name: dir-skill
description: Skill for dirs test.
---

# Dir Skill
`,
              ),
            )

            const skill = yield* Skill.Service
            const dirs = yield* skill.dirs()
            expect(dirs).toContain(path.join(dir, ".novaway", "skill", "dir-skill"))
            expect(dirs.length).toBe(1)
          }),
        ),
      { git: true },
    ),
  )

  it.live("discovers multiple skills from .novaway/skill/ directory", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Promise.all([
              Bun.write(
                path.join(dir, ".novaway", "skill", "skill-one", "SKILL.md"),
                `---
name: skill-one
description: First test skill.
---

# Skill One
`,
              ),
              Bun.write(
                path.join(dir, ".novaway", "skill", "skill-two", "SKILL.md"),
                `---
name: skill-two
description: Second test skill.
---

# Skill Two
`,
              ),
            ]),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter((s) => !s.builtIn)
          expect(list.length).toBe(2)
          expect(list.find((x) => x.name === "skill-one")).toBeDefined()
          expect(list.find((x) => x.name === "skill-two")).toBeDefined()
        }),
      { git: true },
    ),
  )

  it.live("skips skills with missing frontmatter", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Bun.write(
              path.join(dir, ".novaway", "skill", "no-frontmatter", "SKILL.md"),
              `# No Frontmatter

Just some content without YAML frontmatter.
`,
            ),
          )

          const skill = yield* Skill.Service
          expect((yield* skill.all()).filter((s) => !s.builtIn)).toEqual([])
        }),
      { git: true },
    ),
  )

  it.live("discovers skills without descriptions", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Bun.write(
              path.join(dir, ".novaway", "skill", "manual-skill", "SKILL.md"),
              `---
name: manual-skill
---

# Manual Skill

Instructions here.
`,
            ),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter((s) => !s.builtIn)
          expect(list.length).toBe(1)
          const item = list.find((x) => x.name === "manual-skill")
          expect(item).toBeDefined()
          expect(item!.description).toBeUndefined()
          expect(Skill.fmt(list, { verbose: false })).toBe("No skills are currently available.")
          expect(Skill.fmt(list, { verbose: true })).toBe("No skills are currently available.")
        }),
      { git: true },
    ),
  )

  it.live("discovers skills from .claude/skills/ directory", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Bun.write(
              path.join(dir, ".claude", "skills", "claude-skill", "SKILL.md"),
              `---
name: claude-skill
description: A skill in the .claude/skills directory.
---

# Claude Skill
`,
            ),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter((s) => !s.builtIn)
          expect(list.length).toBe(1)
          const item = list.find((x) => x.name === "claude-skill")
          expect(item).toBeDefined()
          expect(item!.location).toContain(path.join(".claude", "skills", "claude-skill", "SKILL.md"))
        }),
      { git: true },
    ),
  )

  it.live("discovers global skills from ~/.claude/skills/ directory", () =>
    Effect.gen(function* () {
      const tmp = yield* Effect.acquireRelease(
        Effect.promise(() => tmpdir({ git: true })),
        (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
      )

      yield* withHome(
        tmp.path,
        Effect.gen(function* () {
          yield* Effect.promise(() => createGlobalSkill(tmp.path))
          yield* Effect.gen(function* () {
            const skill = yield* Skill.Service
            const list = (yield* skill.all()).filter((s) => !s.builtIn)
            expect(list.length).toBe(1)
            expect(list[0].name).toBe("global-test-skill")
            expect(list[0].description).toBe("A global skill from ~/.claude/skills for testing.")
            expect(list[0].location).toContain(path.join(".claude", "skills", "global-test-skill", "SKILL.md"))
          }).pipe(provideInstance(tmp.path))
        }),
      )
    }),
  )

  it.live("returns empty array when no skills exist", () =>
    provideTmpdirInstance(
      () =>
        Effect.gen(function* () {
          const skill = yield* Skill.Service
          expect((yield* skill.all()).filter((s) => !s.builtIn)).toEqual([])
        }),
      { git: true },
    ),
  )

  it.live("discovers skills from .agents/skills/ directory", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Bun.write(
              path.join(dir, ".agents", "skills", "agent-skill", "SKILL.md"),
              `---
name: agent-skill
description: A skill in the .agents/skills directory.
---

# Agent Skill
`,
            ),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter((s) => !s.builtIn)
          expect(list.length).toBe(1)
          const item = list.find((x) => x.name === "agent-skill")
          expect(item).toBeDefined()
          expect(item!.location).toContain(path.join(".agents", "skills", "agent-skill", "SKILL.md"))
        }),
      { git: true },
    ),
  )

  it.live("discovers global skills from ~/.agents/skills/ directory", () =>
    Effect.gen(function* () {
      const tmp = yield* Effect.acquireRelease(
        Effect.promise(() => tmpdir({ git: true })),
        (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
      )

      yield* withHome(
        tmp.path,
        Effect.gen(function* () {
          const skillDir = path.join(tmp.path, ".agents", "skills", "global-agent-skill")
          yield* Effect.promise(() => fs.mkdir(skillDir, { recursive: true }))
          yield* Effect.promise(() =>
            Bun.write(
              path.join(skillDir, "SKILL.md"),
              `---
name: global-agent-skill
description: A global skill from ~/.agents/skills for testing.
---

# Global Agent Skill

This skill is loaded from the global home directory.
`,
            ),
          )

          yield* Effect.gen(function* () {
            const skill = yield* Skill.Service
            const list = (yield* skill.all()).filter((s) => !s.builtIn)
            expect(list.length).toBe(1)
            expect(list[0].name).toBe("global-agent-skill")
            expect(list[0].description).toBe("A global skill from ~/.agents/skills for testing.")
            expect(list[0].location).toContain(path.join(".agents", "skills", "global-agent-skill", "SKILL.md"))
          }).pipe(provideInstance(tmp.path))
        }),
      )
    }),
  )

  it.live("discovers skills from both .claude/skills/ and .agents/skills/", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Promise.all([
              Bun.write(
                path.join(dir, ".claude", "skills", "claude-skill", "SKILL.md"),
                `---
name: claude-skill
description: A skill in the .claude/skills directory.
---

# Claude Skill
`,
              ),
              Bun.write(
                path.join(dir, ".agents", "skills", "agent-skill", "SKILL.md"),
                `---
name: agent-skill
description: A skill in the .agents/skills directory.
---

# Agent Skill
`,
              ),
            ]),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter((s) => !s.builtIn)
          expect(list.length).toBe(2)
          expect(list.find((x) => x.name === "claude-skill")).toBeDefined()
          expect(list.find((x) => x.name === "agent-skill")).toBeDefined()
        }),
      { git: true },
    ),
  )

  itWithoutClaudeCodeSkills.live("skips Claude Code skills when disabled", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Promise.all([
              Bun.write(
                path.join(dir, ".claude", "skills", "claude-skill", "SKILL.md"),
                `---
name: claude-skill
description: A skill in the .claude/skills directory.
---

# Claude Skill
`,
              ),
              Bun.write(
                path.join(dir, ".agents", "skills", "agent-skill", "SKILL.md"),
                `---
name: agent-skill
description: A skill in the .agents/skills directory.
---

# Agent Skill
`,
              ),
            ]),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter((s) => !s.builtIn)
          expect(list.map((s) => s.name)).toEqual(["agent-skill"])
        }),
      { git: true },
    ),
  )

  itWithoutExternalSkills.live("skips external skill directories when disabled", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Promise.all([
              Bun.write(
                path.join(dir, ".claude", "skills", "claude-skill", "SKILL.md"),
                `---
name: claude-skill
description: A skill in the .claude/skills directory.
---

# Claude Skill
`,
              ),
              Bun.write(
                path.join(dir, ".agents", "skills", "agent-skill", "SKILL.md"),
                `---
name: agent-skill
description: A skill in the .agents/skills directory.
---

# Agent Skill
`,
              ),
              Bun.write(
                path.join(dir, ".novaway", "skill", "novaway-skill", "SKILL.md"),
                `---
name: novaway-skill
description: A skill in the .novaway/skill directory.
---

# NovaWay Skill
`,
              ),
            ]),
          )

          const skill = yield* Skill.Service
          const list = (yield* skill.all()).filter((s) => !s.builtIn)
          expect(list.map((s) => s.name)).toEqual(["novaway-skill"])
        }),
      { git: true },
    ),
  )

  it.live("properly resolves directories that skills live in", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Promise.all([
              Bun.write(
                path.join(dir, ".claude", "skills", "claude-skill", "SKILL.md"),
                `---
name: claude-skill
description: A skill in the .claude/skills directory.
---

# Claude Skill
`,
              ),
              Bun.write(
                path.join(dir, ".agents", "skills", "agent-skill", "SKILL.md"),
                `---
name: agent-skill
description: A skill in the .agents/skills directory.
---

# Agent Skill
`,
              ),
              Bun.write(
                path.join(dir, ".novaway", "skill", "agent-skill", "SKILL.md"),
                `---
name: novaway-skill
description: A skill in the .novaway/skill directory.
---

# NovaWay Skill
`,
              ),
              Bun.write(
                path.join(dir, ".novaway", "skills", "agent-skill", "SKILL.md"),
                `---
name: novaway-skill
description: A skill in the .novaway/skills directory.
---

# NovaWay Skill
`,
              ),
            ]),
          )

          const skill = yield* Skill.Service
          expect((yield* skill.dirs()).length).toBe(4)
        }),
      { git: true },
    ),
  )
})

describe("skill reload", () => {
  it.live("reload rediscovers newly written skills", () =>
    provideTmpdirInstance(
      (dir) =>
        Effect.gen(function* () {
          const skill = yield* Skill.Service
          const before = yield* skill.all()
          expect(before.some((item) => item.name === "hot-reload-skill")).toBe(false)

          yield* Effect.promise(async () => {
            const skillDir = path.join(dir, ".novaway", "skills", "hot-reload-skill")
            await fs.mkdir(skillDir, { recursive: true })
            await Bun.write(
              path.join(skillDir, "SKILL.md"),
              `---
name: hot-reload-skill
description: Created after initial skill discovery for reload testing.
---

# Hot Reload Skill
`,
            )
          })

          const after = yield* skill.reload()
          expect(after.some((item) => item.name === "hot-reload-skill")).toBe(true)
        }),
      { git: true },
    ),
  )
})
