import { expect, test } from "bun:test"
import { SuperAgentRuntime } from "../../src/super-agent/runtime"
import { materializeGoalPlan, resolveModelTasks } from "../../src/super-agent/planner"
import { mergeReplannedGraph } from "../../src/super-agent/host-service"
import { readyTasks } from "../../src/super-agent/state"

const run = SuperAgentRuntime.create({
  id: "planner",
  goal: {
    source: "user", requestedBy: "test", text: "export invoices", constraints: [],
    acceptanceCriteria: ["totals", "encoding"].map((id) => ({ id, text: id, required: true })),
  },
}).runtime.snapshot()
const tasks = ["implement", "totals", "encoding"].map((key) => ({
  key, objective: key, title: key, tool: "bash", input: { command: key },
  dependencies: key === "implement" ? [] : ["implement"],
  acceptanceIDs: key === "implement" ? [] : [key],
}))
const plan = resolveModelTasks(run, tasks, ["bash"])

test("maps user criteria to their own checks and rejects incomplete or invented mappings", () => {
  const graph = materializeGoalPlan(run, plan)
  expect(graph.nodes.map((task) => task.acceptanceCriteria.map((item) => item.id))).toEqual([[], ["totals"], ["encoding"]])
  expect(() => materializeGoalPlan(run, plan.slice(0, 2))).toThrow("omitted")
  expect(() => resolveModelTasks(run, [{ ...tasks[0], acceptanceIDs: ["unknown"] }], ["bash"])).toThrow("unknown")
})

test("acceptance tests wait for native writes but baseline diagnostics stay runnable", () => {
  const steps = resolveModelTasks(run, [
    { ...tasks[0], key: "before", evidenceKind: "test" },
    { ...tasks[1], key: "after", evidenceKind: "test", dependencies: [], acceptanceIDs: ["totals", "encoding"] },
    { ...tasks[0], key: "fix", tool: "apply_patch", dependencies: ["before"] },
    { ...tasks[0], key: "config", tool: "edit" },
  ], ["bash", "apply_patch", "edit"])
  const graph = materializeGoalPlan(run, steps)
  expect(readyTasks({ ...run, graph }).map((task) => task.id)).toEqual([steps[0].id, steps[3].id])
  expect(graph.nodes[1].dependencies).toEqual([steps[2].id, steps[3].id])
})

test("an implicit final verifier waits for every independent change", () => {
  const graph = materializeGoalPlan(run, plan.map((task) => ({ ...task, acceptanceCriteria: [], dependencies: [] })))
  expect(readyTasks({ ...run, graph }).map((task) => task.title)).toEqual(["implement", "totals"])
  expect(graph.nodes[2].acceptanceCriteria).toEqual(run.goal.acceptanceCriteria)
})

test("replanning retains completed work, counts retired attempts and bounds retries", () => {
  const graph = materializeGoalPlan(run, plan)
  Object.assign(graph.nodes[0], { status: "succeeded", attempts: 1, evidenceIDs: ["edit"] })
  Object.assign(graph.nodes[1], { status: "failed", attempts: 2 })
  const replacement = materializeGoalPlan(run, [{
    ...plan[0], id: "investigate", input: { tool: "read", input: "report" },
  }])
  const merged = mergeReplannedGraph(graph, replacement)!
  expect(merged.nodes[0]).toEqual(graph.nodes[0])
  expect(merged.recovery).toEqual({ replans: 1, retiredAttempts: 2 })
  expect(mergeReplannedGraph({ ...graph, recovery: { replans: 2, retiredAttempts: 2 } }, replacement)).toBeUndefined()
  replacement.nodes[0].input = graph.nodes[1].input
  expect(mergeReplannedGraph(graph, replacement)).toBeUndefined()
})
