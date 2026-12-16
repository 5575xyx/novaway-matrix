import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import net from "node:net"

let port = 0
let serverURL = ""
const root = process.cwd()
const tempRoot = path.join(os.tmpdir(), `novaway-super-agent-restart-${Date.now()}`)
const database = path.join(tempRoot, "super-agent.sqlite")
const workspace = path.join(tempRoot, "workspace")
let child: ReturnType<typeof Bun.spawn> | undefined
test("keeps an issued remote operation unknown after the writer process crashes", async () => {
  await fs.mkdir(tempRoot, { recursive: true })
  const runID = `t20-${Date.now()}`
  const marker = path.join(tempRoot, "remote-operation-count.txt")
  const report = path.join(tempRoot, "recovery.json")
  const t20Database = path.join(tempRoot, "t20-operation.sqlite")
  const remote = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response("method not allowed", { status: 405 })
      const previous = await fs.readFile(marker, "utf8").catch(() => "")
      await fs.writeFile(marker, `${previous}1`)
      return new Response("accepted", { status: 202 })
    },
  })
  const env = { ...process.env, NOVAWAY_DB: t20Database }
  const writer = Bun.spawn(
    [process.execPath, "test/super-agent/crash-recovery-child.ts", "write", runID, remote.url.toString()],
    {
    cwd: root,
    env,
    stdout: "ignore",
    stderr: "pipe",
    },
  )
  try {
    const deadline = Date.now() + 45_000
    while (Date.now() < deadline && !(await fs.stat(marker).catch(() => undefined))) await Bun.sleep(50)
    expect(await fs.readFile(marker, "utf8")).toBe("1")
    writer.kill("SIGKILL")
    expect(await writer.exited).not.toBe(0)
    const recoverer = Bun.spawn(
      [process.execPath, "test/super-agent/crash-recovery-child.ts", "recover", runID, report],
      { cwd: root, env, stdout: "ignore", stderr: "pipe" },
    )
    expect(await recoverer.exited).toBe(0)
    expect(JSON.parse(await fs.readFile(report, "utf8"))).toEqual({
      status: "needs_review",
      reviewRequired: true,
      operation: "unknown",
      reservation: "overrun",
    })
    expect(await fs.readFile(marker, "utf8")).toBe("1")
  } finally {
    if (writer.exitCode === null) {
      writer.kill("SIGKILL")
      await writer.exited
    }
    remote.stop(true)
  }
}, 90_000)

test("fences a late worker result after a second process takes ownership and cancels", async () => {
  await fs.mkdir(tempRoot, { recursive: true })
  const runID = `t21-${Date.now()}`
  const marker = path.join(tempRoot, "t21-remote-operation-count.txt")
  const signal = path.join(tempRoot, "t21-release-old-worker.txt")
  const ownerReport = path.join(tempRoot, "t21-owner-report.json")
  const lateReport = path.join(tempRoot, "t21-late-report.json")
  const t21Database = path.join(tempRoot, "t21-operation.sqlite")
  const remote = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response("method not allowed", { status: 405 })
      const previous = await fs.readFile(marker, "utf8").catch(() => "")
      await fs.writeFile(marker, `${previous}1`)
      return new Response("accepted", { status: 202 })
    },
  })
  const env = { ...process.env, NOVAWAY_DB: t21Database }
  const firstOwner = Bun.spawn(
    [process.execPath, "test/super-agent/crash-recovery-child.ts", "lease-a", runID, remote.url.toString(), signal, lateReport],
    { cwd: root, env, stdout: "ignore", stderr: "pipe" },
  )
  try {
    const deadline = Date.now() + 45_000
    while (Date.now() < deadline && !(await fs.stat(marker).catch(() => undefined))) await Bun.sleep(50)
    expect(await fs.readFile(marker, "utf8")).toBe("1")
    await Bun.sleep(1_100)
    const secondOwner = Bun.spawn(
      [process.execPath, "test/super-agent/crash-recovery-child.ts", "lease-b", runID, ownerReport],
      { cwd: root, env, stdout: "ignore", stderr: "pipe" },
    )
    expect(await secondOwner.exited).toBe(0)
    expect(JSON.parse(await fs.readFile(ownerReport, "utf8"))).toEqual({ acquired: true, status: "cancelled" })
    await fs.writeFile(signal, "return")
    expect(await firstOwner.exited).toBe(0)
    expect(JSON.parse(await fs.readFile(lateReport, "utf8"))).toEqual({ committed: false, status: "cancelled", usage: 0 })
    expect(await fs.readFile(marker, "utf8")).toBe("1")
  } finally {
    remote.stop(true)
    if (firstOwner.exitCode === null) firstOwner.kill("SIGKILL")
    await firstOwner.exited
  }
}, 90_000)

async function reservePort() {
  return await new Promise<number>((resolve, reject) => {
    const probe = net.createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address()
      const selected = typeof address === "object" && address ? address.port : 0
      probe.close((error) => (error ? reject(error) : resolve(selected)))
    })
  })
}

