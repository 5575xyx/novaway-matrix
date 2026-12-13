import { expect, test } from "bun:test"
import { reasoningPreview } from "./reasoning-preview"

test("reasoning previews keep only the latest nonblank line", () => {
  expect(reasoningPreview("previous\r\n  latest  \r\n \n")).toBe("latest")
  expect(reasoningPreview("previous\rlatest")).toBe("latest")
  expect(reasoningPreview(" \n\t")).toBe("")
  expect(reasoningPreview("x".repeat(219) + "🙂")).toBe("x".repeat(219) + "…")
})
