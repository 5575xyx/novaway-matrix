import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { forkPoint, integrate, integrateInto, mergeInto } from "@/team/integration"
import { commit, create as createWorktree, createMission } from "@/team/worktree"

const git = (cwd: string, args: string[]) => spawnSync("git", args, { cwd, encoding: "utf8" })
const run = (cwd: string, args: string[]) => {
  const result = git(cwd, args)
  if (result.status !== 0) throw new Error(`${args.join(" ")}: ${result.stderr || result.stdout}`)
  return result.stdout.trim()
}

async function repo() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "novaway-integration-"))
  git(dir, ["init", "-q"])
  git(dir, ["config", "user.email", "test@example.com"])
  git(dir, ["config", "user.name", "test"])
  await fs.writeFile(path.join(dir, "shared.txt"), "base\n")
  git(dir, ["add", "."])
  git(dir, ["commit", "-q", "-m", "init"])
  return dir
}

/**
 * 模拟团队 worktree：从 base 建分支，改一处再提交。
 *
 * worktree 落在 `root`（仓库之外）而不是仓库里 —— 建在仓库内会让它自己变成
 * 未跟踪目录，把「工作区是否干净」这个判断搅乱。
 */
async function team(base: string, root: string, name: string, file: string, content: string, baseSHA?: string) {
  const branch = "novaway/team/run-1/" + name
  const dir = path.join(root, "wt-" + name)
  git(base, ["worktree", "add", "-b", branch, dir, baseSHA ?? "HEAD"])
  await fs.writeFile(path.join(dir, file), content)
  git(dir, ["add", "."])
  git(dir, ["commit", "-q", "-m", name])
  return { name, branch }
}

