import { expect, test } from "bun:test"
import { Effect } from "effect"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"
import { pollWithTimeout } from "../lib/effect"

for (const mode of ["verification", "terminal"] as const)
  test.skipIf(process.platform !== "win32")(
    `${mode} job closes when its owning backend dies`,
    async () => {
      await using tmp = await tmpdir()
      const marker = (name: string) => Bun.file(path.join(tmp.path, name))
      await Bun.write(
        marker("worker.js"),
        `
    const fs = require("node:fs")
    fs.writeFileSync("worker", String(process.pid))
    require("node:child_process").spawn(process.execPath, ["leaf.js"], {stdio:"ignore", detached:true})
    setTimeout(() => {}, 30000)
  `,
      )
      await Bun.write(
        marker("leaf.js"),
        `
    require("node:fs").writeFileSync("leaf", String(process.pid))
    setTimeout(() => {}, 30000)
  `,
      )
      const owner = Bun.spawn(
        [
          process.execPath,
          "-e",
          `
    import { spawnWindowsVerification, windowsTerminalJob } from "./src/shell/windows-job.ts"
    ${
      mode === "verification"
        ? `
    const child = spawnWindowsVerification('"'+process.execPath+'" worker.js', process.env.JOB_TEST_DIR, process.env.ComSpec || "cmd.exe")
    child.stderr.pipe(process.stderr)
    `
        : `
    const { spawn } = await import("./src/pty/pty.bun.ts")
    const job = windowsTerminalJob(process.execPath, ["worker.js"])
    const child = spawn(job.command, job.args, {name:"xterm",cwd:process.env.JOB_TEST_DIR,env:{...process.env,...job.env}})
    child.onData(() => {})
    `
    }
    require("node:fs").writeFileSync(require("node:path").join(process.env.JOB_TEST_DIR,"supervisor"), String(child.pid))
  `,
        ],
        { env: { ...process.env, JOB_TEST_DIR: tmp.path }, stderr: "inherit" },
      )
      try {
        const pids = await Effect.runPromise(
          pollWithTimeout(
            Effect.promise(async () => {
              const ids = await Promise.all(
                ["supervisor", "worker", "leaf"].map((name) =>
                  marker(name)
                    .text()
                    .then(Number, () => 0),
                ),
              )
              return ids.every((id) => Number.isInteger(id) && id > 0) ? ids : undefined
            }),
            "verification descendants did not start",
            "15 seconds",
          ),
        )
        expect(new Set(pids).size).toBe(3)
        owner.kill("SIGKILL")
        await owner.exited
        const stopped = await Effect.runPromise(
          pollWithTimeout(
            Effect.sync(() => {
              for (const pid of pids) {
                try {
                  process.kill(pid, 0)
                  return undefined
                } catch (error) {
                  if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error
                }
              }
              return true
            }),
            "verification process survived backend exit",
            "5 seconds",
          ),
        )
        expect(stopped).toBe(true)
      } finally {
        if (owner.exitCode === null && !owner.killed) owner.kill()
        await owner.exited
      }
    },
    30000,
  )
