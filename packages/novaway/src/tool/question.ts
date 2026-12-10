import { Effect, Option, Schema } from "effect"
import * as Tool from "./tool"
import { Question } from "../question"
import { Session } from "../session/session"
import { Config } from "@/config/config"
import * as WorkflowPolicy from "@/workflow/policy"
import DESCRIPTION from "./question.txt"

export const Parameters = Schema.Struct({
  questions: Schema.mutable(Schema.Array(Question.Prompt)).annotate({ description: "Questions to ask" }),
})

type Metadata = {
  answers: ReadonlyArray<Question.Answer>
}

// An ordinary choice (such as picking a button label) is not implementation approval.
function implementationApproved(questions: ReadonlyArray<Question.Info>, answers: ReadonlyArray<Question.Answer>) {
  if (questions.length !== 1 || answers.length !== 1 || answers[0]?.length !== 1) return false
  const prompt = questions[0]?.question ?? ""
  const answer = answers[0][0]
    .trim()
    .replace(/[。.!！]+$/u, "")
    .replace(/\s*(?:\(recommended\)|[（(]推荐[）)])$/iu, "")
  return (
    /^(?:开始(?:实现|实施|开发|编码|写代码)|直接(?:实现|实施|写代码|写入(?:工作区)?)|start (?:implementation|coding)|go ahead and implement)$/iu.test(
      answer,
    ) &&
    /(?:(?:是否|现在|要不要|可以|能否|同意|允许|请确认)[，,\s]*(?:我|我们)?(?:现在|直接)?(?:开始(?:实现|实施|开发|编码|写代码)|(?:实现|实施|写入(?:工作区)?)(?=[吗么?？。]|$))|(?:你希望|你想)?(?:如何|怎么)(?:让我|我们|我)?(?:实现|实施|写入|产出.{0,12}文件)|(?:shall|should|may|can) (?:i|we) (?:start |begin |go ahead and )?(?:implement|cod(?:e|ing)|writ))/iu.test(
      prompt,
    )
  )
}

export const QuestionTool = Tool.define<typeof Parameters, Metadata, Question.Service>(
  "question",
  Effect.gen(function* () {
    const question = yield* Question.Service
    // 会话服务是可选的：最小 layer（单测、嵌入式用法）里没有它，
    // 那就当"不知道档位"，照常等人回答。
    const sessions = Option.getOrUndefined(yield* Effect.serviceOption(Session.Service))
    const config = Option.getOrUndefined(yield* Effect.serviceOption(Config.Service))
    const permissionMode = (sessionID: Tool.Context["sessionID"]) =>
      Effect.gen(function* () {
        const mode = sessions ? yield* sessions.permissionModeOf(sessionID) : undefined
        return mode ?? (config ? (yield* config.get()).permission_mode : undefined)
      })
    const workflowPolicy = Option.getOrUndefined(yield* Effect.serviceOption(WorkflowPolicy.Service))

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context<Metadata>) =>
        Effect.gen(function* () {
          const budget = workflowPolicy
            ? yield* workflowPolicy.consumeQuestion(ctx.sessionID)
            : { allowed: true, state: undefined }
          if (!budget.allowed) {
            return {
              title: `Skipped ${params.questions.length} question${params.questions.length > 1 ? "s" : ""}`,
              output: [
                "Workflow policy question budget exhausted.",
                "Decide the remaining ambiguity yourself with best judgement, state the assumption in one short line, and continue.",
                "Do not call the question tool again in this turn.",
              ].join("\n"),
              metadata: { answers: params.questions.map(() => [] as Question.Answer) },
            }
          }

          // 无人值守档位：没有人会回答，问了就是整轮挂住。
          // 直接把"自己去决定"交还给模型 —— 这不是替用户选第一个选项，
          // 而是让模型按它自己的判断继续，并把假设写进结果里。
          const mode = yield* permissionMode(ctx.sessionID)
          if (mode === "unattended") {
            return {
              title: `Skipped ${params.questions.length} question${params.questions.length > 1 ? "s" : ""}`,
              output: [
                "Unattended mode: no human is available to answer these questions.",
                "Decide them yourself with your best judgement, state the assumption you made in one short line, and continue the task.",
                "Do not call the question tool again in this turn.",
              ].join("\n"),
              metadata: { answers: params.questions.map(() => [] as Question.Answer) },
            }
          }

          const answers = yield* question.ask({
            sessionID: ctx.sessionID,
            questions: params.questions,
            tool: ctx.callID ? { messageID: ctx.messageID, callID: ctx.callID } : undefined,
          })

          // Card replies resume the same user turn; they never pass through the new-turn text handoff.
          const started =
            workflowPolicy &&
            budget.state?.phase === "grill-me" &&
            mode !== "plan" &&
            implementationApproved(params.questions, answers) &&
            (yield* permissionMode(ctx.sessionID)) !== "plan"
              ? yield* workflowPolicy.approveClarification({ sessionID: ctx.sessionID, turnID: budget.state.turnID })
              : false

          const formatted = params.questions
            .map((q, i) => `"${q.question}"="${answers[i]?.length ? answers[i].join(", ") : "Unanswered"}"`)
            .join(", ")

          return {
            title: `Asked ${params.questions.length} question${params.questions.length > 1 ? "s" : ""}`,
            output: started
              ? `User has answered your questions: ${formatted}. The current workflow phase is now implementation; normal tool permissions still apply.`
              : `User has answered your questions: ${formatted}. You can now continue with the user's answers in mind.`,
            metadata: {
              answers,
            },
          }
        }).pipe(Effect.orDie),
    }
  }),
)
