import { describe, expect } from "bun:test"
import { Effect, Fiber, Layer, Queue } from "effect"
import { QuestionTool } from "../../src/tool/question"
import { Question } from "../../src/question"
import { SessionID, MessageID } from "../../src/session/schema"
import { Agent } from "../../src/agent/agent"
import { CrossSpawnSpawner } from "@novaway/core/cross-spawn-spawner"
import { Truncate } from "@/tool/truncate"
import { testEffect } from "../lib/effect"
import { Bus } from "../../src/bus"
import { Session } from "../../src/session/session"
import { Config } from "@/config/config"
import * as WorkflowPolicy from "@/workflow/policy"

const ctx = {
  sessionID: SessionID.make("ses_test-session"),
  messageID: MessageID.make("msg_test-message"),
  callID: "test-call",
  agent: "test-agent",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

const it = testEffect(
  Layer.mergeAll(
    Question.layer.pipe(Layer.provideMerge(Bus.layer)),
    CrossSpawnSpawner.defaultLayer,
    Truncate.defaultLayer,
    Agent.defaultLayer,
  ),
)

/** 会话档位固定为「无人值守」的变体：只关心 permissionModeOf，别的方法被调用就该报错。 */
const unattendedIt = testEffect(
  Layer.mergeAll(
    Question.layer.pipe(Layer.provideMerge(Bus.layer)),
    CrossSpawnSpawner.defaultLayer,
    Truncate.defaultLayer,
    Agent.defaultLayer,
    Layer.mock(Session.Service, { permissionModeOf: () => Effect.succeed("unattended" as const) }),
  ),
)

const pending = Effect.fn("QuestionToolTest.pending")(function* (question: Question.Interface) {
  const bus = yield* Bus.Service
  const asked = yield* Queue.unbounded<void>()
  const off = yield* bus.subscribeCallback(Question.Event.Asked, () => Queue.offerUnsafe(asked, undefined))
  yield* Effect.addFinalizer(() => Effect.sync(off))

  for (;;) {
    const items = yield* question.list()
    const item = items[0]
    if (item) return item
    yield* Queue.take(asked).pipe(Effect.timeout("2 seconds"))
  }
})

describe("tool.question", () => {
  it.instance("should successfully execute with valid question parameters", () =>
    Effect.gen(function* () {
      const question = yield* Question.Service
      const toolInfo = yield* QuestionTool
      const tool = yield* toolInfo.init()
      const questions = [
        {
          question: "What is your favorite color?",
          header: "Color",
          options: [
            { label: "Red", description: "The color of passion" },
            { label: "Blue", description: "The color of sky" },
          ],
          multiple: false,
        },
      ]

      const fiber = yield* tool.execute({ questions }, ctx).pipe(Effect.forkScoped)
      const item = yield* pending(question)
      yield* question.reply({ requestID: item.id, answers: [["Red"]] })

      const result = yield* Fiber.join(fiber)
      expect(result.title).toBe("Asked 1 question")
    }),
  )

  it.instance("supports open-ended questions with an empty options list", () =>
    Effect.gen(function* () {
      const question = yield* Question.Service
      const toolInfo = yield* QuestionTool
      const tool = yield* toolInfo.init()
      const questions = [
        {
          question: "What should this tool help you accomplish?",
          header: "Goal",
          options: [],
        },
      ]

      const fiber = yield* tool.execute({ questions }, ctx).pipe(Effect.forkScoped)
      const item = yield* pending(question)
      expect(item.questions[0]?.options).toEqual([])
      yield* question.reply({ requestID: item.id, answers: [["Free-form answer"]] })

      const result = yield* Fiber.join(fiber)
      expect(result.output).toContain(`"What should this tool help you accomplish?"="Free-form answer"`)
    }),
  )

  it.instance("should now pass with a header longer than 12 but less than 30 chars", () =>
    Effect.gen(function* () {
      const question = yield* Question.Service
      const toolInfo = yield* QuestionTool
      const tool = yield* toolInfo.init()
      const questions = [
        {
          question: "What is your favorite animal?",
          header: "This Header is Over 12",
          options: [{ label: "Dog", description: "Man's best friend" }],
        },
      ]

      const fiber = yield* tool.execute({ questions }, ctx).pipe(Effect.forkScoped)
      const item = yield* pending(question)
      yield* question.reply({ requestID: item.id, answers: [["Dog"]] })

      const result = yield* Fiber.join(fiber)
      expect(result.output).toContain(`"What is your favorite animal?"="Dog"`)
    }),
  )

  // intentionally removed the zod validation due to tool call errors, hoping prompting is gonna be good enough
  //   test("should throw an Error for header exceeding 30 characters", async () => {
  //     const tool = await QuestionTool.init()
  //     const questions = [
  //       {
  //         question: "What is your favorite animal?",
  //         header: "This Header is Definitely More Than Thirty Characters Long",
  //         options: [{ label: "Dog", description: "Man's best friend" }],
  //       },
  //     ]
  //     try {
  //       await tool.execute({ questions }, ctx)
  //       // If it reaches here, the test should fail
  //       expect(true).toBe(false)
  //     } catch (e: any) {
  //       expect(e).toBeInstanceOf(Error)
  //       expect(e.cause).toBeInstanceOf(z.ZodError)
  //     }
  //   })

  //   test("should throw an Error for label exceeding 30 characters", async () => {
  //     const tool = await QuestionTool.init()
  //     const questions = [
  //       {
  //         question: "A question with a very long label",
  //         header: "Long Label",
  //         options: [
  //           { label: "This is a very, very, very long label that will exceed the limit", description: "A description" },
  //         ],
  //       },
  //     ]
  //     try {
  //       await tool.execute({ questions }, ctx)
  //       // If it reaches here, the test should fail
  //       expect(true).toBe(false)
  //     } catch (e: any) {
  //       expect(e).toBeInstanceOf(Error)
  //       expect(e.cause).toBeInstanceOf(z.ZodError)
  //     }
  //   })
})

describe("tool.question (unattended)", () => {
  unattendedIt.instance("does not wait for a human; hands the decision back to the model", () =>
    Effect.gen(function* () {
      const question = yield* Question.Service
      const toolInfo = yield* QuestionTool
      const tool = yield* toolInfo.init()
      const questions = [
        {
          question: "Which auth method should we use?",
          header: "Auth",
          options: [
            { label: "Phone + OTP", description: "Fast onboarding" },
            { label: "Email + password", description: "Classic" },
          ],
          multiple: false,
        },
      ]

      const result = yield* tool.execute({ questions }, ctx)

      // 立刻返回：没有人会回答，问了就是整轮挂住。
      expect(result.title).toBe("Skipped 1 question")
      expect(result.output).toContain("Unattended mode")
      expect(result.output).toContain("Decide them yourself")
      // 每个问题都按"未回答"结算，且不留待回答的请求。
      expect(result.metadata.answers).toEqual([[]])
      expect(yield* question.list()).toHaveLength(0)
    }),
  )
})

const workflowIt = testEffect(
  Layer.mergeAll(
    Question.defaultLayer,
    Bus.layer,
    CrossSpawnSpawner.defaultLayer,
    Truncate.defaultLayer,
    Agent.defaultLayer,
    Session.defaultLayer,
    Config.defaultLayer,
    WorkflowPolicy.layer,
  ),
)

describe("clarification card handoff", () => {
  const cases: ReadonlyArray<{
    name: string
    prompt?: string
    answers?: ReadonlyArray<Question.Answer>
    stale?: boolean
    advance?: boolean
    mode?: "plan"
    switchToPlan?: boolean
    configuredPlan?: boolean
    expected: WorkflowPolicy.Phase
  }> = [
    { name: "explicit approval advances progress in the same turn", expected: "implementation" },
    { name: "a button label is not approval", prompt: "按钮文案是否使用‘开始实现’？", expected: "grill-me" },
    {
      name: "supports the recommended label",
      prompt: "是否开始实现？",
      answers: [["开始实现 (Recommended)"]],
      expected: "implementation",
    },
    { name: "keep discussing does not advance progress", answers: [["继续讨论"]], expected: "grill-me" },
    { name: "mixed answers do not advance progress", answers: [["开始实现", "继续讨论"]], expected: "grill-me" },
    { name: "does not replace a newer turn", stale: true, expected: "grill-me" },
    { name: "does not rewind verification", advance: true, expected: "verification" },
    { name: "does not leave session plan mode", mode: "plan", expected: "grill-me" },
    { name: "honors the configured plan mode", configuredPlan: true, expected: "grill-me" },
    { name: "a plan mode change while pending still applies", switchToPlan: true, expected: "grill-me" },
  ]

  for (const item of cases) {
    workflowIt.instance(
      item.name,
      () =>
        Effect.gen(function* () {
          const questions = yield* Question.Service
          const sessions = yield* Session.Service
          const policy = yield* WorkflowPolicy.Service
          const session = yield* sessions.create({ title: "Clarification handoff", permissionMode: item.mode })
          const input = { sessionID: session.id, turnID: MessageID.ascending(), text: "做一个原型" }
          const before = yield* policy.beginTurn(input)
          expect(before.phase).toBe("grill-me")

          const info = yield* QuestionTool
          const tool = yield* info.init()
          const fiber = yield* tool
            .execute(
              {
                questions: [
                  {
                    header: "下一步",
                    question: item.prompt ?? "你希望如何让我产出遥控器原型文件？",
                    options: [
                      { label: "开始实现", description: "现在写入工作区" },
                      { label: "继续讨论", description: "暂不写入" },
                    ],
                  },
                ],
              },
              { ...ctx, sessionID: session.id },
            )
            .pipe(Effect.forkScoped)
          const pendingQuestion = yield* pending(questions)
          const activeTurn = item.stale ? { ...input, turnID: MessageID.ascending() } : input
          if (item.stale) yield* policy.beginTurn(activeTurn)
          if (item.advance) yield* policy.setPhase({ sessionID: session.id, phase: "verification" })
          if (item.switchToPlan) yield* sessions.setPermissionMode({ sessionID: session.id, mode: "plan" })
          yield* questions.reply({ requestID: pendingQuestion.id, answers: item.answers ?? [["开始实现"]] })
          const result = yield* Fiber.join(fiber)

          // Resuming the model re-enters beginTurn with the same real user turn.
          const resumed = yield* policy.beginTurn(activeTurn)
          expect(resumed.phase).toBe(item.expected)
          expect(resumed.turnID).toBe(activeTurn.turnID)
          expect(resumed.route).toBe(before.route)
          expect(resumed.questionCalls).toBe(item.stale ? 0 : 1)
          expect(result.output.includes("current workflow phase is now implementation")).toBe(
            item.expected === "implementation",
          )
          expect(yield* sessions.permissionModeOf(session.id)).toBe(item.switchToPlan ? "plan" : item.mode)
        }),
      { config: item.configuredPlan ? { permission_mode: "plan" } : {} },
      30_000,
    )
  }
})