describe("team integration", () => {
  test("integration retries preserve pending edits and unrelated directories", async () => {
    const base = await repo()
    const baseSHA = run(base, ["rev-parse", "HEAD"])
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "novaway-retry-"))
    const a = await team(base, root, "alpha", "a.txt", "alpha\n", baseSHA)
    expect(await forkPoint(base, [a.branch])).toBe(baseSHA)
    const input = { base, baseSHA, root, runID: "retry", teams: [a] }
    const first = await integrate(input)
    if (first.kind !== "merged") throw new Error("initial integration failed")
    const pending = path.join(first.directory, "notes.txt")
    await fs.writeFile(pending, "pending")
    expect((await integrate(input)).kind).toBe("failed")
    expect(await fs.readFile(pending, "utf8")).toBe("pending")
    const other = path.join(root, "other-integration")
    await fs.mkdir(other)
    await fs.writeFile(path.join(other, "file.txt"), "unrelated")
    expect((await integrate({ ...input, runID: "other" })).kind).toBe("failed")
    expect(await fs.readFile(path.join(other, "file.txt"), "utf8")).toBe("unrelated")
  })

  test("merges every team branch into one integration commit on top of the base", async () => {
    const base = await repo()
    const baseSHA = run(base, ["rev-parse", "HEAD"])
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "novaway-integration-root-"))
    const a = await team(base, root, "alpha", "a.txt", "from alpha\n", baseSHA)
    const b = await team(base, root, "beta", "b.txt", "from beta\n", baseSHA)

    const outcome = await integrate({ base, baseSHA, runID: "run_1", teams: [a, b], root })
    expect(outcome.kind).toBe("merged")
    if (outcome.kind !== "merged") return
    expect(outcome.merged).toEqual(["alpha", "beta"])
    // 集成结果同时包含两边的改动：这才是「可交付」的含义。
    expect(await fs.readFile(path.join(outcome.directory, "a.txt"), "utf8")).toContain("from alpha")
    expect(await fs.readFile(path.join(outcome.directory, "b.txt"), "utf8")).toContain("from beta")
    // 合并提交可指认：每个团队一个 --no-ff 合并，出问题能回答是谁那一步坏的。
    expect(run(outcome.directory, ["log", "--oneline", "-1"])).toContain("integrate: beta")
    // 用户自己的分支不受影响：集成只发生在工作区之外的分支上。
    expect(run(base, ["rev-parse", "HEAD"])).toBe(baseSHA)
  })

  test("a conflict stops the merge, lists the files, and leaves the tree clean", async () => {
    const base = await repo()
    const baseSHA = run(base, ["rev-parse", "HEAD"])
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "novaway-integration-root-"))
    const a = await team(base, root, "alpha", "shared.txt", "alpha version\n", baseSHA)
    const b = await team(base, root, "beta", "shared.txt", "beta version\n", baseSHA)

    const outcome = await integrate({ base, baseSHA, runID: "run_2", teams: [a, b], root })
    expect(outcome.kind).toBe("conflict")
    if (outcome.kind !== "conflict") return
    // 冲突要指名到团队与文件：返工任务需要知道找谁、改哪里。
    expect(outcome.team).toBe("beta")
    expect(outcome.files).toEqual(["shared.txt"])
    // `merge --abort` 之后不能残留未合并路径，否则后续重验会读到半个结果。
    expect(run(outcome.directory, ["diff", "--name-only", "--diff-filter=U"]).trim()).toBe("")
    expect(run(outcome.directory, ["status", "--porcelain"]).trim()).toBe("")
  })

  test("re-running the integration reuses its branch instead of failing on an existing one", async () => {
    const base = await repo()
    const baseSHA = run(base, ["rev-parse", "HEAD"])
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "novaway-integration-root-"))
    const a = await team(base, root, "alpha", "a.txt", "from alpha\n", baseSHA)

    const first = await integrate({ base, baseSHA, runID: "run_again", teams: [a], root })
    expect(first.kind).toBe("merged")
    if (first.kind !== "merged") return
    const firstSHA = first.sha

    // 同一次运行重新执行（中断后恢复）：不能因为集成分支已存在就失败。
    const second = await integrate({ base, baseSHA, runID: "run_again", teams: [a], root })
    expect(second.kind).toBe("merged")
    if (second.kind !== "merged") return
    expect(second.branch).toBe(first.branch)
    // 没有新改动时不产生新的合并提交：内容一样，版本一样。
    expect(second.sha).toBe(firstSHA)
    expect(await fs.readFile(path.join(second.directory, "a.txt"), "utf8")).toContain("from alpha")
  })

  test("naming no team branches is skipped, not silently reported as merged", async () => {
    const base = await repo()
    const outcome = await integrate({ base, baseSHA: run(base, ["rev-parse", "HEAD"]), runID: "run_3", teams: [] })
    expect(outcome.kind).toBe("skipped")
  })
})

