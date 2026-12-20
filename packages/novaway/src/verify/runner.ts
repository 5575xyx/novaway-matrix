/**
 * 执行验证命令。
 *
 * 走用户的默认 shell（与 shell 工具同一口径），带超时与输出上限。
 * 不做交互式处理：验证命令必须是能自己结束的。
 */
import { spawn } from "node:child_process"
import { Shell, killTree } from "@/shell/shell"
import { spawnWindowsVerification } from "@/shell/windows-job"
import { Sandbox } from "@/sandbox/sandbox"
import { summarize, summaryCollector, tail, type VerifyOutcome } from "./summary"

export type RunResult = VerifyOutcome & {
  cancelled?: boolean
  timedOut?: boolean
  command: string
  output: string
  durationMs: number
}

const MAX_OUTPUT = 2 * 1024 * 1024

export async function run(input: {
  command: string
  cwd: string
  timeoutMs?: number
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
  /** When enabled, the command runs inside the same OS sandbox as the shell tool. */
  sandbox?: Sandbox.Config
}): Promise<RunResult> {
  const started = Date.now()
  if (input.signal?.aborted) {
    return {
      ...summarize({ output: "", exitCode: null }),
      command: input.command,
      output: "",
      durationMs: 0,
      cancelled: true,
      summary: "cancelled",
    }
  }
  const shell = Shell.acceptable(undefined)
  const timeoutMs = input.timeoutMs ?? 10 * 60 * 1000

  return new Promise<RunResult>((resolve) => {
    let sandboxed: ReturnType<typeof Sandbox.wrapShell> | undefined
    try {
      sandboxed = input.sandbox?.enabled
        ? Sandbox.wrapShell({ shell, command: input.command, cwd: input.cwd }, input.sandbox)
        : undefined
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const outcome = summarize({ output: message, exitCode: 1, timedOut: false })
      resolve({ ...outcome, command: input.command, output: message, durationMs: Date.now() - started })
      return
    }
    const child = sandboxed
      ? spawn(sandboxed.command, sandboxed.args, {
          cwd: sandboxed.cwd,
          env: input.env ?? process.env,
          stdio: ["ignore", "pipe", "pipe"],
          detached: process.platform !== "win32",
        })
      : process.platform === "win32"
        ? spawnWindowsVerification(input.command, input.cwd, shell, input.env)
        : spawn(input.command, {
            cwd: input.cwd,
            shell,
            env: input.env ?? process.env,
            stdio: ["ignore", "pipe", "pipe"],
            detached: true,
          })

    let output = ""
    let timedOut = false
    const collector = summaryCollector()
    const append = (chunk: string) => {
      output += chunk
      if (output.length > MAX_OUTPUT) output = output.slice(-MAX_OUTPUT)
    }
    child.stdout?.setEncoding("utf8").on("data", (text: string) => {
      collector.stdout(text)
      append(text)
    })
    child.stderr?.setEncoding("utf8").on("data", (text: string) => {
      collector.stderr(text)
      append(text)
    })

    const abort = () => {
      if (process.platform === "win32" && !sandboxed) {
        child.kill()
        return
      }
      void killTree(child, { exited: () => child.exitCode !== null })
    }
    const timer = setTimeout(() => {
      timedOut = true
      abort()
    }, timeoutMs)

    input.signal?.addEventListener("abort", abort, { once: true })

    const finish = (code: number | null, extra = "") => {
      clearTimeout(timer)
      input.signal?.removeEventListener("abort", abort)
      const cancelled = input.signal?.aborted === true
      const outcome = collector.finish({ exitCode: cancelled ? null : code, timedOut })
      resolve({
        ...outcome,
        ...(cancelled ? { summary: "cancelled", cancelled: true } : {}),
        ...(timedOut ? { timedOut: true } : {}),
        command: input.command,
        output: tail(output + extra),
        durationMs: Date.now() - started,
      })
    }

    child.on("error", (error) => finish(null, "\n" + error.message))
    child.on("close", (code) => finish(code))
  })
}
