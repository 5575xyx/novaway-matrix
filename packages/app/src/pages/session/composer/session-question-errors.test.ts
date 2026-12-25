import { expect, test } from "bun:test"
import { isStaleQuestionError } from "./session-question-errors"

test("recognizes the NotFoundError body thrown by the question reply/reject endpoints", () => {
  expect(isStaleQuestionError({ name: "NotFoundError", data: { message: "unknown request" } })).toBe(true)
})

test("keeps transient and unexpected failures for the regular error path", () => {
  expect(isStaleQuestionError({ name: "ConfigInvalidError", data: { message: "bad config" } })).toBe(false)
  expect(isStaleQuestionError(new Error("network down"))).toBe(false)
  expect(isStaleQuestionError(undefined)).toBe(false)
})