describe("team merge (explicit user action)", () => {
  test("a moved integration branch cannot substitute a different commit after review", async () => {
    const base = await repo()
    const baseSHA = run(base, ["rev-parse", "HEAD"])
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "novaway-checked-"))
    const a = await team(base, root, "alpha", "a.txt", "alpha\n", baseSHA)
    const first = await integrate({ base, baseSHA, root, runID: "pin", teams: [a] })
    if (first.kind !== "merged") throw new Error("initial integration failed")
    run(first.directory, ["commit", "--allow-empty", "-m", "changed since review"])
    expect((await mergeInto({ base, branch: first.branch, expectedSHA: first.sha })).kind).toBe("failed")
    expect(run(base, ["rev-parse", "HEAD"])).toBe(baseSHA)
    const expectedSHA = run(first.directory, ["rev-parse", "HEAD"])
    expect((await mergeInto({ base, branch: first.branch, expectedSHA })).kind).toBe("merged")
    expect(run(base, ["rev-parse", "HEAD^2"])).toBe(expectedSHA)
  })

  test("lands the integration branch on the checked-out branch and names the commit", async () => {
    const base = await repo()
    const baseSHA = run(base, ["rev-parse", "HEAD"])
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "novaway-merge-root-"))
    const a = await team(base, root, "alpha", "a.txt", "from alpha\n", baseSHA)
    const integrated = await integrate({ base, baseSHA, runID: "run_m", teams: [a], root })
    expect(integrated.kind).toBe("merged")
    if (integrated.kind !== "merged") return

    const outcome = await mergeInto({ base, branch: integrated.branch })
    expect(outcome.kind).toBe("merged")
    if (outcome.kind !== "merged") return
    // 合并之后用户的 HEAD 就是那个提交：运行的产出能指认到具体是谁、合在哪。
    expect(outcome.branch).toBe(run(base, ["rev-parse", "--abbrev-ref", "HEAD"]))
    expect(run(base, ["rev-parse", "HEAD"])).toBe(outcome.sha)
    expect(run(base, ["log", "--oneline", "-1"])).toContain("merge: " + integrated.branch)
    expect(await fs.readFile(path.join(base, "a.txt"), "utf8")).toContain("from alpha")
  })

  test("refuses to merge over uncommitted work instead of mixing two sets of changes", async () => {
    const base = await repo()
    const baseSHA = run(base, ["rev-parse", "HEAD"])
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "novaway-merge-root-"))
    const a = await team(base, root, "alpha", "a.txt", "from alpha\n", baseSHA)
    const integrated = await integrate({ base, baseSHA, runID: "run_d", teams: [a], root })
    if (integrated.kind !== "merged") throw new Error("integration failed")

    await fs.writeFile(path.join(base, "shared.txt"), "mine\n")
    const outcome = await mergeInto({ base, branch: integrated.branch })
    expect(outcome.kind).toBe("dirty")
    if (outcome.kind !== "dirty") return
    expect(outcome.files.length).toBe(1)
    // 拒绝就是拒绝：用户的改动和 HEAD 都不能被动过。
    expect(run(base, ["rev-parse", "HEAD"])).toBe(baseSHA)
    expect(await fs.readFile(path.join(base, "shared.txt"), "utf8")).toContain("mine")
  })
})

describe("mission integration", () => {
  test("merges into the mission worktree, so the next run starts from what was already done", async () => {
    const base = await repo()
    const baseSHA = run(base, ["rev-parse", "HEAD"])
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "novaway-mission-root-"))
    const mission = await createMission({ base, missionID: "mis_1", baseSHA, root })
    expect(mission.kind).toBe("created")
    if (mission.kind !== "created") return

    const first = await team(base, root, "alpha", "a.txt", "from alpha\n", baseSHA)
    const one = await integrateInto({ directory: mission.worktree.directory, teams: [first] })
    expect(one.kind).toBe("merged")
    if (one.kind !== "merged") return
    // 合并落在目标分支上，而不是另开一个一次性分支。
    expect(one.branch).toBe(mission.worktree.branch)
    expect(run(mission.worktree.directory, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(mission.worktree.branch)

    // 第二次运行从目标工作区当前的 HEAD 切分支：上一次的改动必须还在。
    const second = await team(
      base,
      root,
      "beta",
      "b.txt",
      "from beta\n",
      run(mission.worktree.directory, ["rev-parse", "HEAD"]),
    )
    const two = await integrateInto({ directory: mission.worktree.directory, teams: [second] })
    expect(two.kind).toBe("merged")
    expect(await fs.readFile(path.join(mission.worktree.directory, "a.txt"), "utf8")).toContain("from alpha")
    expect(await fs.readFile(path.join(mission.worktree.directory, "b.txt"), "utf8")).toContain("from beta")
    // 用户的仓库仍然停在起点：目标工作区是仓库之外的一份副本。
    expect(run(base, ["rev-parse", "HEAD"])).toBe(baseSHA)
  })

  test("refuses to integrate over uncommitted changes in the mission worktree", async () => {
    const base = await repo()
    const baseSHA = run(base, ["rev-parse", "HEAD"])
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "novaway-mission-root-"))
    const mission = await createMission({ base, missionID: "mis_2", baseSHA, root })
    if (mission.kind !== "created") throw new Error("mission worktree missing")
    const alpha = await team(base, root, "alpha", "a.txt", "from alpha\n", baseSHA)
    await fs.writeFile(path.join(mission.worktree.directory, "shared.txt"), "half done\n")

    const outcome = await integrateInto({ directory: mission.worktree.directory, teams: [alpha] })
    expect(outcome.kind).toBe("failed")
    // 半成品不能被当成下一次运行的起点。
    expect(outcome.kind === "failed" && outcome.message).toContain("不干净")
  })
})