async function waitForServer() {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${serverURL}/super-agent/runs`, {
        headers: { "x-novaway-directory": workspace },
        signal: AbortSignal.timeout(1_000),
      })
      if (response.status < 500) return
    } catch {
      // The test-owned server is still booting.
    }
    await Bun.sleep(100)
  }
  throw new Error("test-owned NovaWay backend did not start")
}

function startServer() {
  const env: Record<string, string | undefined> = {
    ...process.env,
    NOVAWAY_DB: database,
    NOVAWAY_DISABLE_AUTOPROVISION: "1",
  }
  delete env.NOVAWAY_SERVER_PASSWORD
  child = Bun.spawn(
    [
      process.execPath,
      "--env-file=../../.env.local",
      "run",
      "--conditions=browser",
      "./src/index.ts",
      "serve",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    { cwd: root, env, stdout: "inherit", stderr: "inherit" },
  )
  return child
}

async function stopServer() {
  const running = child
  child = undefined
  if (!running) return
  running.kill()
  await running.exited
}

async function request(pathname: string, init?: RequestInit) {
  return fetch(`${serverURL}${pathname}`, {
    ...init,
    headers: {
      "x-novaway-directory": workspace,
      ...(init?.headers ?? {}),
    },
  })
}

afterAll(async () => {
  await stopServer()
  await fs.rm(tempRoot, { recursive: true, force: true })
})

describe("Super-Agent backend restart recovery", () => {
  test("reloads the durable Run and paused interactive Goal after a backend restart", async () => {
    port = await reservePort()
    serverURL = `http://127.0.0.1:${port}`
    await fs.mkdir(tempRoot, { recursive: true })
    await fs.mkdir(workspace, { recursive: true })
    startServer()
    await waitForServer()

    const createdResponse = await request("/super-agent/runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ goal: { text: "survive a backend restart", acceptanceCriteria: [] } }),
    })
    expect(createdResponse.status).toBe(200)
    const created = (await createdResponse.json()) as { id: string; graph: { version: number; nodes: unknown[] } }

    const updatedGraph = {
      ...created.graph,
      nodes: (created.graph.nodes as Array<Record<string, unknown>>).map((node) => ({
        ...node,
        title: "Persisted after restart",
      })),
    }
    const updateResponse = await request(`/super-agent/runs/${created.id}/graph`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: created.graph.version, graph: updatedGraph }),
    })
    expect(updateResponse.status).toBe(200)
    const createdEvents = await request(`/super-agent/runs/${created.id}/events`)
    expect(createdEvents.status).toBe(200)
    expect(
      ((await createdEvents.json()) as Array<{ type: string }>).some((event) => event.type === "run_created"),
    ).toBe(true)

    const sessionResponse = await request("/session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "interactive Goal restart recovery" }),
    })
    expect(sessionResponse.status).toBe(200)
    const session = (await sessionResponse.json()) as { id: string }
    const goalResponse = await request(`/session/${session.id}/goals`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Resume after backend restart",
        description: "Preserve the interactive Goal checkpoint",
        status: "in_progress",
        successCriteria: ["The existing session can be resumed without a duplicate user message"],
        executionConfig: { mode: "interactive", maxIterations: 4, pauseRequested: true },
      }),
    })
    expect(goalResponse.status).toBe(200)
    const goal = (await goalResponse.json()) as { id: string }
    const pauseGoalResponse = await request(`/session/${session.id}/goals/${goal.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        status: "paused",
        executionConfig: { mode: "interactive", maxIterations: 4, pauseRequested: true },
      }),
    })
    expect(pauseGoalResponse.status).toBe(200)

    await stopServer()
    startServer()
    await waitForServer()

    const loaded = await request(`/super-agent/runs/${created.id}`)
    expect(loaded.status).toBe(200)
    const run = (await loaded.json()) as { graph: { version: number; nodes: Array<{ title: string }> } }
    expect(run.graph.version).toBe(2)
    expect(run.graph.nodes[0]?.title).toBe("Persisted after restart")

    const mutations = await request(`/super-agent/runs/${created.id}/task-mutations`)
    expect(mutations.status).toBe(200)
    expect(((await mutations.json()) as Array<{ graphVersion: number }>).some((item) => item.graphVersion === 2)).toBe(
      true,
    )
    const events = await request(`/super-agent/runs/${created.id}/events`)
    expect(events.status).toBe(200)

    const restoredGoalsResponse = await request(`/session/${session.id}/goals`)
    expect(restoredGoalsResponse.status).toBe(200)
    const restoredGoals = (await restoredGoalsResponse.json()) as Array<{
      id: string
      status: string
      executionConfig?: { mode?: string; maxIterations?: number; pauseRequested?: boolean }
      runLeaseUntil?: string | null
    }>
    expect(restoredGoals.find((item) => item.id === goal.id)).toMatchObject({
      status: "paused",
      executionConfig: { mode: "interactive", maxIterations: 4, pauseRequested: true },
    })
  }, 90_000)
})
