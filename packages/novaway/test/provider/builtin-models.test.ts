import { describe, expect, test } from "bun:test"
import { builtinModelProfile } from "../../src/provider/builtin-models"

describe("builtinModelProfile", () => {
  test("uses conservative fallback when the model is not in the directory", () => {
    expect(builtinModelProfile("unknown-gpt-model")).toMatchObject({
      kind: "text",
      context: 128_000,
      output: 32_768,
      input: ["text"],
    })
  })
})