describe("writable run, end to end", () => {
  /** 团队 worktree：只写文件不提交，模拟成员在会话里改完代码就交差。 */
  async function dirtyTeam(base: string, root: string, name: string, file: string, content: string, baseSHA: string) {
    const created = await createWorktree({ base, runID: "run_w", name, root })
    if (created.kind !== "created") throw new Error("worktree missing")
    await fs.writeFile(path.join(created.worktree.directory, file), content)
    return { name, branch: created.worktree.branch, directory: created.worktree.directory }
  }

  test("uncommitted edits become a commit, get integrated, and land on the user's branch", async () => {
    const base = await repo()
    const baseSHA = run(base, ["rev-parse", "HEAD"])
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "novaway-writable-root-"))
    const alpha = await dirtyTeam(base, root, "alpha", "a.txt", "written by alpha\n", baseSHA)

    // 提交前：分支 HEAD 还在起点，集成合并不到任何东西。
    expect(run(alpha.directory, ["rev-parse", "HEAD"])).toBe(baseSHA)
    const staged = await commit({ directory: alpha.directory, message: "team alpha (run run_w)" })
    expect(staged.kind).toBe("committed")
    if (staged.kind !== "committed") return
    expect(run(alpha.directory, ["rev-parse", "HEAD"])).toBe(staged.sha)

    const integrated = await integrate({ base, baseSHA, runID: "run_w", teams: [alpha], root })
    expect(integrated.kind).toBe("merged")
    if (integrated.kind !== "merged") return
    expect(await fs.readFile(path.join(integrated.directory, "a.txt"), "utf8")).toContain("written by alpha")

    const merged = await mergeInto({ base, branch: integrated.branch })
    expect(merged.kind).toBe("merged")
    if (merged.kind !== "merged") return
    // 交付的终点：用户分支上就是那个提交，内容就是成员写下的代码。
    expect(run(base, ["rev-parse", "HEAD"])).toBe(merged.sha)
    expect(await fs.readFile(path.join(base, "a.txt"), "utf8")).toContain("written by alpha")
  })

  test("a mission run commits into the mission worktree and merges the mission branch", async () => {
    const base = await repo()
    const baseSHA = run(base, ["rev-parse", "HEAD"])
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "novaway-writable-root-"))
    const mission = await createMission({ base, missionID: "mis_w", baseSHA, root })
    if (mission.kind !== "created") throw new Error("mission worktree missing")

    const alpha = await dirtyTeam(base, root, "alpha", "m.txt", "mission work\n", baseSHA)
    const committed = await commit({ directory: alpha.directory, message: "team alpha (run run_w)" })
    expect(committed.kind).toBe("committed")

    const integrated = await integrateInto({ directory: mission.worktree.directory, teams: [alpha] })
    expect(integrated.kind).toBe("merged")
    if (integrated.kind !== "merged") return
    expect(integrated.branch).toBe(mission.worktree.branch)

    // 合并动作对目标运行合并的是目标分支：包含这个目标历次运行的结果。
    const merged = await mergeInto({ base, branch: mission.worktree.branch })
    expect(merged.kind).toBe("merged")
    if (merged.kind !== "merged") return
    expect(await fs.readFile(path.join(base, "m.txt"), "utf8")).toContain("mission work")
  })
})
